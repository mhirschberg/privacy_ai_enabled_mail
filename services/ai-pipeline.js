import { Ollama } from 'ollama';
import { convert } from 'html-to-text';
import db from '../db.js';

const ollama = new Ollama({ host: 'http://127.0.0.1:11434' });

const ACTIONABLE_CATEGORIES = ['DIRECT_REQUEST', 'OPEN_TEAM_REQUEST'];
const SKIP_CATEGORIES = ['FYI_UPDATE', 'NEWSLETTER_SPAM', 'PLEASANTRY'];

export async function processEmailWithAI(emailData, io) {
    try {
        // Fetch config
        const rows = db.prepare("SELECT key, value FROM config WHERE key IN ('llm_model', 'triage_model', 'roles', 'keywords', 'user_name')").all();
        const config = rows.reduce((acc, row) => {
            acc[row.key] = row.value;
            return acc;
        }, {});

        const model = config.llm_model || 'llama3:latest';
        const triageModel = config.triage_model || model; // falls back to main model
        const roles = config.roles ? (() => { try { return JSON.parse(config.roles).join(', '); } catch { return ''; } })() : 'General User';
        const keywords = config.keywords ? (() => { try { return JSON.parse(config.keywords).join(', '); } catch { return ''; } })() : '';
        const userName = config.user_name || '';
        const userNames = userName.split(',').map(n => n.trim()).filter(Boolean);

        // Clean HTML
        let cleanText = emailData.html
            ? convert(emailData.html, { wordwrap: 130 })
            : emailData.body_text;

        // ─────────────────────────────────────────────
        // PASS 0 — Translation (if not English)
        // ─────────────────────────────────────────────
        const translationPrompt = `Analyze the language of the following email.
If the email is primarily in English, respond ONLY with this exact JSON:
{
  "isEnglish": true
}

If the email is in any language other than English (e.g., French, German, Spanish, etc.), translate BOTH the subject and the body into English and respond ONLY with this exact JSON:
{
  "isEnglish": false,
  "subject": "<translated subject>",
  "body": "<translated body>"
}

Email Subject: ${emailData.subject}
---
${cleanText.substring(0, 2500)}
---`;

        try {
            console.log(`🌍 Pass 0 — Checking language and translating using ${triageModel}...`);
            const translationResponse = await ollama.generate({
                model: triageModel,
                prompt: translationPrompt,
                format: 'json',
                stream: false
            });
            
            const transJSON = JSON.parse(translationResponse.response);
            if (transJSON && transJSON.isEnglish === false && transJSON.subject && transJSON.body) {
                console.log(`🔤 Translated email to English using ${triageModel}.`);
                emailData.subject = transJSON.subject;
                cleanText = transJSON.body;
            } else {
                console.log(`🇬🇧 Email is already English (or Pass 0 skipped).`);
            }
        } catch (e) {
            console.error(`Translation pass failed with ${triageModel}, falling back to ${model}:`, e.message);
            if (e.message.includes('not found') && triageModel !== model) {
                 try {
                    const fallbackResponse = await ollama.generate({
                        model: model,
                        prompt: translationPrompt,
                        format: 'json',
                        stream: false
                    });
                    const fbJSON = JSON.parse(fallbackResponse.response);
                    if (fbJSON && fbJSON.isEnglish === false && fbJSON.subject && fbJSON.body) {
                        emailData.subject = fbJSON.subject;
                        cleanText = fbJSON.body;
                    }
                 } catch (e2) {
                    console.error('Final translation fallback failed:', e2.message);
                 }
            }
        }

        // Check if any of the user's names are directly mentioned
        const userMentioned = userNames.length > 0 && userNames.some(n => cleanText.toLowerCase().includes(n.toLowerCase()));

        // ─────────────────────────────────────────────
        // PASS 1 — Triage Router (fast classification)
        // ─────────────────────────────────────────────
        const triagePrompt = `You are an expert triage assistant for a ${roles}.
Classify this email into exactly ONE of these categories:

DIRECT_REQUEST - The reader (or their team) must take action. Examples: follow up, provide data, answer a query, "next steps", or "suivi".
OPEN_TEAM_REQUEST - A general request to the group that needs an owner.
FYI_UPDATE - Informational ONLY (status reports, receipts, simple introductions).
NEWSLETTER_SPAM - Automated notifications, sales pitches, or newsletters.
PLEASANTRY - "Thank you", intro only, or closing a thread without new work.

CONTEXT:
- User Mentions: The user is explicitly mentioned in the text? ${userMentioned ? 'YES (High Priority)' : 'No'}
- Trigger Keywords: ${keywords}

Subject: ${emailData.subject}
From: ${emailData.sender}
Content Snippet:
---
${cleanText.substring(0, 1000)}
---

Output ONLY the category name.`;

        console.log(`🔍 Pass 1 — Triaging email "${emailData.subject}" with ${triageModel}...`);
        const triageResponse = await ollama.generate({
            model: triageModel,
            prompt: triagePrompt,
            stream: false
        });

        const category = triageResponse.response.trim().toUpperCase().replace(/[^A-Z_]/g, '');
        console.log(`📂 Category: ${category}`);

        // ─────────────────────────────────────────────
        // Skip Pass 2 if not actionable category
        // ─────────────────────────────────────────────
        if (SKIP_CATEGORIES.includes(category)) {
            const summary = `[${category}] ${emailData.subject}`;
            db.prepare(`
                INSERT INTO emails (message_id, sender, subject, body_text, received_at, summary, is_actionable)
                VALUES (?, ?, ?, ?, ?, ?, 0)
                ON CONFLICT(message_id) DO UPDATE SET summary = excluded.summary, is_actionable = 0
            `).run(
                emailData.message_id, emailData.sender, emailData.subject,
                cleanText.substring(0, 1000),
                (emailData.received_at ? (typeof emailData.received_at === 'string' ? emailData.received_at : emailData.received_at.toISOString()) : new Date().toISOString()),
                summary
            );
            io.emit('inbox_updated');
            console.log(`⏭️ Skipped Pass 2 (${category}): "${emailData.subject}"`);
            return;
        }

        // ─────────────────────────────────────────────
        // PASS 2 — Extractor (comprehensive analysis)
        // ─────────────────────────────────────────────
        const extractPrompt = `You are a smart email assistant for a ${roles}.

CONTEXT:
- The user's names/aliases are: "${userNames.join(', ')}"
- Keywords of interest: ${keywords}
- Email category (pre-classified): ${category}
- Email Subject: ${emailData.subject}
- Email Sender: ${emailData.sender}
- Is the user directly addressed/mentioned? ${userMentioned ? 'YES — raises urgency.' : 'No.'}

EMAIL CONTENT:
---
${cleanText}
---

YOUR TASK:
1. Write a COMPREHENSIVE summary covering who, what, why, decisions, and outcomes.
2. Extract all concrete, specific action items (not just "follow up").
3. Urgency rules:
   - If the user ("${userNames.join(', ')}") is directly addressed → urgency "High"
   - If assigned to someone else (colleague, client, third party) → urgency "Low" (track only)
   - Blocking/time-sensitive → "High", normal follow-up → "Medium"
4. Special cases — set isActionable to FALSE if:
   - Automated system notification (Jira, Salesforce, GitHub, etc.) UNLESS the user is explicitly tagged in a new comment.
   - Calendar invite or acceptance/decline with no other content.
   - A teammate has already replied in the thread fully resolving the matter.
5. ALWAYS respond in English. Translate if the email is in another language.

Respond ONLY in this exact JSON format:
{
  "isActionable": boolean,
  "summary": "detailed comprehensive summary",
  "actionItems": [
    {
      "description": "Short action title (3-6 words max)",
      "urgency": "High | Medium | Low",
      "context": "• What exactly is needed\n• Why it matters\n• Key details (names, dates, specs)"
    }
  ]
}`;

        console.log(`🧠 Pass 2 — Extracting actions with ${model}...`);
        const extractResponse = await ollama.generate({
            model: model,
            prompt: extractPrompt,
            format: 'json',
            stream: false
        });

        let result;
        try {
            result = JSON.parse(extractResponse.response);
        } catch (e) {
            console.error(`❌ Failed to parse JSON from Pass 2 response:`, e.message);
            console.log('Raw response:', extractResponse.response);
            // Fallback to a failure state instead of crashing
            result = { isActionable: false, summary: "Analysis failed to produce valid JSON.", actionItems: [] };
        }

        const isActionable = (result.isActionable && result.actionItems && result.actionItems.length > 0) ? 1 : 0;

        // Save to DB with UPSERT
        db.prepare(`
            INSERT INTO emails (message_id, sender, subject, body_text, received_at, summary, is_actionable)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(message_id) DO UPDATE SET
                summary = excluded.summary,
                is_actionable = excluded.is_actionable
        `).run(
            emailData.message_id, emailData.sender, emailData.subject,
            cleanText.substring(0, 1000),
            (emailData.received_at ? (typeof emailData.received_at === 'string' ? emailData.received_at : emailData.received_at.toISOString()) : new Date().toISOString()),
            result.summary,
            isActionable
        );

        const emailId = db.prepare('SELECT id FROM emails WHERE message_id = ?').get(emailData.message_id)?.id;

        // Clear existing tasks if any (for re-analysis)
        db.prepare('DELETE FROM tasks WHERE email_id = ?').run(emailId);

        if (isActionable === 1 && result.actionItems && result.actionItems.length > 0) {
            const insertTask = db.prepare(`INSERT INTO tasks (email_id, description, urgency, context) VALUES (?, ?, ?, ?)`);
            db.transaction((tasks) => {
                for (const t of tasks) insertTask.run(emailId, t.description, t.urgency, t.context);
            })(result.actionItems);
            console.log(`✅ Saved ${result.actionItems.length} tasks for email ${emailId}`);
        }

        io.emit('task_discovered', {
            email_id: emailId,
            summary: result.summary,
            actionItems: result.actionItems || []
        });

    } catch (err) {
        console.error(`❌ AI Pipeline Error (Subject: ${emailData?.subject || 'unknown'}):`, err.message || err);
        if (err.stack) console.error(err.stack);
    }
}
