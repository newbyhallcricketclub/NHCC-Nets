import { data, localMode, lengthLabel, pitchMap } from './data.js';

const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
let L = { players: [] }, items = [], role = 'bowler';

init();

async function init() {
  if (localMode && !params.get('src')) {
    note("Clips will appear here once the club's private storage is switched on. You'll log in with a code sent to your email (a parent's email for juniors) and see only your own clips.");
    return;
  }
  try {
    L = await data.players();
    const sessions = await data.sessions();
    for (const s of sessions) {
      const res = await data.results(s.id);
      const tags = params.get('tags') ? await (await fetch(params.get('tags'))).json() : await data.tags(s.id);
      const base = data.base(s.id);
      for (const c of res.clips) items.push({ c, t: (tags.clips || {})[c.id] || {}, base, session: res.session || {}, pitch: res.pitch_m });
    }
    const sel = $('who');
    for (const p of (L.players || []).slice().sort((a, b) => a.name.localeCompare(b.name))) {
      const o = document.createElement('option'); o.value = p.id; o.textContent = p.name; sel.appendChild(o);
    }
    if (params.get('player')) sel.value = params.get('player');
    sel.onchange = render;
    $('fBowl').onclick = () => { role = 'bowler'; render(); };
    $('fBat').onclick = () => { role = 'batter'; render(); };
    $('controls').classList.remove('hidden');
    render();
  } catch (e) { note(`Couldn't load clips: ${e.message}`, true); }
}

function note(t, err) { const n = $('note'); n.textContent = t; n.classList.remove('hidden'); n.classList.toggle('error', !!err); }

function render() {
  const who = $('who').value;
  $('fBowl').className = role === 'bowler' ? 'grow' : 'ghost grow';
  $('fBat').className = role === 'batter' ? 'grow' : 'ghost grow';
  const mine = items.filter(i => i.t[role] === who).sort((a, b) => (b.c.recorded_at || '').localeCompare(a.c.recorded_at || ''));
  const sp = mine.map(i => i.c.ball && i.c.ball.ok ? i.c.ball.speed_mph : null).filter(x => x);
  $('totals').textContent = mine.length
    ? `${mine.length} ball${mine.length > 1 ? 's' : ''}` + (role === 'bowler' && sp.length ? ` · fastest ${Math.round(Math.max(...sp))} mph · average ${Math.round(sp.reduce((a, b) => a + b, 0) / sp.length)} mph` : '')
    : `No ${role === 'bowler' ? 'bowling' : 'batting'} clips yet.`;
  const list = $('list'); list.innerHTML = '';
  for (const { c, base, session, pitch } of mine) {
    const card = document.createElement('div'); card.className = 'card clip';
    const v = document.createElement('video');
    v.controls = true; v.playsInline = true; v.preload = 'none';
    v.poster = base + c.poster; v.src = base + c.view;
    card.appendChild(v);
    const row = document.createElement('div'); row.className = 'stats';
    const ok = c.ball && c.ball.ok;
    const stat = (big, small) => { const d = document.createElement('div'); d.className = 'stat'; d.innerHTML = '<b></b><span></span>'; d.querySelector('b').textContent = big; d.querySelector('span').textContent = small; return d; };
    if (ok) {
      row.appendChild(stat(`${Math.round(c.ball.speed_mph)} mph`, `${Math.round(c.ball.speed_kmh)} km/h`));
      const from = c.ball.bounce.from_batter_stumps;
      row.appendChild(stat(c.ball.full_toss ? 'Full toss' : `${from.toFixed(1)} m`, c.ball.full_toss ? '' : lengthLabel(from)));
      const g = document.createElement('div'); g.className = 'grow'; row.appendChild(g);
      row.appendChild(pitchMap(c.ball, pitch || 20.12));
    } else {
      row.appendChild(stat('—', "couldn't track this ball"));
    }
    card.appendChild(row);
    const m = document.createElement('div'); m.className = 'muted';
    m.textContent = `${session.net || ''} · ${c.recorded_at ? new Date(c.recorded_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : session.date || ''}`;
    card.appendChild(m);
    list.appendChild(card);
  }
}
