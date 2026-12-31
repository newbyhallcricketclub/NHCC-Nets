// Phoenix Eye (Newby Hall CC's nets video app): the club's private storage and logins (a Cloudflare Worker with an R2 bucket).
//
// What lives in the bucket:
//   accounts/<hash>.json        one per email: name, role, the players it covers, privacy consent
//   players.json                everyone who has signed up and can be tagged (names only)
//   library.json                learned looks for name suggestions (written by processing)
//   codes/<hash>.json           short-lived login codes
//   sessions/<id>/...           session.json, empty*.jpg, clips/, out/ (results, viewing copies), tags.json, status.json
//   index/players/<id>.json     the clips each player is tagged in (rebuilt when tags are saved)
//
// Who sees what: coaches see everything. Anyone else sees a clip only when one of their
// players (themselves, or their children) is tagged in it as bowler or batter, and the
// clip hasn't been held back. Videos are served through short-lived signed links.

const NOTICE_VERSION = 'nets-2027-v1';
const TOKEN_DAYS = 60;
const LINK_HOURS = 12;
const FREE_BYTES = 10e9;                 // R2's free storage allowance (10 GB); charges start above it
const WARN_AT = [0.8, 0.9, 1.0];         // email the coaches as storage passes 80%, 90% and 100% of it
const UNTAGGED_DAYS = 28;                // clips with nobody named are deleted this long after the session
const enc = new TextEncoder();

export { clearUntagged };

export default {
  // Daily (Cloudflare cron trigger, see wrangler.toml): delete clips nobody was named in.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(clearUntagged(env).then(r => console.log('untagged clean-up', JSON.stringify(r))));
  },
  async fetch(req, env) {
    const url = new URL(req.url);
    const cors = corsHeaders(req, env);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    try {
      const res = await route(req, env, url);
      for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
      return res;
    } catch (e) {
      const status = e.status || 500;
      const body = { error: status === 500 ? 'Something went wrong' : e.message };
      if (status === 500) console.log('error', e && e.stack || e);
      return json(body, status, cors);
    }
  },
};

async function route(req, env, url) {
  // tolerate a doubled slash (e.g. an address saved with a trailing /) and a trailing one
  const p = url.pathname.replace(/^\/{2,}/, '/').replace(/\/+$/, '');
  const m = req.method;
  if (p === '' || p === '/api') return json({ ok: true, service: 'nhcc-nets' });

  // ---- sign up and log in (no login needed) ----
  if (p === '/api/signup' && m === 'POST') return signup(req, env);
  if (p === '/api/login' && m === 'POST') return login(req, env);
  if (p === '/api/verify' && m === 'POST') return verify(req, env);

  // ---- files through signed links ----
  if (p.startsWith('/files/') && (m === 'GET' || m === 'HEAD')) return serveFile(req, env, url);

  // ---- processing (GitHub Actions), with the shared key ----
  if (p.startsWith('/internal/')) return internal(req, env, url, p);

  // ---- everything else needs a login ----
  const me = await auth(req, env);
  if (p === '/api/me' && m === 'GET') return json(await meView(env, me));
  if (p === '/api/my-clips' && m === 'GET') return myClips(env, me, url);
  const bm = p.match(/^\/api\/players\/(p-[A-Za-z0-9]{1,16})\/bats$/);
  if (bm && m === 'PUT') return setBats(req, env, me, bm[1]);
  // players can upload (and delete) their own bowling machine sessions; everything else is for coaches
  const sm = p.match(/^\/api\/sessions\/([A-Za-z0-9_-]{1,64})(?:\/(.*))?$/);
  if (sm && me.role !== 'coach') return playerSession(req, env, me, sm[1], sm[2] || '', m);

  requireCoach(me);
  if (p === '/api/players' && m === 'GET') {
    const pl = await getJSON(env, 'players.json', { players: [] });
    return json({ players: pl.players.map(({ id, name, junior, bats }) => ({ id, name, junior, bats: bats || null })) });
  }
  if (p === '/api/sessions' && m === 'GET') return listSessions(env);
  if (p === '/api/storage' && m === 'GET') return json(await storageUse(env));
  if (p === '/api/settings' && m === 'GET') return json(await settings(env));
  if (p === '/api/settings' && m === 'PUT') {
    const b = await req.json();
    const st = await settings(env);
    if (typeof b.delete_untagged === 'boolean') st.delete_untagged = b.delete_untagged;
    st.updated = now(); st.updated_by = me.email;
    await putJSON(env, 'settings.json', st);
    return json(st);
  }
  if (sm) {
    const [, sid, rest = ''] = sm;
    const base = `sessions/${sid}/`;
    if (rest === '' && m === 'PUT') return putSession(env, sid, await req.json(), me);
    const up = await sessionUpload(req, env, me, sid, rest, m);
    if (up) return up;
    if (rest === 'results' && m === 'GET') {
      const results = await getJSON(env, base + 'out/results.json', null);
      if (!results) throw httpError(404, 'Not processed yet');
      const prefix = base + 'out/';
      return json({ results, files: { base: `${url.origin}/files/${prefix}`, query: await signQuery(env, prefix, true) } });
    }
    if (rest === 'tags' && m === 'GET') return json(await getJSON(env, base + 'tags.json', { clips: {} }));
    if (rest === 'tags' && m === 'PUT') return saveTags(req, env, sid, me);
  }
  throw httpError(404, 'Not found');
}

