# 📬 SII: Smart IMAP Inbox

A **local, privacy-first AI email assistant** that reads your inbox, classifies emails, extracts action items, and surfaces them in a smart dashboard — all running entirely on your machine using [Ollama](https://ollama.com).

No data leaves your machine. No cloud APIs. Just your IMAP inbox + a local LLM.

---

## How It Works

Each incoming email goes through a **three-pass AI pipeline**:

1. **Pass 0 — Translator** *(fast model)*  
   Detects the language. If not English, translates the content to English before storage. This ensures your dashboard remains searchable and consistent regardless of the sender's language.

2. **Pass 1 — Triage Router** *(fast model)*  
   Classifies the email into one of:  
   `DIRECT_REQUEST` · `OPEN_TEAM_REQUEST` · `FYI_UPDATE` · `NEWSLETTER_SPAM` · `PLEASANTRY`  
   Emails marked as `FYI_UPDATE` or lower are stored but not further analysed.

3. **Pass 2 — Extractor** *(main model, only for actionable emails)*  
   Reads the full email and produces:
   - A **comprehensive summary**
   - **Specific action items** with urgency levels
   - Urgency is automatically boosted if your direct mention or specific keywords are found.

---

## Processing Priority

The assistant always processes **newest emails first**. To ensure efficiency, it uses a dynamic search range based on your configured `Fetch Limit` to identify candidates for analysis without scanning your entire history. This ensures that today's urgent requests appear at the top of your dashboard immediately.

---

## Prerequisites

| Requirement | Notes |
|---|---|
| **Node.js 18+** | [nodejs.org](https://nodejs.org) |
| **Ollama** | [ollama.com](https://ollama.com) — run with `ollama serve` |
| At least one pulled model | Recommended: `llama3.1:8b`, `mistral-nemo:latest` |
| IMAP-enabled email account | Gmail, Fastmail, Outlook, etc. |

---

## Setup

```bash
# 1. Clone and enter the project
cd mail

# 2. Run the setup script
chmod +x setup.sh && ./setup.sh
```

The setup script will:
- Install backend and frontend dependencies
- Verify Node.js and Ollama are available
- List your locally available Ollama models
- Print recommended next steps

---

## Running

Make sure Ollama is running first:
```bash
ollama serve
```

Then start the app (backend + frontend in one window):
```bash
npm run dev:all
```

Open your browser at: **http://localhost:5174** (The backend runs on **3300**).

---

## Settings Reference

Go to **Settings** (gear icon) to configure the app before your first sync.

### 🔌 IMAP Connection

| Setting | Description |
|---|---|
| **IMAP Host** | Your mail server (e.g. `imap.gmail.com`) |
| **IMAP Port** | Usually `993` for TLS |
| **Use TLS** | Recommended — keep enabled |
| **IMAP Username** | Your email address |
| **IMAP Password** | Stored securely in macOS Keychain |

### ⚙️ Sync Options

| Setting | Description |
|---|---|
| **Fetch Limit** | Number of most-recent emails to analyse per sync |
| **Auto-Sync Interval** | Background sync interval in minutes (`0` = disabled) |

### 🧠 AI Preferences

| Setting | Description |
|---|---|
| **Your Names / Aliases** | Comma-separated (e.g. `Michael, Mike, michaelhi`). Any email mentioning one of these → task gets **High** urgency automatically |
| **Main Model (Pass 2)** | Deep extraction. (e.g. `mistral-nemo:latest`, `llama3.1:8b`) |
| **Triage Model (Pass 0 & 1)** | Fast classification and translation. (e.g. `llama3.2:latest`, `llama3.1:8b`) |
| **My Roles** | Helps the AI understand your responsibilities. |
| **Domain Keywords** | Technical context for the AI (e.g. `Web Unlocker, SERP API, proxies, CAPTCHA`). Not a filter — helps the AI weigh what's important |

### 🚫 Ignore Filters

| Setting | Description |
|---|---|
| **Ignore Senders** | Emails from these senders are saved but not analysed (e.g. `noreply@github.com`) |
| **Ignore Subjects** | Emails with these subject keywords are skipped (e.g. `Unsubscribe, Newsletter`) |

Both support comma or newline separation.

---

## Project Structure

```
mail/
├── index.js              # Express server + Socket.IO + API routes
├── db.js                 # SQLite schema & initialization
├── services/
│   ├── ai-pipeline.js    # Three-pass AI analysis (translation + triage + extraction)
│   └── mail-service.js   # IMAP connection, hardened sync, and IDLE listener
├── routes/
│   └── config.js         # Config read/write API
└── client/               # React + Vite frontend
    └── src/
        ├── App.jsx
        ├── Dashboard.jsx  # Action items view
        ├── Inbox.jsx      # Email list + detail view
        └── Settings.jsx   # Configuration UI
```

---

## Tech Stack

- **Backend**: Node.js, Express, Socket.IO, better-sqlite3
- **Frontend**: React, Vite, TailwindCSS
- **IMAP**: imapflow + mailparser
- **AI**: Ollama (local LLMs)
- **Security**: macOS Keychain via keytar
