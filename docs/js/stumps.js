// Finds the stumps in a still of the empty net, so the recorder can place the calibration
// marks itself. Goes on shape, not colour or brightness, because halls, nets, lighting and
// stumps all differ: three upright bars of equal height, evenly spaced, ending cleanly at
// the top (which is what sets them apart from net poles, door frames and legs). Copes with
// the phone tilted a little and the camera off to one side.
//
// findStumps(img, { pitchYards, distance }) where img is { data (RGBA), width, height }.
// Returns { near: {ok, base, top, score}, far: {ok, base, score} } with points as [x, y] in
// 0..1 of the picture; ok false when it isn't sure (the coach then taps instead).

const WORK = 1280;                  // long side worked at
const STUMP_H = 0.711, YARD = 0.9144;
const GAP = 0.097 / STUMP_H;        // middle-to-outer stump spacing / height (regulation)

export function findStumps(img, opts = {}) {
  const full = toWorking(img);
  const near = findNear(full);
  const far = near.ok ? findFar(full, near, opts) : { ok: false };
  const norm = p => p && [p[0] / full.W, p[1] / full.H];
  return {
    near: { ok: near.ok, base: norm(near.base), top: norm(near.top), score: near.score || 0, barBase: norm(near.barBase) },
    far: { ok: far.ok, base: norm(far.base), score: far.score || 0, height: far.Hf ? far.Hf / full.H : 0 },
  };
}

// ---------------------------------------------------------------------------------------
// images: three channels (brightness and two colour-difference channels), so a stump that
// differs from what's behind it in brightness OR colour stands out

function toWorking(img) {
  const s = WORK / Math.max(img.width, img.height);
  const W = Math.round(img.width * s), H = Math.round(img.height * s);
  const L = new Float32Array(W * H), A = new Float32Array(W * H), B = new Float32Array(W * H);
  const d = img.data, iw = img.width, ih = img.height;
  for (let y = 0; y < H; y++) {
    const sy = Math.min(ih - 1, Math.floor((y + 0.5) / s));
    for (let x = 0; x < W; x++) {
      const sx = Math.min(iw - 1, Math.floor((x + 0.5) / s));
      const k = (sy * iw + sx) * 4, r = d[k], g = d[k + 1], b = d[k + 2], i = y * W + x;
      L[i] = 0.299 * r + 0.587 * g + 0.114 * b;
      A[i] = 0.9 * (r - g);
      B[i] = 0.9 * (0.5 * (r + g) - b);
    }
  }
  return { W, H, ch: [L, A, B] };
}

function half(im) {
  const W = im.W >> 1, H = im.H >> 1;
  const ch = im.ch.map(src => {
    const o = new Float32Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = 2 * y * im.W + 2 * x;
      o[y * W + x] = 0.25 * (src[i] + src[i + 1] + src[i + im.W] + src[i + im.W + 1]);
    }
    return o;
  });
  return { W, H, ch };
}

// smooth down the columns (stumps are upright, so this keeps them and calms other texture)
function vsmooth(src, W, H, r, rect) {
  const [x0, y0, x1, y1] = rect;
  const o = new Float32Array(W * H);
  for (let x = x0; x < x1; x++) {
    let acc = 0, n = 0;
    for (let y = y0; y < Math.min(y1, y0 + r + 1); y++) { acc += src[y * W + x]; n++; }
    for (let y = y0; y < y1; y++) {
      o[y * W + x] = acc / n;
      const add = y + r + 1, sub = y - r;
      if (add < y1) { acc += src[add * W + x]; n++; }
      if (sub >= y0) { acc -= src[sub * W + x]; n--; }
    }
  }
  return o;
}

// "bar-ness": how much a pixel stands out from the pixels w to its left AND right, in the
// same direction (a thin upright bar, lighter or darker than both sides)
function ridge(im, widths, rect = null, smooth = 2) {
  const { W, H } = im;
  const [x0, y0, x1, y1] = (rect || [0, 0, W, H]).map((v, i) => Math.max(0, Math.min(i % 2 ? H : W, Math.round(v))));
  const R = new Float32Array(W * H);
  for (const src0 of im.ch) {
    const src = smooth ? vsmooth(src0, W, H, smooth, [x0, y0, x1, y1]) : src0;
    for (const w of widths) {
      for (let y = y0; y < y1; y++) {
        const row = y * W;
        for (let x = Math.max(x0, w); x < Math.min(x1, W - w); x++) {
          const i = row + x, c = src[i], d1 = c - src[i - w], d2 = c - src[i + w];
          let r = 0;
          if (d1 > 0 && d2 > 0) r = d1 < d2 ? d1 : d2;
          else if (d1 < 0 && d2 < 0) r = d1 > d2 ? -d1 : -d2;
          if (r > R[i]) R[i] = r;
        }
      }
    }
  }
  return R;
}