// ---------------- uploading a session ----------------

async function putSession(env, sid, s, me) {
  const base = `sessions/${sid}/`;
  const cur = await getJSON(env, base + 'session.json', null);
  const pl = await getJSON(env, 'players.json', { players: [] });
  s.id = sid;
  s.bowling = s.bowling === 'machine' ? 'machine' : 'bowlers';
  // a solo net: one batter facing the machine, named on every ball by itself
  const solo = s.bowling === 'machine' && s.solo && pl.players.some(x => x.id === s.solo.player) ? { player: s.solo.player } : null;
  if (solo) s.solo = solo; else delete s.solo;
  s.owner = (cur && cur.owner) || me.email;
  await putJSON(env, base + 'session.json', s);
  await setStatus(env, sid, { state: 'uploading', uploaded_by: me.email, bowling: s.bowling, solo: !!solo });
  return json({ ok: true });
}

// the stills, clips and Process now: the same for a coach and for a player's own session
async function sessionUpload(req, env, me, sid, rest, m) {
  const base = `sessions/${sid}/`;
  // empty.jpg from setup, empty-2.jpg, empty-3.jpg… after each Recalibrate
  if (/^empty(-\d{1,3})?\.jpg$/.test(rest) && m === 'PUT') { await putBody(env, base + rest, req); return json({ ok: true }); }
  const cm = rest.match(/^clips\/([A-Za-z0-9_-]{1,40}\.(mp4|webm|mov))$/);
  if (cm && m === 'PUT') { await putBody(env, base + 'clips/' + cm[1], req); return json({ ok: true }); }
  if (rest === '' && m === 'DELETE') return deleteSession(env, sid, me);
  if (rest === 'process' && m === 'POST') {
    // called when an upload finishes, and by the tagging page's "Process now" button
    await setStatus(env, sid, { state: 'uploaded', uploaded_at: now(), error: null, clip_bytes: await prefixBytes(env, base + 'clips/') });
    await checkStorage(env);
    const started = await startProcessing(env, `session ${sid}`);
    if (started) await setStatus(env, sid, { started_at: now() });
    return json({ ok: true, started });
  }
  return null;
}

async function playerSession(req, env, me, sid, rest, m) {
  const cur = await getJSON(env, `sessions/${sid}/session.json`, null);
  if (cur && cur.owner !== me.email) throw httpError(403, 'Only coaches can do that');
  if (rest === '' && m === 'PUT') {
    const s = await req.json();
    if (s.bowling !== 'machine' || !s.solo || !(me.players || []).includes(s.solo.player))
      throw httpError(403, 'Players can upload their own bowling machine sessions. Sessions with bowlers are uploaded by a coach.');
    return putSession(env, sid, s, me);
  }
  if (!cur) throw httpError(403, 'Only coaches can do that');
  const up = await sessionUpload(req, env, me, sid, rest, m);
  if (up) return up;
  throw httpError(403, 'Only coaches can do that');
}

// ---------------- accounts ----------------

