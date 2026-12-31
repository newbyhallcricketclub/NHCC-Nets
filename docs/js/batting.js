// The batter's side of a ball: line (off side or leg side), whether it would have hit the
// stumps, how long it took to reach them, and figures over many balls. No page code here,
// so it can be tested on its own.
//
// Positions are metres across the pitch as the bowler sees it, + to the right. For a
// right-hander the off side is the bowler's left, so off = -x; for a left-hander off = +x.

import { LENGTH_ZONES, zoneFor } from './lengths.js';

export const WICKET_HALF = 0.1143, BAILS_TOP = 0.723, BALL_R = 0.036;
const POPPING = 1.22;

// Where the flight reaches the batter's stumps (from processing, or worked out from the path
// for clips processed before processing did it).
export function atStumps(ball, L = 20.12) {
  if (!ball) return null;
  if (ball.at_stumps) return ball.at_stumps;
  const f = ball.path3d;
  if (!f || !Array.isArray(f.pts)) return null;
  const P = f.pts;
  for (let i = 1; i < P.length; i++) {
    if (P[i][2] >= L) {
      const a = P[i - 1], b = P[i], k = (L - a[2]) / Math.max(1e-9, b[2] - a[2]);
      const x = a[0] + (b[0] - a[0]) * k, y = a[1] + (b[1] - a[1]) * k;
      return { x, height: y, hitting: Math.abs(x) <= WICKET_HALF + BALL_R && y >= -0.01 && y <= BAILS_TOP + BALL_R,
        predicted: i > (f.seen || 0), time: i * (f.dt || 0.01) };
    }
  }
  return null;
}

// Line at the batter: from where it reached the stumps, else where it pitched.
export function lineX(ball, L = 20.12) {
  const s = atStumps(ball, L);
  if (s) return s.x;
  return ball && ball.bounce ? ball.bounce.x : null;
}

// Which way the batter stands for this clip: their setting, else what processing saw.
export function batterHand(clip, playerBats) {
  const set = clip.role === 'batter' ? (playerBats !== undefined ? playerBats : clip.bats) : clip.other_bats;
  return set || clip.stance || null;
}

// A guess for someone who hasn't said: what most of their batting clips show.
export function guessHand(clips) {
  const st = clips.filter(c => c.role === 'batter' && c.stance).map(c => c.stance);
  if (!st.length) return null;
  const r = st.filter(s => s === 'right').length;
  if (r / st.length >= 0.7) return 'right';
  if (r / st.length <= 0.3) return 'left';
  return null;
}

export const LINES = [
  { key: 'stumps', name: 'At the stumps' },
  { key: 'off', name: 'Outside off' },
  { key: 'wide', name: 'Wide outside off' },
  { key: 'leg', name: 'Down leg' },
];

// key and words for a line; without a batting hand it says left or right as the bowler sees it
export function lineOf(x, hand) {
  if (x == null) return null;
  if (Math.abs(x) <= WICKET_HALF + BALL_R) return { key: 'stumps', name: 'At the stumps' };
  if (!hand) return x < 0 ? { key: 'left', name: 'Left of the stumps' } : { key: 'right', name: 'Right of the stumps' };
  const off = hand === 'left' ? x : -x;
  if (off > 0.6) return { key: 'wide', name: 'Wide outside off' };
  if (off > 0) return { key: 'off', name: 'Outside off' };
  return { key: 'leg', name: 'Down leg' };
}

// short word for the scoreboard tile
export function lineShort(line) {
  return { stumps: 'Stumps', off: 'Off', wide: 'Wide', leg: 'Leg', left: 'Left', right: 'Right' }[line.key];
}

// Time from the bowler's hand to the batter's crease: how long they had to pick it.
export function reactionTime(ball, L = 20.12) {
  if (!ball) return null;
  const f = ball.path3d;
  if (f && Array.isArray(f.pts) && f.pts.length > 2) {
    const P = f.pts;
    for (let i = 1; i < P.length; i++) {
      if (P[i][2] >= L - POPPING) {
        const k = (L - POPPING - P[i - 1][2]) / Math.max(1e-9, P[i][2] - P[i - 1][2]);
        return (i - 1 + k) * (f.dt || 0.01);
      }
    }
  }
  if (!ball.speed_mph) return null;
  const from = ball.release ? ball.release.d : 1.4;
  return (L - POPPING - from) / (ball.speed_mph * 0.44704 * 0.93);
}

