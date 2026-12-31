import { lengthLabel, pitchMap } from './data.js';
import { open3D } from './view3d.js';
import { LENGTH_ZONES } from './lengths.js';
import { describe, matches, figures, guessHand, lineShort } from './batting.js';

import { call, me, loginForm, whoBar, api } from './auth.js';

const $ = id => document.getElementById(id);
let players = [], items = [], role = 'bowler';
let filt = { length: 'all', line: 'all', other: 'all' };

// remembered between visits on this phone: playback speed and full view or close-up
const store = {
  get(k, d) { try { const v = localStorage.getItem('nets.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('nets.' + k, JSON.stringify(v)); } catch { /* private browsing */ } },
};
const prefs = { rate: store.get('rate', 1), closeup: store.get('closeup', false) };
const RATES = [[1, '1×'], [0.5, '½×'], [0.25, '¼×']];

init();

async function init() {
  if (!api()) {
    note("Clips will appear here once the club's private storage is switched on.");
    return;
  }
  let m = await me();
  if (!m) m = await loginForm($('login'), { title: 'Log in to see your clips', note: 'We’ll email you a code. Parents: use the email you signed your child up with.' });
  $('login').appendChild(whoBar(m));
  try {
    const r = await call('GET', '/api/my-clips');
    players = r.players;
    items = r.clips;
    if (!players.length) {
      note(m.role === 'coach'
        ? 'You’re set up as a coach, so there are no clips of your own here. Tag sessions from the Tag a session page; to see your own balls, sign up again with this email and tick that you’ll be in the nets.'
        : 'Your sign-up doesn’t cover any players yet. Sign up again with the same email to add yourself or a child.');
      return;
    }
    const sel = $('who');
    for (const p of players) { const o = document.createElement('option'); o.value = p.id; o.textContent = p.name; sel.appendChild(o); }
    $('whoRow').classList.toggle('hidden', players.length < 2);
    sel.onchange = () => { clearFilters(); render(); };
    $('fBowl').onclick = () => { role = 'bowler'; clearFilters(); render(); };
    $('fBat').onclick = () => { role = 'batter'; clearFilters(); render(); };
    $('hR').onclick = () => setBats('right');
    $('hL').onclick = () => setBats('left');
    $('fOther').onchange = () => { filt.other = $('fOther').value; render(); };
    $('fClear').onclick = () => { clearFilters(); render(); };
    // start on batting if there's no bowling
    if (!items.some(i => i.role === 'bowler' && i.player === sel.value) && items.some(i => i.role === 'batter')) role = 'batter';
    $('controls').classList.remove('hidden');
    render();
  } catch (e) { note(`Couldn't load your clips: ${e.message}`, true); }
}

function note(t, err) { const n = $('note'); n.textContent = t; n.classList.remove('hidden'); n.classList.toggle('error', !!err); }
function clearFilters() { filt = { length: 'all', line: 'all', other: 'all' }; }
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

// scoreboard-style figure: big number, small unit, label underneath
function stat(big, unit, label, empty = false) {
  const d = el('div', 'stat' + (empty ? ' empty' : ''));
  const b = el('b', null, big);
  if (unit) b.appendChild(el('small', null, unit));
  d.append(b, el('span', null, label));
  return d;
}

// ---------------------------------------------------------------------------------------
// which way the batter stands: set by the player, a parent or a coach; guessed until then

async function setBats(bats) {
  const who = $('who').value, p = players.find(x => x.id === who);
  if (p.bats === bats) return;
  $('handNote').textContent = 'Saving…';
  try {
    await call('PUT', `/api/players/${encodeURIComponent(who)}/bats`, { bats });
    p.bats = bats;
    for (const i of items) if (i.player === who) i.bats = bats;
  } catch (e) { $('handNote').textContent = `Couldn’t save that: ${e.message}`; return; }
  render();
}

function renderHand(p, guess) {
  const row = $('handRow');
  row.classList.toggle('hidden', role !== 'batter');
  const shown = p.bats || guess;
  for (const [id, v] of [['hR', 'right'], ['hL', 'left']]) {
    const b = $(id);
    b.classList.toggle('on', shown === v);
    b.classList.toggle('guess', !p.bats && guess === v);
    b.setAttribute('aria-pressed', p.bats === v);
  }
  const first = p.name.split(' ')[0];
  $('handNote').textContent = p.bats ? ''
    : guess ? `${first} looks ${guess}-handed in the clips. Tap to confirm.`
    : 'Set this so lines are called off side or leg side.';
  $('handNote').classList.toggle('hidden', !$('handNote').textContent);
}

// ---------------------------------------------------------------------------------------
// watch by type: the chips are the breakdown (how many of each) and the filter (tap one)

function chip(text, count, on, onClick, swatch) {
  const b = el('button', 'chip' + (on ? ' on' : '')); b.type = 'button';
  b.setAttribute('aria-pressed', on);
  if (swatch) { const s = el('i'); s.style.background = swatch; b.appendChild(s); }
  b.append(document.createTextNode(text + ' '), el('b', null, String(count)));
  b.onclick = onClick;
  return b;
}

function renderFilters(all, ds) {
  const descs = all.map(i => ds.get(i));
  const lens = $('fLen'); lens.innerHTML = '';
  const zones = [...LENGTH_ZONES.map(z => [z.name, z.rgb === '255,255,255' ? '#f4efe2' : `rgb(${z.rgb})`]), ['Full toss', '#c9d2df']];
  for (const [name, sw] of zones) {
    const n = descs.filter(d => d.length === name).length;
    if (!n && filt.length !== name) continue;
    lens.appendChild(chip(name, n, filt.length === name, () => { filt.length = filt.length === name ? 'all' : name; render(); }, sw));
  }
  const lines = $('fLine'); lines.innerHTML = '';
  const seen = new Map();
  for (const d of descs) if (d.line && !seen.has(d.line.key)) seen.set(d.line.key, d.line.name);
  for (const key of ['stumps', 'off', 'wide', 'leg', 'left', 'right']) {
    if (!seen.has(key)) continue;
    const n = descs.filter(d => d.line && d.line.key === key).length;
    lines.appendChild(chip(seen.get(key), n, filt.line === key, () => { filt.line = filt.line === key ? 'all' : key; render(); }));
  }
  const hits = descs.filter(d => d.stumps && d.stumps.hitting).length;
  if (hits) lines.appendChild(chip('Would have hit', hits, filt.line === 'hitting', () => { filt.line = filt.line === 'hitting' ? 'all' : 'hitting'; render(); }));
  // the other player: the bowler when batting, the batter when bowling
  const names = [...new Set(descs.map(d => d.other).filter(Boolean))].sort();
  $('fOtherRow').classList.toggle('hidden', names.length < 2 && filt.other === 'all');
  $('fOtherLabel').textContent = role === 'batter' ? 'Bowled by' : 'Bowling to';
  const sel = $('fOther'); sel.innerHTML = '';
  const opt = (v, t) => { const o = el('option', null, t); o.value = v; sel.appendChild(o); };
  opt('all', 'Anyone');
  for (const n of names) opt(n, n);
  sel.value = filt.other;
  $('filters').classList.toggle('hidden', !all.length);
  $('fClear').classList.toggle('hidden', filt.length === 'all' && filt.line === 'all' && filt.other === 'all');
}

function renderTotals(shown, ds) {
  const totals = $('totals'); totals.innerHTML = '';
  if (!shown.length) {
    const any = items.some(i => i.player === $('who').value && i.role === role);
    totals.appendChild(el('p', 'muted', any ? 'No balls match. Tap a highlighted option again to clear it.'
      : `No ${role === 'bowler' ? 'bowling' : 'batting'} clips yet. They appear here once a coach has tagged the session, usually the day after nets.`));
    return;
  }
  const f = figures(shown.map(i => ds.get(i)));
  const n = f.balls;
  totals.appendChild(stat(String(n), '', role === 'batter' ? (n > 1 ? 'balls faced' : 'ball faced') : (n > 1 ? 'balls' : 'ball')));
  if (f.fastest) {
    totals.appendChild(stat(String(Math.round(f.fastest)), 'mph', role === 'batter' ? 'fastest faced' : 'fastest'));
    totals.appendChild(stat(String(Math.round(f.average)), 'mph', 'average'));
  }
  if (role === 'batter' && f.reaction) totals.appendChild(stat(f.reaction.toFixed(2), 's', 'to reach you'));
  if (f.judged) totals.appendChild(stat(String(f.hitting), `of ${f.judged}`, role === 'batter' ? 'would have hit' : 'on the stumps'));
  if (role === 'batter' && f.bodies) totals.appendChild(stat(String(f.headOver), `of ${f.bodies}`, 'head over the ball'));
}

// ---------------------------------------------------------------------------------------

function render() {
  const who = $('who').value, p = players.find(x => x.id === who);
  $('fBowl').classList.toggle('on', role === 'bowler'); $('fBowl').setAttribute('aria-pressed', role === 'bowler');
  $('fBat').classList.toggle('on', role === 'batter'); $('fBat').setAttribute('aria-pressed', role === 'batter');
  const guess = guessHand(items.filter(i => i.player === who));
  renderHand(p, guess);
  const all = items.filter(i => i.player === who && i.role === role);
  const ds = new Map(all.map(i => [i, describe(i, p.bats || guess)]));
  renderFilters(all, ds);
  const shown = all.filter(i => matches(ds.get(i), filt));
  renderTotals(shown, ds);
  const pa = $('playAll');
  pa.classList.toggle('hidden', shown.length < 2);
  const filtered = shown.length < all.length;
  pa.textContent = `Play ${filtered ? 'these' : 'all'} ${shown.length} balls`;
  pa.onclick = () => playReel(shown, ds);

  const list = $('list'); list.innerHTML = '';
  let lastDay = '';
  for (const i of shown) {
    const d = ds.get(i);
    const day = i.date || (i.recorded_at || '').slice(0, 10);
    if (day !== lastDay) {
      const h = el('h3', 'day', new Date(day).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }) + ' ');
      if (i.net) h.appendChild(el('span', null, i.net));
      list.appendChild(h);
      lastDay = day;
    }
    const card = el('div', 'card clip');
    const show3d = i.ball ? () => open3D(i.ball, { pitchM: i.pitch_m || 20.12, title: headline(i, d), hand: d.hand }) : null;
    card.appendChild(clipPlayer(i, show3d));
    if (i.other_name) card.appendChild(el('p', 'byline', i.other === 'machine' ? 'From the bowling machine' : role === 'batter' ? `Bowled by ${i.other_name}` : `Bowling to ${i.other_name}`));
    const row = el('div', 'stats');
    if (i.ball) {
      const tiles = el('div', 'ctiles');
      tiles.appendChild(stat(String(Math.round(i.ball.speed_mph)), 'mph', `${Math.round(i.ball.speed_kmh)} km/h`));
      const from = i.ball.bounce.from_batter_stumps;
      tiles.appendChild(i.ball.full_toss ? stat('Full', '', 'toss') : stat(from.toFixed(1), 'm', lengthLabel(from)));
      if (d.line) tiles.appendChild(stat(lineShort(d.line), '', { left: 'of the stumps, as bowled', right: 'of the stumps, as bowled', wide: 'outside off' }[d.line.key] || d.line.name.toLowerCase()));
      if (d.stumps) tiles.appendChild(stat(d.stumps.hitting ? 'Hitting' : 'Missing', '', d.stumps.predicted ? 'the stumps, predicted' : 'the stumps'));
      row.append(tiles, pitchMap(i.ball, i.pitch_m || 20.12, d.hand));
    } else {
      row.appendChild(stat('–', '', 'no speed for this ball', true));
    }
    card.appendChild(row);
    if (d.body) card.appendChild(bodyBox(i, d.body));
    if (show3d) {
      const b3 = el('button', 'ghost full btn3d', '3D view of this ball'); b3.type = 'button';
      b3.onclick = show3d; card.appendChild(b3);
    }
    list.appendChild(card);
  }
}

// body position when the ball reached the batter: the picture with the body drawn on and the
// line of the ball dashed, and what it shows in words
function bodyBox(i, body) {
  const box = el('div', 'body');
  box.appendChild(el('h4', null, 'Body position as the ball arrived'));
  const grid = el('div', 'body-grid');
  if (i.pose_img_url) {
    const b = el('button', 'body-pic'); b.type = 'button';
    b.setAttribute('aria-label', 'Show the body-position picture larger');
    const img = document.createElement('img');
    img.src = i.pose_img_url; img.alt = 'The batter as the ball arrived, with the body drawn on and the line of the ball dashed in red';
    img.loading = 'lazy';
    b.appendChild(img);
    b.onclick = () => { const big = box.classList.toggle('big'); b.setAttribute('aria-label', big ? 'Show the picture smaller' : 'Show the body-position picture larger'); };
    grid.appendChild(b);
  }
  const list = el('div', 'body-list');
  for (const k of ['head', 'moved', 'balance']) {
    const w = body[k];
    if (!w) continue;
    const r = el('div', 'body-row' + (w.good ? ' good' : ''));
    const b = el('b', null, w.big);
    if (w.unit) b.appendChild(el('small', null, w.unit));
    r.append(b, el('span', null, w.label));
    list.appendChild(r);
  }
  grid.appendChild(list);
  box.appendChild(grid);
  return box;
}

function headline(i, d) {
  if (!i.ball) return 'No speed for this ball';
  const parts = [`${Math.round(i.ball.speed_mph)} mph`, i.ball.full_toss ? 'full toss' : lengthLabel(i.ball.bounce.from_batter_stumps)];
  if (d.line && d.hand) parts.push(d.line.name.toLowerCase());
  return parts.join(', ');
}

// ---------------------------------------------------------------------------------------
// the player: plays once and stops; watch again, slow it down, step a frame at a time,
// switch to the batter close-up

function setRate(r) {
  prefs.rate = r; store.set('rate', r);
  for (const v of document.querySelectorAll('video')) { v.defaultPlaybackRate = r; v.playbackRate = r; }
  for (const b of document.querySelectorAll('.vspeed button')) { const on = Number(b.dataset.rate) === r; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }
}

function speedControl() {
  const g = el('div', 'vspeed'); g.setAttribute('role', 'group'); g.setAttribute('aria-label', 'Playback speed');
  for (const [r, t] of RATES) {
    const b = el('button', r === prefs.rate ? 'on' : '', t); b.type = 'button'; b.dataset.rate = r;
    b.setAttribute('aria-pressed', r === prefs.rate);
    b.setAttribute('aria-label', r === 1 ? 'Normal speed' : r === 0.5 ? 'Half speed' : 'Quarter speed');
    b.onclick = e => { e.stopPropagation(); setRate(r); };
    g.appendChild(b);
  }
  return g;
}

const STEP_ICON = dir => `<svg viewBox="0 0 20 20" aria-hidden="true"><g fill="currentColor">${dir < 0
  ? '<rect x="3" y="4" width="2.6" height="12" rx="1"/><path d="M16 4.5v11L7 10z"/>'
  : '<rect x="14.4" y="4" width="2.6" height="12" rx="1"/><path d="M4 4.5v11l9-5.5z"/>'}</g></svg>`;

function clipPlayer(i, show3d) {
  const box = el('div', 'player');
  const wrap = el('div', 'vwrap');
  const v = document.createElement('video');
  v.playsInline = true; v.muted = true; v.preload = 'none';
  v.setAttribute('playsinline', ''); v.setAttribute('muted', '');
  let closeup = !!(prefs.closeup && i.closeup_url), stepping = false;
  const setSource = () => {
    v.src = closeup ? i.closeup_url : i.view_url;
    v.poster = closeup ? (i.closeup_poster_url || i.poster_url) : i.poster_url;
    v.defaultPlaybackRate = prefs.rate; v.playbackRate = prefs.rate;
  };
  setSource();
  const cover = el('div', 'vcover');
  const btn = (cls, text, fn) => { const b = el('button', cls, text); b.type = 'button'; b.onclick = e => { e.stopPropagation(); fn(); }; return b; };
  const playBig = btn('vplay', 'Play', () => start(true));
  playBig.setAttribute('aria-label', 'Play the clip');
  const ends = el('div', 'vends hidden');
  ends.append(btn('yellow', 'Watch again', () => start(true)));
  if (show3d) ends.append(btn('light-on-video', '3D view', show3d));
  cover.append(playBig, ends);
  wrap.append(v, cover);
  // states: ready, playing, paused, ended, and still (stepping through frames: nothing over the picture)
  const state = s => {
    wrap.dataset.state = s;
    playBig.classList.toggle('hidden', s !== 'ready' && s !== 'paused');
    ends.classList.toggle('hidden', s !== 'ended');
    cover.classList.toggle('hidden', s === 'playing' || s === 'still');
  };
  const start = fromTop => { stepping = false; if (fromTop) v.currentTime = 0; v.playbackRate = prefs.rate; v.play().catch(() => state('ready')); };
  v.addEventListener('playing', () => state('playing'));
  v.addEventListener('ended', () => { stepping = false; state('ended'); });
  v.addEventListener('pause', () => { if (!v.ended) state(stepping ? 'still' : 'paused'); });
  // tap the picture while it plays to pause, tap again to carry on
  wrap.addEventListener('click', () => {
    const s = wrap.dataset.state;
    if (s === 'playing') v.pause(); else if (s === 'paused' || s === 'still') start(false);
  });

  if (i.closeup_url) {
    const vb = btn('vview', closeup ? 'Full view' : 'Batter close-up', () => {
      const t = v.currentTime, was = wrap.dataset.state;
      closeup = !closeup; prefs.closeup = closeup; store.set('closeup', closeup);
      vb.textContent = closeup ? 'Full view' : 'Batter close-up';
      setSource();
      if (t > 0 || was === 'playing') {
        v.preload = 'auto';
        v.addEventListener('loadedmetadata', () => {
          v.currentTime = Math.min(t, Math.max(0, v.duration - 0.05));
          if (was === 'playing') v.play().catch(() => {}); else state(was === 'ended' ? 'still' : was);
        }, { once: true });
        v.load();
      }
    });
    wrap.appendChild(vb);
  }

  const tools = el('div', 'vtools');
  const step = dir => {
    stepping = true;
    if (!v.paused) v.pause();
    state('still');
    const go = () => { v.currentTime = Math.max(0, Math.min((v.duration || 1e9) - 0.01, v.currentTime + dir / (i.fps || 30))); };
    if (v.readyState < 1) { v.preload = 'auto'; v.addEventListener('loadedmetadata', go, { once: true }); v.load(); } else go();
  };
  const back = btn('vstep', '', () => step(-1)); back.innerHTML = STEP_ICON(-1); back.setAttribute('aria-label', 'Back one frame');
  const fwd = btn('vstep', '', () => step(1)); fwd.innerHTML = STEP_ICON(1); fwd.setAttribute('aria-label', 'Forward one frame');
  const steps = el('div', 'vsteps'); steps.append(back, el('span', 'vstep-label', 'Frame'), fwd);
  tools.append(speedControl(), steps);
  state('ready');
  box.append(wrap, tools);
  return box;
}

// ---------------------------------------------------------------------------------------
// play a set of balls back to back, full screen

let closeReel = null;
window.addEventListener('popstate', () => { if (closeReel) { const f = closeReel; closeReel = null; f(); } });

function playReel(list, ds) {
  const ov = el('div', 'reel'); ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-modal', 'true'); ov.setAttribute('aria-label', 'Play balls back to back');
  const top = el('div', 'reel-top');
  const count = el('div', 'reel-count');
  const x = el('button', 'v3d-btn round', '✕'); x.type = 'button'; x.setAttribute('aria-label', 'Close');
  top.append(count, x);
  const stage = el('div', 'reel-stage');
  const v = document.createElement('video');
  v.playsInline = true; v.muted = true; v.setAttribute('playsinline', ''); v.setAttribute('muted', '');
  const doneBox = el('div', 'reel-done hidden');
  const again = el('button', 'yellow', 'Watch them again'); again.type = 'button';
  doneBox.appendChild(again);
  stage.append(v, doneBox);
  const cap = el('div', 'reel-cap');
  const bar = el('div', 'reel-bar');
  const prev = el('button', 'v3d-btn', 'Previous'); prev.type = 'button';
  const next = el('button', 'v3d-btn primary', 'Next'); next.type = 'button';
  const anyClose = list.some(i => i.closeup_url);
  let closeup = prefs.closeup && anyClose;
  const view = el('button', 'v3d-btn', ''); view.type = 'button';
  const sp = speedControl(); sp.classList.add('dark');
  const r1 = el('div', 'reel-row'), r2 = el('div', 'reel-row nav');
  r1.appendChild(sp);
  if (anyClose) r1.appendChild(view);
  r2.append(prev, next);
  bar.append(r1, r2);
  ov.append(top, stage, cap, bar);

  let k = 0, timer = 0;
  const load = n => {
    clearTimeout(timer);
    k = n;
    const i = list[k], d = ds.get(i);
    v.src = closeup && i.closeup_url ? i.closeup_url : i.view_url;
    v.poster = closeup && i.closeup_poster_url ? i.closeup_poster_url : i.poster_url;
    v.defaultPlaybackRate = prefs.rate; v.playbackRate = prefs.rate;
    v.play().catch(() => {});
    doneBox.classList.add('hidden');
    count.textContent = `Ball ${k + 1} of ${list.length}`;
    const bits = [headline(i, d)];
    if (d.stumps && d.stumps.hitting) bits.push('would have hit the stumps');
    if (i.other_name) bits.push(i.other === 'machine' ? 'from the bowling machine' : `${i.role === 'batter' ? 'bowled by' : 'to'} ${i.other_name}`);
    const day = i.date || (i.recorded_at || '').slice(0, 10);
    if (day) bits.push(new Date(day).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }));
    cap.textContent = bits.join(', ');
    prev.disabled = k === 0;
    next.disabled = k === list.length - 1;
    view.textContent = closeup ? 'Full view' : 'Batter close-up';
    view.disabled = !i.closeup_url;
  };
  v.addEventListener('ended', () => {
    if (k < list.length - 1) timer = setTimeout(() => load(k + 1), 900);
    else doneBox.classList.remove('hidden');
  });
  v.addEventListener('click', () => { if (v.paused) v.play().catch(() => {}); else v.pause(); });
  prev.onclick = () => load(k - 1);
  next.onclick = () => load(k + 1);
  again.onclick = () => load(0);
  view.onclick = () => { closeup = !closeup; prefs.closeup = closeup; store.set('closeup', closeup); load(k); };
  const onKey = e => {
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowRight' && k < list.length - 1) load(k + 1);
    else if (e.key === 'ArrowLeft' && k > 0) load(k - 1);
  };
  const teardown = () => { clearTimeout(timer); v.pause(); v.removeAttribute('src'); document.removeEventListener('keydown', onKey); ov.remove(); document.body.style.overflow = ''; };
  const close = () => { if (closeReel) history.back(); };
  closeReel = teardown;
  history.pushState({ reel: 1 }, '');
  x.onclick = close;
  document.addEventListener('keydown', onKey);
  document.body.style.overflow = 'hidden';
  document.body.appendChild(ov);
  load(0);
}
