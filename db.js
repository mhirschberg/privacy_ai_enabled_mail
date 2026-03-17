import Database from 'better-sqlite3';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const dbPath = path.join(__dirname, 'mail_assistant.db');
const db = new Database(dbPath, { verbose: console.log });

// Enable foreign keys
db.pragma('foreign_keys = ON');

// Initialize schema
const initDb = () => {
    db.exec(`
        -- Application configuration (Key-Value store)
        CREATE TABLE IF NOT EXISTS config (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );

        -- Processed Emails
        CREATE TABLE IF NOT EXISTS emails (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            message_id TEXT UNIQUE NOT NULL,
            sender TEXT,
            subject TEXT,
            body_text TEXT,
            received_at DATETIME,
            processed_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            summary TEXT,
            is_actionable BOOLEAN
        );

        -- Extracted Action Items
        CREATE TABLE IF NOT EXISTS tasks (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            email_id INTEGER NOT NULL,
            description TEXT NOT NULL,
            urgency TEXT DEFAULT 'Medium',
            context TEXT,
            status TEXT DEFAULT 'pending', -- 'pending', 'completed', 'dismissed'
            FOREIGN KEY (email_id) REFERENCES emails (id) ON DELETE CASCADE
        );
    `);

    // Insert default keys if missing
    const defaultConfigs = [
        { key: 'roles', value: '[]' },
        { key: 'keywords', value: '[]' },
        { key: 'llm_model', value: 'llama3.1:8b' },
        { key: 'imap_host', value: '' },
        { key: 'imap_port', value: '993' },
        { key: 'imap_tls', value: 'true' },
        { key: 'imap_user', value: '' },
        { key: 'fetch_interval', value: '0' },
        { key: 'fetch_limit', value: '50' },
        { key: 'ignore_senders', value: '[]' },
        { key: 'ignore_subjects', value: '[]' },
        { key: 'user_name', value: '' },
        { key: 'triage_model', value: 'llama3.2:latest' }
    ];

    const insertConfig = db.prepare('INSERT OR IGNORE INTO config (key, value) VALUES (?, ?)');
    const insertMany = db.transaction((configs) => {
        for (const conf of configs) insertConfig.run(conf.key, conf.value);
    });
    insertMany(defaultConfigs);

    console.log('Database initialized successfully.');
};

initDb();

export default db;
