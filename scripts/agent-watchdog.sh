#!/usr/bin/env bash
# Keeps the headless mainnet agent alive: restarts agent/run.ts if it exits.
# Usage: nohup scripts/agent-watchdog.sh [envfile] [logfile] >/dev/null 2>&1 &
# The env file (gitignored) holds NETWORK, VAULT, AGENT_PK. Never commit it.
set -u
cd "$(dirname "$0")/.."
ENV_FILE="${1:-.secrets/mainnet-agent.env}"
LOG="${2:-agent-mainnet.log}"
while true; do
  echo "[watchdog] $(date '+%F %T %Z') starting agent/run.ts" >> "$LOG"
  ( set -a; . "$ENV_FILE"; set +a; NODE_OPTIONS="--max-old-space-size=192" exec npx --no-install tsx agent/run.ts ) >> "$LOG" 2>&1
  echo "[watchdog] $(date '+%F %T %Z') agent exited with $?; restarting in 15s" >> "$LOG"
  sleep 15
done
