import { data, localMode, fileUrl } from './data.js';
import { me, loginForm, whoBar, call } from './auth.js';

const $ = id => document.getElementById(id);
let R = null, L = { players: [] }, sessionId = null;
const choice = { bowlerGroup: {}, stint: {}, clipBowler: {}, clipBatter: {} };   // -> player id
const outOfGroup = new Set();     // shown clips pulled out of their bowler group
const keep = new Set();           // held-back clips (no ball found) that were real balls
const hide = new Set();           // shown clips that weren't balls

init();

async function init() {
  if (!localMode) {
    let m = await me();
    if (!m) m = await loginForm($('login'), { title: 'Coach log in', note: 'Tagging is for club coaches.' });
    if (m.role !== 'coach') { note('Only club coaches can tag sessions. If you should be able to, ask the club to add your email.'); return; }
    $('login').appendChild(whoBar(m));
  }
  try {
    const sessions = await data.sessions();
    const ready = sessions.filter(s => s.state === 'ready' || localMode);
    const waiting = sessions.filter(s => s.state && s.state !== 'ready');
    if (waiting.length) showWaiting(waiting);
    if (!ready.length) { if (!waiting.length) note('No sessions yet. Record nets and upload the clips, and the session appears here to tag once it’s processed.'); return; }
    $('pick').classList.remove('hidden');
    for (const s of ready) {
      const o = document.createElement('option');
      o.value = s.id;
      o.textContent = sessionName(s) + (s.bowling === 'machine' ? (s.solo ? ', solo net' : ', bowling machine') : '') +
        (s.balls != null ? `, ${s.balls} ball${s.balls === 1 ? '' : 's'}` : '') + (s.tags_at ? ' (tagged)' : '');
      $('sess').appendChild(o);
    }
    $('sess').onchange = () => load($('sess').value);
    if (!localMode) { showStorage(); showSettings(); }
    $('delSess').onclick = deleteCurrent;
    if (localMode) $('delSess').classList.add('hidden');
    L = await data.players();
    L.players = L.players || [];
    await load(ready[0].id);
  } catch (e) { note(`Couldn't load: ${e.message}`, true); }
}

// Sessions not ready yet, with a "Process now" button where it helps.
function showWaiting(list) {
  const box = $('waiting');
  box.innerHTML = '';
  box.classList.remove('hidden');
  box.appendChild(el('h2', '', 'Not ready yet'));
  const mins = t => t ? (Date.now() - new Date(t).getTime()) / 60000 : Infinity;
  for (const s of list) {
    const row = el('div', 'row');
    row.style.cssText = 'padding:8px 0;border-top:1px solid var(--line)';
    const words = {
      uploading: 'upload not finished: open Record nets on the phone that recorded it and tap Upload',
      uploaded: 'waiting to be processed',
      processing: 'being processed (about 10 minutes)',
      failed: `processing failed${s.error ? ': ' + s.error : ''}`,
    }[s.state] || s.state;
    const left = el('div', 'grow'); left.append(el('b', '', s.id), el('div', 'muted', words));
    row.appendChild(left);
    const stuck = s.state === 'processing' && mins(s.started_at || s.updated) > 45;
    if (s.state === 'uploaded' || s.state === 'failed' || stuck) {
      const b = el('button', 'ghost', 'Process now');
      b.onclick = async () => {
        b.disabled = true;
        try {
          const r = await call('POST', `/api/sessions/${encodeURIComponent(s.id)}/process`);
          left.lastChild.textContent = r.started ? 'started: about 10 minutes' : "couldn't reach GitHub: try again shortly, or run it from the repository's Actions tab";
        } catch (e) { left.lastChild.textContent = e.message; b.disabled = false; }
      };
      row.appendChild(b);
    }
    box.appendChild(row);
  }
}

async function showStorage() {
  try {
    const u = await call('GET', '/api/storage');
    const gb = b => (b / 1e9).toFixed(1);
    $('storage').textContent = `Storage: ${gb(u.bytes)} GB of the free ${gb(u.free_bytes)} GB (${Math.round(u.percent)}%)`;
    $('storage').style.color = u.percent >= 80 ? 'var(--bad)' : '';
  } catch { /* not important */ }
}

