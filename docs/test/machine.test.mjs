// Checks the bowling machine recorder: every ball ends up in exactly one kept clip with
// room before and after it, idle clips are thrown away, and the detector picks out a ball
// leaving the machine but not a person walking past or the machine's own moving parts.
import assert from 'node:assert/strict';
import { RollingPlan, LaunchDetector, MACHINE } from '../js/machine.js';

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

console.log('bowling machine checks passed');
