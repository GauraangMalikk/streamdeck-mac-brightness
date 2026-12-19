'use strict';
/**
 * Mac Brightness: a Stream Deck plugin (SDK 2, the Node 20 that comes with Stream Deck, no dependencies).
 * Part of streamdeck-mac-brightness (MIT license).
 *
 * Laptop knob: the MacBook's real backlight, 0-100 % like the macOS slider, through bin/backlight.
 * Monitor knob: an external monitor's brightness through BetterDisplay (DDC hardware first, then dimming below it).
 * Turn: 2 % a click. Push: off, or back to where it was. Tap the strip: read the level again.
 * Keys: Laptop / Monitor Up / Down, 10 % a press. The logic is in knobs.js.
 * Settings: ~/Library/Application Support/MacBrightness/config.json. Log: ~/Library/Logs/MacBrightness/plugin.log.
 */

const net = require('node:net');
const crypto = require('node:crypto');
const dgram = require('node:dgram');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const knobsLib = require('./knobs.js');

const PREFIX = 'com.gauraangmalik.brightness.';
const DIR = process.env.BRIGHTNESS_DIR || path.join(os.homedir(), 'Library', 'Application Support', 'MacBrightness');
const LOG = process.env.BRIGHTNESS_LOG || path.join(os.homedir(), 'Library', 'Logs', 'MacBrightness', 'plugin.log');
const BETTERDISPLAY = process.env.BRIGHTNESS_BD || '/Applications/BetterDisplay.app/Contents/MacOS/BetterDisplay';
const KNOBS = { laptop: 'laptop', monitor: 'monitor' };
const KEYS = { 'laptop-up': ['laptop', 1], 'laptop-down': ['laptop', -1], 'monitor-up': ['monitor', 1], 'monitor-down': ['monitor', -1] };
const TITLES = { laptop: 'Laptop', monitor: 'Monitor' };

// ---------------------------------------------------------------- logging --

function log(...parts) {
  const line = `${new Date().toISOString()} ${parts.map((p) => (typeof p === 'string' ? p : JSON.stringify(p))).join(' ')}\n`;
  try {
    fs.mkdirSync(path.dirname(LOG), { recursive: true });
    try { if (fs.statSync(LOG).size > 512 * 1024) fs.truncateSync(LOG, 0); } catch { /* no log yet */ }
    fs.appendFileSync(LOG, line);
  } catch { /* logging must never break the plugin */ }
}

// --------------------------------------------------------------- settings --

let config = {}, configSeen = '';
function settings() {
  try {
    const t = fs.readFileSync(path.join(DIR, 'config.json'), 'utf8');
    if (t !== configSeen) { config = JSON.parse(t) || {}; configSeen = t; }
  } catch (e) { if (e.code !== 'ENOENT' && configSeen !== 'bad') { log('config.json not read:', e.message); configSeen = 'bad'; } }
  return config;
}
const step = (name, fallback) => { const v = Number(settings()[name]); return Number.isFinite(v) && v > 0 && v <= 50 ? v : fallback; };

// --------------------------------------------------------------- commands --

function run(cmd, args = [], { input = '', timeoutMs = 20000, binary = false } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try { child = spawn(cmd, args, { env: { ...process.env, PATH: `${process.env.PATH || ''}:/usr/bin:/bin:/usr/sbin:/sbin` } }); } catch (e) { reject(e); return; }
    let out = '', err = '';
    const chunks = [];
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', (d) => { if (binary) chunks.push(d); else out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (code === 0) resolve(binary ? Buffer.concat(chunks) : out.trim());
      else reject(new Error(`${path.basename(cmd)} failed (${signal || code}): ${(err || out).trim()}`));
    });
    child.stdin.on('error', () => { /* it may exit before reading */ });
    child.stdin.end(input);
  });
}

// ------------------------------------------------- minimal WebSocket client --
// Stream Deck talks to plugins over a local WebSocket. Node 20 has no built-in client, so this implements the small part
// of RFC 6455 needed here: handshake, masked client frames, text, fragments, ping/pong, close.

