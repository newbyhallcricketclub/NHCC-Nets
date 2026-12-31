// The ball's flight on a virtual pitch you can turn with a finger, like Fulltrack's 3D view.
// A small renderer of its own (a pitch, six stumps and one path don't need a 3D library):
// perspective camera orbiting the pitch, drawn back to front on a canvas.
//
// open3D(ball, { pitchM, title, hand }) shows it full screen. ball.path3d is the fitted flight
// from processing; older clips without it get an approximate path from release, bounce and speed.
// With the batter's hand known, the sides are named off and leg; the batter's wicket shows
// whether the ball would have hit it.

import { LENGTH_ZONES, zoneFor } from './lengths.js';
import { atStumps, WICKET_HALF, BAILS_TOP } from './batting.js';

const STUMP_H = 0.711, STUMP_X = 0.097, STUMP_W = 0.036, BALL_R = 0.036;
const NEAR = 0.15;

// ---------------------------------------------------------------------------------------
// the flight as points [x across, height, d down the pitch]

export function flightPoints(ball, L) {
  const f = ball && ball.path3d;
  if (f && Array.isArray(f.pts) && f.pts.length > 3) return { pts: f.pts, from: f.from || 0, bounce: f.bounce, seen: f.seen, dt: f.dt || 0.01, estimated: false };
  // older clips: a simple arc from the hand to the bounce at the measured speed, then off the pitch
  if (!ball || !ball.bounce) return null;
  const r = ball.release || { x: ball.bounce.x, height: 2.0, d: 1.4 };
  const bx = ball.bounce.x, bd = ball.bounce.d != null ? ball.bounce.d : L - ball.bounce.from_batter_stumps;
  const v = (ball.speed_mph || 60) * 0.44704 * 0.95;
  const S = Math.hypot(bd - r.d, bx - r.x), T = S / v, g = 9.81;
  const vy = (0.5 * g * T * T - r.height) / T, dt = 0.01;
  const pts = [];
  for (let t = 0; t < T; t += dt) { const k = t / T; pts.push([r.x + (bx - r.x) * k, Math.max(0, r.height + vy * t - 0.5 * g * t * t), r.d + (bd - r.d) * k]); }
  pts.push([bx, 0, bd]);
  const bounce = pts.length - 1;
  const up = 0.5 * Math.abs(vy - g * T), along = 0.88 * v * (bd - r.d) / S, side = 0.88 * v * (bx - r.x) / S;
  for (let t = dt; t < 0.8; t += dt) {
    const y = up * t - 0.5 * g * t * t, d = bd + along * t;
    if (y < 0 || d > L + 0.3) break;
    pts.push([bx + side * t, y, d]);
  }
  return { pts, from: 0, bounce, seen: bounce, dt, estimated: true };
}

// ---------------------------------------------------------------------------------------
// camera: orbits a target point; yaw 0 looks down the pitch from behind the bowler

const V = {
  sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  norm: a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; },
};

export function makeCamera(view, W, H) {
  const { yaw, pitch, dist, target } = view;
  const eye = [target[0] + dist * Math.sin(yaw) * Math.cos(pitch), target[1] + dist * Math.sin(pitch), target[2] - dist * Math.cos(yaw) * Math.cos(pitch)];
  const f = V.norm(V.sub(target, eye));
  // world x is + to the right as the bowler sees it (as in the camera picture), so screen
  // right from behind the bowler is +x: right = up × forward, up = forward × right
  const r = V.norm(V.cross([0, 1, 0], f));
  const u = V.cross(f, r);
  const F = 0.62 * Math.max(W, H * 0.75);
  // world [x across, height, d] -> camera space [right, up, forward]
  const toCam = p => { const v = V.sub([p[0], p[1], p[2]], eye); return [V.dot(v, r), V.dot(v, u), V.dot(v, f)]; };
  const toScreen = c => [W / 2 + F * c[0] / c[2], H / 2 - F * c[1] / c[2]];
  return { eye, toCam, toScreen, F };
}

// clip a polygon (camera space) to in front of the camera
function clipNear(poly) {
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const ain = a[2] >= NEAR, bin = b[2] >= NEAR;
    if (ain) out.push(a);
    if (ain !== bin) { const t = (NEAR - a[2]) / (b[2] - a[2]); out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, NEAR]); }
  }
  return out;
}

// ---------------------------------------------------------------------------------------
// drawing