async function showSettings() {
  try {
    const st = await call('GET', '/api/settings');
    const cb = $('untagged');
    cb.checked = !!st.delete_untagged;
    $('untaggedRow').classList.remove('hidden');
    cb.onchange = async () => {
      try { await call('PUT', '/api/settings', { delete_untagged: cb.checked }); }
      catch (e) { cb.checked = !cb.checked; note(`Couldn't change the setting: ${e.message}`, true); }
    };
  } catch { /* not important */ }
}

async function deleteCurrent() {
  const id = $('sess').value;
  if (!id || !confirm(`Delete session ${id}? Its clips, speeds and names go for everyone, and can't be brought back.`)) return;
  try {
    await call('DELETE', `/api/sessions/${encodeURIComponent(id)}`);
    location.reload();
  } catch (e) { note(`Couldn't delete: ${e.message}`, true); }
}

function note(t, err) { const n = $('note'); n.textContent = t; n.classList.remove('hidden'); n.classList.toggle('error', !!err); }

async function load(id) {
  sessionId = id;
  R = await data.results(id);
  // clips cleared out after four weeks with nobody named
  const gone = new Set(R.clips.filter(c => c.deleted).map(c => c.id));
  if (gone.size) {
    R.clips = R.clips.filter(c => !gone.has(c.id));
    for (const g of R.bowler_groups) g.clips = g.clips.filter(cid => !gone.has(cid));
    R.bowler_groups = R.bowler_groups.filter(g => g.clips.length);
    for (const st of R.batter_stints) st.clips = st.clips.filter(cid => !gone.has(cid));
    R.batter_stints = R.batter_stints.filter(st => st.clips.length);
  }
  const saved = await data.tags(id);
  for (const k in choice) choice[k] = {};
  [outOfGroup, keep, hide].forEach(s => s.clear());
  for (const c of R.clips) {
    const t = (saved.clips || {})[c.id];
    if (!t) continue;
    if (t.keep) keep.add(c.id);
    if (t.hide) { hide.add(c.id); outOfGroup.add(c.id); }
    if (t.bowler) choice.clipBowler[c.id] = t.bowler;
    if (t.batter) { if (c.batter_stint && !c.hidden) choice.stint[c.batter_stint] = t.batter; else choice.clipBatter[c.id] = t.batter; }
  }
  for (const g of R.bowler_groups) {
    const picks = new Set(g.clips.filter(cid => !outOfGroup.has(cid)).map(cid => choice.clipBowler[cid]).filter(Boolean));
    if (picks.size === 1) choice.bowlerGroup[g.id] = [...picks][0];
    else if (picks.size > 1) g.clips.forEach(cid => outOfGroup.add(cid));
    else if (g.suggest[0] && g.suggest[0].confidence === 'high') choice.bowlerGroup[g.id] = g.suggest[0].player;
  }
  for (const s of R.batter_stints) {
    if (choice.stint[s.id]) continue;
    const g = R.batter_groups.find(x => x.id === s.group);
    if (g && g.suggest[0] && g.suggest[0].confidence === 'high') choice.stint[s.id] = g.suggest[0].player;
  }
  const s = R.session || {};
  $('sub').textContent = [s.net, s.date && new Date(s.date).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })].filter(Boolean).join(', ');
  render();
}

// "202612301054-net1" -> "Wed 30 Dec, 10:54, Net 1"
function sessionName(s) {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})-net(\d+)/.exec(s.id || '');
  if (!m) return s.id;
  const d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  return `${d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}, ${m[4]}:${m[5]}, ${s.net || 'Net ' + m[6]}`;
}

const clipById = id => R.clips.find(c => c.id === id);
// a bowling machine session: the machine bowled every ball, so only batters are named
const isMachine = () => !!R && (R.session || {}).bowling === 'machine';
const person = id => !!id && id !== 'machine';
const speed = c => (c.ball && c.ball.ok ? `${Math.round(c.ball.speed_mph)} mph` : '');
const known = id => L.players.some(p => p.id === id);

function playerSelect(current, onPick) {
  const sel = document.createElement('select');
  const opts = [['', 'Not signed up / not sure'], ...L.players.slice().sort((a, b) => a.name.localeCompare(b.name)).map(p => [p.id, p.name + (p.junior ? ' (junior)' : '')])];
  for (const [v, t] of opts) { const o = document.createElement('option'); o.value = v; o.textContent = t; sel.appendChild(o); }
  sel.value = current && known(current) ? current : '';
  sel.onchange = () => { onPick(sel.value || null); render(); };
  return sel;
}