function dilateX(R, W, H) {
  const o = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 1; x < W - 1; x++) {
    const i = y * W + x; o[i] = Math.max(R[i - 1], R[i], R[i + 1]);
  }
  return o;
}

// column running sums: the total of R in column x between rows a and b in one step
function colSums(R, W, H) {
  const C = new Float32Array(W * (H + 1));
  for (let x = 0; x < W; x++) {
    let acc = 0;
    for (let y = 0; y < H; y++) { acc += R[y * W + x]; C[(y + 1) * W + x] = acc; }
  }
  return C;
}

// mean of R along a bar from (x, yb) up a height h, leaning t pixels sideways per pixel up,
// in K straight pieces
function barMean(C, W, H, x, yb, h, t, K = 3) {
  let s = 0, n = 0;
  for (let k = 0; k < K; k++) {
    const a = yb - h * (k + 1) / K, b = yb - h * k / K;
    const ya = Math.max(0, Math.round(a)), yb2 = Math.min(H, Math.round(b));
    if (yb2 <= ya) continue;
    const xx = Math.round(x + t * (yb - (a + b) / 2));
    if (xx < 0 || xx >= W) return 0;
    s += C[yb2 * W + xx] - C[ya * W + xx]; n += yb2 - ya;
  }
  return n ? s / n : 0;
}

// ---------------------------------------------------------------------------------------
// near stumps

const TILTS = [-0.06, -0.03, 0, 0.03, 0.06];

