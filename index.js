import express from 'express';
import cors from 'cors';
import { createServer } from 'http';
import { Server } from 'socket.io';
import dotenv from 'dotenv';
import configRoutes from './routes/config.js';

dotenv.config();

const app = express();
const server = createServer(app);
const io = new Server(server, {
    cors: {
        origin: '*', // For development, allow all. Restrict in production.
    }
});

app.use(cors());
app.use(express.json());

// Routes
app.use('/api/config', configRoutes);

import db from './db.js';
import { processEmailWithAI } from './services/ai-pipeline.js';

app.get('/api/models', async (req, res) => {
    try {
        const { Ollama } = await import('ollama');
        const ollama = new Ollama({ host: 'http://127.0.0.1:11434' });
        const list = await ollama.list();
        res.json({ models: list.models.map(m => m.name) });
    } catch (err) {
        console.error('Error fetching models from Ollama:', err.message);
        res.json({ models: ['llama3:latest', 'mistral:latest'] }); // Fallback
    }
});

import { startMailService, triggerManualSync } from './services/mail-service.js';

app.get('/api/emails', (req, res) => {
    try {
        const rows = db.prepare("SELECT id, sender, subject, summary, body_text, is_actionable, received_at FROM emails WHERE summary != 'Ignored by filter' ORDER BY received_at DESC LIMIT 50").all();
        res.json(rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/mail/sync', async (req, res) => {
    try {
        const count = await triggerManualSync(io);
        res.json({ success: true, processed: count });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/mail/reanalyze', async (req, res) => {
    try {
        // Clear existing analysis
        db.prepare('DELETE FROM tasks').run();
        db.prepare("UPDATE emails SET summary = NULL, is_actionable = 0 WHERE summary != 'Ignored by filter'").run();

        // Fetch all non-ignored emails
        const emails = db.prepare("SELECT * FROM emails WHERE summary IS NULL OR summary != 'Ignored by filter'").all();
        
        res.json({ success: true, queued: emails.length });

        // Re-process in background
        (async () => {
            let count = 0;
            for (const email of emails) {
                try {
                    await processEmailWithAI({
                        message_id: email.message_id,
                        sender: email.sender,
                        subject: email.subject,
                        body_text: email.body_text,
                        html: '',
                        received_at: email.received_at
                    }, io);
                    count++;
                } catch (e) {
                    console.error(`Re-analysis failed for email ${email.id}:`, e.message);
                }
            }
            console.log(`✅ Re-analysis complete. ${count}/${emails.length} emails processed.`);
            io.emit('sync_complete', { processed: count, ignored: 0 });
        })();

    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/tasks', (req, res) => {
    try {
        const rows = db.prepare(`
            SELECT t.*, e.subject, e.sender 
            FROM tasks t 
            JOIN emails e ON t.email_id = e.id 
            ORDER BY 
                CASE t.urgency WHEN 'High' THEN 1 WHEN 'Medium' THEN 2 ELSE 3 END, 
                e.received_at DESC
        `).all();
        res.json(rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.patch('/api/tasks/:id', (req, res) => {
    try {
        const { status } = req.body;
        db.prepare('UPDATE tasks SET status = ? WHERE id = ?').run(status, req.params.id);
        res.json({ success: true, id: req.params.id, status });

        // Notify clients
        io.emit('task_updated', { id: req.params.id, status });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

io.on('connection', (socket) => {
    console.log('Client connected to WebSocket.');
    socket.on('disconnect', () => {
        console.log('Client disconnected.');
    });
});

const PORT = process.env.PORT || 3300;
server.listen(PORT, () => {
    console.log(`Server is running on port ${PORT}`);
    startMailService(io);
});