function drawScene(g, W, H, view, flight, L, progress, extra = {}) {
  const cam = makeCamera(view, W, H);
  const C = p => cam.toCam(p);
  const poly = (pts3, fill, stroke, lw) => {
    const cp = clipNear(pts3.map(C)); if (cp.length < 3) return;
    g.beginPath(); cp.forEach((c, i) => { const s = cam.toScreen(c); i ? g.lineTo(s[0], s[1]) : g.moveTo(s[0], s[1]); }); g.closePath();
    if (fill) { g.fillStyle = fill; g.fill(); }
    if (stroke) { g.strokeStyle = stroke; g.lineWidth = lw || 1; g.stroke(); }
  };
  const line = (a, b, style, lw, dash) => {
    let ca = C(a), cb = C(b);
    if (ca[2] < NEAR && cb[2] < NEAR) return;
    if (ca[2] < NEAR || cb[2] < NEAR) { const t = (NEAR - ca[2]) / (cb[2] - ca[2]); const m = [ca[0] + (cb[0] - ca[0]) * t, ca[1] + (cb[1] - ca[1]) * t, NEAR]; if (ca[2] < NEAR) ca = m; else cb = m; }
    const sa = cam.toScreen(ca), sb = cam.toScreen(cb);
    g.strokeStyle = style; g.lineWidth = lw; g.setLineDash(dash || []); g.beginPath(); g.moveTo(sa[0], sa[1]); g.lineTo(sb[0], sb[1]); g.stroke(); g.setLineDash([]);
  };
  // sky and ground
  const sky = g.createLinearGradient(0, 0, 0, H); sky.addColorStop(0, '#0a1a38'); sky.addColorStop(1, '#16335f');
  g.fillStyle = sky; g.fillRect(0, 0, W, H);
  poly([[-60, 0, -40], [60, 0, -40], [60, 0, L + 40], [-60, 0, L + 40]], '#1b4d33');
  // the pitch, its length patches and creases; the patch the ball pitched in lights up as it lands
  poly([[-1.6, 0, -3], [1.6, 0, -3], [1.6, 0, L + 3], [-1.6, 0, L + 3]], '#2e8a57');
  const landed = flight && Math.floor(progress * (flight.pts.length - 1)) >= flight.bounce;
  const hit = flight && landed ? zoneFor(L - flight.pts[flight.bounce][2]) : null;
  for (const z of LENGTH_ZONES) {
    const on = z === hit;
    poly([[-1.6, 0, L - z.to], [1.6, 0, L - z.to], [1.6, 0, L - z.from], [-1.6, 0, L - z.from]],
      `rgba(${z.rgb},${on ? 0.5 : 0.16})`, on ? '#ffffff' : null, on ? 2 : 0);
  }
  const cw = Math.max(1, Math.min(3, cam.F / 400));
  for (const d of [0, L]) line([-1.32, 0, d], [1.32, 0, d], '#ffffffdd', cw);
  for (const d of [1.22, L - 1.22]) line([-1.6, 0, d], [1.6, 0, d], '#ffffffdd', cw);
  for (const x of [-1.32, 1.32]) { line([x, 0, -1.22], [x, 0, 1.22], '#ffffffaa', cw); line([x, 0, L - 1.22], [x, 0, L + 1.22], '#ffffffaa', cw); }
  // stump-to-stump strip
  poly([[-0.1143, 0, 0], [0.1143, 0, 0], [0.1143, 0, L], [-0.1143, 0, L]], 'rgba(79,132,255,.28)');
  // the patches' names beside the pitch
  g.textAlign = 'center';
  for (const z of LENGTH_ZONES) {
    const c = C([2.05, 0, L - (z.from + z.to) / 2]);
    if (c[2] <= NEAR) continue;
    const sp = cam.toScreen(c);
    if (sp[0] < -40 || sp[0] > W + 40 || sp[1] < 0 || sp[1] > H) continue;
    const on = z === hit;
    // only label patches big enough on screen to read (always the one it pitched in)
    const e0 = C([1.6, 0, L - z.from]), e1 = C([1.6, 0, L - z.to]);
    if (!on && (e0[2] <= NEAR || e1[2] <= NEAR || Math.hypot(...[0, 1].map(k => cam.toScreen(e0)[k] - cam.toScreen(e1)[k])) < 18)) continue;
    g.font = `${on ? 700 : 500} ${on ? 14 : 12}px "Fira Sans", system-ui, sans-serif`;
    g.fillStyle = on ? '#ffffff' : 'rgba(255,255,255,.62)';
    g.fillText(z.name, sp[0], sp[1] + 4);
  }
  // which end is which, so you can tell after turning it round
  g.font = '500 12px "Fira Sans", system-ui, sans-serif'; g.textAlign = 'center'; g.fillStyle = '#ffffffb3';
  for (const [d, text] of [[-2.2, 'Bowler’s end'], [L + 2.2, 'Batter’s end']]) {
    const c = C([0, 0, d]);
    if (c[2] > NEAR) { const sp = cam.toScreen(c); if (sp[0] > -50 && sp[0] < W + 50 && sp[1] > 0 && sp[1] < H) g.fillText(text, sp[0], sp[1] + 4); }
  }
  // off side and leg side at the batter's end (off is the bowler's left for a right-hander)
  if (extra.hand) {
    g.font = '500 12px "Fira Sans", system-ui, sans-serif'; g.fillStyle = '#ffffffb3';
    const offX = extra.hand === 'left' ? 1 : -1;
    // out wide in the bowler's half, clear of the length names; only when far enough apart to read
    const at = [[offX * 2.5, 'Off side'], [-offX * 2.5, 'Leg side']].map(([x, text]) => [C([x, 0, 5]), text]);
    if (at.every(([c]) => c[2] > NEAR)) {
      const sps = at.map(([c]) => cam.toScreen(c));
      if (Math.hypot(sps[0][0] - sps[1][0], sps[0][1] - sps[1][1]) > 90)
        at.forEach(([, text], k) => { const sp = sps[k]; if (sp[0] > -50 && sp[0] < W + 50 && sp[1] > 0 && sp[1] < H) g.fillText(text, sp[0], sp[1] + 4); });
    }
  }
  if (!flight) return;
  const P = flight.pts, n = P.length;
  const upto = Math.max(1, Math.min(n - 1, Math.floor(progress * (n - 1))));
  const cross = extra.verdict ? P.findIndex(q => q[2] >= L) : -1;
  const passed = cross > 0 && upto >= cross;
  // shadow on the ground and the bounce mark
  for (let i = 0; i < upto; i++) line([P[i][0], 0, P[i][2]], [P[i + 1][0], 0, P[i + 1][2]], 'rgba(0,0,0,.28)', Math.max(1.5, cw * 1.2));
  if (upto >= flight.bounce) {
    const [bx, , bd] = P[flight.bounce], ring = [];
    for (let a = 0; a < 24; a++) ring.push([bx + 0.16 * Math.cos(a / 24 * 2 * Math.PI), 0.001, bd + 0.16 * Math.sin(a / 24 * 2 * Math.PI)]);
    poly(ring, 'rgba(255,255,255,.35)', '#ffffff', 1.5);
  }
  // things that stand up, drawn far to near: stumps, path pieces, the ball
  const items = [];
  for (const d of [0, L]) for (const x of [-STUMP_X, 0, STUMP_X]) {
    const c0 = C([x, 0, d]), c1 = C([x, STUMP_H, d]);
    items.push({ z: (c0[2] + c1[2]) / 2, draw: () => {
      if (c0[2] < NEAR || c1[2] < NEAR) return;
      const s0 = cam.toScreen(c0), s1 = cam.toScreen(c1);
      g.strokeStyle = '#ffc915'; g.lineCap = 'round'; g.lineWidth = Math.max(1.5, cam.F * STUMP_W / c0[2]);
      g.beginPath(); g.moveTo(s0[0], s0[1]); g.lineTo(s1[0], s1[1]); g.stroke(); g.lineCap = 'butt';
    } });
  }
  for (const d of [0, L]) {
    const c = C([0, STUMP_H + 0.01, d]);
    items.push({ z: c[2] - 0.01, draw: () => line([-STUMP_X - 0.02, STUMP_H + 0.01, d], [STUMP_X + 0.02, STUMP_H + 0.01, d], '#ffd84d', Math.max(1.2, cam.F * 0.018 / Math.max(c[2], NEAR))) });
  }
  // the batter's wicket as a target: where a ball would have to pass to hit it. Lights up
  // yellow when the ball gets there and would have hit, with a ring where it passed.
  if (extra.verdict) {
    const v = extra.verdict, hw = WICKET_HALF + 0.036, top = BAILS_TOP + 0.036;
    const win = [[-hw, 0, L], [hw, 0, L], [hw, top, L], [-hw, top, L]];
    const cz = C([0, top / 2, L])[2];
    items.push({ z: cz + 0.03, draw: () => poly(win, passed && v.hitting ? 'rgba(255,201,21,.42)' : 'rgba(255,255,255,.10)',
      passed ? (v.hitting ? '#ffc915' : '#ffffffaa') : '#ffffff55', passed ? 2 : 1) });
    if (passed) {
      const ring = [];
      for (let a = 0; a < 20; a++) ring.push([v.x + 0.06 * Math.cos(a / 20 * 2 * Math.PI), Math.max(0.005, v.height) + 0.06 * Math.sin(a / 20 * 2 * Math.PI), L]);
      items.push({ z: cz - 0.03, draw: () => poly(ring, null, v.hitting ? '#ffffff' : '#ff8a80', 2.5) });
    }
  }
  for (let i = 0; i < upto; i++) {
    const a = P[i], b = P[i + 1], ca = C(a), cb = C(b), z = (ca[2] + cb[2]) / 2;
    const est = i < flight.from || (i >= flight.seen && (i >= flight.bounce || flight.estimated));
    items.push({ z, draw: () => {
      const w = Math.max(2.2, Math.min(14, cam.F * BALL_R * 1.4 / Math.max(z, NEAR)));
      g.lineCap = 'round';
      line(a, b, est ? 'rgba(255,80,70,.55)' : '#ff3b30', w, est ? [w * 1.2, w * 1.4] : null);
      g.lineCap = 'butt';
    } });
  }
  const bp = P[upto], cbp = C(bp);
  if (cbp[2] > NEAR) items.push({ z: cbp[2] - 0.02, draw: () => {
    const s = cam.toScreen(cbp), rad = Math.max(3.5, Math.min(18, cam.F * BALL_R * 2.2 / cbp[2]));
    const grd = g.createRadialGradient(s[0] - rad / 3, s[1] - rad / 3, rad / 6, s[0], s[1], rad);
    grd.addColorStop(0, '#ff8a80'); grd.addColorStop(1, '#b3160c');
    g.fillStyle = grd; g.beginPath(); g.arc(s[0], s[1], rad, 0, 2 * Math.PI); g.fill();
  } });
  items.sort((p, q) => q.z - p.z).forEach(it => it.draw());
}