async function signup(req, env) {
  const b = await req.json().catch(() => ({}));
  const email = cleanEmail(b.email);
  const name = cleanName(b.name);
  const juniors = (Array.isArray(b.juniors) ? b.juniors : []).map(cleanName).filter(Boolean).slice(0, 6);
  if (!email) throw httpError(400, 'Please enter a valid email address');
  if (!name) throw httpError(400, 'Please enter your name');
  if (b.consent !== true) throw httpError(400, 'Please read and agree to the privacy notice');
  if (!b.self && !juniors.length && roleOf(env, email) !== 'coach') throw httpError(400, 'Tick that you’ll be in the nets yourself, or add a child');
  const h = await sha(email);
  const key = `accounts/${h}.json`;
  const acc = (await getJSON(env, key, null)) || { id: h.slice(0, 20), email, created: now(), players: [] };
  acc.name = name;
  acc.consent = { notice: NOTICE_VERSION, at: now() };
  const pl = await getJSON(env, 'players.json', { players: [] });
  const mine = pl.players.filter(x => x.account === acc.id);
  const add = (pname, junior) => {
    if (mine.some(x => x.name.toLowerCase() === pname.toLowerCase())) return;
    const pid = 'p-' + rand(8);
    const row = { id: pid, name: pname, junior, account: acc.id, created: now() };
    pl.players.push(row); mine.push(row);
  };
  if (b.self) add(name, false);
  for (const j of juniors) add(j, true);
  acc.players = mine.map(x => x.id);
  await putJSON(env, key, acc);
  await putJSON(env, 'players.json', pl);
  await sendCode(env, email, h, 'Your Phoenix Eye sign-up code');
  return json({ ok: true });
}

async function login(req, env) {
  const b = await req.json().catch(() => ({}));
  const email = cleanEmail(b.email);
  if (!email) throw httpError(400, 'Please enter a valid email address');
  const h = await sha(email);
  const acc = await getJSON(env, `accounts/${h}.json`, null);
  if (acc) await sendCode(env, email, h, 'Your Phoenix Eye login code');
  // same answer either way, so the page can't be used to check who has signed up
  return json({ ok: true });
}

async function sendCode(env, email, h, subject) {
  const prev = await getJSON(env, `codes/${h}.json`, null);
  if (prev && prev.sent && Date.now() - prev.sent < 30_000) return;     // no more than one every 30 s
  const code = String(100000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900000));
  await putJSON(env, `codes/${h}.json`, { h: await hmac(env, 'code', h + code), exp: Date.now() + 15 * 60_000, tries: 0, sent: Date.now() });
  await mail(env, email, subject,
    `Your code is ${code}\n\nIt works for 15 minutes. If you didn't ask for it, you can ignore this email.\n\nNewby Hall Cricket Club`);
}

async function verify(req, env) {
  const b = await req.json().catch(() => ({}));
  const email = cleanEmail(b.email);
  const code = String(b.code || '').replace(/\D/g, '');
  if (!email || code.length !== 6) throw httpError(400, 'Enter the 6-digit code from the email');
  const h = await sha(email);
  const ck = `codes/${h}.json`;
  const c = await getJSON(env, ck, null);
  if (!c || c.exp < Date.now() || c.tries >= 5) throw httpError(400, 'That code has expired. Ask for a new one.');
  if (c.h !== await hmac(env, 'code', h + code)) {
    c.tries += 1; await putJSON(env, ck, c);
    throw httpError(400, 'That code isn’t right');
  }
  await env.BUCKET.delete(ck);
  const acc = await getJSON(env, `accounts/${h}.json`, null);
  if (!acc) throw httpError(400, 'No account for that email');
  const exp = Date.now() + TOKEN_DAYS * 86400_000;
  const body = b64url(JSON.stringify({ a: h, e: exp }));
  const token = `${body}.${await hmac(env, 'token', body)}`;
  return json({ token, me: await meView(env, { ...acc, hash: h, role: roleOf(env, acc.email) }) });
}

async function auth(req, env) {
  const t = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  const [body, sig] = t.split('.');
  if (!body || !sig || sig !== await hmac(env, 'token', body)) throw httpError(401, 'Please log in');
  const { a, e } = JSON.parse(atob(body.replace(/-/g, '+').replace(/_/g, '/')));
  if (e < Date.now()) throw httpError(401, 'Please log in again');
  const acc = await getJSON(env, `accounts/${a}.json`, null);
  if (!acc) throw httpError(401, 'Please log in');
  return { ...acc, hash: a, role: roleOf(env, acc.email) };
}

function roleOf(env, email) {
  const coaches = String(env.COACHES || '').toLowerCase().split(/[,\s]+/).filter(Boolean);
  return coaches.includes(email.toLowerCase()) ? 'coach' : 'player';
}
function requireCoach(me) { if (me.role !== 'coach') throw httpError(403, 'Only coaches can do that'); }

