<p align="center"><img src="docs/cover.png" alt="Brightness Knobs: your MacBook's real backlight on a knob, all the way down to off" width="100%"></p>

<p align="center">
  <a href="https://github.com/GauraangMalikk/streamdeck-mac-brightness/actions/workflows/test.yml"><img src="https://github.com/GauraangMalikk/streamdeck-mac-brightness/actions/workflows/test.yml/badge.svg" alt="Tests"></a>
  <img src="https://img.shields.io/badge/macOS-14%2B-black" alt="macOS 14 or later">
  <img src="https://img.shields.io/badge/Stream%20Deck%2B-knobs-black" alt="Stream Deck+ knobs">
  <img src="https://img.shields.io/badge/license-MIT-black" alt="MIT license">
</p>

**Control your MacBook's brightness with a Stream Deck+ knob: the real backlight, all the way down to off.** A second knob does the same for your external monitor. The knob's screen shows the level as you turn.

| | Laptop knob | Monitor knob |
|---|---|---|
| **Turn** | The MacBook's own backlight, 2 % a click, from 0 % (backlight off) to 100 % | The monitor's own brightness (DDC), then dimming below its lowest setting |
| **Push** | Off, or back to where it was | Off, or back to where it was |
| **Tap the screen** | Reads the level again | Reads the level again |
| **Screen is off?** | Turn up and it's back on | Turn up and it's back on (with Wake-on-LAN, even when it's fully off) |

There are also four keys, Laptop / Monitor Brighter / Dimmer, 10 % a press. They work on any Stream Deck.

## What it costs your Mac

Measured on a MacBook Pro (Apple silicon) running macOS 27. Memory is the number Activity Monitor shows, read with `footprint`.

| Part | On disk | Memory | CPU |
|---|---|---|---|
| The plugin (Stream Deck runs it with its own Node.js) | 228 KB | 12 to 13 MB | about 0 % (0.015 s of CPU a minute) |
| Backlight helper (kept running while the plugin runs) | 84 KB | 6 MB | about 0 % (0.005 s a minute) |

- **Network:** none, unless you set `wakeOnLan`. Then turning the monitor's knob up sends a small "switch on" packet to your own network. It can only ever switch something on.
- **Building:** the installer builds the helper on your Mac, so you need Apple's Command Line Tools. They take about 2 GB, and you may already have them. To install them: `xcode-select --install`.
- **The monitor knob needs [BetterDisplay](https://github.com/waydabber/BetterDisplay).** The free version is enough, since brightness isn't a Pro feature. It isn't counted above. The laptop knob doesn't need it.

## Install

```bash
git clone https://github.com/GauraangMalikk/streamdeck-mac-brightness.git
cd streamdeck-mac-brightness
./install.sh
```

In Stream Deck, find **Mac Brightness** in the actions list and drag **Laptop Brightness** and **Monitor Brightness** onto your knobs. To update, run `git pull`, then `./install.sh` again. Your settings are kept.

macOS asks for nothing, unless you set `wakeOnLan`: then it may ask once to let Stream Deck find devices on your **Local Network**.

## Why the laptop knob doesn't use BetterDisplay

Most brightness tools dim the laptop by laying a dark filter over the picture (software dimming). That fights with auto-brightness. Every time macOS moves the backlight, the tool's dimming is reset, and the screen pops back up, then down again. It flickers.

The laptop knob moves the real backlight instead, through DisplayServices, the same part of macOS its own brightness slider and keys use. At 0 % the backlight is off and stays off, with auto-brightness left on. If you also use BetterDisplay, its own dimming is set back to 100 % when you turn up from 0, so the picture never stays black.

## When a screen is off

- **Laptop screen off:** some remote-desktop apps disconnect the screens during a session and reconnect them only as a pair, so with the monitor off the laptop screen stays off too. Turning the Laptop knob up switches it back on. The knob shows **Off**, then **Wait…**, then the level. It never does this with the lid closed or while a remote session is using the screens.
- **Monitor off:** turning its knob up wakes sleeping screens. With `wakeOnLan` set, it also switches on a monitor that is fully off (many smart monitors and TVs support this; turn on the monitor's own "turn on via network" setting), and waits up to 30 seconds for it.
- **Turning down never switches anything on.** Turning both knobs down to 0 is a good way to end the day.
- **Back at the desk:** with both screens at 0 %, after 3 minutes away, your first key press or mouse move brings them back to `backLevel`, so you're never typing a password into a black screen. One screen at 0 % while the other is on is a choice, and stays as it is. While a screen is at 0 %, the helper checks the idle time every 5 seconds (about 10 microseconds each).

## Settings

Edit `~/Library/Application Support/MacBrightness/config.json`. Changes apply on their own, with no restart.

```json
{
  "step": 2,
  "keyStep": 10,
  "monitor": "",
  "betterDisplay": { "port": null, "token": "" },
  "wakeOnLan": "",
  "push": { "laptop": "toggle", "monitor": "toggle" },
  "backOn": true,
  "backLevel": 30
}
```

| Setting | What it does |
|---|---|
| `step` | Percent per knob click. |
| `keyStep` | Percent per key press. |
| `monitor` | Part of the monitor's name, as BetterDisplay shows it. Empty: the first screen that isn't the laptop's. |
| `betterDisplay` | Optional and faster. BetterDisplay's command-line tool takes about 0.1 s a call. Its local server answers in about 1 ms, which keeps a fast spin smooth. Turn it on in BetterDisplay's **Settings → Integration**, then put its port here (55777 unless you changed it), and its token if you set one. |
| `wakeOnLan` | Your monitor's network (MAC) address, written like `"xx:xx:xx:xx:xx:xx"` (the monitor's network settings show it), to switch it on when it's fully off. |
| `push` | What pushing each knob does: `"toggle"` (off, or back to where it was), or a URL or app link to open, like `"raycast://…"` or `"hammerspoon://…"`. |
| `backOn` | `false` turns off "back at the desk". |
| `backLevel` | The level, in percent, that screens come back to. |

## How it works

```mermaid
flowchart LR
  SD[Stream Deck+] <-->|WebSocket| P[plugin.js]
  P --> K[knobs.js<br/>adds up clicks, sets exact levels]
  K -->|laptop| B[Backlight helper] --> DS[DisplayServices<br/>the real backlight]
  K -->|monitor| BD[BetterDisplay] --> DDC[the monitor, over DDC]
  P -.->|with wakeOnLan| W[Wake-on-LAN packet]
```

- **A fast spin stays smooth.** Clicks that arrive while a change is on its way are added up and sent as one, and the knob's screen moves at once. Only exact levels are ever set, never steps, so spinning past 0 % can't bounce back up.
- **Up from 0 goes straight to 10 %,** a level you can see, then on in small steps.
- **The knob's screen follows changes made elsewhere,** such as your keyboard's brightness keys or auto-brightness, once a minute.
- `plugin/…/bin/knobs.js` has no Stream Deck or Mac code, so the tests run it with fake screens.

## Limits

- DisplayServices is a private part of macOS. A macOS update could change it; the knob would then show **Off**, and the log says why.
- Tested on a MacBook Pro with Apple silicon and one external monitor. It uses the first external screen unless you name one in `monitor`.
- Some docks and adapters don't pass DDC through. BetterDisplay then dims the picture in software instead.
- The knobs need a Stream Deck+. The keys work on any Stream Deck.

## Remove

```bash
./uninstall.sh
```

This keeps your settings. `./uninstall.sh --all` removes them too.

## Develop

```bash
./tests/run.sh
```

This builds the helper into a temporary folder and asks it only harmless questions (the level, the external screen's name, the idle time). It then runs the knobs' logic with fake screens: a fast spin, 0 %, switching on, push, and back at the desk (11 tests). It never changes a screen. GitHub Actions runs it on every push.

## More from my desk

- [mac-music-and-sound](https://github.com/GauraangMalikk/mac-music-and-sound): your AirPlay speaker and your Mac, playing as one
- [streamdeck-nudges](https://github.com/GauraangMalikk/streamdeck-nudges): your Next Track key shows the song, until it’s time for water
- [streamdeck-window-dials](https://github.com/GauraangMalikk/streamdeck-window-dials): Stream Deck+ knobs for windows, tabs and apps
- [thrustmaster-app-shifter](https://github.com/GauraangMalikk/thrustmaster-app-shifter): each gear of a Thrustmaster shifter opens an app
- [Capture120](https://github.com/GauraangMalikk/Capture120): play your console on your Mac: sharper, smoother, low lag

## License

MIT.
