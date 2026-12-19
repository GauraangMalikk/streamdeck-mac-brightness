'use strict';
// What the knobs and keys do, with no Stream Deck or Mac code in it. Part of streamdeck-mac-brightness (MIT license).
// The screens come in as `screens`, so the tests can use fake ones:
//   screens.read(display)        -> the level now, 0-100. Throws when the screen is off or missing.
//   screens.set(display, level)  -> sets an exact level, 0-100.
//   screens.on(display)          -> switches a screen that is off back on, and gives its level.
//   screens.wake(display)        -> wakes sleeping screens. Harmless when they are awake.
// display is 'laptop' or 'monitor'.
//
// A fast spin sends many clicks while one change is still on its way. They are added up and sent as one, and the strip
// moves at once. Only exact levels are ever set, never steps, so a spin past 0 % can't bounce back up.
// Turning UP switches a screen that is off back on. Turning down never does: turning both down is how a day ends.

const DARK = 1; // %, at or below this counts as 0
const LOWEST_ON = 10; // a screen coming back from 0 must not come on black
const DISPLAYS = ['laptop', 'monitor'];

const clamp = (v) => Math.max(0, Math.min(100, v));
const round1 = (v) => Math.round(v * 10) / 10;
// Up from 0: the first click goes straight to a level you can see, then on in small steps.
const upFromZero = (level, percent) => (percent > 0 && level <= DARK ? Math.max(LOWEST_ON, level + percent) : level + percent);

/** options: screens, paint(display, view), log, settings() -> { backLevel }, now() */
function attach({ screens, paint = () => {}, log = () => {}, settings = () => ({}), now = Date.now }) {
  const q = {};
  for (const d of DISPLAYS) q[d] = { pending: 0, busy: false, level: null, problem: null, starting: false, turnedAt: 0, before: null, done: Promise.resolve() };
  const show = (d) => paint(d, { level: q[d].level, starting: q[d].starting, problem: q[d].problem });
  const backLevel = () => clamp(Number(settings().backLevel) || 30);

  async function read(d) {
    try {
      const v = clamp(round1(await screens.read(d)));
      if (!q[d].busy) q[d].level = v;
      if (q[d].problem) { log(`${d}: back, ${v}%`); q[d].problem = null; }
    } catch (e) {
      if (q[d].problem !== e.message) log(`${d}: can't read it: ${e.message}`); // once, not every minute
      q[d].problem = e.message;
      if (!q[d].busy) q[d].level = null;
    }
    show(d);
    return q[d].level;
  }

  async function switchOn(d) { // -> its level once it is on
    q[d].starting = true; q[d].level = null; show(d);
    try { const v = clamp(await screens.on(d)); log(`${d}: switched on`); return v; }
    finally { q[d].starting = false; }
  }

  function drain(d, onError) {
    const s = q[d];
    s.busy = true;
    s.done = (async () => {
      try {
        while (s.pending !== 0) {
          const delta = Math.max(-100, Math.min(100, s.pending));
          s.pending = 0;
          let target = s.level; // what the strip shows: where you are turning to
          try {
            if (target == null) target = clamp(upFromZero(clamp(await screens.read(d)), delta));
            target = round1(target);
            await screens.set(d, target);
          } catch (e) {
            if (delta <= 0) throw e;
            const was = await switchOn(d);
            // The laptop is back at once, so the turn counts. A monitor takes a while: keep its own level.
            target = round1(clamp(Math.max(LOWEST_ON, d === 'laptop' ? was + delta + s.pending : was)));
            s.pending = 0;
            await screens.set(d, target);
            s.level = target;
            s.problem = null;
          }
          if (s.level == null) s.level = target; // the level was unknown: the strip shows what was set
          log(`${d} ${delta > 0 ? '+' : ''}${delta}% -> ${target}%`);
        }
      } catch (e) {
        s.pending = 0; // don't replay a burst of clicks after an error
        s.level = null;
        s.problem = e.message;
        log(`${d}: failed: ${e.message}`);
        if (onError) onError(e);
      } finally {
        s.busy = false;
      }
      show(d);
    })();
    return s.done;
  }

  /** A knob turned or a key pressed: percent up (+) or down (-). */
  function turn(d, percent, onError) {
    const s = q[d];
    if (percent > 0 && now() - s.turnedAt > 60000) Promise.resolve(screens.wake(d)).catch(() => {}); // the first turn up after a quiet minute
    if (percent) s.turnedAt = now();
    s.pending += percent;
    if (s.level != null) { s.level = clamp(upFromZero(s.level, percent)); show(d); }
    if (!s.busy) drain(d, onError);
    return s.done;
  }

  /** Push: off, or back to where it was. */
  async function toggle(d, onError) {
    const s = q[d];
    await s.done;
    try {
      let level = s.level;
      if (level == null) level = await screens.read(d).catch(() => null);
      if (level != null && level > DARK) {
        s.before = level;
        await screens.set(d, 0);
        s.level = 0;
      } else {
        const back = Math.max(LOWEST_ON, s.before ?? backLevel());
        if (level == null) await switchOn(d);
        await screens.set(d, back);
        s.level = back; s.problem = null;
      }
      log(`${d}: pushed -> ${s.level}%`);
    } catch (e) {
      s.level = null; s.problem = e.message;
      log(`${d}: push failed: ${e.message}`);
      if (onError) onError(e);
    }
    show(d);
  }

  /** Sets a level only if it is higher than now, and never while a knob is being turned. */
  async function raise(d, level) {
    const s = q[d];
    if (s.busy || s.pending) return false;
    const was = await screens.read(d);
    if (was >= level) return false;
    await screens.set(d, level);
    s.level = level; s.problem = null; show(d);
    return true;
  }

  return { q, read, turn, toggle, raise, show };
}

/**
 * Back at the desk with every screen at 0 %. levels: { laptop, monitor }, each 0-100, or null when that screen is off,
 * missing or the lid is closed. -> the screens to bring back, or [] to leave them. One screen at 0 % while the other
 * is on is a choice, and stays as it is.
 */
function backAtDesk({ laptop, monitor }) {
  if ((laptop != null && laptop > DARK) || (monitor != null && monitor > DARK)) return [];
  return DISPLAYS.filter((d) => ({ laptop, monitor })[d] != null);
}

module.exports = { attach, backAtDesk, upFromZero, DARK, LOWEST_ON };