function findNear(full) {
  const im = half(full), { W, H } = im;
  const R = dilateX(ridge(im, [1, 2, 3, 4]), W, H);
  const C = colSums(R, W, H);
  // step 1: places where an upright bar starts (something below, nothing above), then how
  // far down it runs and how it leans
  const tops = [];
  const LEN = 14, UP = 10;
  for (let y = Math.max(UP + 2, Math.round(0.12 * H)); y < H - LEN - 40; y++) {
    for (let x = 3; x < W - 3; x++) {
      const below = (C[(y + 2 + LEN) * W + x] - C[(y + 2) * W + x]) / LEN;
      if (below < 7) continue;
      const above = (C[(y - 2) * W + x] - C[(y - 2 - UP) * W + x]) / UP;
      const v = below - 1.3 * above;
      if (v > 5) tops.push([v, x, y]);
    }
  }
  tops.sort((a, b) => b[0] - a[0]);
  const seeds = [];
  for (const tp of tops) {
    if (seeds.length >= 2500) break;
    if (seeds.some(q => Math.abs(q[1] - tp[1]) <= 2 && Math.abs(q[2] - tp[2]) <= 6)) continue;
    seeds.push(tp);
  }
  const cand = [];
  for (const [, x, yt] of seeds) {
    for (const t of TILTS) {
      // follow the bar down until it stops
      const xAt = y => Math.round(x - t * (y - yt));
      const p = y => { const xx = xAt(y); return xx < 1 || xx >= W - 1 || y >= H ? 0 : Math.max(R[y * W + xx - 1], R[y * W + xx], R[y * W + xx + 1]); };
      let ref = 0; for (let y = yt + 3; y < yt + 23; y++) ref += p(y); ref /= 20;
      if (ref < 7) continue;
      // allow short gaps (a line or lettering crossing behind the stumps)
      let y = yt + 23, run = 0;
      for (; y < Math.min(H - 1, yt + 0.42 * H); y++) {
        const v = (p(y - 1) + p(y) + p(y + 1)) / 3;
        if (v < 0.35 * ref) { if (++run >= Math.max(4, 0.12 * (y - yt))) { y -= run; break; } } else run = 0;
      }
      const h = y - yt;
      if (h < 40) continue;
      const ins = 0.05 * h;
      const m = barMean(C, W, H, x - t * (h - ins), y - ins, h - 2 * ins, t);
      const above = barMean(C, W, H, x + t * 0.06 * h, yt - 0.06 * h, 0.3 * h, t, 1);
      const sc = m - 1.2 * above;
      if (sc > 5) cand.push([sc, x - t * h, y, h, t]);
    }
  }
  for (const a of cand.slice()) for (const b of cand) {
    const [, xa, yba, ha, ta] = a, [, xb, ybb, hb2, tb] = b;
    const gap = (ybb - hb2) - yba;
    if (ta === tb && Math.abs(xa - xb) <= 2 && gap > 0 && gap < 0.2 * (ha + hb2)) {
      const h = ybb - (yba - ha), ins = 0.05 * h;
      const m = barMean(C, W, H, xb, ybb - ins, h - 2 * ins, tb);
      const above = barMean(C, W, H, xa + ta * ha, yba - ha - 0.06 * h, 0.3 * h, ta, 1);
      if (m - 1.2 * above > 5) cand.push([m - 1.2 * above, xb, ybb, h, tb]);
    }
  }
  cand.sort((a, b) => b[0] - a[0]);
  // step 2: of the strongest, which have two matching bars either side, evenly spaced,
  // with clear gaps between
  const kept = [], best = [];
  for (const c of cand) {
    if (kept.length >= 600) break;
    const [, x, yb, h] = c;
    if (kept.some(k => Math.abs(k[1] - x) <= 2 && Math.abs(k[2] - yb) <= 0.08 * h && Math.abs(k[3] / h - 1) < 0.1)) continue;
    kept.push(c);
  }
  for (const [sm, x, yb, h, t] of kept) {
    const ins = 0.05 * h, hh = h - 2 * ins, ybb = yb - ins;
    const side = dir => {
      let bestS = -1, bestD = 0;
      for (let d = Math.max(2, Math.floor(0.085 * h)); d <= Math.ceil(0.19 * h); d++) {
        const xs = x + dir * d;
        const m = barMean(C, W, H, xs, ybb, hh, t);
        const above = barMean(C, W, H, xs + t * h, yb - h - 0.06 * h, 0.3 * h, t, 1);
        const s = m - 1.2 * above;
        if (s > bestS) { bestS = s; bestD = d; }
      }
      return [bestS, bestD];
    };
    const [sl, dl] = side(-1), [sr, dr] = side(1);
    const mid = barMean(C, W, H, x, ybb, hh, t);
    if (Math.min(sl, sr) < 0.4 * sm) continue;
    if (Math.abs(dl - dr) > Math.max(1.5, 0.25 * (dl + dr) / 2)) continue;
    const d = (dl + dr) / 2;
    const gap = 0.5 * (barMean(C, W, H, x - d / 2, ybb, hh, t) + barMean(C, W, H, x + d / 2, ybb, hh, t));
    const bars = [sl, sm, sr];
    const ratio = d / h;   // spacing against height: regulation is about 0.136
    const ratioPen = Math.max(0, Math.abs(ratio - GAP) - 0.025) * 60;
    const score = 0.7 * Math.min(...bars) + 0.3 * (sl + sm + sr) / 3 - 0.35 * Math.max(0, gap - 0.5 * mid) - ratioPen;
    best.push({ score, x, yb, h, t, d });
  }
  if (!best.length) return { ok: false };
  best.sort((a, b) => b.score - a.score);
  // quick colour check before the careful look: the three bars the same colour, the gaps
  // between them not (a gap between two light stumps also looks like a dark bar)
  const colAlong = (x, yb, h, t) => { const v = [[], [], []];
    for (let y = Math.round(yb - 0.8 * h); y <= Math.round(yb - 0.2 * h); y += 2) {
      const xx = Math.round(x + t * (yb - y)); if (xx < 0 || xx >= W) continue;
      for (let k = 0; k < 3; k++) v[k].push(im.ch[k][y * W + xx]); }
    return v.map(a => a.sort((p, q) => p - q)[a.length >> 1] || 0); };
  const cd = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
  const passing = [];
  for (const b of best) {
    if (passing.length >= 4) break;
    const bc = [-1, 0, 1].map(k => colAlong(b.x + k * b.d, b.yb, b.h, b.t));
    const gc = [-0.5, 0.5].map(k => colAlong(b.x + k * b.d, b.yb, b.h, b.t));
    const same = Math.max(cd(bc[0], bc[1]), cd(bc[1], bc[2]), cd(bc[0], bc[2]));
    const stand = Math.min(...bc.map(c => Math.min(...gc.map(g => cd(c, g)))));
    if (stand >= 10 && same <= Math.max(35, 0.8 * stand)) passing.push(b);
  }
  const top = passing.map(b => refineNear(full, b)).filter(Boolean);
  if (!top.length) return { ok: false };
  top.sort((a, b) => b.score - a.score);
  const r = top[0];
  // sure enough? strong, and clearly ahead of anything elsewhere in the picture
  const other = top.find(o => Math.abs(o.top[0] - r.top[0]) > 0.3 * (r.base[1] - r.top[1]));
  r.ok = r.score > 20 && (!other || r.score > 1.25 * other.score);
  return r;
}

