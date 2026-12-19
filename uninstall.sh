#!/bin/bash
# Removes the Mac Brightness plugin. Your settings stay unless you add --all.
set -euo pipefail
ID=com.gauraangmalik.brightness
PLUGIN="$HOME/Library/Application Support/com.elgato.StreamDeck/Plugins/$ID.sdPlugin"
if [ -d "$PLUGIN" ]; then
  running=false; pgrep -xq "Stream Deck" && running=true
  if $running; then osascript -e 'quit app "Elgato Stream Deck"' >/dev/null 2>&1 || true; sleep 2; fi
  rm -rf "$PLUGIN"
  if $running; then open -g -a "Elgato Stream Deck"; fi
fi
rm -rf "$HOME/Library/Logs/MacBrightness"
if [ "${1:-}" = --all ]; then rm -rf "$HOME/Library/Application Support/MacBrightness"; echo "Removed, settings included."
else echo "Removed. Your settings are still in ~/Library/Application Support/MacBrightness (./uninstall.sh --all removes them too)."; fi
