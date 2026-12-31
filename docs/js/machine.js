// Recording balls from a bowling machine.
//
// With a bowler, a clip starts as they run in, so it already holds the moment of release.
// A machine gives no warning: by the time the ball is seen leaving it, a clip started then
// would miss the first part of its flight. So the recorder keeps two clips rolling, each
// started a few seconds after the other, and when a ball leaves the machine it keeps the
// one that began at least a second before. The rest are thrown away unsaved.
//
// RollingPlan decides when to start and stop clips and which to keep. Three things can say
// a ball has gone: LaunchDetector watches the machine's mouth (when it can be seen),
// FlightDetector watches the air over the pitch for a ball heading down it, and SoundTrigger
// listens for the thump of the machine or the crack of the bat. None of them touches the
// camera or microphone, so all can be tested on their own.

import { project } from './camera.js';

// how far apart two triggers can be and still be the same ball (seconds)
const SAME_BALL = 1.5;
// which trigger gives the best idea of when the ball left, best first
const TRUST = ['mouth', 'flight', 'manual', 'sound'];

// seconds: each clip's length, how often a new one starts, and how much must be kept
// before and after a ball leaves the machine (1.5 s before, as a ball can be first seen or
// heard a little after it left). length - pre - post >= stagger, so every ball lands in a
// clip with room either side.
export const MACHINE = { length: 8.5, stagger: 3.5, pre: 1.5, post: 3.5 };

export class RollingPlan {
  constructor(opts = {}) {
    Object.assign(this, MACHINE, opts);
    this.single = !!opts.single;   // a phone that can only record one clip at a time
    this.slots = [];               // {id, t0, t1, launches: [], started}
    this.seq = 0;
    this.lastStart = -Infinity;
  }

  // should another clip start now?
  wantsStart(t) {
    if (this.single) return !this.slots.some(s => !s.ended);
    return t - this.lastStart >= this.stagger - 1e-6;
  }

  // a clip asked to start at t; its real start comes later from started()
  open(t) {
    const s = { id: ++this.seq, t0: t, t1: t + this.length, launches: [], started: false, ended: false };
    this.slots.push(s);
    this.lastStart = t;
    return s.id;
  }

  // the recorder has really started (phones take a moment)
  started(id, t) {
    const s = this.slot(id);
    if (s) { s.t0 = t; s.t1 = t + this.length; s.started = true; }
  }

  slot(id) { return this.slots.find(s => s.id === id); }

  // clips whose time is up
  due(t) { return this.slots.filter(s => !s.ended && t >= s.t1); }

  // a ball left the machine at about time L (kind: which trigger said so): give it to the one
  // clip with the most room either side; with no clip giving full room, the one that holds it
  // at all. The same ball seen and heard goes in the clip it's already in. Returns the clip id.
  launch(L, kind = 'mouth') {
    let best = null, bestRoom = -Infinity;
    for (const s of this.slots) {
      if (s.ended || L < s.t0 || L > s.t1) continue;
      if (s.launches.some(x => Math.abs(x.t - L) < SAME_BALL)) { best = s; bestRoom = Infinity; break; }
      const room = Math.min(L - s.t0 - this.pre, s.t1 - L - this.post);
      if (room > bestRoom) { best = s; bestRoom = room; }
    }
    if (!best) return null;
    best.launches.push({ t: L, kind });
    // one clip at a time: run on past a ball near the end so its whole flight is kept
    if (this.single && best.t1 - L < this.post) best.t1 = L + this.post;
    return best.id;
  }

  // the clip has stopped: keep it if a ball was given to it. launch_at is seconds into the
  // clip, from the most trusted trigger (the earliest ball if they're equal); trigger says which.
  close(id) {
    const s = this.slot(id);
    if (!s) return null;
    s.ended = true;
    this.slots = this.slots.filter(x => !x.ended || x === s);
    if (!s.launches.length) return { keep: false };
    const ls = [...s.launches].sort((a, b) => a.t - b.t);
    const balls = [[ls[0]]];
    for (const x of ls.slice(1)) {
      const b = balls[balls.length - 1];
      if (x.t - b[0].t < SAME_BALL) b.push(x); else balls.push([x]);
    }
    // time the clip by its best-seen ball, so a stray noise earlier in it doesn't pull the timing off
    const best = b => [...b].sort((x, y) => TRUST.indexOf(x.kind) - TRUST.indexOf(y.kind))[0];
    const pick = balls.map(best).reduce((a, b) => (TRUST.indexOf(b.kind) < TRUST.indexOf(a.kind) ? b : a));
    return { keep: true, launch_at: Number((pick.t - s.t0).toFixed(3)), trigger: pick.kind, balls: balls.length };
  }
}

