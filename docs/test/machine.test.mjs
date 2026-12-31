// Checks the bowling machine recorder: every ball ends up in exactly one kept clip with
// room before and after it, idle clips are thrown away, and the detector picks out a ball
// leaving the machine but not a person walking past or the machine's own moving parts.
import assert from 'node:assert/strict';
import { RollingPlan, LaunchDetector, FlightDetector, SoundTrigger, flightView, MACHINE } from '../js/machine.js';
import { cameraFromTaps, project } from '../js/camera.js';

// ---- the rolling clips ----
function simulate(plan, launches, until, latency = 0.25) {
  const kept = [], dropped = [];
  const pending = new Map();     // id -> time it really starts
  const queue = [...launches];
  for (let t = 0; t <= until; t += 1 / 30) {
    if (plan.wantsStart(t)) pending.set(plan.open(t), t + latency);
    for (const [id, at] of pending) if (t >= at) { plan.started(id, t); pending.delete(id); }
    while (queue.length && queue[0] <= t) plan.launch(queue.shift());
    for (const s of plan.due(t)) {
      const r = plan.close(s.id);
      (r.keep ? kept : dropped).push({ id: s.id, ...r });
    }
  }
  return { kept, dropped };
}

assert.ok(MACHINE.length - MACHINE.pre - MACHINE.post >= MACHINE.stagger, 'every ball fits in some clip');

// a ball every 5.7 s, the usual sort of feeder rhythm, for two minutes
const balls = Array.from({ length: 20 }, (_, i) => 3 + i * 5.7);
let r = simulate(new RollingPlan(), balls, 130);
assert.equal(r.kept.length, balls.length, `one clip per ball: ${r.kept.length}`);
for (const k of r.kept) {
  assert.equal(k.balls, 1);
  assert.ok(k.launch_at >= MACHINE.pre - 1e-6 && k.launch_at <= MACHINE.length - MACHINE.post + 1e-6, `room around the ball: ${k.launch_at}`);
}
assert.ok(r.dropped.length > 10, 'idle clips are thrown away');

// irregular feeding, including two balls close together
const odd = [2.2, 9.1, 10.9, 19.7, 31.4, 33.0, 47.5];
r = simulate(new RollingPlan(), odd, 60);
const got = r.kept.reduce((n, k) => n + k.balls, 0);
assert.equal(got, odd.length, 'no ball lost or counted twice');

// a phone that can only record one clip at a time: clips run back to back, every ball still kept
r = simulate(new RollingPlan({ single: true }), balls.slice(0, 8), 50);
assert.equal(r.kept.reduce((n, k) => n + k.balls, 0), 8);

// one clip at a time: a ball near the end of a clip makes it run on, so the flight isn't cut off
{
  const plan = new RollingPlan({ single: true });
  const id = plan.open(0); plan.started(id, 0);
  plan.launch(7.9);
  assert.ok(plan.slot(id).t1 >= 7.9 + MACHINE.post - 1e-9, 'clip runs on past the ball');
  assert.equal(plan.due(8.6).length, 0);
  assert.equal(plan.close(id).launch_at, 7.9);
}

// ---- spotting the ball ----
const W = 144, H = 256;
const mouth = [0.47, 0.78], toward = [0.55, 0.53];
function frame(seed) {
  const g = new Uint8Array(W * H);
  let s = seed;
  for (let i = 0; i < g.length; i++) { s = (s * 1103515245 + 12345) & 0x7fffffff; g[i] = 90 + (s % 7); }
  return g;
}
const dot = (g, x, y, r, v = 250) => {
  for (let yy = Math.floor(y - r); yy <= y + r; yy++) for (let xx = Math.floor(x - r); xx <= x + r; xx++)
    if (xx >= 0 && yy >= 0 && xx < W && yy < H && Math.hypot(xx - x, yy - y) <= r) g[yy * W + xx] = v;
};
function run(det, frames) {
  const found = [];
  frames.forEach((g, i) => { const L = det.feed(g, W, H, i / 30); if (L != null) found.push(L); });
  return found;
}
const along = k => [(mouth[0] + (toward[0] - mouth[0]) * k) * W, (mouth[1] + (toward[1] - mouth[1]) * k) * H];

// a ball flying out of the machine every 2 s, plus the machine's wheels flickering behind the mouth
let frames = [];
for (let i = 0; i < 240; i++) {
  const g = frame(i % 3);
  dot(g, mouth[0] * W, mouth[1] * H + 6, 3, i % 2 ? 40 : 200);          // a spinning wheel
  const since = (i % 60);
  if (since < 5) { const [x, y] = along(0.05 + since * 0.08); dot(g, x, y, 2.2 - since * 0.25); }
  frames.push(g);
}
let found = run(new LaunchDetector({ mouth, toward }), frames);
assert.equal(found.length, 4, `four balls seen: ${found.map(f => f.toFixed(2))}`);
found.forEach((L, i) => assert.ok(Math.abs(L - i * 2) < 0.1, `seen as it left: ${L}`));

// someone walking across in front of the machine: big and slow, not a ball
frames = [];
for (let i = 0; i < 90; i++) {
  const g = frame(i % 3);
  const x = 10 + i * 1.4;
  for (let yy = 120; yy < 256; yy++) for (let xx = Math.floor(x); xx < x + 22 && xx < W; xx++) g[yy * W + xx] = 30;
  frames.push(g);
}
found = run(new LaunchDetector({ mouth, toward }), frames);
assert.equal(found.length, 0, 'a person walking past is not a ball');


