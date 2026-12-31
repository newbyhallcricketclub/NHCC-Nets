import { lengthLabel, pitchMap } from './data.js';
import { open3D } from './view3d.js';
import { call, me, loginForm, whoBar, api } from './auth.js';

const $ = id => document.getElementById(id);
let players = [], items = [], role = 'bowler';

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
    sel.onchange = render;
    $('fBowl').onclick = () => { role = 'bowler'; render(); };
    $('fBat').onclick = () => { role = 'batter'; render(); };
    // start on batting if there's no bowling
    if (!items.some(i => i.role === 'bowler' && i.player === sel.value) && items.some(i => i.role === 'batter')) role = 'batter';
    $('controls').classList.remove('hidden');
    render();
  } catch (e) { note(`Couldn't load your clips: ${e.message}`, true); }
}

function note(t, err) { const n = $('note'); n.textContent = t; n.classList.remove('hidden'); n.classList.toggle('error', !!err); }

// scoreboard-style figure: big number, small unit, label underneath
function stat(big, unit, label, empty = false) {
  const d = document.createElement('div'); d.className = 'stat' + (empty ? ' empty' : '');
  const b = document.createElement('b'); b.textContent = big;
  if (unit) { const u = document.createElement('small'); u.textContent = unit; b.appendChild(u); }
  const s = document.createElement('span'); s.textContent = label;
  d.append(b, s);
  return d;
}

function render() {
  const who = $('who').value;
  $('fBowl').classList.toggle('on', role === 'bowler'); $('fBowl').setAttribute('aria-pressed', role === 'bowler');
  $('fBat').classList.toggle('on', role === 'batter'); $('fBat').setAttribute('aria-pressed', role === 'batter');
  const mine = items.filter(i => i.player === who && i.role === role);
  const sp = mine.map(i => i.ball && i.ball.speed_mph).filter(Boolean);
  const totals = $('totals'); totals.innerHTML = '';
  if (mine.length) {
    totals.appendChild(stat(String(mine.length), '', mine.length > 1 ? 'balls' : 'ball'));
    if (role === 'bowler' && sp.length) {
      totals.appendChild(stat(String(Math.round(Math.max(...sp))), 'mph', 'fastest'));
      totals.appendChild(stat(String(Math.round(sp.reduce((a, b) => a + b, 0) / sp.length)), 'mph', 'average'));
    }
  } else {
    const p = document.createElement('p'); p.className = 'muted'; p.style.margin = '0';
    p.textContent = `No ${role === 'bowler' ? 'bowling' : 'batting'} clips yet. They appear here once a coach has tagged the session, usually the day after nets.`;
    totals.appendChild(p);
  }
  const list = $('list'); list.innerHTML = '';
  let lastDay = '';
  for (const i of mine) {
    const day = i.date || (i.recorded_at || '').slice(0, 10);
    if (day !== lastDay) {
      const h = document.createElement('h3'); h.className = 'day';
      h.textContent = new Date(day).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }) + ' ';
      if (i.net) { const n = document.createElement('span'); n.textContent = i.net; h.appendChild(n); }
      list.appendChild(h);
      lastDay = day;
    }
    const card = document.createElement('div'); card.className = 'card clip';
    const show3d = i.ball ? () => open3D(i.ball, { pitchM: i.pitch_m || 20.12,
      title: `${Math.round(i.ball.speed_mph)} mph, ${i.ball.full_toss ? 'full toss' : lengthLabel(i.ball.bounce.from_batter_stumps)}` }) : null;
    card.appendChild(clipPlayer(i, show3d));
    const row = document.createElement('div'); row.className = 'stats';
    if (i.ball) {
      row.appendChild(stat(String(Math.round(i.ball.speed_mph)), 'mph', `${Math.round(i.ball.speed_kmh)} km/h`));
      const from = i.ball.bounce.from_batter_stumps;
      row.appendChild(i.ball.full_toss ? stat('Full', '', 'toss') : stat(from.toFixed(1), 'm', lengthLabel(from)));
      const g = document.createElement('div'); g.className = 'grow'; row.appendChild(g);
      row.appendChild(pitchMap(i.ball, i.pitch_m || 20.12));
    } else {
      row.appendChild(stat('–', '', 'no speed for this ball', true));
    }
    card.appendChild(row);
    if (show3d) {
      const b3 = document.createElement('button'); b3.type = 'button'; b3.className = 'ghost full btn3d'; b3.textContent = '3D view of this ball';
      b3.onclick = show3d; card.appendChild(b3);
    }
    list.appendChild(card);
  }
}

// The clip plays once and stops on its last frame; then watch it again as often as you like,
// or open the 3D view of the ball.
function clipPlayer(i, show3d) {
  const wrap = document.createElement('div'); wrap.className = 'vwrap';
  const v = document.createElement('video');
  v.playsInline = true; v.muted = true; v.preload = 'none'; v.poster = i.poster_url; v.src = i.view_url;
  v.setAttribute('playsinline', ''); v.setAttribute('muted', '');
  const cover = document.createElement('div'); cover.className = 'vcover';
  const btn = (cls, text, fn) => { const b = document.createElement('button'); b.type = 'button'; b.className = cls; b.textContent = text; b.onclick = e => { e.stopPropagation(); fn(); }; return b; };
  const playBig = btn('vplay', 'Play', () => start(true));
  playBig.setAttribute('aria-label', 'Play the clip');
  const ends = document.createElement('div'); ends.className = 'vends hidden';
  ends.append(btn('yellow', 'Watch again', () => start(true)));
  if (show3d) ends.append(btn('light-on-video', '3D view', show3d));
  cover.append(playBig, ends);
  wrap.append(v, cover);
  const state = s => { wrap.dataset.state = s; playBig.classList.toggle('hidden', s !== 'ready' && s !== 'paused'); ends.classList.toggle('hidden', s !== 'ended'); cover.classList.toggle('hidden', s === 'playing'); };
  const start = fromTop => { if (fromTop) v.currentTime = 0; v.play().catch(() => state('ready')); };
  v.addEventListener('playing', () => state('playing'));
  v.addEventListener('ended', () => state('ended'));
  v.addEventListener('pause', () => { if (!v.ended) state('paused'); });
  // tap the picture while it plays to pause, tap again to carry on
  wrap.addEventListener('click', () => { if (wrap.dataset.state === 'playing') v.pause(); else if (wrap.dataset.state === 'paused') start(false); });
  state('ready');
  return wrap;
}