async function meView(env, me) {
  const pl = await getJSON(env, 'players.json', { players: [] });
  const ids = new Set(me.players || []);
  return { email: me.email, name: me.name, role: me.role,
    players: pl.players.filter(x => ids.has(x.id)).map(({ id, name, junior, bats }) => ({ id, name, junior, bats: bats || null })) };
}

// Which way a player bats, so lines can be called off side or leg side. The player, their
// parent, or a coach can set it.
async function setBats(req, env, me, pid) {
  const b = await req.json();
  if (!['right', 'left', null].includes(b.bats)) throw httpError(400, 'bats must be right, left or null');
  if (!(me.players || []).includes(pid) && me.role !== 'coach') throw httpError(403, 'Not your player');
  const pl = await getJSON(env, 'players.json', { players: [] });
  const row = pl.players.find(x => x.id === pid);
  if (!row) throw httpError(404, 'No such player');
  if (b.bats) row.bats = b.bats; else delete row.bats;
  await putJSON(env, 'players.json', pl);
  return json({ ok: true, id: pid, bats: row.bats || null });
}

// ---------------- sessions and tags ----------------

async function listSessions(env) {
  const out = [];
  let cursor;
  do {
    const r = await env.BUCKET.list({ prefix: 'sessions/', delimiter: '/', cursor });
    for (const pre of r.delimitedPrefixes || []) {
      const id = pre.split('/')[1];
      const st = await getJSON(env, `sessions/${id}/status.json`, {});
      out.push({ id, ...st });
    }
    cursor = r.truncated ? r.cursor : undefined;
  } while (cursor);
  out.sort((a, b) => (b.id || '').localeCompare(a.id || ''));
  return json(out);
}

async function setStatus(env, sid, patch) {
  const key = `sessions/${sid}/status.json`;
  const st = await getJSON(env, key, {});
  Object.assign(st, patch, { updated: now() });
  await putJSON(env, key, st);
  return st;
}

// 'machine' stands in for the bowler when a bowling machine bowled. It isn't a player, so it
// has no list of clips and doesn't count as someone being named.
const MACHINE = 'machine';
const named = id => !!id && id !== MACHINE;

async function saveTags(req, env, sid, me) {
  const base = `sessions/${sid}/`;
  const results = await getJSON(env, base + 'out/results.json', null);
  if (!results) throw httpError(404, 'Not processed yet');
  const body = await req.json();
  const out = await writeTags(env, sid, results, body, me.email);
  await startProcessing(env, `tags for ${sid}`);     // learns everyone's look for next time
  return json(out);
}

// After processing, a solo bowling machine session is tagged by itself: the machine bowled
// every ball and the player who uploaded it batted. Once a coach changes the tags, they're left alone.
async function autoTagSolo(env, sid) {
  const base = `sessions/${sid}/`;
  const sess = await getJSON(env, base + 'session.json', null);
  if (!sess || sess.bowling !== 'machine' || !sess.solo || !sess.solo.player) return null;
  const old = await getJSON(env, base + 'tags.json', null);
  if (old && old.tagged_by !== 'auto') return null;
  const results = await getJSON(env, base + 'out/results.json', null);
  if (!results) return null;
  const clips = {};
  for (const c of results.clips) clips[c.id] = { bowler: MACHINE, batter: sess.solo.player };
  return writeTags(env, sid, results, { clips }, 'auto');
}