class WSClient {
  constructor(port, { onOpen, onMessage, onClose }) {
    Object.assign(this, { port, onOpen, onMessage, onClose, buf: Buffer.alloc(0), isOpen: false, fragments: null });
  }
  connect() {
    this.key = crypto.randomBytes(16).toString('base64');
    this.sock = net.connect({ host: '127.0.0.1', port: this.port });
    this.sock.setNoDelay(true);
    this.sock.on('connect', () => this.sock.write(['GET / HTTP/1.1', `Host: 127.0.0.1:${this.port}`, 'Upgrade: websocket', 'Connection: Upgrade',
      `Sec-WebSocket-Key: ${this.key}`, 'Sec-WebSocket-Version: 13', '', ''].join('\r\n')));
    this.sock.on('data', (chunk) => this._onData(chunk));
    this.sock.on('error', (e) => log('socket error:', e.message));
    this.sock.on('close', () => this.onClose());
  }
  sendJSON(obj) { if (this.isOpen) this._send(0x1, Buffer.from(JSON.stringify(obj), 'utf8')); }
  _onData(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    if (!this.isOpen) {
      const end = this.buf.indexOf('\r\n\r\n');
      if (end < 0) return;
      const head = this.buf.subarray(0, end).toString('latin1');
      const expected = crypto.createHash('sha1').update(`${this.key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
      if (!/^HTTP\/1\.1 101/.test(head) || (head.match(/^sec-websocket-accept:\s*(\S+)/im) || [])[1] !== expected) {
        log('handshake failed:', head.split('\r\n')[0]);
        this.sock.destroy();
        return;
      }
      this.buf = this.buf.subarray(end + 4);
      this.isOpen = true;
      this.onOpen();
    }
    for (;;) {
      if (this.buf.length < 2) return;
      const b0 = this.buf[0], b1 = this.buf[1];
      let len = b1 & 0x7f, off = 2;
      if (len === 126) { if (this.buf.length < 4) return; len = this.buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (this.buf.length < 10) return; len = Number(this.buf.readBigUInt64BE(2)); off = 10; }
      const masked = (b1 & 0x80) !== 0, maskOff = off;
      if (masked) off += 4;
      if (this.buf.length < off + len) return;
      const payload = Buffer.from(this.buf.subarray(off, off + len));
      if (masked) for (let i = 0; i < len; i++) payload[i] ^= this.buf[maskOff + (i & 3)];
      this.buf = this.buf.subarray(off + len);
      this._onFrame((b0 & 0x80) !== 0, b0 & 0x0f, payload);
    }
  }
  _onFrame(fin, op, payload) {
    if (op === 0x8) { this._send(0x8, payload.subarray(0, 2)); this.sock.end(); return; }
    if (op === 0x9) { this._send(0xa, payload); return; }
    if (op === 0x1 || op === 0x2) { if (fin) this.onMessage(payload.toString('utf8')); else this.fragments = [payload]; return; }
    if (op === 0x0 && this.fragments) {
      this.fragments.push(payload);
      if (fin) { const whole = Buffer.concat(this.fragments); this.fragments = null; this.onMessage(whole.toString('utf8')); }
    }
  }
  _send(op, payload) {
    const len = payload.length;
    let header;
    if (len < 126) { header = Buffer.alloc(2); header[1] = 0x80 | len; }
    else if (len < 65536) { header = Buffer.alloc(4); header[1] = 0x80 | 126; header.writeUInt16BE(len, 2); }
    else { header = Buffer.alloc(10); header[1] = 0x80 | 127; header.writeBigUInt64BE(BigInt(len), 2); }
    header[0] = 0x80 | op;
    const mask = crypto.randomBytes(4), body = Buffer.alloc(len);
    for (let i = 0; i < len; i++) body[i] = payload[i] ^ mask[i & 3];
    this.sock.write(Buffer.concat([header, mask, body]));
  }
}



// ----------------------------------------------------------- the laptop --
// bin/backlight (helpers/Backlight.swift): one small process kept running, one line in, one line out, answered in order.
// Started when first needed and again if it ever stops. It ends by itself when this plugin does.
const BACKLIGHT = process.env.BRIGHTNESS_BACKLIGHT || path.join(__dirname, 'backlight');
const bl = { proc: null, waiting: [], text: '' };
function stopBacklight(reason) {
  const { proc, waiting } = bl;
  bl.proc = null; bl.waiting = []; bl.text = '';
  if (proc) proc.kill();
  for (const job of waiting) { clearTimeout(job.timer); job.reject(new Error(reason)); }
}
function startBacklight() {
  const proc = spawn(BACKLIGHT, [], { stdio: ['pipe', 'pipe', 'ignore'] });
  bl.proc = proc;
  const gone = (why) => { if (bl.proc === proc) stopBacklight(`backlight helper ${why}`); };
  proc.on('error', (e) => gone(`failed: ${e.message}`));
  proc.on('exit', (code) => gone(`stopped (${code})`));
  proc.stdin.on('error', (e) => gone(`failed: ${e.message}`));
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (chunk) => {
    if (bl.proc !== proc) return;
    bl.text += chunk;
    let end;
    while ((end = bl.text.indexOf('\n')) >= 0) {
      const line = bl.text.slice(0, end).trim();
      bl.text = bl.text.slice(end + 1);
      const job = bl.waiting.shift();
      if (!job) continue;
      clearTimeout(job.timer);
      if (line.startsWith('error')) job.reject(new Error(line.replace(/^error /, '') || 'empty answer'));
      else job.resolve(line);
    }
  });
}
function backlight(command, timeoutMs = 2000) { // 'get', 'set 0.42', 'on', 'wake' or 'external' -> its one-line answer
  return new Promise((resolve, reject) => {
    if (!bl.proc) startBacklight();
    const timer = setTimeout(() => stopBacklight('backlight helper did not answer'), timeoutMs);
    bl.waiting.push({ resolve, reject, timer });
    bl.proc.stdin.write(`${command}\n`);
  });
}
const level = async (command, timeoutMs) => {
  const v = Number(await backlight(command, timeoutMs));
  if (!Number.isFinite(v)) throw new Error('unexpected answer from the backlight helper');
  return v * 100;
};

// ---------------------------------------------------------- BetterDisplay --
// The command-line tool starts a copy of BetterDisplay for each call (about 0.1 s). Its local HTTP server answers in
// about 1 ms, which keeps a fast spin smooth: turn it on in BetterDisplay's Settings > Integration and put its port
// (and token, if you set one) in config.json. If the server can't be reached, the command-line tool is used.
const hasBetterDisplay = () => fs.existsSync(BETTERDISPLAY);
let httpDownLogged = false;
async function bdHttp(server, args) {
  const [cmd, ...rest] = args; // e.g. 'get', '-nameLike=Studio', '-brightness'
  const params = rest.map((a) => {
    const m = /^-([A-Za-z]+)(?:=(.*))?$/.exec(a);
    return m[2] === undefined ? m[1] : `${m[1]}=${encodeURIComponent(m[2])}`;
  });
  if (server.token) params.push(`token=${encodeURIComponent(server.token)}`);
  const res = await fetch(`http://127.0.0.1:${Number(server.port)}/${cmd}?${params.join('&')}`, { signal: AbortSignal.timeout(3000) });
  const text = (await res.text()).trim();
  if (!res.ok || /^failed\.?$/i.test(text)) { const e = new Error(`BetterDisplay: ${text || res.status}`); e.answered = true; throw e; }
  return text;
}
async function bd(...args) {
  const server = settings().betterDisplay || {};
  if (Number(server.port) > 0) {
    try { const out = await bdHttp(server, args); httpDownLogged = false; return out; } catch (e) {
      if (e.answered) throw e;
      if (!httpDownLogged) log("BetterDisplay's local server isn't answering, using its command-line tool:", e.cause ? e.cause.code || e.cause.message : e.message);
      httpDownLogged = true;
    }
  }
  if (!hasBetterDisplay()) throw new Error('BetterDisplay is not installed');
  const out = await run(BETTERDISPLAY, args, { timeoutMs: 5000 });
  if (/^failed\.?$/i.test(out)) throw new Error('BetterDisplay found no such screen');
  return out;
}

// Which monitor: "monitor" in config.json (part of its name), or else the first screen that isn't the laptop's.
let found = { name: '', at: 0 };
async function monitorName() {
  const set = String(settings().monitor || '').trim();
  if (set) return set;
  if (Date.now() - found.at > 60000) {
    const name = await backlight('external').catch(() => '');
    found = { name, at: Date.now() };
  }
  if (!found.name) throw new Error('no external screen');
  return found.name;
}

// The laptop: when the backlight reaches 0, BetterDisplay (if you use it) may set its own dimming to 0 as well, and the
// picture would stay black on the way back up. So that dimming is set back to 100 % when leaving 0, and once shortly
// after a turn. That only ever clears dimming, never adds it, so it can't flicker.
const dimming = { maybe: true, timer: null };
async function clearDimming() {
  if (!hasBetterDisplay() && !(Number((settings().betterDisplay || {}).port) > 0)) return;
  try { await bd('set', '-nameLike=Built-in', '-softwareBrightness=100%'); } catch { /* not running: then it isn't dimming either */ }
}

// ------------------------------------------------------------- the monitor --
// Switching a monitor on that is fully off: Wake-on-LAN, for monitors and TVs that can be switched on over the network
// ("wakeOnLan" in config.json: its network (MAC) address). It can only ever switch something on.
function wakeOnLan(mac) {
  const hex = String(mac).replace(/[^0-9a-f]/gi, '');
  if (hex.length !== 12) return Promise.resolve(0);
  const packet = Buffer.concat([Buffer.alloc(6, 0xff), ...Array(16).fill(Buffer.from(hex, 'hex'))]);
  const ip = (n) => [24, 16, 8, 0].map((s) => (n >>> s) & 255).join('.');
  const num = (s) => s.split('.').reduce((a, b) => ((a << 8) | Number(b)) >>> 0, 0);
  const to = new Set(['255.255.255.255']); // and the broadcast address of every network this Mac is on
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    if (!/^en\d/.test(name)) continue;
    for (const a of list) if (a.family === 'IPv4' && !a.internal) to.add(ip((num(a.address) | ~num(a.netmask)) >>> 0));
  }
  return new Promise((resolve) => {
    const sock = dgram.createSocket('udp4');
    const end = (n) => { try { sock.close(); } catch { /* closed */ } resolve(n); };
    sock.on('error', (e) => { log('Wake-on-LAN failed:', e.message); end(0); });
    sock.bind(0, () => {
      sock.setBroadcast(true);
      Promise.all([...to].map((addr) => new Promise((r) => sock.send(packet, 9, addr, (e) => r(e ? 0 : 1))))).then((r) => end(r.reduce((a, b) => a + b, 0)));
    });
  });
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const screens = {
  async read(d) {
    if (d === 'laptop') return level('get');
    return Number(await bd('get', `-nameLike=${await monitorName()}`, '-brightness')) * 100;
  },
  async set(d, v) {
    if (d === 'monitor') { await bd('set', `-nameLike=${await monitorName()}`, `-brightness=${v}%`); return; }
    if (v > 0 && dimming.maybe) { await clearDimming(); dimming.maybe = false; }
    await level(`set ${(v / 100).toFixed(4)}`);
    if (v <= knobsLib.DARK) dimming.maybe = true;
    clearTimeout(dimming.timer); dimming.timer = setTimeout(clearDimming, 1000);
  },
  async on(d) {
    if (d === 'laptop') return level('on', 8000);
    const mac = settings().wakeOnLan;
    if (!mac) { await backlight('wake').catch(() => {}); await wait(1500); return screens.read('monitor'); }
    for (let i = 0, t0 = Date.now(); Date.now() - t0 < 30000; i++) { // a monitor can take a while to come on
      if (i % 4 === 0) await wakeOnLan(mac);
      await wait(1000);
      found.at = 0;
      try { return await screens.read('monitor'); } catch { /* not yet */ }
    }
    throw new Error('did not come on within 30 s');
  },
  async wake(d) {
    if ((await backlight('wake').catch(() => '0')) === '1') log('screens were asleep - woken');
    if (d === 'monitor' && settings().wakeOnLan) wakeOnLan(settings().wakeOnLan);
  },
};

// ------------------------------------------------------------- the strip --

let sd = null;
const send = (msg) => sd && sd.sendJSON(msg);
const contexts = new Map(); // context -> { kind, display, down, turned }
const img = (name) => { try { return `data:image/png;base64,${fs.readFileSync(path.join(__dirname, '..', 'imgs', name)).toString('base64')}`; } catch { return null; } };
const SUN = img('sun@2x.png'), SUN_OFF = img('sun-off@2x.png');
function paint(d, view) {
  const on = view.level != null;
  const payload = on
    ? { title: TITLES[d], icon: SUN, value: `${Math.round(view.level)}%`, indicator: { value: Math.round(view.level), bar_fill_c: '#FFF' } }
    : { title: TITLES[d], icon: SUN_OFF, value: view.starting ? 'Wait…' : 'Off', indicator: { value: 0, bar_fill_c: '#454545' } };
  for (const [context, c] of contexts) if (c.kind === 'knob' && c.display === d) send({ event: 'setFeedback', context, payload });
}
const knobs = knobsLib.attach({ screens, paint, log, settings });
const alert = (context) => () => send({ event: 'showAlert', context });
const shown = (d) => [...contexts.values()].some((c) => c.display === d);

function push(context) {
  const c = contexts.get(context);
  const url = String((settings().push || {})[c.display] || 'toggle').trim();
  if (url === 'toggle') { knobs.toggle(c.display, alert(context)); return; }
  run('/usr/bin/open', ['-g', url]).then(() => send({ event: 'showOk', context }), (e) => { log('push failed:', e.message); send({ event: 'showAlert', context }); });
}

// ------------------------------------------------------ back at the desk --
// Both screens left at 0 % and you're back: they come up to "backLevel". Turning both down is how a day ends, but the
// Mac stays on, and a key press would reach a lock screen nobody can see. Only while a screen is dark, macOS's idle time
// is read every 5 seconds (by the backlight helper, so no program is started for it); after 3 minutes away, the first
// key press or mouse move counts as back.
let away = false;
const idleSeconds = async () => Number(await backlight('idle'));
async function watchBack() {
  const dark = ['laptop', 'monitor'].some((d) => knobs.q[d].level != null && knobs.q[d].level <= knobsLib.DARK);
  if (settings().backOn === false || !dark) { away = false; return; }
  const idle = await idleSeconds().catch(() => NaN);
  if (!Number.isFinite(idle)) return;
  if (idle >= 180) { away = true; return; }
  if (!away || idle > 5) return;
  away = false;
  const now = { laptop: await screens.read('laptop').catch(() => null), monitor: await screens.read('monitor').catch(() => null) };
  const back = Math.max(knobsLib.LOWEST_ON, Math.min(100, Number(settings().backLevel) || 30));
  for (const d of knobsLib.backAtDesk(now)) await knobs.raise(d, back).catch((e) => log(`back at the desk: ${d} failed: ${e.message}`));
  if (knobsLib.backAtDesk(now).length) log(`back at the desk: ${knobsLib.backAtDesk(now).join(' and ')} up to ${back}%`);
}

// ----------------------------------------------------------------- events --

function handle(msg) {
  const kind = typeof msg.action === 'string' && msg.action.startsWith(PREFIX) ? msg.action.slice(PREFIX.length) : null;
  const p = msg.payload || {};
  const c = contexts.get(msg.context);
  switch (msg.event) {
    case 'willAppear':
      if (!kind) return;
      contexts.set(msg.context, { kind: KNOBS[kind] ? 'knob' : 'key', display: KNOBS[kind] || (KEYS[kind] || [])[0] });
      if (KNOBS[kind]) { knobs.show(KNOBS[kind]); knobs.read(KNOBS[kind]); }
      return;
    case 'willDisappear': contexts.delete(msg.context); return;
    case 'dialRotate':
      if (!c || c.kind !== 'knob') return;
      if (p.pressed) c.turned = true;
      knobs.turn(c.display, (Number(p.ticks) || 0) * step('step', 2), alert(msg.context));
      return;
    case 'dialDown': if (c) { c.down = true; c.turned = false; } return;
    case 'dialUp':
      if (!c || !c.down) return;
      c.down = false;
      if (!c.turned) push(msg.context); // a turn while pushed is only a turn
      return;
    case 'touchTap': if (c && c.kind === 'knob') knobs.read(c.display); return;
    case 'keyDown': {
      const k = KEYS[kind];
      if (k) knobs.turn(k[0], k[1] * step('keyStep', 10), alert(msg.context));
      return;
    }
    case 'systemDidWakeUp': for (const d of ['laptop', 'monitor']) if (shown(d)) knobs.read(d); return;
    default:
  }
}

function main() {
  const args = {};
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length - 1; i++) if (argv[i].startsWith('-')) args[argv[i].replace(/^-+/, '')] = argv[++i];
  if (!Number(args.port) || !args.pluginUUID || !args.registerEvent) { log('missing launch arguments: Stream Deck starts this'); process.exit(1); }
  process.on('uncaughtException', (e) => log('uncaught:', e.stack || e.message));
  process.on('unhandledRejection', (e) => log('unhandled:', (e && e.stack) || String(e)));
  log(`starting (node ${process.version})`);
  sd = new WSClient(Number(args.port), {
    onOpen: () => { sd.sendJSON({ event: args.registerEvent, uuid: args.pluginUUID }); log('registered with Stream Deck'); },
    onMessage: (text) => { let msg; try { msg = JSON.parse(text); } catch { return; } try { handle(msg); } catch (e) { log('handler error:', e.stack || e.message); } },
    onClose: () => { log('Stream Deck closed the connection'); process.exit(0); },
  });
  sd.connect();
  // The strips follow changes made elsewhere (the keyboard's brightness keys, auto-brightness) once a minute.
  setInterval(() => { for (const d of ['laptop', 'monitor']) if (shown(d) && !knobs.q[d].busy) knobs.read(d); }, 60000).unref();
  setInterval(() => watchBack().catch((e) => log('back at the desk failed:', e.message)), 5000).unref();
}

main();
