#!/usr/bin/env bash

set -euo pipefail

cd "$(dirname "$0")"
INSTALL_DIR=$(pwd)
TARGET_ROOT="/usr/local/bbb-ai-participant"
TARGET_DIR="$TARGET_ROOT/bbb-transcript-agent"
WHISPER_TARGET_DIR="$TARGET_DIR/whisper"
WHISPER_VENV_DIR="$WHISPER_TARGET_DIR/.venv"
NPM_HOME_DIR="$TARGET_ROOT/.npm-home"
NPM_CACHE_DIR="$TARGET_ROOT/.npm-cache"
SHARED_SECRET_FILE="$TARGET_ROOT/.shared-secret"

RESET_INSTALL=false

for arg in "$@"
do
  case "$arg" in
    --reset)
      RESET_INSTALL=true
      ;;
    *)
      echo "Unknown argument: $arg"
      echo "Usage: ./deploy.sh [--reset]"
      exit 1
      ;;
  esac
done

if [ "$RESET_INSTALL" = true ] ; then
  echo "Performing a full reset..."
  sudo rm -rf node_modules
fi

if [ ! -d ./node_modules ] || [ -z "$(ls -A ./node_modules 2>/dev/null)" ] ; then
  npm install --no-progress
fi

npm run build

sudo mkdir -p "$TARGET_DIR"
sudo mkdir -p "$NPM_HOME_DIR"
sudo mkdir -p "$NPM_CACHE_DIR"
sudo chown -R bigbluebutton:bigbluebutton "$TARGET_ROOT"

sudo rm -rf "$TARGET_DIR"/*
sudo mkdir -p "$WHISPER_TARGET_DIR"
sudo cp -rf dist "$TARGET_DIR"/
sudo cp -f whisper_server.py "$WHISPER_TARGET_DIR"/
sudo cp -f requirements-whisper.txt "$WHISPER_TARGET_DIR"/
sudo cp -f whisper_start.sh "$WHISPER_TARGET_DIR"/
sudo chmod +x "$WHISPER_TARGET_DIR/whisper_start.sh"
sudo cp -f package.json "$TARGET_DIR"/
if [ -f package-lock.json ] ; then
  sudo cp -f package-lock.json "$TARGET_DIR"/
fi

# Create runtime environment once if missing.
if [ ! -f /etc/default/bbb-transcript-agent ] ; then
  echo "Creating /etc/default/bbb-transcript-agent from .env.example"
  # Holds secrets: readable by root and the service group only
  sudo install -m 640 -o root -g bigbluebutton .env.example /etc/default/bbb-transcript-agent
fi

# Tighten an existing file too (older installs created it world-readable)
if [ -f /etc/default/bbb-transcript-agent ] ; then
  sudo chown root:bigbluebutton /etc/default/bbb-transcript-agent
  sudo chmod 640 /etc/default/bbb-transcript-agent
fi

SHARED_SECRET=''
if [ -f "$SHARED_SECRET_FILE" ] ; then
  SHARED_SECRET=$(sudo cat "$SHARED_SECRET_FILE" | tr -d '[:space:]')
fi

if [ -z "$SHARED_SECRET" ] ; then
  SHARED_SECRET=$(openssl rand -hex 32)
  printf '%s\n' "$SHARED_SECRET" | sudo tee "$SHARED_SECRET_FILE" >/dev/null
  sudo chown bigbluebutton:bigbluebutton "$SHARED_SECRET_FILE"
  sudo chmod 600 "$SHARED_SECRET_FILE"
fi

if grep -q '^BBBTRANSCRIPT_WEBHOOK_SECRET=change-me$' /etc/default/bbb-transcript-agent ; then
  sudo sed -i "s|^BBBTRANSCRIPT_WEBHOOK_SECRET=.*|BBBTRANSCRIPT_WEBHOOK_SECRET=$SHARED_SECRET|" /etc/default/bbb-transcript-agent
fi

if grep -q '^BBBTRANSCRIPT_SINK_SECRET=change-me$' /etc/default/bbb-transcript-agent ; then
  sudo sed -i "s|^BBBTRANSCRIPT_SINK_SECRET=.*|BBBTRANSCRIPT_SINK_SECRET=$SHARED_SECRET|" /etc/default/bbb-transcript-agent
fi

if grep -q '^BBBTRANSCRIPT_AIBOT_SECRET=change-me$' /etc/default/bbb-transcript-agent ; then
  sudo sed -i "s|^BBBTRANSCRIPT_AIBOT_SECRET=.*|BBBTRANSCRIPT_AIBOT_SECRET=$SHARED_SECRET|" /etc/default/bbb-transcript-agent
fi

if grep -q '^BBBTRANSCRIPT_WHISPER_PROVIDER=openai$' /etc/default/bbb-transcript-agent ; then
  sudo sed -i 's|^BBBTRANSCRIPT_WHISPER_PROVIDER=.*|BBBTRANSCRIPT_WHISPER_PROVIDER=local|' /etc/default/bbb-transcript-agent
fi

if grep -q '^BBBTRANSCRIPT_WHISPER_MODEL=whisper-1$' /etc/default/bbb-transcript-agent ; then
  sudo sed -i 's|^BBBTRANSCRIPT_WHISPER_MODEL=.*|BBBTRANSCRIPT_WHISPER_MODEL=base|' /etc/default/bbb-transcript-agent
fi

if grep -q '^BBBTRANSCRIPT_FREESWITCH_ESL_PASSWORD=$' /etc/default/bbb-transcript-agent ; then
  ESL_PASSWORD=''
  for esl_file in \
    /opt/freeswitch/etc/freeswitch/autoload_configs/event_socket.conf.xml \
    /etc/freeswitch/autoload_configs/event_socket.conf.xml \
    /etc/bigbluebutton/freeswitch/conf/autoload_configs/event_socket.conf.xml
  do
    if [ -f "$esl_file" ] ; then
      ESL_PASSWORD=$(sed -n 's/.*<param[[:space:]]\+name="password"[[:space:]]\+value="\([^"]*\)".*/\1/p' "$esl_file" | head -n 1)
      if [ -n "$ESL_PASSWORD" ] ; then
        break
      fi
    fi
  done

  if [ -n "$ESL_PASSWORD" ] ; then
    sudo sed -i "s|^BBBTRANSCRIPT_FREESWITCH_ESL_PASSWORD=.*|BBBTRANSCRIPT_FREESWITCH_ESL_PASSWORD=$ESL_PASSWORD|" /etc/default/bbb-transcript-agent
  fi