async function writeTags(env, sid, results, body, by) {
  const base = `sessions/${sid}/`;
  const pl = await getJSON(env, 'players.json', { players: [] });
  const known = new Set(pl.players.map(x => x.id));
  const machine = (results.session || {}).bowling === 'machine';
  const old = await getJSON(env, base + 'tags.json', { clips: {} });
  const tags = { session: sid, tagged_at: now(), tagged_by: by, clips: {} };
  for (const c of results.clips) {
    const t = (body.clips || {})[c.id] || {};
    tags.clips[c.id] = {
      bowler: machine || t.bowler === MACHINE ? MACHINE : known.has(t.bowler) ? t.bowler : null,
      batter: known.has(t.batter) ? t.batter : null,
      keep: !!t.keep,          // a held-back clip (no ball found) the coach says is a real ball
      hide: !!t.hide,          // a clip the coach says isn't a ball
    };
  }
  await putJSON(env, base + 'tags.json', tags);
  await setStatus(env, sid, { tags_at: now() });
  // rebuild the per-player index for everyone tagged in this session, before or after
  const touched = new Set();
  for (const t of [...Object.values(old.clips || {}), ...Object.values(tags.clips)]) {
    if (named(t.bowler)) touched.add(t.bowler);
    if (named(t.batter)) touched.add(t.batter);
  }
  const sess = results.session || {};
  for (const pid of touched) {
    const key = `index/players/${pid}.json`;
    const idx = await getJSON(env, key, { clips: [] });
    idx.clips = idx.clips.filter(e => e.session !== sid);
    for (const c of results.clips) {
      const t = tags.clips[c.id];
      const visible = (!c.hidden || t.keep) && !t.hide;
      if (!visible) continue;
      for (const role of ['bowler', 'batter']) {
        if (t[role] !== pid) continue;
        const other = t[role === 'bowler' ? 'batter' : 'bowler'];
        idx.clips.push({ session: sid, clip: c.id, role, net: sess.net || '', date: sess.date || '',
          recorded_at: c.recorded_at, view: c.view, poster: c.poster,
          closeup: c.closeup || null, closeup_poster: c.closeup_poster || null, stance: c.stance || null, fps: c.fps || null,
          pose: c.pose || null, pose_img: c.pose_img || null,
          other: other && other !== pid ? other : null,
          ball: c.ball && c.ball.ok ? { speed_mph: c.ball.speed_mph, speed_kmh: c.ball.speed_kmh, bounce: c.ball.bounce,
            full_toss: c.ball.full_toss, release: c.ball.release, path3d: c.ball.path3d || null,
            at_stumps: c.ball.at_stumps || null } : null, pitch_m: results.pitch_m });
      }
    }
    await putJSON(env, key, idx);
  }
  return { ok: true, tagged: Object.values(tags.clips).filter(t => named(t.bowler) || named(t.batter)).length };
}

async function myClips(env, me, url) {
  const pl = await getJSON(env, 'players.json', { players: [] });
  const mine = pl.players.filter(x => (me.players || []).includes(x.id));
  const byId = new Map(pl.players.map(x => [x.id, x]));
  const out = [];
  for (const p of mine) {
    const idx = await getJSON(env, `index/players/${p.id}.json`, { clips: [] });
    for (const e of idx.clips) {
      const pre = `sessions/${e.session}/out/`;
      const link = async f => f ? `${url.origin}/files/${pre}${f}?${await signQuery(env, pre + f)}` : null;
      out.push({ ...e, player: p.id, player_name: p.name, bats: p.bats || null,
        other_name: e.other === MACHINE ? 'Bowling machine' : e.other && byId.has(e.other) ? byId.get(e.other).name : null,
        other_bats: e.other && byId.has(e.other) ? (byId.get(e.other).bats || null) : null,
        view_url: await link(e.view), poster_url: await link(e.poster),
        closeup_url: await link(e.closeup), closeup_poster_url: await link(e.closeup_poster), pose_img_url: await link(e.pose_img) });
    }
  }
  out.sort((a, b) => (b.recorded_at || '').localeCompare(a.recorded_at || ''));
  return json({ players: mine.map(({ id, name, junior, bats }) => ({ id, name, junior, bats: bats || null })), clips: out });
}

// ---------------- storage use, alerts and clearing out ----------------

async function prefixBytes(env, prefix) {
  let total = 0, cursor;
  do {
    const r = await env.BUCKET.list({ prefix, cursor });
    for (const o of r.objects) total += o.size;
    cursor = r.truncated ? r.cursor : undefined;
  } while (cursor);
  return total;
}

// Clips and processed files per session are recorded when uploaded and processed, so the
// total can be added up from the sessions' status files without listing every object.
async function storageUse(env) {
  const sessions = JSON.parse(await (await listSessions(env)).text());
  const bytes = sessions.reduce((t, s) => t + (s.clip_bytes || 0) + (s.out_bytes || 0), 0) + 5e6;   // + accounts, indexes
  const free = Number(env.STORAGE_FREE_BYTES || FREE_BYTES);
  return { bytes, free_bytes: free, percent: Math.round((bytes / free) * 1000) / 10,
    sessions: sessions.map(s => ({ id: s.id, bytes: (s.clip_bytes || 0) + (s.out_bytes || 0) })) };
}