// ---- the same ball seen and heard: one clip, timed by the better trigger ----
{
  const plan = new RollingPlan();
  const a = plan.open(0); plan.started(a, 0);
  const b = plan.open(3.5); plan.started(b, 3.5);
  plan.launch(4.6, 'sound');        // heard first (the machine's thump, roughly timed)
  plan.launch(4.95, 'flight');      // then seen in flight
  const ra = plan.close(a), rb = plan.close(b);
  const kept = [ra, rb].filter(r => r.keep);
  assert.equal(kept.length, 1, 'one clip, not two');
  assert.equal(kept[0].trigger, 'flight'); assert.equal(kept[0].balls, 1);
}

// a noise from the next net, then a ball seen in flight in the same clip: timed by the ball
{
  const plan = new RollingPlan();
  const a = plan.open(0); plan.started(a, 0);
  plan.launch(1.6, 'sound'); plan.launch(3.9, 'flight');
  const r = plan.close(a);
  assert.equal(r.trigger, 'flight'); assert.equal(r.launch_at, 3.9); assert.equal(r.balls, 2);
}

// ---- watching the pitch: a ball from a machine the camera can't see ----
const cam = cameraFromTaps({ near_base: [0.4583, 0.8094], near_top: [0.4583, 0.6547], far_base: [0.5514, 0.5313] }, 720, 1280, 22, 3.8);
const view = flightView(cam, 720, 1280);
assert.ok(view && view.cw <= 320 && view.ch <= 320, JSON.stringify(view));
function crop(seed) {
  const g = new Uint8Array(view.cw * view.ch);
  let s = seed;
  for (let i = 0; i < g.length; i++) { s = (s * 1103515245 + 12345) & 0x7fffffff; g[i] = 120 + (s % 9); }
  return g;
}
const small = (X, Y, d) => { const [u, v] = project(cam, X, Y, d); return [(u - view.x) * view.scale, (v - view.y) * view.scale]; };
const disc = (g, x, y, r, val = 245) => {
  for (let yy = Math.floor(y - r); yy <= y + r; yy++) for (let xx = Math.floor(x - r); xx <= x + r; xx++)
    if (xx >= 0 && yy >= 0 && xx < view.cw && yy < view.ch && Math.hypot(xx - x, yy - y) <= r) g[yy * view.cw + xx] = val;
};
// a ball every 3 s at 25-35 m/s, from a machine off to one side, aimed at the stumps
function flights(n, every = 3, hideFirst = 0.08) {
  const fr = [];
  for (let i = 0; i < n * every * 30; i++) {
    const g = crop(i % 4), t = i / 30, k = Math.floor(t / every), dt = t - k * every - 1;
    const sp = 25 + (k % 3) * 5;
    if (dt > hideFirst && dt < 0.9) {      // hidden behind the machine or feeder for its first moment
      const d = 0.8 + sp * dt, X = 0.7 * (1 - d / 20), Y = 0.95 - 4.9 * dt * dt + 0.3 * dt;
      if (Y > 0 && d < 20) { const [x, y] = small(X, Y, d); disc(g, x, y, Math.max(1.2, 0.036 * cam.f / (cam.Z0 + d) * view.scale)); }
    }
    fr.push(g);
  }
  return fr;
}
const flight = () => new FlightDetector({ far: view.far, ignore: view.ignore, scale: view.scale });
const seen = (det, frames) => { const out = []; frames.forEach((g, i) => { const L = det.feed(g, view.cw, view.ch, i / 30); if (L != null) out.push(L); }); return out; };
let inflight = seen(flight(), flights(5));
assert.equal(inflight.length, 5, `five balls seen in flight: ${inflight.map(x => x.toFixed(2))}`);
inflight.forEach((L, k) => assert.ok(Math.abs(L - (k * 3 + 1)) < 0.25, `timed near the release: ${L}`));

// someone walking down the side of the net, and the batter shuffling at the far end: no balls
frames = [];
for (let i = 0; i < 150; i++) {
  const g = crop(i % 4);
  const [x, y] = small(-1.0 + i * 0.01, 0, 6 - i * 0.03);
  for (let yy = Math.max(0, Math.floor(y - 60)); yy < Math.min(view.ch, y); yy++) for (let xx = Math.max(0, Math.floor(x - 10)); xx < Math.min(view.cw, x + 10); xx++) g[yy * view.cw + xx] = 40;
  const [bx, by] = small(0.2 + 0.1 * Math.sin(i / 3), 1.0, cam.pitch - 0.6);
  disc(g, bx, by, 3, 30);
  frames.push(g);
}
assert.equal(seen(flight(), frames).length, 0, 'people are not balls');

// ---- listening ----
const ear = new SoundTrigger();
const heard = [];
let rnd = 7;
for (let i = 0; i < 30 * 20; i++) {
  const t = i / 30;
  rnd = (rnd * 1103515245 + 12345) & 0x7fffffff;
  let level = 0.02 + (rnd % 100) / 5000;                    // the hall's hum
  if (Math.abs(t - 5) < 0.04 || Math.abs(t - 9) < 0.04) level = 0.5;   // two thumps
  if (t > 12 && t < 14) level = 0.2 + (rnd % 10) / 100;     // two seconds of shouting
  if (Math.abs(t - 5.3) < 0.03) level = 0.4;                // an echo straight after the thump
  const s2 = ear.feed(level, t);
  if (s2 != null) heard.push(s2);
}
assert.deepEqual(heard.map(x => Math.round(x)), [5, 9], `thumps heard, shouting and echoes not: ${heard}`);

console.log('bowling machine checks passed');