// at full size: exact middle of each stump, top, bottom of the bars, and any base block;
// then the checks that tell stumps from legs and poles: all three bars the same colour as
// each other, and different from what shows between and beside them
function refineNear(full, c) {
  const { W, H, ch } = full;
  const x = 2 * c.x, yb = 2 * c.yb, h = 2 * c.h, t = c.t, d = 2 * c.d;
  const sw = Math.max(2, Math.round(0.05 * h * 0.6));
  const rect = [x - d - 0.5 * h, yb - 1.5 * h, x + d + 0.5 * h, yb + 0.6 * h];
  const R = ridge(full, [sw - 1, sw, sw + 1].filter(w => w >= 1), rect, 1);
  const C = colSums(R, W, H);
  const colAt = (xx, y) => { xx = Math.round(xx); if (y < 0 || y >= H || xx < 1 || xx >= W - 1) return null;
    const i = y * W + xx; return [0, 1, 2].map(k => (ch[k][i - 1] + ch[k][i] + ch[k][i + 1]) / 3); };
  const cdist = (p, q) => (p && q ? Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) : 1e9);
  const medCol = (xFn, ya, yz) => { const v = [[], [], []];
    for (let y = Math.round(ya); y <= Math.round(yz); y++) { const q = colAt(xFn(y), y); if (q) for (let k = 0; k < 3; k++) v[k].push(q[k]); }
    return v[0].length ? v.map(a => a.sort((p, q) => p - q)[a.length >> 1]) : null; };
  const bars = [];
  for (const dir of [-1, 0, 1]) {
    let bx = x + dir * d, bm = -1;
    for (let dx = -3; dx <= 3; dx++) {
      const m = barMean(C, W, H, x + dir * d + dx, yb - 0.25 * h, 0.5 * h, t, 2);
      if (m > bm) { bm = m; bx = x + dir * d + dx; }
    }
    // fit this stump's own line (a thin stump needs its lean exactly, or a long one drifts off)
    const pts = [];
    for (let y = Math.round(yb - 0.85 * h); y <= Math.round(yb - 0.15 * h); y += 2) {
      const x0 = Math.round(bx + t * (yb - y)); let m = 0, mx = x0;
      for (let dx = -4; dx <= 4; dx++) { const xx = x0 + dx; if (xx < 1 || xx >= W - 1 || y < 0 || y >= H) continue; const v = R[y * W + xx]; if (v > m) { m = v; mx = xx; } }
      if (m > 0) pts.push([y, mx, m]);
    }
    let lt = t, lb = bx;
    if (pts.length >= 8) {
      const strong = pts.slice().sort((a, b) => a[2] - b[2])[pts.length >> 1][2] * 0.4;
      let use = pts.filter(q => q[2] >= strong);
      for (let it = 0; it < 2 && use.length >= 6; it++) {
        let sy = 0, sx = 0, syy = 0, sxy = 0; const n = use.length;
        for (const [y, x2] of use) { const u = yb - y; sy += u; sx += x2; syy += u * u; sxy += u * x2; }
        const den = n * syy - sy * sy; if (Math.abs(den) < 1e-6) break;
        lt = (n * sxy - sy * sx) / den; lb = (sx - lt * sy) / n;
        use = use.filter(([y, x2]) => Math.abs(x2 - (lb + lt * (yb - y))) <= 1.5);
      }
      if (Math.abs(lt - t) > 0.08) { lt = t; lb = bx; }
    }
    const xAt = y => lb + lt * (yb - y);
    const p = y => { const xx = Math.round(xAt(y)); if (y < 0 || y >= H || xx < 1 || xx >= W - 1) return 0;
      const i = y * W + xx; return Math.max(R[i - 1], R[i], R[i + 1]); };
    const mids = [];
    for (let y = Math.round(yb - 0.75 * h); y <= Math.round(yb - 0.25 * h); y++) mids.push(p(y));
    mids.sort((a, b) => a - b);
    const med = mids[mids.length >> 1];
    if (!(med > 4)) return null;
    const body = medCol(xAt, yb - 0.75 * h, yb - 0.25 * h);
    const lo = 0.35 * med;
    const sm = y => (p(y - 2) + p(y - 1) + p(y) + p(y + 1) + p(y + 2)) / 5;
    // part of this stump: stands out from its sides and is the stump's colour
    // how far the stump's own colour wanders along it (thin stumps pick up colour from
    // what's behind them, especially on grass or across a court line)
    const wander = [];
    for (let y = Math.round(yb - 0.75 * h); y <= Math.round(yb - 0.25 * h); y += 2) wander.push(cdist(colAt(xAt(y), y), body));
    wander.sort((a, b) => a - b);
    const tol = Math.max(22, 0.45 * Math.hypot(...body.map((v, k) => v - (medCol(y => xAt(y) - 2.5 * sw, yb - 0.75 * h, yb - 0.25 * h) || body)[k])),
      2 * (wander[Math.floor(wander.length * 0.9)] || 0));
    // closer to the stump's colour than to what's either side of it at that height
    const isBar = y => {
      if (sm(y) < lo) return false;
      const q = colAt(xAt(y), y), db = cdist(q, body);
      if (db <= tol) return true;
      return db < 0.8 * Math.min(cdist(q, colAt(xAt(y) - 2.5 * sw, y)), cdist(q, colAt(xAt(y) + 2.5 * sw, y)));
    };
    // gaps are allowed (a line crossing behind, a logo sticker, a scuff), but only if the
    // stump's colour carries on beyond them
    const gapUp = Math.max(4, Math.round(0.2 * h)), gapDown = Math.max(4, Math.round(0.1 * h));
    let ytop = Math.round(yb - 0.5 * h);
    for (let run = 0; ytop > yb - 1.6 * h; ytop--) { if (!isBar(ytop)) { if (++run >= gapUp) { ytop += run; break; } } else run = 0; }
    let ybot = Math.round(yb - 0.5 * h);
    for (let run = 0; ybot < Math.min(H - 3, yb + 0.5 * h); ybot++) { if (!isBar(ybot)) { if (++run >= gapDown) { ybot -= run; break; } } else run = 0; }
    bars.push({ x: lb, t: lt, top: ytop, bot: ybot, med, body });
  }
  const medOf = a => a.slice().sort((p, q) => p - q)[a.length >> 1];
  // marks only ever make a stump look shorter, so take the highest top another stump agrees with
  const barBot = medOf(bars.map(b => b.bot));
  const tops = bars.map(b => b.top).sort((p, q) => p - q);
  const tolT = 0.25 * (barBot - tops[1]);
  const top = tops[1] - tops[0] <= tolT ? tops[0] : tops[1];
  const hb = barBot - top;
  if (hb < 0.5 * h || hb > 1.6 * h) return null;
  // colour checks
  const ya = top + 0.15 * hb, yz = barBot - 0.15 * hb;
  const sp = (bars[2].x - bars[0].x) / 2;
  const tt = [bars[0].t, bars[1].t, bars[2].t].sort((p, q) => p - q)[1];
  const lean = (x0) => y => x0 + tt * (yb - y);
  const between = [medCol(lean((bars[0].x + bars[1].x) / 2), ya, yz), medCol(lean((bars[1].x + bars[2].x) / 2), ya, yz),
    medCol(lean(bars[0].x - 0.5 * sp), ya, yz), medCol(lean(bars[2].x + 0.5 * sp), ya, yz)].filter(Boolean);
  const same = Math.max(cdist(bars[0].body, bars[1].body), cdist(bars[1].body, bars[2].body), cdist(bars[0].body, bars[2].body));
  const stand = Math.min(...bars.map(b => Math.min(...between.map(g => cdist(b.body, g)))));
  if (stand < 14 || same > Math.max(28, 0.7 * stand)) return null;
  const spread = Math.max(...bars.map(b => b.top)) - Math.min(...bars.map(b => b.top));
  let score = c.score * Math.min(1.3, stand / 40) * (1 - Math.min(0.6, same / Math.max(stand, 1) * 0.5)) - Math.max(0, spread - 0.06 * hb) * 0.3;
  // base block (spring stumps' sockets and plate): floor level is partway down the block
  let base = baseBlock(full, bars, barBot, hb);
  // the spacing between the stumps gives a second, base-free idea of their size (9-inch
  // wicket); when the two roughly agree, split the difference
  const bySpacing = sp * STUMP_H / 0.097, byFloor = base - top;
  if (bySpacing > 0 && Math.abs(byFloor / bySpacing - 1) <= 0.12) base = Math.round(top + (byFloor + bySpacing) / 2);
  const mxAt = y => bars[1].x + bars[1].t * (yb - y);
  return { score, top: [mxAt(top), top], base: [mxAt(base), base], barBase: [mxAt(barBot), barBot], h: base - top, t: tt, spacing: sp, body: bars[1].body };
}

