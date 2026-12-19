'use strict';
// The knobs' logic with fake screens: no Stream Deck, no real screen. Run: node --test tests/knobs.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const K = require(path.join(__dirname, '..', 'plugin', 'com.gauraangmalik.brightness.sdPlugin', 'bin', 'knobs.js'));

function fake({ laptop = 40, monitor = 60, slow = 0 } = {}) {
  const level = { laptop, monitor }, calls = [], painted = [];
  const pause = () => new Promise((r) => setTimeout(r, slow));
  const screens = {
    async read(d) { if (level[d] == null) throw new Error('off'); return level[d]; },
    async set(d, v) { await pause(); if (level[d] == null) throw new Error('off'); calls.push([d, v]); level[d] = v; },
    async on(d) { level[d] = d === 'laptop' ? 0 : 25; calls.push([d, 'on']); return level[d]; },
    async wake(d) { calls.push([d, 'wake']); },
  };
  const knobs = K.attach({ screens, paint: (d, v) => painted.push([d, v]), settings: () => ({ backLevel: 30 }) });
  return { knobs, level, calls, painted, sets: () => calls.filter(([, v]) => typeof v === 'number') };
}

test('a turn sets an exact level, and the strip moves', async () => {
  const f = fake();
  await f.knobs.read('laptop');
  await f.knobs.turn('laptop', 2);
  assert.equal(f.level.laptop, 42);
  assert.deepEqual(f.painted.at(-1), ['laptop', { level: 42, starting: false, problem: null }]);
});

test('a fast spin is added up and sent as few calls, and lands where the clicks add up to', async () => {
  const f = fake({ slow: 20 });
  await f.knobs.read('monitor');
  const all = [];
  for (let i = 0; i < 20; i++) all.push(f.knobs.turn('monitor', 2));
  await Promise.all(all);
  await f.knobs.q.monitor.done;
  assert.equal(f.level.monitor, 100);
  assert.ok(f.sets().length <= 3, `${f.sets().length} calls`);
});

test('down past 0 stops at 0 and never bounces back up', async () => {
  const f = fake({ laptop: 4 });
  await f.knobs.read('laptop');
  for (let i = 0; i < 5; i++) await f.knobs.turn('laptop', -2);
  assert.equal(f.level.laptop, 0);
  assert.ok(f.sets().every(([, v]) => v <= 4));
});

test('up from 0 goes straight to 10 %, a level you can see', async () => {
  const f = fake({ laptop: 0 });
  await f.knobs.read('laptop');
  await f.knobs.turn('laptop', 2);
  assert.equal(f.level.laptop, 10);
});

test('a screen that is off comes back on with a turn up, never with a turn down', async () => {
  const f = fake({ laptop: null });
  await f.knobs.read('laptop');
  assert.equal(f.knobs.q.laptop.level, null);
  let failed = false;
  await f.knobs.turn('laptop', -2, () => { failed = true; });
  assert.ok(failed, 'down does nothing');
  assert.ok(!f.calls.some(([, v]) => v === 'on'));
  await f.knobs.turn('laptop', 2);
  assert.ok(f.calls.some(([d, v]) => d === 'laptop' && v === 'on'));
  assert.equal(f.level.laptop, 10);
});

test('a monitor switched on keeps its own level', async () => {
  const f = fake({ monitor: null });
  await f.knobs.read('monitor');
  await f.knobs.turn('monitor', 2);
  assert.equal(f.level.monitor, 25);
});

test('push: off, then back to where it was', async () => {
  const f = fake({ monitor: 64 });
  await f.knobs.read('monitor');
  await f.knobs.toggle('monitor');
  assert.equal(f.level.monitor, 0);
  await f.knobs.toggle('monitor');
  assert.equal(f.level.monitor, 64);
});

test('push on a screen already at 0 brings it to the back level', async () => {
  const f = fake({ laptop: 0 });
  await f.knobs.read('laptop');
  await f.knobs.toggle('laptop');
  assert.equal(f.level.laptop, 30);
});

test('the first turn up after a quiet minute wakes sleeping screens', async () => {
  const f = fake();
  await f.knobs.read('laptop');
  await f.knobs.turn('laptop', 2);
  await f.knobs.turn('laptop', 2);
  assert.equal(f.calls.filter(([, v]) => v === 'wake').length, 1);
});

test('raise never lowers', async () => {
  const f = fake({ laptop: 50 });
  assert.equal(await f.knobs.raise('laptop', 30), false);
  assert.equal(f.level.laptop, 50);
  f.level.laptop = 0;
  assert.equal(await f.knobs.raise('laptop', 30), true);
  assert.equal(f.level.laptop, 30);
});

test('back at the desk: only when every screen is dark', () => {
  assert.deepEqual(K.backAtDesk({ laptop: 0, monitor: 0 }), ['laptop', 'monitor']);
  assert.deepEqual(K.backAtDesk({ laptop: 0, monitor: null }), ['laptop'], 'monitor off: the laptop');
  assert.deepEqual(K.backAtDesk({ laptop: null, monitor: 0.5 }), ['monitor'], 'lid closed: the monitor');
  assert.deepEqual(K.backAtDesk({ laptop: 0, monitor: 40 }), [], 'one screen at 0 is a choice');
  assert.deepEqual(K.backAtDesk({ laptop: null, monitor: null }), []);
});