export function lengthZone(ball) {
  if (!ball) return null;
  if (ball.full_toss) return 'Full toss';
  const z = ball.bounce ? zoneFor(ball.bounce.from_batter_stumps) : null;
  return z ? z.name : null;
}

// Body position, from processing's pose tracking. Sideways distances in metres (+ = right as the
// bowler sees it) turned into words for this batter. The limits are guides: the camera is 20 m
// away, so a few centimetres either way is within what it can tell.
export const HEAD_OVER = 0.12, STILL = 0.05, INSIDE = 0.1;

export function sideOf(dx, hand) {
  if (!hand) return dx < 0 ? 'left' : 'right';
  const off = hand === 'left' ? dx > 0 : dx < 0;
  return off ? 'off side' : 'leg side';
}

const cm = m => `${Math.round(Math.abs(m) * 100)}`;

export function bodyWords(pose, hand) {
  if (!pose || pose.gap == null) return null;
  const asBowled = hand ? '' : ', as the bowler sees it';
  const out = {};
  out.head = Math.abs(pose.gap) <= HEAD_OVER
    ? { big: 'Over', unit: '', label: 'head over the line of the ball', good: true }
    : { big: cm(pose.gap), unit: 'cm', label: `head to the ${sideOf(pose.gap, hand)} of the ball${asBowled}` };
  if (pose.moved != null) {
    const before = pose.gap_before != null ? Math.abs(pose.gap_before) : null;
    if (Math.abs(pose.moved) < STILL) out.moved = { big: 'Still', unit: '', label: 'head still as the ball came', good: true };
    else {
      const towards = before != null && Math.abs(pose.gap) < before;
      out.moved = { big: cm(pose.moved), unit: 'cm', label: `head moved ${towards ? 'towards' : 'away from'} the ball`, good: towards };
    }
  }
  if (pose.outside != null) {
    out.balance = Math.abs(pose.outside) <= INSIDE
      ? { big: 'Inside', unit: '', label: 'head inside your feet', good: true }
      : { big: cm(pose.outside), unit: 'cm', label: `head outside your feet, ${sideOf(pose.outside, hand)}${asBowled}` };
  }
  return out;
}

// everything the filters and figures need, worked out once per clip
export function describe(clip, playerBats) {
  const L = clip.pitch_m || 20.12, b = clip.ball;
  const hand = batterHand(clip, playerBats);
  const st = atStumps(b, L);
  return { hand, length: lengthZone(b), line: lineOf(lineX(b, L), hand), stumps: st,
    reaction: reactionTime(b, L), speed: b ? b.speed_mph : null, other: clip.other_name || null,
    body: clip.role === 'batter' ? bodyWords(clip.pose, hand) : null };
}

export function matches(d, f) {
  if (f.length && f.length !== 'all' && d.length !== f.length) return false;
  if (f.line && f.line !== 'all') {
    if (f.line === 'hitting') { if (!d.stumps || !d.stumps.hitting) return false; }
    else if (!d.line || d.line.key !== f.line) return false;
  }
  if (f.other && f.other !== 'all' && d.other !== f.other) return false;
  return true;
}

const avg = a => a.reduce((s, v) => s + v, 0) / a.length;

export function figures(descs) {
  const sp = descs.map(d => d.speed).filter(Boolean);
  const rt = descs.map(d => d.reaction).filter(v => v != null && v > 0.15 && v < 3);
  const verdicts = descs.filter(d => d.stumps);
  const lengths = {};
  for (const z of [...LENGTH_ZONES.map(z => z.name), 'Full toss']) lengths[z] = 0;
  for (const d of descs) if (d.length) lengths[d.length]++;
  return {
    balls: descs.length,
    fastest: sp.length ? Math.max(...sp) : null,
    average: sp.length ? avg(sp) : null,
    quickest: rt.length ? Math.min(...rt) : null,
    reaction: rt.length ? avg(rt) : null,
    hitting: verdicts.filter(d => d.stumps.hitting).length,
    judged: verdicts.length,
    headOver: descs.filter(d => d.body && d.body.head.good).length,
    bodies: descs.filter(d => d.body).length,
    lengths,
  };
}
