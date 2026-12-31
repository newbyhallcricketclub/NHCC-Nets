// Checks the batter's figures: off side and leg side for both hands, whether it would have
// hit the stumps, time to reach the batter, the filters and the totals.
import assert from 'node:assert/strict';
import { atStumps, lineOf, lineX, batterHand, guessHand, reactionTime, describe, matches, figures, bodyWords } from '../js/batting.js';

const L = 20.12;
// a straight-line flight from the hand to just past the batter's stumps, 0.01 s a point
const path = (xEnd, yEnd, n = 60) => ({ dt: 0.01, from: 0, bounce: 30, seen: 40,
  pts: Array.from({ length: n }, (_, i) => { const k = i / 50; return [0.3 + (xEnd - 0.3) * k, 2 + (yEnd - 2) * k, L * k]; }) });
const ball = (xEnd, yEnd, extra = {}) => ({ speed_mph: 60, bounce: { x: xEnd, d: 14, from_batter_stumps: 6.1 }, path3d: path(xEnd, yEnd), ...extra });

// would it have hit: worked out from the path when processing didn't store it
let s = atStumps(ball(0.05, 0.3), L);
assert.ok(s.hitting && Math.abs(s.x - 0.05) < 1e-6 && s.predicted);
assert.equal(atStumps(ball(0.3, 0.3), L).hitting, false, 'outside the wicket');
assert.equal(atStumps(ball(0, 0.9), L).hitting, false, 'over the top');
assert.equal(atStumps({ at_stumps: { x: 1, height: 0, hitting: true } }, L).hitting, true, 'processing’s answer wins');
assert.equal(atStumps({ speed_mph: 50 }, L), null);

// line: off is the bowler's left for a right-hander and right for a left-hander
assert.equal(lineOf(-0.3, 'right').key, 'off');
assert.equal(lineOf(-0.3, 'left').key, 'leg');
assert.equal(lineOf(0.3, 'left').key, 'off');
assert.equal(lineOf(-0.8, 'right').key, 'wide');
assert.equal(lineOf(0.1, 'right').key, 'stumps');
assert.equal(lineOf(0.3, null).name, 'Right of the stumps', 'no hand known: say it as the bowler sees it');
assert.equal(lineX({ bounce: { x: 0.4 } }, L), 0.4, 'no flight: where it pitched');

// whose hand counts: the batter's own setting, else the other player's when bowling, else what the camera saw
assert.equal(batterHand({ role: 'batter', bats: 'left', stance: 'right' }), 'left');
assert.equal(batterHand({ role: 'batter', bats: null, stance: 'right' }), 'right');
assert.equal(batterHand({ role: 'batter', bats: 'left' }, 'right'), 'right', 'just changed on the page');
assert.equal(batterHand({ role: 'bowler', bats: 'left', other_bats: 'right' }), 'right');
assert.equal(guessHand([{ role: 'batter', stance: 'left' }, { role: 'batter', stance: 'left' }, { role: 'batter', stance: 'right' }, { role: 'batter', stance: 'left' }]), 'left');
assert.equal(guessHand([{ role: 'batter', stance: 'left' }, { role: 'batter', stance: 'right' }]), null, 'mixed: no guess');

// time to reach the batter: hand to popping crease
const rt = reactionTime({ path3d: path(0, 0.3) }, L);
assert.ok(Math.abs(rt - 0.5 * (L - 1.22) / L) < 0.002, `reaction ${rt}`);
const rt2 = reactionTime({ speed_mph: 60, release: { d: 1.4 } }, L);
assert.ok(rt2 > 0.65 && rt2 < 0.75, 'older clips: from the speed');

// filters and figures
const clips = [
  { role: 'batter', ball: ball(0.02, 0.3), other_name: 'Jo', stance: 'right' },
  { role: 'batter', ball: ball(-0.4, 0.3, { speed_mph: 70 }), other_name: 'Jo', stance: 'right' },
  { role: 'batter', ball: ball(0.4, 0.3, { bounce: { x: 0.4, d: 19, from_batter_stumps: 1.1 } }), other_name: 'Max', stance: 'right' },
  { role: 'batter', ball: { speed_mph: 50, full_toss: true, bounce: { x: 0, d: 21, from_batter_stumps: -1 } }, other_name: null },
];
const ds = clips.map(c => describe(c, 'right'));
assert.deepEqual(ds.map(d => d.length), ['Good', 'Good', 'Yorker', 'Full toss']);
assert.deepEqual(ds.map(d => d.line && d.line.key), ['stumps', 'off', 'leg', 'stumps']);
assert.equal(ds.filter(d => matches(d, { line: 'off' })).length, 1);
assert.equal(ds.filter(d => matches(d, { other: 'Jo', length: 'Good' })).length, 2);
assert.equal(ds.filter(d => matches(d, { line: 'hitting' })).length, 1);
const fg = figures(ds);
assert.equal(fg.balls, 4); assert.equal(fg.fastest, 70); assert.equal(fg.average, 60);
assert.equal(fg.hitting, 1); assert.equal(fg.judged, 3);
assert.equal(fg.lengths.Good, 2); assert.equal(fg.lengths['Full toss'], 1);
assert.ok(fg.quickest > 0.4 && fg.quickest < 0.5);

// body position in words: off and leg for the batter's hand, still, towards or away, inside the feet
let w = bodyWords({ gap: 0.05, moved: 0.02, gap_before: 0.07, outside: 0 }, 'right');
assert.equal(w.head.big, 'Over'); assert.equal(w.moved.big, 'Still'); assert.equal(w.balance.big, 'Inside');
w = bodyWords({ gap: 0.3, moved: -0.2, gap_before: 0.5, outside: -0.22 }, 'right');
assert.equal(w.head.label, 'head to the leg side of the ball', 'right-hander, head to the right of the ball');
assert.equal(w.head.big, '30');
assert.equal(w.moved.label, 'head moved towards the ball'); assert.ok(w.moved.good);
assert.equal(w.balance.label, 'head outside your feet, off side');
w = bodyWords({ gap: 0.3, moved: 0.2, gap_before: 0.1, outside: -0.22 }, 'left');
assert.equal(w.head.label, 'head to the off side of the ball');
assert.equal(w.moved.label, 'head moved away from the ball');
assert.equal(w.balance.label, 'head outside your feet, leg side');
w = bodyWords({ gap: -0.3 }, null);
assert.equal(w.head.label, 'head to the left of the ball, as the bowler sees it');
assert.equal(w.moved, undefined, 'nothing measured, nothing said');
assert.equal(bodyWords(null, 'right'), null);
const withBody = clips.map((c, k) => ({ ...c, pose: k < 2 ? { gap: k ? 0.4 : 0.05 } : null }));
const fb = figures(withBody.map(c => describe(c, 'right')));
assert.equal(fb.bodies, 2); assert.equal(fb.headOver, 1);
assert.equal(describe({ ...withBody[0], role: 'bowler' }, 'right').body, null, 'bowlers aren’t shown the batter’s body position');

console.log('batting checks passed');
