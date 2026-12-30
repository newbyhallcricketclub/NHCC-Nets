// Spots a bowler walking into shot from behind the camera.
//
// Each frame is shrunk to a tiny image and compared with the one before. We watch two
// zones: the near half of the picture (in front of and beside the camera, where a bowler
// first appears, often from the side) and the delivery zone above it (the bowler's crease
// and up the pitch, short of the batter). A clip starts when movement appears in the near
// zone after a quiet spell, and is kept once that movement carries on up into the delivery
// zone. Someone walking back towards the camera goes the other way, so their clip is dropped.
// People outside the net, and batters walking in, are weeded out later by processing: it
// only follows people whose feet are inside the net, and holds back clips with no ball.

export class BowlerTrigger {
  constructor(opts = {}) {
    this.sens = opts.sensitivity || 1;
    this.onStart = opts.onStart || (() => {});
    this.onConfirm = opts.onConfirm || (() => {});
    this.onAbort = opts.onAbort || (() => {});
    this.prev = null;
    this.hist = [];        // {t, b, m}
    this.state = 'armed';  // armed | checking | recording | cooldown
    this.t0 = 0;
    this.preM = 0;
    this.coolUntil = 0;
    this.last = { b: 0, m: 0 };
  }

  // gray: Uint8Array of w*h luminance; t: seconds
  feed(gray, w, h, t) {
    if (!this.prev || this.prev.length !== gray.length) { this.prev = gray.slice(); return; }
    const yD = Math.floor(h * 0.30), yN = Math.floor(h * 0.58);
    let cn = 0, cd = 0, tn = 0, td = 0;
    for (let y = yD; y < h; y++) {
      const row = y * w;
      const near = y >= yN;
      for (let x = 0; x < w; x++) {
        const i = row + x;
        if (near) tn++; else td++;
        if (Math.abs(gray[i] - this.prev[i]) > 18) { if (near) cn++; else cd++; }
      }
    }
    this.prev.set(gray);
    // b: near zone, m: delivery zone (fractions of pixels that changed)
    const b = tn ? cn / tn : 0, m = td ? cd / td : 0;
    this.last = { b, m };
    this.hist.push({ t, b, m });
    while (this.hist.length && this.hist[0].t < t - 3) this.hist.shift();
    this.step(t, b, m);
  }

  avg(key, from, to) {
    let s = 0, n = 0;
    for (const e of this.hist) if (e.t >= from && e.t < to) { s += e[key]; n++; }
    return n ? s / n : 0;
  }

  step(t, b, m) {
    const goB = 0.06 / this.sens, quiet = 0.02;
    if (this.state === 'cooldown' && t >= this.coolUntil) this.state = 'armed';
    if (this.state === 'armed') {
      const preB = this.avg('b', t - 0.5, t - 0.05);
      if (b > goB && preB < quiet) {
        this.state = 'checking';
        this.t0 = t;
        this.preM = this.avg('m', t - 0.6, t);
        this.onStart(t);
      }
    } else if (this.state === 'checking') {
      const dt = t - this.t0;
      if (dt > 0.1) {
        const mNow = this.avg('m', t - 0.2, t + 0.01);
        if (mNow > Math.max(0.03 / this.sens, this.preM * 1.5 + 0.01)) {
          this.state = 'recording';
          this.onConfirm(t);
          return;
        }
      }
      if (dt > 1.6) {
        this.state = 'cooldown';
        this.coolUntil = t + 0.3;
        this.onAbort(t);
      }
    }
  }

  // the recorder calls this when a clip has finished
  clipEnded(t) {
    this.state = 'cooldown';
    this.coolUntil = t + 1.0;
  }

  forceRecording(t) {
    this.state = 'recording';
    this.t0 = t;
  }
}
