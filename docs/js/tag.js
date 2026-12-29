import { data, localMode } from './data.js';

const $ = id => document.getElementById(id);
let R = null, L = { players: [] }, sessionId = null, base = '';
const choice = { bowlerGroup: {}, stint: {}, clipBowler: {} };   // id -> player id
const outOfGroup = new Set();                                     // clip ids pulled out of their bowler group

init();

async function init() {
  if (localMode && !new URLSearchParams(location.search).get('src')) {
    note("The club's private storage isn't set up yet, so there are no sessions to tag. This page will list them once uploads are switched on.");
    return;
  }
  try {
    const sessions = await data.sessions();
    if (!sessions.length) { note('No processed sessions yet.'); return; }
    if (sessions.length > 1) {
      $('pick').classList.remove('hidden');
      for (const s of sessions) {
        const o = document.createElement('option');
        o.value = s.id; o.textContent = `${s.net || ''} ${s.date || s.id}`.trim();
        $('sess').appendChild(o);
      }
      $('sess').onchange = () => load($('sess').value);
    }
    L = await data.players();
    L.players = L.players || [];
    await load(sessions[0].id);
  } catch (e) { note(`Couldn't load: ${e.message}`, true); }
}

function note(t, err) { const n = $('note'); n.textContent = t; n.classList.remove('hidden'); n.classList.toggle('error', !!err); }

async function load(id) {
  sessionId = id;
  R = await data.results(id);
  base = data.base(id);
  const saved = await data.tags(id);
  for (const k in choice) choice[k] = {};
  outOfGroup.clear();
  // start from saved tags if there are any
  for (const c of R.clips) {
    const t = saved.clips && saved.clips[c.id];
    if (!t) continue;
    if (t.bowler) choice.clipBowler[c.id] = t.bowler;
    if (t.batter && c.batter_stint) choice.stint[c.batter_stint] = t.batter;
  }
  for (const g of R.bowler_groups) {
    const picks = new Set(g.clips.map(cid => choice.clipBowler[cid]).filter(Boolean));
    if (picks.size === 1) { choice.bowlerGroup[g.id] = [...picks][0]; g.clips.forEach(cid => delete choice.clipBowler[cid]); }
    else if (picks.size > 1) g.clips.forEach(cid => outOfGroup.add(cid));
    else if (g.suggest[0] && g.suggest[0].confidence === 'high') choice.bowlerGroup[g.id] = g.suggest[0].player;
  }
  const stintGroup = Object.fromEntries(R.batter_stints.map(s => [s.id, s.group]));
  for (const s of R.batter_stints) {
    if (choice.stint[s.id]) continue;
    const g = R.batter_groups.find(x => x.id === stintGroup[s.id]);
    if (g && g.suggest[0] && g.suggest[0].confidence === 'high') choice.stint[s.id] = g.suggest[0].player;
  }
  const s = R.session || {};
  $('sub').textContent = `${s.net || ''} · ${s.date || ''}`;
  render();
}

const clipById = id => R.clips.find(c => c.id === id);
const speed = c => (c.ball && c.ball.ok ? `${Math.round(c.ball.speed_mph)} mph` : '');

function playerSelect(current, onPick) {
  const sel = document.createElement('select');
  const opts = [['', 'Choose a player…'], ...L.players.slice().sort((a, b) => a.name.localeCompare(b.name)).map(p => [p.id, p.name]), ['__new', '+ New player…']];
  for (const [v, t] of opts) { const o = document.createElement('option'); o.value = v; o.textContent = t; sel.appendChild(o); }
  sel.value = current || '';
  sel.onchange = () => {
    if (sel.value === '__new') {
      const name = (prompt('New player name') || '').trim();
      if (!name) { sel.value = current || ''; return; }
      const id = 'p-' + Math.random().toString(36).slice(2, 9);
      L.players.push({ id, name });
      onPick(id);
    } else onPick(sel.value || null);
    render();
  };
  return sel;
}

function suggestions(list, apply) {
  const box = document.createElement('div');
  box.className = 'suggest';
  for (const s of (list || []).slice(0, 2)) {
    const b = document.createElement('button');
    b.className = s.confidence === 'high' ? 'yellow' : 'ghost';
    b.textContent = `${s.name}?`;
    b.title = `match ${(1 - s.distance).toFixed(2)}, ${s.confidence}`;
    b.onclick = () => { apply(s.player); render(); };
    box.appendChild(b);
  }
  return box;
}

function thumb(src, caption, cls, onclick) {
  const f = document.createElement('figure');
  if (cls) f.className = cls;
  const img = document.createElement('img');
  img.loading = 'lazy'; img.src = base + src; img.alt = '';
  const fc = document.createElement('figcaption'); fc.textContent = caption;
  f.append(img, fc);
  if (onclick) { f.style.cursor = 'pointer'; f.onclick = onclick; }
  return f;
}