function baseBlock(full, bars, barBot, hb) {
  const { W, H, ch } = full;
  const xl = Math.max(0, Math.round(bars[0].x - 0.12 * hb)), xr = Math.min(W - 1, Math.round(bars[2].x + 0.12 * hb));
  const rowCol = y => { const o = [0, 0, 0]; y = Math.max(0, Math.min(H - 1, y));
    for (let x = xl; x <= xr; x++) for (let c = 0; c < 3; c++) o[c] += ch[c][y * W + x];
    return o.map(v => v / (xr - xl + 1)); };
  const bandCol = (a, b) => { const rows = []; for (let y = a; y < b; y++) rows.push(rowCol(y));
    return [0, 1, 2].map(c => rows.map(r => r[c]).sort((p, q) => p - q)[rows.length >> 1]); };
  const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
  const E = y => dist(rowCol(y + 2), rowCol(y - 2));
  const y0 = barBot + 3, y1 = Math.min(H - 8, Math.round(barBot + 0.4 * hb));
  const fa = Math.min(H - 2, Math.round(barBot + 0.45 * hb)), fb = Math.min(H - 1, Math.round(barBot + 0.6 * hb));
  if (y1 <= y0 + 2 || fb <= fa + 2) return barBot;
  const floor = bandCol(fa, fb), block = bandCol(barBot + 1, barBot + 5);
  if (dist(floor, block) < 15) return barBot;      // no block: the stumps go straight into the floor
  // the first strong edge (going down) below which it looks like the floor, not the block
  for (let y = y0; y <= y1; y++) {
    const e = E(y);
    if (e < 0.35 * dist(floor, block) || e < E(y - 1) || e < E(y + 1)) continue;
    const below = bandCol(y + 3, y + 7);
    if (dist(below, floor) < dist(below, block)) return Math.round(barBot + 0.6 * (y - barBot));
  }
  return barBot;
}

