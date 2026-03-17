import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import keytar from 'keytar';
import db from '../db.js';
import { processEmailWithAI } from './ai-pipeline.js';

let client = null;
let fetchInterval = null;
let currentIo = null;

export async function stopMailService() {
    if (fetchInterval) {
        clearInterval(fetchInterval);
        fetchInterval = null;
    }
    if (client) {
        console.log('Stopping existing IMAP client...');
        try {
            // Attempt a clean logout but don't hang if it's already disconnected
            await Promise.race([
                client.logout(),
                new Promise(resolve => setTimeout(resolve, 2000))
            ]);
        } catch (e) {
            console.error('Error stopping IMAP client:', e.message);
        }
        client = null;
    }
}

export async function startMailService(io) {
    if (io) currentIo = io;
    const activeIo = io || currentIo;
    if (!activeIo) return;

    await stopMailService();

    // Fetch IMAP config from DB
    const rows = db.prepare("SELECT key, value FROM config WHERE key IN ('imap_host', 'imap_port', 'imap_tls', 'imap_user', 'fetch_interval', 'fetch_limit')").all();
    const config = rows.reduce((acc, row) => {
        acc[row.key] = row.value;
        return acc;
    }, {});

    if (!config.imap_host || !config.imap_user) {
        console.log('IMAP configuration incomplete. Waiting for user setup.');
        return;
    }

    const password = await keytar.getPassword('SmartInbox', config.imap_user);
    if (!password) {
        console.log('No IMAP password found in local keychain. Waiting for user setup.');
        return;
    }

    client = new ImapFlow({
        host: config.imap_host,
        port: parseInt(config.imap_port, 10) || 993,
        secure: config.imap_tls === 'true',
        auth: {
            user: config.imap_user,
            pass: password
        },
        tls: {
            rejectUnauthorized: false // Fixes "unable to get local issuer certificate" issues
        },
        logger: false // Set to true for deep debugging
    });

    try {
        await client.connect();
        console.log(`✅ IMAP Connected as ${config.imap_user}`);

        // Initial sync
        const initialLimit = parseInt(config.fetch_limit, 10) || 10;
        await syncEmails(activeIo, initialLimit);

        // Setup interval if configured
        const intervalMin = parseInt(config.fetch_interval, 10) || 0;
        if (intervalMin > 0) {
            console.log(`⏰ Setting up background sync every ${intervalMin} minutes`);
            fetchInterval = setInterval(() => {
                console.log('⏰ Periodic sync triggered');
                syncEmails(activeIo, initialLimit);
            }, intervalMin * 60 * 1000);
        }

        console.log('Listening for new IDLE events...');

        // Listen for new messages
        client.on('exists', async (data) => {
            console.log(`📬 New message exists event: ${data.count} total messages`);
            activeIo.emit('email_status', { message: 'New emails detected, processing...' });
            await syncEmails(activeIo, 5, { maxAgeDays: 7 }); // Only process emails from the last week
        });

    } catch (err) {
        console.error('❌ IMAP Connection Error:', err.message);
        activeIo.emit('email_error', { message: `IMAP Error: ${err.message}` });
        client = null; // Important: Clear client so retry can happen
    }
}

export async function triggerManualSync(io) {
    if (io) currentIo = io;
    
    // If not connected, try to start
    if (!client) {
        console.log('🔌 Client not initialized, attempting to start mail service...');
        await startMailService(currentIo);
    }
    
    if (!client) {
        throw new Error('IMAP connection could not be established. Check settings.');
    }

    const configLimit = db.prepare("SELECT value FROM config WHERE key = 'fetch_limit'").get()?.value;
    const limit = parseInt(configLimit, 10) || 50;
    console.log(`🔄 Manual sync triggered (limit: ${limit})`);
    return await syncEmails(currentIo, limit);
}