// The ball's way out of the machine: a band from just in front of where it comes out
// (the tap) a third of the way towards the far stumps, in the picture. Spinning wheels on the
// machine itself sit behind the start of the band. A ball crosses the band in a few frames;
// a person walking through it takes far longer and fills more of it.
export class LaunchDetector {
  constructor({ mouth, toward, sensitivity = 1 } = {}) {
    this.mouth = mouth;      // [x, y] as fractions of the picture
    this.toward = toward;    // the far stumps, same units
    this.sens = sensitivity;
    this.prev = null;
    this.mask = null;
    this.base = 0;           // usual count of changed pixels in the band
    this.run = 0;            // frames in a row above the line
    this.runStart = 0;
    this.coolUntil = 0;
    this.last = 0;           // for the meter
  }

  band(w, h) {
    const [mx, my] = [this.mouth[0] * w, this.mouth[1] * h];
    const [tx, ty] = [this.toward[0] * w, this.toward[1] * h];
    const ax = mx + (tx - mx) * 0.06, ay = my + (ty - my) * 0.06;
    const bx = mx + (tx - mx) * 0.34, by = my + (ty - my) * 0.34;
    const half = Math.max(3, w * 0.05);
    const m = new Uint8Array(w * h);
    const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy || 1;
    let n = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const k = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L2));
      if (Math.hypot(x - (ax + k * dx), y - (ay + k * dy)) <= half * (1 - 0.4 * k)) { m[y * w + x] = 1; n++; }
    }
    this.mask = m; this.maskN = n; this.mw = w; this.mh = h;
  }

  // gray: Uint8Array of w*h luminance; t: seconds. Returns the time the ball left, or null.
  feed(gray, w, h, t) {
    if (!this.mouth || !this.toward) return null;
    if (!this.mask || this.mw !== w || this.mh !== h) { this.band(w, h); this.prev = null; }
    if (!this.prev || this.prev.length !== gray.length) { this.prev = gray.slice(); return null; }
    let c = 0;
    const m = this.mask, p = this.prev;
    for (let i = 0; i < gray.length; i++) if (m[i] && Math.abs(gray[i] - p[i]) > 20) c++;
    this.prev.set(gray);
    this.last = c / Math.max(1, this.maskN);
    const line = Math.max(3, this.base * 3 + 3) / this.sens;
    const big = c > this.maskN * 0.25;
    let out = null;
    if (c >= line && t >= this.coolUntil) {
      if (this.run === 0) this.runStart = t;
      this.run++;
      if (big || this.run > 6) this.coolUntil = t + 0.6;   // someone in the way, not a ball
    } else {
      // a short burst that has died away: a ball went through
      if (this.run >= 1 && this.run <= 5 && t >= this.coolUntil) { out = this.runStart; this.coolUntil = t + 1.2; }
      this.run = 0;
      this.base = this.base * 0.95 + c * 0.05;
    }
    if (this.run > 6) this.run = 0;
    return out;
  }
}

// Where to watch for a ball in flight, when the machine's mouth can't be seen: the air over the
// pitch from 1.5 m in front of the bowler's stumps to just past halfway, up to 2.2 m high and
// 1.2 m either side of the stumps, worked out from the stumps setup. Returns the box to cut
// from the camera picture (frame pixels), the size to shrink it to, and in those small pixels
// the far stumps (where a ball heads) and the batter's box (where nothing new is followed).
export function flightView(cam, W, H, { maxSide = 320 } = {}) {
  const pts = [];
  for (const d of [1.5, cam.pitch * 0.55]) for (const X of [-1.2, 1.2]) for (const Y of [0, 2.2]) pts.push(project(cam, X, Y, d));
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  const x0 = Math.max(0, Math.floor(Math.min(...xs))), x1 = Math.min(W, Math.ceil(Math.max(...xs)));
  const y0 = Math.max(0, Math.floor(Math.min(...ys))), y1 = Math.min(H, Math.ceil(Math.max(...ys)));
  if (!(x1 - x0 > 8 && y1 - y0 > 8)) return null;
  const s = Math.min(1, maxSide / Math.max(x1 - x0, y1 - y0));
  const toSmall = ([u, v]) => [(u - x0) * s, (v - y0) * s];
  const far = toSmall(project(cam, 0, 0.5, cam.pitch));
  // the batter, standing either side of the stumps at the far crease
  const bp = [];
  for (const d of [cam.pitch - 1.0, cam.pitch + 0.3]) for (const X of [-0.9, 0.9]) for (const Y of [0, 2.1]) bp.push(toSmall(project(cam, X, Y, d)));
  const ignore = { x0: Math.min(...bp.map(q => q[0])), x1: Math.max(...bp.map(q => q[0])), y0: Math.min(...bp.map(q => q[1])), y1: Math.max(...bp.map(q => q[1])) };
  return {
    x: x0, y: y0, w: x1 - x0, h: y1 - y0, cw: Math.max(8, Math.round((x1 - x0) * s)), ch: Math.max(8, Math.round((y1 - y0) * s)),
    scale: s, far, ignore,
  };
}