// ---------------------------------------------------------------------------------------
// the full-screen view

let closeCurrent = null;
if (typeof window !== 'undefined') window.addEventListener('popstate', () => { if (closeCurrent) { const f = closeCurrent; closeCurrent = null; f(); } });

export function open3D(ball, { pitchM = 20.12, title = '', hand = null } = {}) {
  const L = pitchM;
  const flight = flightPoints(ball, L);
  const verdict = flight && !flight.estimated ? atStumps(ball, L) : null;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const ov = el('div', 'v3d'); ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-modal', 'true'); ov.setAttribute('aria-label', '3D view of the ball');
  const top = el('div', 'v3d-top');
  const ttl = el('div', 'v3d-title', title);
  const x = el('button', 'v3d-btn round', '✕'); x.setAttribute('aria-label', 'Close'); x.type = 'button';
  top.append(ttl, x);
  const canvas = el('canvas', 'v3d-canvas');
  const hint = el('div', 'v3d-hint', 'Drag to turn it round, pinch to zoom');
  const bar = el('div', 'v3d-bar');
  // frame the business end: between where it pitched and the batter
  const bd = flight ? flight.pts[flight.bounce][2] : L * 0.7;
  const focus = Math.min(L * 0.85, Math.max(L * 0.55, (bd + L) / 2));
  const views = {
    Bowler: { yaw: 0, pitch: 0.09, dist: focus + 2.5, target: [0, 0.55, focus] },
    Batter: { yaw: Math.PI, pitch: 0.08, dist: Math.max(8, L - focus + 7), target: [0, 0.6, focus - 2] },
    'Side on': { yaw: -Math.PI / 2, pitch: 0.2, dist: 18, target: [0, 0.8, L * 0.5] },
    Above: { yaw: 0, pitch: 1.53, dist: 15.5, target: [0, 0, L * 0.5] },
  };
  const start = { yaw: -0.4, pitch: 0.55, dist: 14, target: [0, 0.5, L * 0.55] };
  const seg = el('div', 'v3d-views');
  for (const name of Object.keys(views)) { const b = el('button', 'v3d-btn', name); b.type = 'button'; b.onclick = () => goTo(views[name]); seg.appendChild(b); }
  const replay = el('button', 'v3d-btn primary', 'Replay'); replay.type = 'button';
  bar.append(seg, replay);
  if (flight && flight.estimated) bar.appendChild(el('div', 'v3d-note', 'Approximate path: this clip was processed before full 3D paths were kept.'));
  if (verdict) {
    const chip = el('div', 'v3d-verdict ' + (verdict.hitting ? 'hit' : 'miss'), verdict.hitting ? 'Would have hit the stumps' : 'Missing the stumps');
    if (verdict.predicted) chip.appendChild(el('small', null, ' prediction'));
    const row = el('div', 'v3d-vrow'); row.appendChild(chip); bar.prepend(row);
  }
  ov.append(top, canvas, hint, bar);

  let view = { ...start, target: start.target.slice() };
  let progress = 0, playing = false, playStart = 0, anim = null, raf = 0, dirty = true;
  const flightTime = flight ? (flight.pts.length - 1) * flight.dt : 1;
  const playDur = Math.max(1.2, flightTime * 2.2) * 1000;    // a bit over half speed

  const g = canvas.getContext('2d');
  const size = () => {
    const r = canvas.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(r.width * dpr); canvas.height = Math.round(r.height * dpr);
    g.setTransform(dpr, 0, 0, dpr, 0, 0); dirty = true;
  };
  const frame = now => {
    raf = 0;
    if (anim) {
      const k = Math.min(1, (now - anim.t0) / anim.dur), e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
      view = { yaw: anim.a.yaw + (anim.b.yaw - anim.a.yaw) * e, pitch: anim.a.pitch + (anim.b.pitch - anim.a.pitch) * e,
        dist: anim.a.dist + (anim.b.dist - anim.a.dist) * e, target: anim.a.target.map((v, i) => v + (anim.b.target[i] - v) * e) };
      if (k >= 1) anim = null;
      dirty = true;
    }
    if (playing) { progress = Math.min(1, (now - playStart) / playDur); if (progress >= 1) playing = false; dirty = true; }
    if (dirty) { const r = canvas.getBoundingClientRect(); drawScene(g, r.width, r.height, view, flight, L, progress, { verdict, hand }); dirty = false; }
    if (anim || playing) raf = requestAnimationFrame(frame);
  };
  const kick = () => { dirty = true; if (!raf) raf = requestAnimationFrame(frame); };
  const play = () => { progress = 0; playing = true; playStart = performance.now(); kick(); };
  const goTo = v => {
    let dy = ((v.yaw - view.yaw + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;   // the short way round
    anim = { a: { ...view, target: view.target.slice() }, b: { ...v, yaw: view.yaw + dy }, t0: performance.now(), dur: 450 };
    kick();
  };

  // touch and mouse: one finger turns, two pinch to zoom, double tap goes back to the start
  const pts = new Map();
  let pinch0 = 0, dist0 = 0, lastTap = 0;
  const hideHint = () => hint.classList.add('gone');
  canvas.addEventListener('pointerdown', e => {
    canvas.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]); anim = null;
    if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch0 = Math.hypot(a[0] - b[0], a[1] - b[1]); dist0 = view.dist; }
    const now = performance.now();
    if (pts.size === 1 && now - lastTap < 300) goTo(start);
    lastTap = now;
  });
  canvas.addEventListener('pointermove', e => {
    if (!pts.has(e.pointerId)) return;
    const prev = pts.get(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]);
    if (pts.size === 1) {
      view.yaw -= (e.clientX - prev[0]) * 0.008;
      view.pitch = Math.max(0.04, Math.min(1.53, view.pitch + (e.clientY - prev[1]) * 0.006));
    } else if (pts.size === 2 && pinch0) {
      const [a, b] = [...pts.values()];
      view.dist = Math.max(4, Math.min(45, dist0 * pinch0 / Math.max(10, Math.hypot(a[0] - b[0], a[1] - b[1]))));
    }
    hideHint(); kick();
  });
  const up = e => { pts.delete(e.pointerId); if (pts.size < 2) pinch0 = 0; };
  canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
  canvas.addEventListener('wheel', e => { e.preventDefault(); view.dist = Math.max(4, Math.min(45, view.dist * Math.exp(e.deltaY * 0.001))); hideHint(); kick(); }, { passive: false });
  const onKey = e => {
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowLeft') { view.yaw += 0.15; kick(); }
    else if (e.key === 'ArrowRight') { view.yaw -= 0.15; kick(); }
  };

  const teardown = () => { cancelAnimationFrame(raf); window.removeEventListener('resize', size); document.removeEventListener('keydown', onKey); ov.remove(); document.body.style.overflow = ''; };
  const close = () => { if (closeCurrent) history.back(); };
  closeCurrent = teardown;
  history.pushState({ v3d: 1 }, '');
  x.onclick = close;
  replay.onclick = play;
  window.addEventListener('resize', size);
  document.addEventListener('keydown', onKey);
  document.body.style.overflow = 'hidden';
  document.body.appendChild(ov);
  size();
  play();
  setTimeout(hideHint, 4000);
  return { close };
}