function suggestions(list, apply) {
  const box = document.createElement('div');
  box.className = 'suggest';
  for (const s of (list || []).filter(s => known(s.player)).slice(0, 2)) {
    const b = document.createElement('button');
    b.className = s.confidence === 'high' ? 'yellow' : 'ghost';
    b.textContent = `${s.name}?`;
    b.onclick = () => { apply(s.player); render(); };
    box.appendChild(b);
  }
  return box;
}

function thumb(src, caption, cls, onclick) {
  const f = document.createElement('figure');
  if (cls) f.className = cls;
  const img = document.createElement('img');
  img.loading = 'lazy'; img.src = fileUrl(src); img.alt = '';
  const fc = document.createElement('figcaption'); fc.textContent = caption;
  f.append(img, fc);
  if (onclick) { f.style.cursor = 'pointer'; f.onclick = onclick; }
  return f;
}

// A row of pictures. Each item is { c: clip, action: { label, fn } | null }; tapping a
// picture opens it large, and the action (take out, keep, put back) is a button there.
function thumbRow(items, src, caption, cls) {
  const th = el('div', 'thumbs');
  items.forEach((it, i) => th.appendChild(thumb(src(it.c), caption(it.c), cls, () => openViewer(items, i))));
  return th;
}

let closeViewer = null;   // set while the viewer is open; the phone's back button closes it
window.addEventListener('popstate', () => { if (closeViewer) { const f = closeViewer; closeViewer = null; f(); } });

function openViewer(items, start) {
  let i = start;
  const ov = el('div', 'viewer'); ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-modal', 'true');
  const box = el('div', 'vbox');
  const top = el('div', 'row'); const title = el('b', 'grow');
  const x = el('button', 'ghost vbtn', '✕'); x.setAttribute('aria-label', 'Close');
  top.append(title, x);
  const vid = document.createElement('video');
  vid.muted = true; vid.loop = true; vid.autoplay = true; vid.controls = true;
  vid.setAttribute('playsinline', ''); vid.setAttribute('muted', '');
  const crops = el('div', 'vcrops');
  const crop = label => {
    const f = document.createElement('figure'); const im = document.createElement('img'); im.alt = label;
    im.onerror = () => { f.style.display = 'none'; };
    f.append(im, el('figcaption', '', label)); crops.appendChild(f); return [f, im];
  };
  const [bf, bi] = crop('Bowler'), [tf, ti] = crop('Batter');
  const nav = el('div', 'row vnav');
  const prev = el('button', 'ghost vbtn grow', '‹ Previous'), next = el('button', 'ghost vbtn grow', 'Next ›');
  nav.append(prev, next);
  const act = el('button', 'yellow full');
  box.append(top, vid, crops, nav, act);
  ov.appendChild(box);

  const show = () => {
    const { c, action } = items[i];
    title.textContent = `${items.length > 1 ? `${i + 1} of ${items.length}: ` : ''}${speed(c) || 'no speed'}`;
    vid.poster = fileUrl(c.poster); vid.src = fileUrl(c.view);
    vid.play().catch(() => {});
    for (const [f, im, src] of [[bf, bi, c.thumb_bowler], [tf, ti, c.thumb_batter]]) {
      f.style.display = src ? '' : 'none'; if (src) im.src = fileUrl(src);
    }
    prev.disabled = i === 0; next.disabled = i === items.length - 1;
    nav.style.display = items.length > 1 ? '' : 'none';
    act.style.display = action ? '' : 'none';
    if (action) act.textContent = action.label;
  };
  const go = d => { const j = i + d; if (j >= 0 && j < items.length) { i = j; show(); } };
  const onKey = e => { if (e.key === 'Escape') close(); else if (e.key === 'ArrowLeft') go(-1); else if (e.key === 'ArrowRight') go(1); };
  const teardown = () => { vid.pause(); vid.removeAttribute('src'); vid.load(); ov.remove(); document.body.style.overflow = ''; document.removeEventListener('keydown', onKey); };
  const close = () => { if (closeViewer) history.back(); };
  closeViewer = teardown;
  history.pushState({ viewer: 1 }, '');

  x.onclick = close;
  ov.onclick = e => { if (e.target === ov) close(); };
  prev.onclick = () => go(-1); next.onclick = () => go(1);
  act.onclick = () => { const fn = items[i].action.fn; close(); fn(); };
  let sx = null, sy = null;   // swipe left/right on the close-ups to move between pictures
  crops.addEventListener('touchstart', e => { sx = e.touches[0].clientX; sy = e.touches[0].clientY; }, { passive: true });
  crops.addEventListener('touchend', e => {
    if (sx === null) return;
    const dx = e.changedTouches[0].clientX - sx, dy = e.changedTouches[0].clientY - sy; sx = null;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) go(dx < 0 ? 1 : -1);
  });
  document.addEventListener('keydown', onKey);
  document.body.style.overflow = 'hidden';
  document.body.appendChild(ov);
  show();
}

