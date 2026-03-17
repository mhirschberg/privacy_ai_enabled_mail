#!/bin/bash

set -e

echo ""
echo "🚀 Mail Assistant — Setup Script"
echo "================================="
echo ""

# 1. Root dependencies
echo "📦 Installing backend dependencies..."
npm install

# 2. Client dependencies
echo "📦 Installing frontend dependencies..."
npm install --prefix client

# 3. Check Node version
NODE_VERSION=$(node -v | cut -d'v' -f2 | cut -d'.' -f1)
if [ "$NODE_VERSION" -lt 18 ]; then
  echo "❌ Node.js 18+ is required. Current version: $(node -v)"
  exit 1
fi
echo "✅ Node.js $(node -v)"

# 4. Check Ollama
if ! command -v ollama &> /dev/null; then
  echo ""
  echo "⚠️  Ollama not found. Please install it from https://ollama.com"
  echo "   Then run: ollama serve"
  echo ""
else
  echo "✅ Ollama found: $(ollama --version 2>/dev/null || echo 'installed')"
  echo ""
  echo "📋 Available Ollama models:"
  ollama list 2>/dev/null || echo "   (Start ollama with 'ollama serve' to list models)"

  echo ""
  echo "💡 Recommended models:"
  echo "   Main model (extraction):  mistral-nemo, llama3.1:8b, mistral:latest"
  echo "   Triage model (fast pass): llama3.2:latest, llama3.2:3b"
  echo ""
  echo "   Pull a model with: ollama pull <model-name>"
fi

# 5. Check keytar native build
echo ""
echo "🔑 Checking keytar (secure credential storage)..."
node -e "require('keytar')" 2>/dev/null && echo "✅ keytar OK" || echo "⚠️  keytar build issue — passwords may not be stored securely"

echo ""
echo "✅ Setup complete!"
echo ""
echo "Next steps:"
echo "  1. Make sure Ollama is running:  ollama serve"
echo "  2. Start the app:                npm run dev:all"
echo "  3. Open in browser:              http://localhost:5173"
echo "  4. Configure IMAP in Settings"
echo ""