async function syncEmails(io, limit = 5, options = {}) {
    if (!client) {
        console.error('Cannot sync: IMAP client not connected');
        return 0;
    }

    const { maxAgeDays } = options;
    const cutoffDate = maxAgeDays ? new Date(Date.now() - maxAgeDays * 24 * 60 * 60 * 1000) : null;

    // Acquire lock for sync operation
    const lock = await client.getMailboxLock('INBOX');
    try {
        // Fetch filters
        const filterRows = db.prepare("SELECT key, value FROM config WHERE key IN ('ignore_senders', 'ignore_subjects')").all();
        const filters = filterRows.reduce((acc, row) => {
            try { acc[row.key] = JSON.parse(row.value); } catch { acc[row.key] = []; }
            return acc;
        }, {});

        // Get total messages and calculate recent range
        const mailbox = await client.status('INBOX', { messages: true });
        const totalMessages = mailbox.messages;
        
        if (totalMessages === 0) {
            console.log('📬 Inbox is empty.');
            return 0;
        }

        const startSeq = Math.max(1, totalMessages - 500 + 1);

        console.log(`📥 Fetching headers for sequences ${startSeq}:* to apply filters...`);

        // Phase 1: Fetch only headers (envelope) to filter locally without downloading full bodies
        const candidateUids = [];
        let ignoredCount = 0;
        
        for await (const msg of client.fetch(`${startSeq}:*`, { uid: true, envelope: true })) {
            const sender = msg.envelope?.from?.[0]?.address || msg.envelope?.from?.[0]?.name || 'Unknown';
            const subject = msg.envelope?.subject || 'No Subject';
            const date = msg.envelope?.date;

            // Apply age filter (only for IDLE-triggered syncs)
            if (cutoffDate && date && new Date(date) < cutoffDate) {
                continue;
            }

            // Apply Ignore Filters locally
            const shouldIgnoreSender = filters.ignore_senders.some(s => sender.toLowerCase().includes(s.toLowerCase()));
            const shouldIgnoreSubject = filters.ignore_subjects.some(s => subject.toLowerCase().includes(s.toLowerCase()));

            if (shouldIgnoreSender || shouldIgnoreSubject) {
                ignoredCount++;
                
                // Save stub to DB so we don't process it again
                db.prepare(`
                    INSERT INTO emails (message_id, sender, subject, body_text, received_at, summary, is_actionable)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(message_id) DO NOTHING
                `).run(msg.uid.toString(), sender, subject, '', (date || new Date()).toISOString(), 'Ignored by filter', 0);
                
                continue;
            }

            candidateUids.push(msg.uid);
        }

        if (ignoredCount > 0) io.emit('inbox_updated');

        if (candidateUids.length === 0) {
            console.log('📬 No messages passed the ignore filters.');
            return 0;
        }

        // Take only the latest 'limit' UIDs
        const recentUids = candidateUids.slice(-limit).reverse();
        console.log(`📥 Downloading full bodies for ${recentUids.length} messages...`);

        // Phase 2: Fetch full bodies only for the filtered list
        const messages = [];
        for await (const msg of client.fetch(recentUids, { uid: true, source: true }, { uid: true })) {
            messages.push(msg);
        }

        let processedCount = 0;
        for (const uid of recentUids) {
            const msg = messages.find(m => m.uid === uid);
            if (!msg) continue;

            // Check if already processed
            const existing = db.prepare('SELECT id FROM emails WHERE message_id = ? AND summary != ?').get(msg.uid.toString(), 'Ignored by filter');
            if (existing) continue;

            const parsed = await simpleParser(msg.source);
            const sender = parsed.from?.text || 'Unknown';
            const subject = parsed.subject || 'No Subject';

            const emailData = {
                message_id: msg.uid.toString(),
                sender: sender,
                subject: subject,
                body_text: parsed.text || '', // raw text
                html: parsed.html || '',      // raw html
                received_at: parsed.date || new Date()
            };

            // Send to AI Pipeline
            io.emit('ai_processing_started', { subject: emailData.subject });
            await processEmailWithAI(emailData, io);
            processedCount++;
        }
        console.log(`✅ Sync complete. ${processedCount} processed, ${ignoredCount} ignored.`);
        io.emit('sync_complete', { processed: processedCount, ignored: ignoredCount });
        return processedCount;
    } catch (err) {
        console.error('Error during email sync:', err);
        return 0;
    } finally {
        lock.release();
    }
}