function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; }

function render() {
  const shown = R.clips.filter(c => !c.hidden), held = R.clips.filter(c => c.hidden);
  const ok = shown.filter(c => c.ball && c.ball.ok).length;
  $('summary').classList.remove('hidden');
  $('summary').innerHTML = '';
  $('summary').append(el('h2', '', shown.length ? `${shown.length} ball${shown.length === 1 ? '' : 's'}, ${ok} with speed and bounce` : 'No balls found in this session'),
    el('div', 'muted', 'Check each group is one person and pick their name. Tap a picture to see it bigger and play the clip; from there you can take it out of the group if it’s someone else or isn’t a ball. Only people who’ve signed up can be named.'));

  const bw = $('bowlers'); bw.innerHTML = ''; if (shown.length) { bw.appendChild(el('h2', 'section-title', 'Bowlers')); }
  if (isMachine() && shown.length) {
    const g = el('div', 'group');
    g.append(el('b', '', 'Bowling machine'), el('div', 'muted', (R.session.solo
      ? 'A solo net: the player who uploaded it was named as the batter on every ball. Only change the batter below if someone else batted.'
      : 'The machine bowled every ball, so only the batters need naming.')));
    bw.appendChild(g);
  }
  for (const g of R.bowler_groups) {
    const inGroup = g.clips.filter(cid => !outOfGroup.has(cid));
    if (!inGroup.length) continue;
    const div = el('div', 'group');
    const t = el('div', 'row'); t.appendChild(el('b', 'grow', `${inGroup.length} ball${inGroup.length > 1 ? 's' : ''}`));
    if (choice.bowlerGroup[g.id]) t.appendChild(el('span', 'pill ok', 'named'));
    div.appendChild(t);
    div.appendChild(thumbRow(inGroup.map(cid => ({ c: clipById(cid),
      action: { label: 'Not this person: take it out of the group', fn: () => { outOfGroup.add(cid); render(); } } })),
      c => c.thumb_bowler, speed));
    if (!choice.bowlerGroup[g.id]) div.appendChild(suggestions(g.suggest, pid => { choice.bowlerGroup[g.id] = pid; }));
    div.appendChild(playerSelect(choice.bowlerGroup[g.id], pid => { choice.bowlerGroup[g.id] = pid; }));
    bw.appendChild(div);
  }
  const odd = shown.filter(c => outOfGroup.has(c.id));
  if (odd.length) {
    bw.appendChild(el('h2', 'section-title', 'Taken out of a group'));
    for (const c of odd) bw.appendChild(singleClip(c, { bowlerPicker: true, batterFromStint: true, hideBox: true,
      back: () => { outOfGroup.delete(c.id); hide.delete(c.id); delete choice.clipBowler[c.id]; render(); } }));
  }

  const bt = $('batters'); bt.innerHTML = ''; if (shown.some(c => !hide.has(c.id) && c.batter_stint)) { bt.appendChild(el('h2', 'section-title', 'Batters')); }
  R.batter_stints.forEach((s, k) => {
    const clips = s.clips.filter(cid => !hide.has(cid));
    if (!clips.length) return;
    const div = el('div', 'group');
    div.appendChild(el('b', '', `Batting stint ${k + 1}, ${clips.length} ball${clips.length > 1 ? 's' : ''}`));
    div.appendChild(thumbRow(clips.map(cid => ({ c: clipById(cid), action: null })), c => c.thumb_batter, speed));
    const g = R.batter_groups.find(x => x.id === s.group);
    const pick = pid => {
      choice.stint[s.id] = pid;
      for (const o of R.batter_stints) if (o.group === s.group && !choice.stint[o.id]) choice.stint[o.id] = pid;
    };
    if (!choice.stint[s.id] && g) div.appendChild(suggestions(g.suggest, pick));
    div.appendChild(playerSelect(choice.stint[s.id], pick));
    bt.appendChild(div);
  });

  const hb = $('held'); hb.innerHTML = '';
  if (held.length) {
    const d = el('details', 'group');
    const sm = el('summary', '', `No ball found (${held.length}): batters walking in, people walking past. Open to keep any that were real balls.`);
    sm.style.cursor = 'pointer';
    d.appendChild(sm);
    d.open = held.some(c => keep.has(c.id));
    const th = thumbRow(held.filter(c => !keep.has(c.id)).map(c => ({ c,
      action: { label: 'It’s a real ball: keep it', fn: () => { keep.add(c.id); render(); } } })),
      c => c.poster, () => 'tap to see');
    th.style.marginTop = '10px';
    d.appendChild(th);
    for (const c of held.filter(c => keep.has(c.id))) d.appendChild(singleClip(c, { bowlerPicker: true, batterPicker: true,
      back: () => { keep.delete(c.id); delete choice.clipBowler[c.id]; delete choice.clipBatter[c.id]; render(); }, poster: true }));
    hb.appendChild(d);
  }

  const tags = buildTags();
  const shownNow = R.clips.filter(c => (!c.hidden || keep.has(c.id)) && !hide.has(c.id));
  const missing = shownNow.filter(c => !person(tags.clips[c.id].bowler) && !person(tags.clips[c.id].batter)).length;
  $('savebar').classList.remove('hidden');
  $('left').textContent = missing ? `${missing} ball${missing > 1 ? 's' : ''} with nobody named (they’ll be kept but no one can watch them)` : 'Every ball has someone named';
}