// ---------------------------------------------------------------------------------------
// far stumps: a small stumps-shaped patch above the near ones, at the size the near stumps
// (and the tripod distance, if entered) predict

function findFar(full, near, opts) {
  const { W, H } = full;
  const Hn = near.h, L = (opts.pitchYards || 22) * YARD;
  let rmin = 0.07, rmax = 0.42;
  // with the tape distance the size is known closely (a tripod off to one side makes the tape
  // a little longer than the straight-back distance, so allow more below than above)
  if (opts.distance >= 0.5) { const r = opts.distance / (opts.distance + L); rmin = 0.8 * r; rmax = 1.12 * r; }
  const hMin = Math.max(10, rmin * Hn), hMax = Math.max(hMin + 2, rmax * Hn);
  const xc = near.base[0];
  const x0 = Math.max(2, Math.round(xc - 0.4 * W)), x1 = Math.min(W - 3, Math.round(xc + 0.4 * W));
  const y0 = Math.max(2, Math.round(0.06 * H)), y1 = Math.min(H - 2, Math.round(near.top[1] + 0.2 * Hn));
  const R = ridge(full, [1, 2], [x0 - 3, Math.max(0, y0 - Math.round(hMax * 1.5)), x1 + 3, y1 + 2], 1);
  // summed-area table for rectangle means
  const S = new Float64Array((W + 1) * (H + 1));
  for (let y = 0; y < H; y++) { let acc = 0; for (let x = 0; x < W; x++) { acc += R[y * W + x]; S[(y + 1) * (W + 1) + x + 1] = S[y * (W + 1) + x + 1] + acc; } }
  const nearBox = [near.top[0] - 0.4 * Hn, near.top[1] - 0.1 * Hn, near.top[0] + 0.4 * Hn, near.base[1]];
  const W1 = W + 1;
  const found = [];
  for (let hf = hMin; hf <= hMax; hf *= 1.07) {
    const half = Math.max(2.5, 0.16 * hf), bw = Math.max(1, 0.06 * hf), sp = Math.max(1.5, GAP * hf);
    // whole-pixel offsets from (x, yb) for every strip, worked out once per size
    const R0 = (a, b) => [Math.round(a), Math.round(b)];
    const [i0, i1] = R0(-hf + 0.08 * hf, -0.08 * hf);
    const [ab0, ab1] = R0(-hf - 0.45 * hf, -hf - 0.06 * hf);
    const three = sp >= 3;
    const strips = three ? [R0(-sp - bw, -sp + bw + 1), R0(-bw, bw + 1), R0(sp - bw, sp + bw + 1)] : [R0(-half, half + 1)];
    const gapsX = three ? [R0(-sp / 2 - bw / 2, -sp / 2 + bw / 2 + 1), R0(sp / 2 - bw / 2, sp / 2 + bw / 2 + 1)] : [];
    const aboveX = R0(-half, half + 1), leftX = R0(-half - 0.35 * hf, -half - 1), rightX = R0(half + 2, half + 0.35 * hf + 1);
    const minDx = Math.min(leftX[0], strips[0][0]), maxDx = Math.max(rightX[1], strips[strips.length - 1][1]);
    // only where a real camera could put them: 0.7–3.2 m up, up to 2.5 m to the side
    const k = Hn * (1 - hf / Hn) / STUMP_H;
    const ya = Math.round(Math.max(y0, -ab0 + 1, near.base[1] - 3.2 * k)), yz = Math.round(Math.min(y1, H - 1, near.base[1] - 0.7 * k));
    const xa = Math.round(Math.max(x0, -minDx + 1, near.base[0] - 2.5 * k)), xz = Math.round(Math.min(x1, W - maxDx - 1, near.base[0] + 2.5 * k));
    const step = Math.max(1, Math.round(hf / 28));
    const m = (dx, yA, yB, x, yb) => {   // mean over a strip
      const xA = x + dx[0], xB = x + dx[1], a = (yb + yA) * W1, b = (yb + yB) * W1;
      return (S[b + xB] - S[a + xB] - S[b + xA] + S[a + xA]) / ((xB - xA) * (yB - yA));
    };
    for (let yb = ya; yb <= yz; yb += step) {
      for (let x = xa; x <= xz; x += step) {
        if (x > nearBox[0] && x < nearBox[2] && yb > nearBox[1] && yb - hf < nearBox[3]) continue;
        let bars = 0;
        for (const st of strips) bars += m(st, i0, i1, x, yb);
        bars /= strips.length;
        if (bars < 6) continue;
        const above = m(aboveX, ab0, ab1, x, yb), left = m(leftX, i0, i1, x, yb), right = m(rightX, i0, i1, x, yb);
        const gaps = three ? 0.5 * (m(gapsX[0], i0, i1, x, yb) + m(gapsX[1], i0, i1, x, yb)) : 0;
        const sc = bars - 0.5 * gaps - 0.9 * Math.max(above, 0.5 * (left + right), 0.75 * Math.max(left, right));
        if (sc > 3) found.push({ score: sc, x, yb, hf });
      }
    }
  }
  if (!found.length) return { ok: false };
  found.sort((a, b) => b.score - a.score);
  const distinct = [];
  for (const f of found) {
    if (distinct.length >= 12) break;
    if (distinct.some(q => Math.abs(q.x - f.x) < 0.35 * q.hf && Math.abs(q.yb - f.yb) < 0.4 * q.hf)) continue;
    distinct.push(f);
  }
  // a closer look at each: three thin bars of one colour with the background showing between,
  // and a camera position that's typical (bonus), and the same colour as the near set (bonus)
  const checked = distinct.map(f => ({ ...f, final: checkFar(full, R, f, near) })).filter(f => f.final > 0);
  if (!checked.length) return { ok: false };
  checked.sort((a, b) => b.final - a.final);
  const b = checked[0], nxt = checked[1];
  const ok = b.final > 4 && (!nxt || b.final > 1.3 * nxt.final);
  return { ok, base: [b.x, b.yb], score: b.final, Hf: b.hf, second: nxt && nxt.final };
}

