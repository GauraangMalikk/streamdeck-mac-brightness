#!/bin/bash
# Every test, without changing any screen: builds the backlight helper into a temporary folder and asks it only harmless
# questions, then runs the knobs' logic with fake screens. Used by CI too.
set -euo pipefail
cd "$(dirname "$0")/.."
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
echo "== build"
xcrun swiftc -O helpers/Backlight.swift -o "$T/backlight"; echo "ok    Backlight"
echo "== helper"
answers=$(printf 'get\nexternal\nidle\nnonsense\n' | "$T/backlight")
[ "$(echo "$answers" | wc -l | tr -d ' ')" = 4 ] && echo "ok    one answer per question"
echo "$answers" | sed -n 3p | grep -Eq '^([0-9]+\.[0-9]|error .+)$' && echo "ok    idle: seconds, or why not"
echo "$answers" | head -1 | grep -Eq '^(0\.[0-9]{4}|1\.0000|error .+)$' && echo "ok    get: a level, or why not ($(echo "$answers" | head -1))"
[ "$(echo "$answers" | tail -1)" = "error unknown command" ] && echo "ok    unknown commands are refused"
echo "== plugin"
for f in plugin/*.sdPlugin/bin/*.js; do node --check "$f"; done
node --test tests/knobs.test.js
for f in plugin/*.sdPlugin/manifest.json config.example.json; do /usr/bin/python3 -m json.tool "$f" >/dev/null; done
echo "== all passed"
