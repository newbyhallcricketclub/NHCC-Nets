// The same camera model as processing (processing/nets/camera.py), worked out on the phone
// so the blue strip and stump outlines can be drawn over the live picture as a check.
//
// From three taps (bottom and top of the near stumps, bottom of the far stumps), the pitch
// length and the tape-measured distance from the near middle stump to the spot under the
// phone, the camera's height, focal length and aim follow directly.

export const STUMP_H = 0.711;        // 28 inches
export const YARD = 0.9144;
export const WICKET_HALF = 0.1143;   // the wicket is 9 inches wide
const STUMP_X = 0.097;               // centres of the outer stumps

// taps: { near_base: [x, y], near_top: [x, y], far_base: [x, y] } in 0..1 of the frame.
// Returns null if the taps can't describe a camera behind the stumps.
export function cameraFromTaps(taps, W, H, pitchYards, distance) {
  if (!taps.near_base || !taps.near_top || !taps.far_base || !(distance >= 0.5 && distance <= 30)) return null;
  const L = pitchYards * YARD;
  const xn = taps.near_base[0] * W, yb = taps.near_base[1] * H, yt = taps.near_top[1] * H;
  const xf = taps.far_base[0] * W, yfb = taps.far_base[1] * H;
  const dn = yb - yt;
  if (!(dn > 4) || !(yb - yfb > 4)) return null;
  let Z0 = distance, cam = null;
  for (let i = 0; i < 4; i++) {
    const f = dn * Z0 / STUMP_H;
    const h = (yb - yfb) / (f * (1 / Z0 - 1 / (Z0 + L)));
    const yh = yb - f * h / Z0;
    const a = 1 / Z0, b = 1 / (Z0 + L), fX = (xn - xf) / (a - b);
    cam = { Z0, f, h, yh, cx: xn - fX * a, Xoff: fX / f, pitch: L };
    // the tape runs from the middle stump to the tripod, so take off any sideways offset
    Z0 = Math.sqrt(Math.max(distance * distance - cam.Xoff * cam.Xoff, 0.25));
  }
  if (!(cam.h > 0.3 && cam.h < 4) || !(cam.f > 50)) return null;
  return cam;
}

// pitch coordinates (X sideways from middle stump, Y height, d along the pitch) -> frame pixels
export function project(cam, X, Y, d) {
  const Zc = cam.Z0 + d;
  return [cam.cx + cam.f * (X + cam.Xoff) / Zc, cam.yh + cam.f * (cam.h - Y) / Zc];
}

// Draws the stump-to-stump strip and both sets of stumps. toScreen maps frame pixels to
// canvas pixels. strength 1 for checking, lower to leave it faintly on while recording.
export function drawPitch(g, cam, toScreen, strength = 1) {
  const P = (X, Y, d) => toScreen(...project(cam, X, Y, d));
  const L = cam.pitch;
  g.save();
  g.fillStyle = `rgba(70, 130, 255, ${0.38 * strength})`;
  g.beginPath();
  for (const [X, d] of [[-WICKET_HALF, 0], [WICKET_HALF, 0], [WICKET_HALF, L], [-WICKET_HALF, L]]) g.lineTo(...P(X, 0, d));
  g.closePath(); g.fill();
  g.strokeStyle = `rgba(255, 204, 0, ${0.95 * strength})`;
  g.lineWidth = 2;
  for (const d of [0, L]) {
    g.beginPath();
    for (const X of [-STUMP_X, 0, STUMP_X]) { g.moveTo(...P(X, 0, d)); g.lineTo(...P(X, STUMP_H, d)); }
    g.moveTo(...P(-STUMP_X, STUMP_H, d)); g.lineTo(...P(STUMP_X, STUMP_H, d));
    g.stroke();
  }
  g.restore();
}