async function checkStorage(env) {
  const use = await storageUse(env);
  const key = 'storage-alerts.json';
  const st = await getJSON(env, key, { level: 0 });
  const level = WARN_AT.filter(f => use.bytes >= f * use.free_bytes).length;
  if (level > (st.level || 0)) {
    const gb = (use.bytes / 1e9).toFixed(1), freeGb = (use.free_bytes / 1e9).toFixed(0);
    const text = level >= WARN_AT.length
      ? `Phoenix Eye storage has reached ${gb} GB, past Cloudflare's free ${freeGb} GB. Cloudflare will now charge for the extra (about 1p per GB a month).\n\nTo stop it, delete old sessions on the Tag a session page.`
      : `Phoenix Eye storage is at ${gb} GB of Cloudflare's free ${freeGb} GB (${Math.round(use.percent)}%). Nothing is being charged yet.\n\nTo stay free, delete old sessions on the Tag a session page before it reaches ${freeGb} GB.`;
    const coaches = String(env.COACHES || '').split(/[,\s]+/).filter(Boolean);
    for (const to of coaches) {
      try { await mail(env, to, level >= WARN_AT.length ? 'Phoenix Eye: storage now being charged' : 'Phoenix Eye: storage getting full', text); }
      catch (e) { console.log('storage alert mail failed', to); }
    }
  }
  if (level !== st.level) await putJSON(env, key, { level, bytes: use.bytes, at: now() });
  return use;
}

async function settings(env) {
  return { delete_untagged: true, untagged_days: UNTAGGED_DAYS, ...(await getJSON(env, 'settings.json', {})) };
}

// Clips where neither the bowler nor the batter has been named are deleted four weeks after
// the session (if the setting is on). The session's results keep a note that they've gone.
async function clearUntagged(env, { maxSessions = 3, nowMs = Date.now() } = {}) {
  const st = await settings(env);
  if (!st.delete_untagged) return { skipped: 'setting off' };
  const sessions = JSON.parse(await (await listSessions(env)).text());
  const due = sessions.filter(s => s.state === 'ready' && !s.untagged_cleared_at &&
    nowMs - new Date(s.uploaded_at || s.processed_at || s.updated).getTime() >= UNTAGGED_DAYS * 86400_000);
  const done = [];
  for (const s of due.slice(0, maxSessions)) {
    const base = `sessions/${s.id}/`;
    const results = await getJSON(env, base + 'out/results.json', null);
    if (!results) continue;
    const tags = await getJSON(env, base + 'tags.json', { clips: {} });
    const keys = [];
    let n = 0;
    for (const c of results.clips) {
      const t = (tags.clips || {})[c.id] || {};
      if (named(t.bowler) || named(t.batter) || c.deleted) continue;
      for (const k of [c.file, c.view && 'out/' + c.view, c.poster && 'out/' + c.poster,
        c.thumb_bowler && 'out/' + c.thumb_bowler, c.thumb_batter && 'out/' + c.thumb_batter,
        c.closeup && 'out/' + c.closeup, c.closeup_poster && 'out/' + c.closeup_poster, c.pose_img && 'out/' + c.pose_img]) if (k) keys.push(base + k);
      c.deleted = true;
      n++;
    }
    for (let i = 0; i < keys.length; i += 900) await env.BUCKET.delete(keys.slice(i, i + 900));
    if (n) await putJSON(env, base + 'out/results.json', results);
    await setStatus(env, s.id, { untagged_cleared_at: now(), untagged_deleted: n,
      clip_bytes: await prefixBytes(env, base + 'clips/'), out_bytes: await prefixBytes(env, base + 'out/') });
    done.push({ session: s.id, deleted: n });
  }
  if (done.length) await checkStorage(env);
  return { done, waiting: Math.max(0, due.length - done.length) };
}

async function deleteSession(env, sid, me) {
  const base = `sessions/${sid}/`;
  const tags = await getJSON(env, base + 'tags.json', { clips: {} });
  // take this session out of every tagged player's list first
  const touched = new Set();
  for (const t of Object.values(tags.clips || {})) { if (named(t.bowler)) touched.add(t.bowler); if (named(t.batter)) touched.add(t.batter); }
  for (const pid of touched) {
    const key = `index/players/${pid}.json`;
    const idx = await getJSON(env, key, null);
    if (idx) { idx.clips = idx.clips.filter(e => e.session !== sid); await putJSON(env, key, idx); }
  }
  let n = 0, cursor;
  do {
    const r = await env.BUCKET.list({ prefix: base, cursor });
    const keys = r.objects.map(o => o.key);
    if (keys.length) { await env.BUCKET.delete(keys); n += keys.length; }
    cursor = r.truncated ? r.cursor : undefined;
  } while (cursor);
  console.log(`session ${sid} deleted by ${me.email}: ${n} files`);
  await checkStorage(env);
  return json({ ok: true, deleted: n });
}

