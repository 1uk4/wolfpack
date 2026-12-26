#!/usr/bin/env bash
# Wolfpack install script
# Usage: ./install.sh
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

bold()  { printf '\033[1m%s\033[0m\n' "$*"; }
green() { printf '\033[32m%s\033[0m\n' "$*"; }
red()   { printf '\033[31m%s\033[0m\n' "$*"; }
dim()   { printf '\033[2m%s\033[0m\n' "$*"; }

bold "🐺 Wolfpack installer"
echo

# 1. Check prerequisites
bold "▸ Checking prerequisites..."

if ! command -v node >/dev/null 2>&1; then
  red "✗ Node.js not found"
  dim "  Install from https://nodejs.org or via nvm"
  exit 1
fi
NODE_VERSION=$(node --version)
green "✓ Node.js $NODE_VERSION"

NODE_MAJOR=$(echo "$NODE_VERSION" | sed 's/v//' | cut -d. -f1)
NODE_MINOR=$(echo "$NODE_VERSION" | sed 's/v//' | cut -d. -f2)
if [[ "$NODE_MAJOR" -lt 22 || ( "$NODE_MAJOR" -eq 22 && "$NODE_MINOR" -lt 18 ) ]]; then
  red "✗ Node.js 22.18+ required (found $NODE_VERSION)"
  dim "  With nvm:  nvm install 22 && nvm alias default 22"
  exit 1
fi
if ! command -v corepack >/dev/null 2>&1; then
  red "✗ corepack not found (it ships with Node 22; reinstall Node or run: npm install -g corepack)"
  exit 1
fi
if ! corepack enable; then
  red "✗ corepack enable failed"
  dim "  try: sudo corepack enable, or npm i -g pnpm"
  exit 1
fi
if ! command -v pnpm >/dev/null 2>&1; then
  red "✗ pnpm not available through corepack"
  exit 1
fi
green "✓ pnpm $(pnpm --version)"

echo

# 2. Install dependencies
bold "▸ Installing dependencies..."
pnpm install --frozen-lockfile
green "✓ Dependencies installed"
echo

# 3. Build all packages
bold "▸ Building packages..."
pnpm build
green "✓ Build complete"
echo

# 4. Link CLI globally
bold "▸ Linking wolfpack CLI..."
# pnpm needs a global bin directory that is on PATH. Ask pnpm where it is instead of guessing.
if [[ -z "${PNPM_HOME:-}" ]]; then
  dim "  PNPM_HOME is not set; running pnpm setup..."
  if ! SETUP_OUT=$(pnpm setup 2>&1); then
    red "✗ pnpm setup failed:"
    echo "$SETUP_OUT"
    exit 1
  fi
  PNPM_HOME=$(printf '%s\n' "$SETUP_OUT" | sed -n 's/^export PNPM_HOME="\(.*\)"$/\1/p' | head -1)
  if [[ -z "$PNPM_HOME" ]]; then
    PNPM_HOME=$(pnpm bin --global 2>/dev/null || true)
  fi
  [[ -n "$PNPM_HOME" ]] && export PNPM_HOME
fi
if [[ -n "${PNPM_HOME:-}" ]]; then
  case ":$PATH:" in
    *":$PNPM_HOME:"*) ;;
    *) export PATH="$PNPM_HOME:$PATH" ;;
  esac
fi
cd packages/cli
if ! pnpm link --global; then
  red "✗ pnpm link --global failed"
  dim "  Run: pnpm setup   then open a new terminal and run ./install.sh again"
  exit 1
fi
cd "$SCRIPT_DIR"
green "✓ wolfpack command installed"
echo

# 6. Scaffold ~/.wolfpack (shared secrets live here, outside the repo)
bold "▸ Scaffolding ~/.wolfpack..."
mkdir -p "$HOME/.wolfpack/keys"
if [[ ! -f "$HOME/.wolfpack/.env" ]]; then
  cat > "$HOME/.wolfpack/.env" <<'EOF'
# Shared wolfpack secrets (sourced for every wolf). Not in the repo.
# Required: provider key for the memory system + wolves.
ANTHROPIC_API_KEY=
EOF
  chmod 600 "$HOME/.wolfpack/.env"
  green "✓ Created ~/.wolfpack/.env (add your ANTHROPIC_API_KEY)"
else
  green "✓ ~/.wolfpack/.env already present"
fi
echo

# 8. Verify
if command -v wolfpack >/dev/null 2>&1; then
  WOLFPACK_PATH=$(which wolfpack)
  green "✓ wolfpack available at: $WOLFPACK_PATH"
else
  red "⚠ wolfpack is installed but not on PATH in this shell: open a new terminal"
  PNPM_BIN=$(pnpm bin --global 2>/dev/null || echo "$HOME/.local/share/pnpm")
  dim "  If it is still missing there, add this to your shell config:"
  dim "    export PATH=\"$PNPM_BIN:\$PATH\""
fi
echo

bold "✨ Local control plane ready!"
echo
if ! grep -q '^ANTHROPIC_API_KEY=.\+' "$HOME/.wolfpack/.env" 2>/dev/null; then
  red "⚠ Set your key before creating wolves:"
  dim "    edit ~/.wolfpack/.env  →  ANTHROPIC_API_KEY=sk-ant-..."
  echo
fi
bold "next: wolfpack doctor, then wolfpack up"
dim "  quickstart: docs/quickstart.md"