function render() {
  const n = R.clips.length, ok = R.clips.filter(c => c.ball && c.ball.ok).length;
  $('summary').classList.remove('hidden');
  $('summary').innerHTML = '';
  const h = document.createElement('div');
  h.innerHTML = `<b></b><div class="muted"></div>`;
  h.querySelector('b').textContent = `${n} clips · speed and bounce for ${ok}`;
  h.querySelector('.muted').textContent = 'Check each group is one person and pick their name. Tap a picture that belongs to someone else to take it out of the group.';
  $('summary').appendChild(h);

  const bw = $('bowlers'); bw.innerHTML = '<h2 style="font-size:16px">Bowlers</h2>';
  for (const g of R.bowler_groups) {
    const inGroup = g.clips.filter(cid => !outOfGroup.has(cid));
    if (!inGroup.length) continue;
    const div = document.createElement('div'); div.className = 'group';
    const t = document.createElement('div'); t.className = 'row';
    t.innerHTML = `<b class="grow"></b>`;
    t.querySelector('b').textContent = `${inGroup.length} ball${inGroup.length > 1 ? 's' : ''}`;
    if (choice.bowlerGroup[g.id]) { const p = document.createElement('span'); p.className = 'pill ok'; p.textContent = 'named'; t.appendChild(p); }
    div.appendChild(t);
    const th = document.createElement('div'); th.className = 'thumbs';
    for (const cid of inGroup) {
      const c = clipById(cid);
      th.appendChild(thumb(c.thumb_bowler, speed(c), '', () => { outOfGroup.add(cid); render(); }));
    }
    div.appendChild(th);
    if (!choice.bowlerGroup[g.id]) div.appendChild(suggestions(g.suggest, pid => { choice.bowlerGroup[g.id] = pid; }));
    div.appendChild(playerSelect(choice.bowlerGroup[g.id], pid => { choice.bowlerGroup[g.id] = pid; }));
    bw.appendChild(div);
  }
  const odd = R.clips.filter(c => outOfGroup.has(c.id));
  if (odd.length) {
    const h2 = document.createElement('h3'); h2.textContent = 'Taken out of a group'; h2.style.fontSize = '15px'; bw.appendChild(h2);
    for (const c of odd) {
      const div = document.createElement('div'); div.className = 'group row';
      const th = document.createElement('div'); th.className = 'thumbs';
      th.appendChild(thumb(c.thumb_bowler, speed(c), 'out', () => { outOfGroup.delete(c.id); delete choice.clipBowler[c.id]; render(); }));
      const right = document.createElement('div'); right.className = 'grow';
      right.appendChild(playerSelect(choice.clipBowler[c.id], pid => { choice.clipBowler[c.id] = pid; }));
      const m = document.createElement('div'); m.className = 'muted'; m.textContent = 'Tap the picture to put it back.'; right.appendChild(m);
      div.append(th, right); bw.appendChild(div);
    }
  }

  const bt = $('batters'); bt.innerHTML = '<h2 style="font-size:16px">Batters</h2>';
  const groupOf = Object.fromEntries(R.batter_stints.map(s => [s.id, s.group]));
  R.batter_stints.forEach((s, k) => {
    const div = document.createElement('div'); div.className = 'group';
    const t = document.createElement('div'); t.className = 'row';
    t.innerHTML = `<b class="grow"></b>`;
    t.querySelector('b').textContent = `Batting stint ${k + 1} · ${s.clips.length} ball${s.clips.length > 1 ? 's' : ''}`;
    div.appendChild(t);
    const th = document.createElement('div'); th.className = 'thumbs';
    for (const cid of s.clips.slice(0, 8)) { const c = clipById(cid); th.appendChild(thumb(c.thumb_batter, speed(c))); }
    div.appendChild(th);
    const g = R.batter_groups.find(x => x.id === groupOf[s.id]);
    const pick = pid => {
      choice.stint[s.id] = pid;
      // same-looking stints later in the session get the same name if they're still blank
      for (const o of R.batter_stints) if (o.group === s.group && !choice.stint[o.id]) choice.stint[o.id] = pid;
    };
    if (!choice.stint[s.id] && g) div.appendChild(suggestions(g.suggest, pick));
    div.appendChild(playerSelect(choice.stint[s.id], pick));
    bt.appendChild(div);
  });

  const tags = buildTags();
  const missing = R.clips.filter(c => !tags.clips[c.id] || !tags.clips[c.id].bowler || !tags.clips[c.id].batter).length;
  $('savebar').classList.remove('hidden');
  $('left').textContent = missing ? `${missing} clip${missing > 1 ? 's' : ''} still need a name` : 'Everything named';
}

function buildTags() {
  const clips = {};
  for (const c of R.clips) {
    let bowler = null;
    if (outOfGroup.has(c.id)) bowler = choice.clipBowler[c.id] || null;
    else if (c.bowler_group) bowler = choice.bowlerGroup[c.bowler_group] || null;
    const batter = c.batter_stint ? choice.stint[c.batter_stint] || null : null;
    clips[c.id] = { bowler, batter };
  }
  return { session: sessionId, tagged_at: new Date().toISOString(), clips };
}

$('save').onclick = async () => {
  $('save').disabled = true;
  try { $('saved').textContent = await data.saveTags(sessionId, buildTags(), L); }
  catch (e) { $('saved').textContent = `Couldn't save: ${e.message}`; }
  $('save').disabled = false;
};