function checkFar(full, R, f, near) {
  const { W, H, ch } = full;
  const { x, yb, hf } = f;
  const sp = GAP * hf, yt = yb - hf;
  const colAt = (xx, y) => { xx = Math.round(xx); y = Math.round(y); if (y < 0 || y >= H || xx < 0 || xx >= W) return null;
    const i = y * W + xx; return [ch[0][i], ch[1][i], ch[2][i]]; };
  const cdist = (p, q) => (p && q ? Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) : 1e9);
  const medCol = (xx) => { const v = [[], [], []];
    for (let y = Math.round(yt + 0.15 * hf); y <= Math.round(yb - 0.15 * hf); y++) { const q = colAt(xx, y); if (q) for (let k = 0; k < 3; k++) v[k].push(q[k]); }
    return v[0].length ? v.map(a => a.sort((p, q) => p - q)[a.length >> 1]) : null; };
  const ridgeMean = (xx, a, b) => { let s = 0, n = 0; xx = Math.round(xx);
    for (let y = Math.round(a); y <= Math.round(b); y++) { if (y < 0 || y >= H || xx < 1 || xx >= W - 1) continue; const i = y * W + xx; s += Math.max(R[i - 1], R[i], R[i + 1]); n++; }
    return n ? s / n : 0; };
  let score = f.score;
  if (sp >= 3) {
    // find each bar exactly (within a pixel and a half)
    const xs = [-1, 0, 1].map(k => { let bx = x + k * sp, bm = -1;
      for (let dx = -1.5; dx <= 1.5; dx += 0.5) { const m = ridgeMean(x + k * sp + dx, yt + 0.1 * hf, yb - 0.1 * hf); if (m > bm) { bm = m; bx = x + k * sp + dx; } }
      return [bx, bm]; });
    const ms = xs.map(q => q[1]);
    if (Math.min(...ms) < 0.4 * Math.max(...ms)) score *= 0.75;
    const above = Math.max(...xs.map(([bx]) => ridgeMean(bx, yt - 0.4 * hf, yt - 0.06 * hf)));
    if (above > 0.6 * Math.min(...ms)) score *= 0.6;
    const bc = xs.map(([bx]) => medCol(bx));
    const gc = [medCol((xs[0][0] + xs[1][0]) / 2), medCol((xs[1][0] + xs[2][0]) / 2), medCol(xs[0][0] - sp), medCol(xs[2][0] + sp)].filter(Boolean);
    const same = Math.max(cdist(bc[0], bc[1]), cdist(bc[1], bc[2]), cdist(bc[0], bc[2]));
    const stand = Math.min(...bc.map(c => Math.min(...gc.map(g => cdist(c, g)))));
    // at this size colour is mostly blur and compression, so it only nudges
    score *= Math.min(1.25, 0.85 + stand / 80) * (same > Math.max(40, 1.2 * stand) ? 0.85 : 1);
    if (near.body) {
      // the same kind of stumps as the near set? (compare colour, allowing for the light)
      const nb = near.body, fb = bc[1], nl = Math.max(nb[0], 1), fl = Math.max(fb[0], 1);
      const d = Math.hypot((nb[1] / nl - fb[1] / fl) * 150, (nb[2] / nl - fb[2] / fl) * 150);
      if (d < 25) score *= 1.25;
    }
  }
  // typical camera: 1.1–2.4 m up, within about 1.2 m of the middle
  const rho = hf / near.h;
  const camH = STUMP_H * (near.base[1] - yb) / (near.h * (1 - rho));
  const xoff = STUMP_H * (near.base[0] - x) / (near.h * (1 - rho));
  if (camH >= 1.1 && camH <= 2.4) score *= 1.15;
  if (Math.abs(xoff) <= 1.2) score *= 1.15;
  return score;
}