fi

if ! command -v yt-dlp >/dev/null 2>&1 ; then
  echo 'yt-dlp not found; installing /usr/local/bin/yt-dlp...'
  sudo curl -fsSL https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp
  sudo chmod +x /usr/local/bin/yt-dlp
fi

cd "$TARGET_DIR"
sudo env \
  HOME="$NPM_HOME_DIR" \
  npm_config_cache="$NPM_CACHE_DIR" \
  npm_config_update_notifier=false \
  npm install --no-progress --omit=dev

# Ensure venv support exists (common missing package on fresh Debian/Ubuntu hosts).
if ! python3 -m ensurepip --version >/dev/null 2>&1 ; then
  if command -v apt-get >/dev/null 2>&1 ; then
    echo "python3 ensurepip is unavailable; installing python3-venv..."
    sudo apt-get update -y
    sudo apt-get install -y python3-venv
  else
    echo "python3-venv is required to create $WHISPER_VENV_DIR" >&2
    echo "Install it manually and rerun deploy." >&2
    exit 1
  fi
fi

sudo python3 -m venv "$WHISPER_VENV_DIR"
sudo "$WHISPER_VENV_DIR/bin/pip" install --upgrade pip
sudo "$WHISPER_VENV_DIR/bin/pip" install -r "$WHISPER_TARGET_DIR/requirements-whisper.txt"

sudo chown -R bigbluebutton:bigbluebutton "$TARGET_ROOT"

cd "$INSTALL_DIR"

# Service
sudo cp bbb-transcript-agent.service /lib/systemd/system/bbb-transcript-agent.service
sudo cp bbb-transcript-agent-whisper.service /lib/systemd/system/bbb-transcript-agent-whisper.service
sudo systemctl daemon-reload
sudo systemctl enable bbb-transcript-agent
sudo systemctl enable bbb-transcript-agent-whisper
sudo systemctl restart bbb-transcript-agent
sudo systemctl restart bbb-transcript-agent-whisper

echo ''
echo ''
echo '----------------'
echo 'bbb-transcript-agent updated'
echo ''
echo '   Review /etc/default/bbb-transcript-agent before first production run.'
echo '   Minimal manual settings to change:'
echo '     - BBBTRANSCRIPT_SINK_URL (where chunks go, e.g. http://127.0.0.1:3200/transcript/chunk; or the deprecated BBBTRANSCRIPT_AIBOT_URL)'
echo '     - BBBTRANSCRIPT_WHISPER_LOCAL_URL (or BBBTRANSCRIPT_WHISPER_API_KEY for non-local setups)'
echo ''
echo '   This script auto-populates when placeholders are unchanged:'
echo '     - BBBTRANSCRIPT_WEBHOOK_SECRET (from /usr/local/bbb-ai-participant/.shared-secret)'
echo '     - BBBTRANSCRIPT_SINK_SECRET / BBBTRANSCRIPT_AIBOT_SECRET (from /usr/local/bbb-ai-participant/.shared-secret)'
echo '     - BBBTRANSCRIPT_WHISPER_PROVIDER=local (if placeholder openai)'
echo '     - BBBTRANSCRIPT_WHISPER_MODEL=base (if placeholder whisper-1)'
echo '     - BBBTRANSCRIPT_FREESWITCH_ESL_PASSWORD (auto-detected when blank)'
echo '     - yt-dlp in /usr/local/bin/yt-dlp (if missing)'
echo '   The Whisper backend is also installed as a service:'
echo '     - bbb-transcript-agent-whisper'
echo ''
echo '   Restart after editing if needed:'
echo '   sudo systemctl restart bbb-transcript-agent'
echo '   sudo systemctl restart bbb-transcript-agent-whisper'