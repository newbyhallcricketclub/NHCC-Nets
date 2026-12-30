import { lengthLabel, pitchMap } from './data.js';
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

function stat(big, small) {
  const d = document.createElement('div'); d.className = 'stat';
  d.innerHTML = '<b></b><span></span>';
  d.querySelector('b').textContent = big; d.querySelector('span').textContent = small;
  return d;
}

function render() {
  const who = $('who').value;
  $('fBowl').className = role === 'bowler' ? 'grow' : 'ghost grow';
  $('fBat').className = role === 'batter' ? 'grow' : 'ghost grow';
  const mine = items.filter(i => i.player === who && i.role === role);
  const sp = mine.map(i => i.ball && i.ball.speed_mph).filter(Boolean);
  $('totals').textContent = mine.length
    ? `${mine.length} ball${mine.length > 1 ? 's' : ''}` + (role === 'bowler' && sp.length ? ` · fastest ${Math.round(Math.max(...sp))} mph · average ${Math.round(sp.reduce((a, b) => a + b, 0) / sp.length)} mph` : '')
    : `No ${role === 'bowler' ? 'bowling' : 'batting'} clips yet. Clips appear once a coach has tagged the session.`;
  const list = $('list'); list.innerHTML = '';
  let lastDay = '';
  for (const i of mine) {
    const day = i.date || (i.recorded_at || '').slice(0, 10);
    if (day !== lastDay) {
      const h = document.createElement('h3');
      h.style.cssText = 'font-size:15px;margin:18px 0 8px';
      h.textContent = `${new Date(day).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })} · ${i.net}`;
      list.appendChild(h);
      lastDay = day;
    }
    const card = document.createElement('div'); card.className = 'card clip';
    const v = document.createElement('video');
    v.controls = true; v.playsInline = true; v.preload = 'none';
    v.poster = i.poster_url; v.src = i.view_url;
    card.appendChild(v);
    const row = document.createElement('div'); row.className = 'stats';
    if (i.ball) {
      row.appendChild(stat(`${Math.round(i.ball.speed_mph)} mph`, `${Math.round(i.ball.speed_kmh)} km/h`));
      const from = i.ball.bounce.from_batter_stumps;
      row.appendChild(stat(i.ball.full_toss ? 'Full toss' : `${from.toFixed(1)} m`, i.ball.full_toss ? '' : lengthLabel(from)));
      const g = document.createElement('div'); g.className = 'grow'; row.appendChild(g);
      row.appendChild(pitchMap(i.ball, i.pitch_m || 20.12));
    } else {
      row.appendChild(stat('—', 'no speed for this ball'));
    }
    card.appendChild(row);
    list.appendChild(card);
  }
}
