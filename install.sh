#!/bin/bash
# Builds the Mac Brightness Stream Deck plugin from this folder and installs it for your user. Nothing goes outside your
# home folder. Needs: macOS 14 or later, Apple's Command Line Tools (xcode-select --install), Stream Deck 6.6 or later.
# Run it again after an update: it rebuilds and keeps your settings.
set -euo pipefail
cd "$(dirname "$0")"
DATA="$HOME/Library/Application Support/MacBrightness"
PLUGINS="$HOME/Library/Application Support/com.elgato.StreamDeck/Plugins"
ID=com.gauraangmalik.brightness
BUILD=$(mktemp -d); trap 'rm -rf "$BUILD"' EXIT
say() { printf '\n\033[1m%s\033[0m\n' "$*"; }

[ "$(uname)" = Darwin ] || { echo "This is for macOS."; exit 1; }
[ "$(sw_vers -productVersion | cut -d. -f1)" -ge 14 ] || { echo "Needs macOS 14 or later."; exit 1; }
xcrun --find swiftc >/dev/null 2>&1 || { echo "Needs Apple's Command Line Tools. Run: xcode-select --install   then run this again."; exit 1; }
[ -d "$PLUGINS" ] || { echo "Stream Deck isn't installed (no $PLUGINS)."; exit 1; }

mkdir -p "$DATA"
if [ ! -f "$DATA/config.json" ]; then cp config.example.json "$DATA/config.json"; echo "Settings: $DATA/config.json"; else echo "Keeping your settings: $DATA/config.json"; fi
[ -x /Applications/BetterDisplay.app/Contents/MacOS/BetterDisplay ] || echo "Note: the Monitor knob needs BetterDisplay (free): https://github.com/waydabber/BetterDisplay. The Laptop knob works without it."

say "Building"
P="$BUILD/$ID.sdPlugin"
cp -R "plugin/$ID.sdPlugin" "$P"
xcrun swiftc -O helpers/Backlight.swift -o "$P/bin/backlight"
codesign -s - -f "$P/bin/backlight" >/dev/null 2>&1

say "Installing"
running=false; pgrep -xq "Stream Deck" && running=true
if $running; then osascript -e 'quit app "Elgato Stream Deck"' >/dev/null 2>&1 || true; sleep 2; fi
rm -rf "${PLUGINS:?}/$ID.sdPlugin"; cp -R "$P" "$PLUGINS/"
if $running; then open -g -a "Elgato Stream Deck"; fi
echo "Installed. In Stream Deck, find \"Mac Brightness\" in the actions list and drag the knobs onto your Stream Deck+."
echo "Settings: $DATA/config.json     Log: ~/Library/Logs/MacBrightness/plugin.log     Remove: ./uninstall.sh"
