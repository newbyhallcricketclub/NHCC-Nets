// Recording balls from a bowling machine.
//
// With a bowler, a clip starts as they run in, so it already holds the moment of release.
// A machine gives no warning: by the time the ball is seen leaving it, a clip started then
// would miss the first part of its flight. So the recorder keeps two clips rolling, each
// started a few seconds after the other, and when a ball leaves the machine it keeps the
// one that began at least a second before. The rest are thrown away unsaved.
//
// RollingPlan decides when to start and stop clips and which to keep; LaunchDetector
// spots a ball leaving the machine. Neither touches the camera, so both can be tested
// on their own.

// seconds: each clip's length, how often a new one starts, and how much must be kept
// before and after a ball leaves the machine. length - pre - post >= stagger, so every
// ball lands in a clip with room either side.
export const MACHINE = { length: 8.5, stagger: 3.5, pre: 1.0, post: 3.5 };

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

  // a ball left the machine at time L: give it to the one clip with the most room either
  // side; with no clip giving full room, the one that holds it at all. Returns the clip id.
  launch(L) {
    let best = null, bestRoom = -Infinity;
    for (const s of this.slots) {
      if (s.ended || L < s.t0 || L > s.t1) continue;
      const room = Math.min(L - s.t0 - this.pre, s.t1 - L - this.post);
      if (room > bestRoom) { best = s; bestRoom = room; }
    }
    if (!best) return null;
    best.launches.push(L);
    // one clip at a time: run on past a ball near the end so its whole flight is kept
    if (this.single && best.t1 - L < this.post) best.t1 = L + this.post;
    return best.id;
  }

  // the clip has stopped: keep it if a ball was given to it; launch_at is seconds into the clip
  close(id) {
    const s = this.slot(id);
    if (!s) return null;
    s.ended = true;
    this.slots = this.slots.filter(x => !x.ended || x === s);
    return s.launches.length ? { keep: true, launch_at: Number((s.launches[0] - s.t0).toFixed(3)), balls: s.launches.length }
      : { keep: false };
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
