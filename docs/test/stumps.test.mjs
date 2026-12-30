// Checks the stump finder on pictures it draws itself (no club footage goes in this repo):
// stumps of different colours, sizes, positions and tilts, with and without a base, on a
// noisy floor with distracting lines and a pole, plus a picture with no stumps at all.
import assert from 'node:assert/strict';
import { findStumps } from '../js/stumps.js';

const W = 720, H = 1280;
let seed = 1;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

function picture({ floor, col, x, yb, h, roll = 0, plate = null, far = null, pole = true, stumps = true }) {
  const d = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x2 = 0; x2 < W; x2++) {
    const i = (y * W + x2) * 4, n = (rnd() - 0.5) * 24, wall = y < 0.45 * H;
    const c = wall ? [floor[0] * 0.8 + 30, floor[1] * 0.8 + 30, floor[2] * 0.8 + 30] : floor;
    d[i] = c[0] + n; d[i + 1] = c[1] + n; d[i + 2] = c[2] + n; d[i + 3] = 255;
  }
  const put = (x2, y, c, a = 1) => { if (x2 < 0 || x2 >= W || y < 0 || y >= H) return; const i = (y * W + x2) * 4; for (let k = 0; k < 3; k++) d[i + k] = d[i + k] * (1 - a) + c[k] * a; };
  // court lines and a long pole as distractions
  for (const ly of [0.62, 0.95]) for (let x2 = 0; x2 < W; x2++) for (let t = 0; t < 4; t++) put(x2, Math.round(ly * H) + t, [235, 235, 235]);
  if (pole) for (let y = 80; y < H - 60; y++) for (let t = 0; t < 7; t++) put(60 + t, y, [200, 200, 200]);
  const wicket = (cx, ybase, hh, colour, withPlate) => {
    const sp = 0.136 * hh, w = Math.max(2, 0.05 * hh), lean = Math.tan(roll);
    let top = ybase - hh, bot = ybase;
    if (withPlate) {
      const ph = 0.09 * hh;
      for (let y = Math.round(ybase - 0.05 * hh); y < ybase + 0.06 * hh; y++) for (let x2 = Math.round(cx - 0.24 * hh); x2 < cx + 0.24 * hh; x2++) put(x2, y, withPlate);
      bot = ybase - ph;
    }
    for (const k of [-1, 0, 1]) for (let y = Math.round(top); y < bot; y++) {
      const xc = cx + k * sp + lean * (ybase - y);
      for (let x2 = Math.floor(xc - w / 2 - 1); x2 <= Math.ceil(xc + w / 2 + 1); x2++) {
        const u = (x2 - xc) / (w / 2); if (Math.abs(u) > 1.2) continue;
        const a = Math.max(0, Math.min(1, (1.2 - Math.abs(u)) * 2)), shade = 0.6 + 0.4 * Math.cos(Math.min(1, Math.abs(u)) * Math.PI / 2);
        put(x2, y, colour.map(v => v * shade), a);
      }
    }
  };
  if (stumps) {
    wicket(x, yb, h, col, plate);
    if (far) wicket(far.x, far.yb, far.h, far.col || col, null);
  }
  return { data: d, width: W, height: H };
}

const cases = [
  { name: 'yellow on blue, centred', floor: [120, 150, 190], col: [240, 200, 40], x: 360, yb: 1050, h: 200, far: { x: 400, yb: 690, h: 33 } },
  { name: 'wood on green, off to the left', floor: [70, 120, 60], col: [215, 170, 120], x: 230, yb: 1000, h: 170, far: { x: 330, yb: 620, h: 30 } },
  { name: 'white on grey, tilted, with a base', floor: [110, 110, 115], col: [240, 240, 240], x: 470, yb: 1080, h: 230, roll: 0.04, plate: [40, 40, 40] },
  { name: 'orange on beige, small', floor: [190, 170, 140], col: [240, 120, 20], x: 380, yb: 1100, h: 120 },
  { name: 'blue on dark floor, big, with a base', floor: [60, 55, 50], col: [40, 120, 220], x: 330, yb: 1120, h: 320, roll: -0.03, plate: [40, 120, 220] },
];
for (const c of cases) {
  const r = findStumps(picture(c), { pitchYards: 22, distance: 4 });
  assert.ok(r.near.ok, `${c.name}: near stumps found`);
  const topY = r.near.top[1] * H, topX = r.near.top[0] * W;
  const lean = Math.tan(c.roll || 0);
  assert.ok(Math.abs(topY - (c.yb - c.h)) <= 5, `${c.name}: top ${topY.toFixed(0)} vs ${c.yb - c.h}`);
  assert.ok(Math.abs(topX - (c.x + lean * c.h)) <= 5, `${c.name}: top x ${topX.toFixed(0)} vs ${(c.x + lean * c.h).toFixed(0)}`);
  const hgt = (r.near.base[1] - r.near.top[1]) * H;
  assert.ok(Math.abs(hgt / c.h - 1) <= 0.08, `${c.name}: height ${hgt.toFixed(0)} vs ${c.h}`);
  if (c.far && r.far.ok) {
    assert.ok(Math.abs(r.far.base[0] * W - c.far.x) <= 8 && Math.abs(r.far.base[1] * H - c.far.yb) <= 8, `${c.name}: far stumps where drawn`);
  }
  console.log('ok', c.name, `top ${topY.toFixed(0)}, height ${hgt.toFixed(0)} of ${c.h}`, r.far.ok ? 'far found' : 'far left to tap');
}
const none = findStumps(picture({ floor: [120, 150, 190], stumps: false }), { pitchYards: 22, distance: 4 });
assert.ok(!none.near.ok, 'no stumps claimed in an empty picture');
console.log('ok empty picture: nothing claimed');
console.log('all stump finder checks passed');