function singleClip(c, o) {
  const div = el('div', 'group row');
  const th = thumbRow([{ c, action: { label: o.poster ? 'Not a ball: put it back' : 'Put it back in its group', fn: o.back } }],
    x => o.poster ? x.poster : x.thumb_bowler, speed, 'out');
  const right = el('div', 'grow');
  if (o.bowlerPicker && !isMachine()) { right.appendChild(el('div', 'muted', 'Bowler')); right.appendChild(playerSelect(choice.clipBowler[c.id], pid => { choice.clipBowler[c.id] = pid; })); }
  if (o.batterPicker) { right.appendChild(el('div', 'muted', 'Batter')); right.appendChild(playerSelect(choice.clipBatter[c.id], pid => { choice.clipBatter[c.id] = pid; })); }
  if (o.hideBox) {
    const lab = el('label', ''); lab.style.cssText = 'display:flex;gap:8px;align-items:center;font-weight:500';
    const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = hide.has(c.id); cb.style.cssText = 'width:20px;height:20px';
    cb.onchange = () => { cb.checked ? hide.add(c.id) : hide.delete(c.id); render(); };
    lab.append(cb, document.createTextNode('Not a ball (hide it)'));
    right.appendChild(lab);
  }
  right.appendChild(el('div', 'muted', 'Tap the picture to see it bigger or put it back.'));
  div.append(th, right);
  return div;
}

function buildTags() {
  const clips = {};
  for (const c of R.clips) {
    let bowler = null, batter = null;
    if (c.hidden) {
      if (keep.has(c.id)) { bowler = choice.clipBowler[c.id] || null; batter = choice.clipBatter[c.id] || null; }
    } else {
      bowler = outOfGroup.has(c.id) ? choice.clipBowler[c.id] || null : (c.bowler_group ? choice.bowlerGroup[c.bowler_group] || null : null);
      batter = c.batter_stint ? choice.stint[c.batter_stint] || null : null;
    }
    if (isMachine()) bowler = 'machine';
    clips[c.id] = { bowler, batter, keep: keep.has(c.id), hide: hide.has(c.id) };
  }
  return { session: sessionId, clips };
}

$('save').onclick = async () => {
  $('save').disabled = true;
  try { $('saved').textContent = await data.saveTags(sessionId, buildTags()); }
  catch (e) { $('saved').textContent = `Couldn't save: ${e.message}`; }
  $('save').disabled = false;
};