// ---------------- files ----------------

async function signQuery(env, keyOrPrefix, isPrefix = false) {
  const e = Date.now() + LINK_HOURS * 3600_000;
  const what = (isPrefix ? 'p:' : 'k:') + keyOrPrefix;
  const s = await hmac(env, 'file', `${what}|${e}`);
  return isPrefix ? `p=${encodeURIComponent(keyOrPrefix)}&e=${e}&s=${s}` : `e=${e}&s=${s}`;
}

async function serveFile(req, env, url) {
  const key = decodeURIComponent(url.pathname.slice('/files/'.length));
  if (key.includes('..')) throw httpError(400, 'Bad path');
  const e = Number(url.searchParams.get('e') || 0), s = url.searchParams.get('s') || '';
  const pre = url.searchParams.get('p');
  if (!e || e < Date.now()) throw httpError(403, 'Link expired');
  const what = pre ? 'p:' + pre : 'k:' + key;
  if (pre && !key.startsWith(pre)) throw httpError(403, 'Not allowed');
  if (s !== await hmac(env, 'file', `${what}|${e}`)) throw httpError(403, 'Not allowed');
  // videos need byte ranges to play on iPhones
  const range = parseRange(req.headers.get('Range'));
  const obj = await env.BUCKET.get(key, range ? { range } : undefined);
  if (!obj) throw httpError(404, 'Not found');
  const h = new Headers();
  h.set('Content-Type', obj.httpMetadata && obj.httpMetadata.contentType || typeFor(key));
  h.set('Cache-Control', 'private, max-age=3600');
  h.set('Accept-Ranges', 'bytes');
  if (range && obj.range) {
    const start = obj.range.offset, len = obj.range.length;
    h.set('Content-Range', `bytes ${start}-${start + len - 1}/${obj.size}`);
    h.set('Content-Length', String(len));
    return new Response(req.method === 'HEAD' ? null : obj.body, { status: 206, headers: h });
  }
  h.set('Content-Length', String(obj.size));
  return new Response(req.method === 'HEAD' ? null : obj.body, { status: 200, headers: h });
}

function parseRange(r) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(r || '');
  if (!m) return null;
  if (m[1] === '' && m[2] !== '') return { suffix: Number(m[2]) };
  const offset = Number(m[1]);
  return m[2] === '' ? { offset } : { offset, length: Number(m[2]) - offset + 1 };
}

// ---------------- processing (GitHub Actions) ----------------

