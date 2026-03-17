import express from 'express';
import db from '../db.js';
import keytar from 'keytar';

const router = express.Router();

// Service name for keytar
const SERVICE_NAME = 'SmartInbox';

// Get all config values
router.get('/', async (req, res) => {
    try {
        const rows = db.prepare('SELECT key, value FROM config').all();
        const configObj = rows.reduce((acc, row) => {
            acc[row.key] = row.value;
            return acc;
        }, {});

        // Mask password presence
        if (configObj.imap_user) {
            const pwd = await keytar.getPassword(SERVICE_NAME, configObj.imap_user);
            configObj.has_password = !!pwd;
            if (pwd) {
                configObj.imap_password = '••••••••••••••••';
            }
        }

        res.json(configObj);
    } catch (err) {
        console.error('Error fetching config:', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// Update specific config values
router.put('/', async (req, res) => {
    const changes = req.body;
    if (!changes || typeof changes !== 'object') {
        return res.status(400).json({ error: 'Invalid config changes payload' });
    }

    try {
        // Securely store the password
        if (changes.imap_password && changes.imap_password !== '••••••••••••••••') {
            const user = changes.imap_user || db.prepare("SELECT value FROM config WHERE key = 'imap_user'").get()?.value;
            if (user) {
                await keytar.setPassword(SERVICE_NAME, user, changes.imap_password);
            }
        }

        // Remove password from payload so it doesn't get saved in plain text SQLite
        delete changes.imap_password;
        delete changes.has_password;

        const updateConfig = db.prepare('UPDATE config SET value = ? WHERE key = ?');
        const updateMany = db.transaction((updates) => {
            for (const [k, v] of Object.entries(updates)) {
                const valueStr = typeof v === 'object' ? JSON.stringify(v) : String(v);
                updateConfig.run(valueStr, k);
            }
        });

        updateMany(changes);
        
        // Service should be restarted with new config
        // We can't pass IO here easily without changing architecture,
        // but startMailService now stores it.
        try {
            const { startMailService } = await import('../services/mail-service.js');
            startMailService(); 
        } catch (e) {
            console.error('Failed to auto-restart mail service:', e.message);
        }
        
        res.json({ success: true, message: 'Configuration updated successfully' });
    } catch (err) {
        console.error('Error updating config:', err);
        res.status(500).json({ error: 'Internal server error resolving updates' });
    }
});

// Get task definitions specifically 
router.get('/task-definition', (req, res) => {
    try {
        const rows = db.prepare('SELECT key, value FROM config WHERE key IN (?, ?, ?)').all('roles', 'keywords', 'llm_model');
        const configObj = rows.reduce((acc, row) => {
            try {
                acc[row.key] = (row.key === 'roles' || row.key === 'keywords') ? JSON.parse(row.value) : row.value;
            } catch {
                acc[row.key] = row.value;
            }
            return acc;
        }, {});
        res.json(configObj);
    } catch (err) {
        console.error('Error fetching task definition:', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

export default router;