// Spots a ball flying down the pitch in the small picture flightView describes. A ball is a
// small patch, different from both the frame before and the frame after, that moves towards
// the far stumps for at least four frames in a row, slowing in the picture as it goes away.
// People, bats and nets make big patches or move the wrong way. Nothing new is followed in
// the batter's box, though a ball already being followed can fly on into it (from behind the
// bowler's end, a ball always seems to head for the batter). Returns roughly when the ball
// left the machine: its first sighting, a little earlier.
export class FlightDetector {
  constructor({ far, ignore = null, scale = 1, sensitivity = 1, lead = 0.15 } = {}) {
    this.far = far; this.ignore = ignore; this.lead = lead;
    this.thr = 18 / sensitivity;
    this.minPts = 4;
    this.maxA = Math.max(12, 260 * scale * scale);
    this.p2 = null; this.p1 = null; this.t1 = 0;
    this.tracks = [];
    this.coolUntil = 0; this.busyUntil = 0;
    this.last = 0;
  }

  blobs(mask, w, h) {
    const out = [], stack = [];
    for (let i = 0; i < mask.length; i++) {
      if (mask[i] !== 1) continue;
      let n = 0, sx = 0, sy = 0, minx = w, maxx = 0, miny = h, maxy = 0;
      mask[i] = 2; stack.push(i);
      while (stack.length) {
        const j = stack.pop(), x = j % w, y = (j / w) | 0;
        n++; sx += x; sy += y;
        if (x < minx) minx = x; if (x > maxx) maxx = x; if (y < miny) miny = y; if (y > maxy) maxy = y;
        if (n > this.maxA * 3) continue;
        for (const k of [j - 1, j + 1, j - w, j + w]) {
          if (k < 0 || k >= mask.length || mask[k] !== 1) continue;
          if ((k === j - 1 && x === 0) || (k === j + 1 && x === w - 1)) continue;
          mask[k] = 2; stack.push(k);
        }
      }
      const bw = maxx - minx + 1, bh = maxy - miny + 1;
      out.push({ x: sx / n, y: sy / n, n, ok: n >= 2 && n <= this.maxA && Math.max(bw, bh) <= 3 * Math.min(bw, bh) + 2 });
    }
    return out;
  }