// Tell GitHub to run the processing workflow now. Needs GH_TOKEN (a fine-grained token
// with Actions read/write on the repository only). Returns false if it couldn't.
async function startProcessing(env, reason) {
  if (!env.GH_TOKEN || !env.GH_REPO) { console.log('processing not started: GH_TOKEN/GH_REPO not set'); return false; }
  try {
    const r = await fetch(`https://api.github.com/repos/${env.GH_REPO}/actions/workflows/process.yml/dispatches`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.GH_TOKEN}`, Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'nhcc-nets', 'Content-Type': 'application/json' },
      body: JSON.stringify({ ref: 'main', inputs: { reason: String(reason).slice(0, 80) } }),
    });
    if (r.status !== 204) console.log('GitHub said', r.status, (await r.text()).slice(0, 200));
    return r.status === 204;
  } catch (e) {
    console.log('GitHub unreachable', e && e.message);
    return false;
  }
}

async function internal(req, env, url, p) {
  const key = req.headers.get('X-Nets-Key') || '';
  if (!key || key !== await hmac(env, 'process', 'v1')) throw httpError(401, 'No');
  if (p === '/internal/pending') {
    const sessions = JSON.parse(await (await listSessions(env)).text());
    return json({
      process: sessions.filter(s => s.state === 'uploaded').map(s => s.id),
      learn: sessions.filter(s => s.tags_at && (!s.learned_at || s.learned_at < s.tags_at)).map(s => s.id),
    });
  }
  if (p === '/internal/list') {
    const prefix = url.searchParams.get('prefix') || '';
    const keys = [];
    let cursor;
    do {
      const r = await env.BUCKET.list({ prefix, cursor });
      for (const o of r.objects) keys.push({ key: o.key, size: o.size });
      cursor = r.truncated ? r.cursor : undefined;
    } while (cursor);
    return json(keys);
  }
  if (p === '/internal/file') {
    const k = url.searchParams.get('key') || '';
    if (!k || k.includes('..')) throw httpError(400, 'Bad key');
    if (req.method === 'GET') {
      const obj = await env.BUCKET.get(k);
      if (!obj) throw httpError(404, 'Not found');
      return new Response(obj.body, { headers: { 'Content-Type': typeFor(k) } });
    }
    if (req.method === 'PUT') { await putBody(env, k, req); return json({ ok: true }); }
  }
  if (p === '/internal/status' && req.method === 'POST') {
    const sid = url.searchParams.get('id') || '';
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(sid)) throw httpError(400, 'Bad id');
    const patch = await req.json();
    const st = await setStatus(env, sid, patch);
    if (st.out_bytes != null) await checkStorage(env);
    if (patch.state === 'ready') {
      try { const t = await autoTagSolo(env, sid); if (t) st.auto_tagged = t.tagged; }
      catch (e) { console.log('auto-tag failed', sid, e.message); }
    }
    return json(st);
  }
  throw httpError(404, 'Not found');
}

// ---------------- helpers ----------------

function corsHeaders(req, env) {
  const origin = req.headers.get('Origin') || '';
  const allowed = String(env.APP_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
  const ok = allowed.includes(origin) || /^http:\/\/localhost(:\d+)?$/.test(origin);
  return ok ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET,PUT,POST,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization,Content-Type,Range', 'Access-Control-Max-Age': '86400', Vary: 'Origin' } : {};
}

function json(obj, status = 200, extra = {}) {
  return new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json', ...extra } });
}
function httpError(status, message) { const e = new Error(message); e.status = status; return e; }
const now = () => new Date().toISOString();

async function getJSON(env, key, fallback) {
  const o = await env.BUCKET.get(key);
  return o ? o.json() : fallback;
}
function putJSON(env, key, obj) {
  return env.BUCKET.put(key, JSON.stringify(obj), { httpMetadata: { contentType: 'application/json' } });
}
function putBody(env, key, req) {
  return env.BUCKET.put(key, req.body, { httpMetadata: { contentType: req.headers.get('Content-Type') || typeFor(key) } });
}
function typeFor(k) {
  if (k.endsWith('.mp4')) return 'video/mp4';
  if (k.endsWith('.webm')) return 'video/webm';
  if (k.endsWith('.jpg')) return 'image/jpeg';
  if (k.endsWith('.json')) return 'application/json';
  return 'application/octet-stream';
}

function cleanEmail(e) {
  e = String(e || '').trim().toLowerCase();
  return /^[^\s@]{1,64}@[^\s@]{1,255}\.[a-z]{2,}$/.test(e) ? e : null;
}
function cleanName(n) { return String(n || '').replace(/\s+/g, ' ').trim().slice(0, 60) || null; }
function rand(n) { return Array.from(crypto.getRandomValues(new Uint8Array(n)), b => (b % 36).toString(36)).join(''); }
function b64url(s) { return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
function hex(buf) { return Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join(''); }
async function sha(s) { return hex(await crypto.subtle.digest('SHA-256', enc.encode(s))); }

const keyCache = {};
async function hmac(env, label, data) {
  if (!env.NETS_SECRET) throw new Error('NETS_SECRET not set');
  const ck = label;
  if (!keyCache[ck]) {
    const base = await crypto.subtle.importKey('raw', enc.encode(env.NETS_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const derived = await crypto.subtle.sign('HMAC', base, enc.encode('nhcc-nets:' + label));
    keyCache[ck] = await crypto.subtle.importKey('raw', derived, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  }
  return hex(await crypto.subtle.sign('HMAC', keyCache[ck], enc.encode(data)));
}

async function mail(env, to, subject, text) {
  if (!env.MAIL_URL) { console.log(`[mail not configured] to=${to} subject=${subject} text=${text}`); return; }
  const r = await fetch(env.MAIL_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ secret: env.MAIL_KEY, to, subject, text }) });
  const t = (await r.text()).trim();
  if (!r.ok || t !== 'ok') { console.log('mail relay said', r.status, t.slice(0, 100)); throw httpError(502, 'Couldn’t send the email. Try again in a minute.'); }
}
