// Checks the 3D view's maths: the camera points where it should, and clips processed before
// full paths were kept still get a sensible flight.
import assert from 'node:assert/strict';
import { flightPoints, makeCamera } from '../js/view3d.js';
import { zoneFor } from '../js/lengths.js';

const L = 20.12;
// the point the camera looks at lands in the middle of the screen, from any angle
for (const yaw of [0, 1, -2, Math.PI]) for (const pitch of [0.1, 0.8, 1.5]) {
  const cam = makeCamera({ yaw, pitch, dist: 15, target: [0, 0.5, 10] }, 400, 600);
  const s = cam.toScreen(cam.toCam([0, 0.5, 10]));
  assert.ok(Math.abs(s[0] - 200) < 1e-6 && Math.abs(s[1] - 300) < 1e-6, `centred at yaw ${yaw}, pitch ${pitch}`);
}
// from behind the bowler, the batter's stumps are further away (higher up the screen) than the bowler's
const behind = makeCamera({ yaw: 0, pitch: 0.2, dist: 15, target: [0, 0.5, 10] }, 400, 600);
assert.ok(behind.toScreen(behind.toCam([0, 0, L]))[1] < behind.toScreen(behind.toCam([0, 0, 0]))[1]);
// not a mirror image: + across the pitch is to the right as the bowler sees it, as in the camera picture
assert.ok(behind.toScreen(behind.toCam([1, 0, 10]))[0] > 200, 'right is right from behind the bowler');
const fromBatter = makeCamera({ yaw: Math.PI, pitch: 0.2, dist: 15, target: [0, 0.5, 10] }, 400, 600);
assert.ok(fromBatter.toScreen(fromBatter.toCam([1, 0, 10]))[0] < 200, 'and on the left from the batter’s end');
const looking = makeCamera({ yaw: 0, pitch: 0.6, dist: 15, target: [0, 0.5, 10] }, 400, 600);
assert.ok(looking.toScreen(looking.toCam([0, 2, 10]))[1] < 300, 'up is up when looking down on it');

// a stored path is used as it is
const stored = { path3d: { dt: 0.01, pts: [[0, 2, 1.3], [0, 1.5, 6], [0, 0, 14], [0, 0.4, 20]], from: 1, bounce: 2, seen: 3 }, bounce: { x: 0, d: 14, from_batter_stumps: 6.12 }, speed_mph: 60 };
const f1 = flightPoints(stored, L);
assert.equal(f1.estimated, false); assert.equal(f1.pts.length, 4); assert.equal(f1.from, 1);

// an older clip: from the hand, down to where it pitched, then up off the pitch to the stumps
const older = { speed_mph: 62, release: { x: -0.3, height: 2.1, d: 1.4 }, bounce: { x: 0.1, d: 14.1, from_batter_stumps: 6.0 } };
const f2 = flightPoints(older, L);
assert.equal(f2.estimated, true);
const P = f2.pts, b = P[f2.bounce];
assert.ok(Math.abs(P[0][1] - 2.1) < 0.05 && Math.abs(P[0][2] - 1.4) < 0.05, 'starts at the hand');
assert.ok(Math.abs(b[1]) < 1e-9 && Math.abs(b[2] - 14.1) < 1e-9, 'bounces where it pitched');
assert.ok(P.every(q => q[1] >= 0), 'never below the pitch');
assert.ok(P[P.length - 1][2] > L - 1, 'carries on to the batter');
assert.ok(Math.max(...P.slice(f2.bounce).map(q => q[1])) > 0.1, 'comes up off the pitch');
// length patches: same thresholds as the clip's length label
assert.deepEqual([0.5, 1.5, 4.9, 5, 7.9, 8, 12.9, 13].map(m => (zoneFor(m) || {}).name), ['Yorker', 'Full', 'Full', 'Good', 'Good', 'Short', 'Short', undefined]);
console.log('all 3D view checks passed');