  // gray: Uint8Array of w*h luminance; t: seconds
  feed(gray, w, h, t) {
    if (!this.far) return null;
    if (!this.p1 || this.p1.length !== gray.length) { this.p2 = null; this.p1 = gray.slice(); this.t1 = t; return null; }
    if (!this.p2) { this.p2 = this.p1; this.p1 = gray.slice(); this.t1 = t; return null; }
    // the ball where it was one frame ago: different from the frames either side of it
    const mask = new Uint8Array(gray.length), a = this.p2, b = this.p1, th = this.thr;
    let changed = 0;
    for (let i = 0; i < gray.length; i++) {
      const d1 = Math.abs(b[i] - a[i]) > th, d2 = Math.abs(gray[i] - b[i]) > th;
      if (d1 || d2) changed++;
      if (d1 && d2) mask[i] = 1;
    }
    const tb = this.t1;
    this.p2 = this.p1; this.p1 = gray.slice(); this.t1 = t;
    this.last = changed / gray.length;
    if (this.last > 0.12) { this.busyUntil = t + 0.4; this.tracks = []; return null; }   // someone walking through
    if (t < this.busyUntil || t < this.coolUntil) { this.tracks = []; return null; }
    const ig = this.ignore;
    const inBox = o => ig && o.x >= ig.x0 && o.x <= ig.x1 && o.y >= ig.y0 && o.y <= ig.y1;
    const found = this.blobs(mask, w, h).filter(o => o.ok);
    if (found.length > 8) { this.tracks = []; return null; }   // flicker or noise, not a ball
    const reach = 0.18 * Math.max(w, h);
    const next = [];
    for (const o of found) {
      let best = null, bestD = Infinity;
      for (const tr of this.tracks) {
        const q = tr[tr.length - 1];
        if (tb - q.t > 0.12 || tb <= q.t) continue;
        let px = q.x, py = q.y, lim = reach;
        if (tr.length >= 2) {
          const r = tr[tr.length - 2];
          px = q.x + (q.x - r.x) * 0.8; py = q.y + (q.y - r.y) * 0.8;
          lim = Math.max(4, 0.6 * Math.hypot(q.x - r.x, q.y - r.y));
        }
        const dd = Math.hypot(o.x - px, o.y - py);
        if (dd < lim && dd < bestD && this.heads(q, o) && (tr.length < 2 || this.steady(tr, o))) { best = tr; bestD = dd; }
      }
      if (best) next.push([...best, { x: o.x, y: o.y, t: tb }]);
      else if (!inBox(o)) next.push([{ x: o.x, y: o.y, t: tb }]);
    }
    // keep tracks that weren't continued this frame for a moment, in case the ball was missed once
    for (const tr of this.tracks) if (!next.some(n => n.length > 1 && n[n.length - 2] === tr[tr.length - 1]) && tb - tr[tr.length - 1].t <= 0.07) next.push(tr);
    this.tracks = next.slice(-20);
    const ball = this.tracks.find(tr => tr.length >= this.minPts);
    if (ball) { this.coolUntil = t + 1.0; this.tracks = []; return ball[0].t - this.lead; }
    return null;
  }

  // moving towards the far stumps (within 50 degrees) by a real step
  heads(q, o) {
    const dx = o.x - q.x, dy = o.y - q.y, gx = this.far[0] - q.x, gy = this.far[1] - q.y;
    const m = Math.hypot(dx, dy), g = Math.hypot(gx, gy);
    return m >= 1.5 && g > 1 && (dx * gx + dy * gy) / (m * g) > Math.cos(50 * Math.PI / 180);
  }

  // the same way as the last step, and no faster: a ball going away slows in the picture
  steady(tr, o) {
    const q = tr[tr.length - 1], r = tr[tr.length - 2];
    const ax = q.x - r.x, ay = q.y - r.y, bx = o.x - q.x, by = o.y - q.y;
    const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
    return la > 0 && lb > 0 && (ax * bx + ay * by) / (la * lb) > 0.8 && lb / la > 0.3 && lb / la < 1.3;
  }
}

// Listens for a short, sharp sound well above the hall's usual level: the machine firing, or
// the bat hitting the ball. Talking or music lasts too long to count. level: the loudest
// sample (0-1) in the last few hundredths of a second. Returns when the sound started.
export class SoundTrigger {
  constructor({ ratio = 5, floor = 0.08, longest = 0.25, refractory = 0.9 } = {}) {
    this.ratio = ratio; this.floor = floor; this.longest = longest; this.refractory = refractory;
    this.base = 0.02; this.startBase = 0.02; this.start = null; this.coolUntil = 0; this.last = 0; this.ready = 0;
  }

  feed(level, t) {
    const line = Math.max(this.floor, this.base * this.ratio);
    this.last = Math.min(1, level / line);
    let out = null;
    if (level > line) {
      if (this.start === null) { this.start = t; this.startBase = this.base; }
      this.base = this.base * 0.95 + level * 0.05;     // a long noise raises the bar, so it stops counting
    } else {
      // a thump dies away to the quiet it came out of; the start of shouting or music doesn't
      const quietAgain = level < Math.max(this.startBase * 2.5, this.floor * 0.5);
      if (this.start !== null && quietAgain && t - this.start <= this.longest + 0.05 && this.start >= this.coolUntil && this.ready > 10) {
        out = this.start; this.coolUntil = this.start + this.refractory;
      }
      this.start = null;
      this.base = this.base * 0.97 + level * 0.03;
      this.ready++;
    }
    return out;
  }
}
