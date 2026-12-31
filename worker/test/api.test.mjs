// End-to-end checks of the Worker against in-memory storage: node worker/test/api.test.mjs
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import worker, { clearUntagged } from '../src/index.js';
import { MockR2 } from './mock-r2.mjs';

const env = { BUCKET: new MockR2(), NETS_SECRET: 'test-secret', COACHES: 'coach@example.com', APP_ORIGINS: 'https://app.example',
  GH_TOKEN: 'gh-test', GH_REPO: 'club/nets', STORAGE_FREE_BYTES: '20000000' };   // pretend the free allowance is 20 MB
const dispatched = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts = {}) => {
  if (String(url).startsWith('https://api.github.com/')) {
    dispatched.push({ url: String(url), auth: opts.headers.Authorization, body: JSON.parse(opts.body) });
    return new Response(null, { status: 204 });
  }
  return realFetch(url, opts);
};
const codes = {};
const mails = [];
const log = console.log;
console.log = (...a) => {
  const s = a.join(' ');
  const m = s.match(/to=(\S+) .*Your code is (\d{6})/s);
  if (m) codes[m[1]] = m[2];
  else if (s.startsWith('[mail not configured]')) mails.push(s);
  else if (!/deleted by/.test(s)) log(...a);
};
const O = 'https://nets.test';
async function call(method, path, { token, body, headers = {}, raw } = {}) {
  const h = { ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  let b = body;
  if (body && !raw) { h['Content-Type'] = 'application/json'; b = JSON.stringify(body); }
  const r = await worker.fetch(new Request(O + path, { method, headers: h, body: b }), env);
  const ct = r.headers.get('Content-Type') || '';
  return { status: r.status, headers: r.headers, data: ct.includes('json') ? await r.json() : await r.arrayBuffer() };
}
async function signupAndLogin(email, body) {
  let r = await call('POST', '/api/signup', { body: { email, consent: true, ...body } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await call('POST', '/api/verify', { body: { email, code: codes[email.trim().toLowerCase()] } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data;
}
const internalKey = () => {
  const d = crypto.createHmac('sha256', 'test-secret').update('nhcc-nets:process').digest();
  return crypto.createHmac('sha256', d).update('v1').digest('hex');
};

// sign-up rules
let r = await call('POST', '/api/signup', { body: { email: 'x@example.com', name: 'X', self: true } });
assert.equal(r.status, 400); assert.match(r.data.error, /privacy/);
r = await call('POST', '/api/signup', { body: { email: 'not-an-email', name: 'X', self: true, consent: true } });
assert.equal(r.status, 400);

const parent = await signupAndLogin('Parent@Example.com ', { name: 'Pat Parent', self: false, juniors: ['Jo Junior', 'Sam Junior'] });
assert.equal(parent.me.players.length, 2); assert.ok(parent.me.players.every(p => p.junior)); assert.equal(parent.me.role, 'player');
const adult = await signupAndLogin('adult@example.com', { name: 'Alex Adult', self: true });
const coach = await signupAndLogin('coach@example.com', { name: 'Chris Coach' });
assert.equal(coach.me.role, 'coach');

// wrong codes are limited
await call('POST', '/api/login', { body: { email: 'adult@example.com' } });
await new Promise(res => setTimeout(res, 10));
r = await call('POST', '/api/verify', { body: { email: 'adult@example.com', code: '000000' } });
assert.equal(r.status, 400);

// players can't see coach things
r = await call('GET', '/api/sessions', { token: adult.token });
assert.equal(r.status, 403);
r = await call('GET', '/api/sessions');
assert.equal(r.status, 401);

// coach uploads a session
const sid = '202702211830-net1';
r = await call('PUT', `/api/sessions/${sid}`, { token: coach.token, body: { net: 'Net 1', date: '2027-02-21', clips: [] } });
assert.equal(r.status, 200);
// stills of the empty net: the first, and one after a Recalibrate; nothing else by that route
for (const name of ['empty.jpg', 'empty-2.jpg']) {
  r = await call('PUT', `/api/sessions/${sid}/${name}`, { token: coach.token, body: new Uint8Array([9]), raw: true, headers: { 'Content-Type': 'image/jpeg' } });
  assert.equal(r.status, 200, name);
}
r = await call('PUT', `/api/sessions/${sid}/empty-x.jpg`, { token: coach.token, body: new Uint8Array([9]), raw: true, headers: { 'Content-Type': 'image/jpeg' } });
assert.notEqual(r.status, 200, 'odd still names refused');
r = await call('PUT', `/api/sessions/${sid}/empty-2.jpg`, { token: parent.token, body: new Uint8Array([9]), raw: true, headers: { 'Content-Type': 'image/jpeg' } });
assert.equal(r.status, 403, 'players cannot upload stills');
r = await call('PUT', `/api/sessions/${sid}/clips/c001.mp4`, { token: coach.token, body: new Uint8Array([1, 2, 3]), raw: true, headers: { 'Content-Type': 'video/mp4' } });
assert.equal(r.status, 200);
r = await call('POST', `/api/sessions/${sid}/process`, { token: coach.token });
assert.equal(r.status, 200);
assert.equal(r.data.started, true, 'GitHub is told to process straight away');
assert.equal(dispatched.length, 1);
assert.equal(dispatched[0].url, 'https://api.github.com/repos/club/nets/actions/workflows/process.yml/dispatches');
assert.equal(dispatched[0].auth, 'Bearer gh-test');
assert.equal(dispatched[0].body.ref, 'main');
r = await call('POST', `/api/sessions/${sid}/process`, { token: adult.token });
assert.equal(r.status, 403, 'only coaches can start processing');

// processing picks it up and writes results
r = await call('GET', '/internal/pending', { headers: { 'X-Nets-Key': 'wrong' } });
assert.equal(r.status, 401);
r = await call('GET', '/internal/pending', { headers: { 'X-Nets-Key': internalKey() } });
assert((await call('GET', '//internal/pending', { headers: { 'X-Nets-Key': internalKey() } })).status === 200, 'doubled slash still reaches processing');
assert.deepEqual(r.data.process, [sid]);
const ball = { ok: true, speed_mph: 52.3, speed_kmh: 84.2, bounce: { d: 14, x: 0.1, from_batter_stumps: 6.1 }, full_toss: false,
  release: { d: 1.4, height: 2.0, x: -0.3 }, path3d: { dt: 0.01, pts: [[-0.3, 2, 1.4], [0, 1, 8], [0.1, 0, 14], [0.1, 0.4, 20]], bounce: 2, seen: 3 },
  at_stumps: { x: 0.1, height: 0.4, hitting: true, predicted: true, time: 0.62 } };
const results = { session: { id: sid, net: 'Net 1', date: '2027-02-21' }, pitch_m: 20.12, clips: [
  { id: 'c001', status: 'delivery', hidden: false, ball, view: 'view/c001.mp4', poster: 'img/c001.jpg', recorded_at: '2027-02-21T18:31:00Z',
    closeup: 'view/c001_bat.mp4', closeup_poster: 'img/c001_bat.jpg', stance: 'right',
    pose: { frame: 80, head_x: -0.1, ball_x: -0.05, gap: -0.05, outside: 0, moved: -0.04, gap_before: -0.09 }, pose_img: 'img/c001_pose.jpg' },
  { id: 'c002', status: 'ball_not_tracked', hidden: true, view: 'view/c002.mp4', poster: 'img/c002.jpg', recorded_at: '2027-02-21T18:32:00Z' },
  { id: 'c003', status: 'delivery', hidden: false, ball, view: 'view/c003.mp4', poster: 'img/c003.jpg', recorded_at: '2027-02-21T18:33:00Z' }],
  bowler_groups: [], batter_stints: [], batter_groups: [] };
const put = (k, b, ct) => call('PUT', `/internal/file?key=${encodeURIComponent(k)}`, { headers: { 'X-Nets-Key': internalKey(), 'Content-Type': ct }, body: b, raw: true });
await put(`sessions/${sid}/out/results.json`, JSON.stringify(results), 'application/json');
const video = new Uint8Array(1000).map((_, i) => i % 256);
for (const c of ['c001', 'c002', 'c003']) { await put(`sessions/${sid}/out/view/${c}.mp4`, video, 'video/mp4'); await put(`sessions/${sid}/out/img/${c}.jpg`, new Uint8Array([9]), 'image/jpeg'); }
await put(`sessions/${sid}/out/view/c001_bat.mp4`, video.slice(0, 400), 'video/mp4');
r = await call('POST', `/internal/status?id=${sid}`, { headers: { 'X-Nets-Key': internalKey() }, body: { state: 'ready' } });
assert.equal(r.data.state, 'ready');

// coach sees results through signed links, including byte ranges for iPhones
r = await call('GET', `/api/sessions/${sid}/results`, { token: coach.token });
assert.equal(r.status, 200);
const f = r.data.files;
let u = new URL(`${f.base}view/c001.mp4?${f.query}`);
r = await call('GET', u.pathname + u.search);
assert.equal(r.status, 200); assert.equal(r.data.byteLength, 1000);
r = await call('GET', u.pathname + u.search, { headers: { Range: 'bytes=100-199' } });
assert.equal(r.status, 206); assert.equal(r.headers.get('Content-Range'), 'bytes 100-199/1000'); assert.equal(new Uint8Array(r.data)[0], 100);
r = await call('GET', u.pathname.replace('c001', 'c002') + u.search);
assert.equal(r.status, 200, 'prefix link covers the whole session');
r = await call('GET', `/files/sessions/other/out/view/c001.mp4${u.search}`);
assert.equal(r.status, 403, 'prefix link does not reach another session');
r = await call('GET', u.pathname + u.search.replace(/s=[0-9a-f]+/, 's=00'));
assert.equal(r.status, 403);

// tagging: junior 1 bowls c001 at the adult; junior 2 bowls c002 (held back: no ball found) and bats in c003
const [j1, j2] = parent.me.players.map(p => p.id);
const adultId = adult.me.players[0].id;
r = await call('GET', '/api/players', { token: coach.token });
assert.equal(r.data.players.length, 3);
r = await call('PUT', `/api/sessions/${sid}/tags`, { token: coach.token, body: { clips: {
  c001: { bowler: j1, batter: adultId }, c002: { bowler: j2 }, c003: { batter: j2, bowler: 'p-made-up' } } } });
assert.equal(r.status, 200);

const mine = async who => (await call('GET', '/api/my-clips', { token: who.token })).data;
let pc = await mine(parent);
assert.deepEqual(pc.clips.map(c => `${c.clip}:${c.role}:${c.player_name}`).sort(), ['c001:bowler:Jo Junior', 'c003:batter:Sam Junior']);
let ac = await mine(adult);
assert.deepEqual(ac.clips.map(c => c.clip), ['c001'], 'the adult sees c001 as batter, with the junior bowling');
assert.equal(ac.clips[0].ball.path3d.pts.length, 4, 'the 3D path reaches the player');
assert.equal(ac.clips[0].ball.release.height, 2.0, 'and the release point');
assert.equal(ac.clips[0].ball.at_stumps.hitting, true, 'and whether it would have hit the stumps');
assert.equal(ac.clips[0].stance, 'right');
assert.equal(ac.clips[0].other_name, 'Jo Junior', 'the batter sees who bowled it');
assert.equal(pc.clips.find(c => c.clip === 'c001').other_name, 'Alex Adult', 'and the bowler sees who faced it');
assert.equal(pc.clips.find(c => c.clip === 'c003').other_name, null, 'an untagged bowler stays unnamed');
r = await call('GET', new URL(ac.clips[0].closeup_url).pathname + new URL(ac.clips[0].closeup_url).search);
assert.equal(r.status, 200, 'close-up link works'); assert.equal(r.data.byteLength, 400);
assert.equal(pc.clips.find(c => c.clip === 'c003').closeup_url, null, 'no close-up, no link');
assert.equal(ac.clips[0].pose.gap, -0.05, 'body position comes through');
assert.ok(ac.clips[0].pose_img_url.includes('c001_pose.jpg'), 'with a link to the picture');
assert.equal(pc.clips.find(c => c.clip === 'c003').pose_img_url, null);

// batting hand: the player or their parent can set it, not someone else; coaches can
r = await call('PUT', `/api/players/${adultId}/bats`, { token: adult.token, body: { bats: 'left' } });
assert.equal(r.status, 200); assert.equal(r.data.bats, 'left');
r = await call('PUT', `/api/players/${j1}/bats`, { token: adult.token, body: { bats: 'left' } });
assert.equal(r.status, 403, 'not your player');
r = await call('PUT', `/api/players/${j1}/bats`, { token: parent.token, body: { bats: 'sideways' } });
assert.equal(r.status, 400);
r = await call('PUT', `/api/players/${j1}/bats`, { token: coach.token, body: { bats: 'right' } });
assert.equal(r.status, 200);
ac = await mine(adult);
assert.equal(ac.players[0].bats, 'left'); assert.equal(ac.clips[0].bats, 'left');
r = await call('GET', '/api/me', { token: parent.token });
assert.equal(r.data.players.find(p => p.id === j1).bats, 'right');
pc = await mine(parent);
assert.equal(pc.clips.find(c => c.clip === 'c001').other_bats, 'left', 'the bowler sees which way the batter bats');
r = await call('PUT', `/api/players/${adultId}/bats`, { token: adult.token, body: { bats: null } });
assert.equal(r.data.bats, null, 'and clear it');
const cc = await mine(coach);
assert.equal(cc.clips.length, 0);
u = new URL(pc.clips[0].view_url);
r = await call('GET', u.pathname + u.search);
assert.equal(r.status, 200);
u = new URL(pc.clips[0].view_url.replace(/c00\d\.mp4/, 'c002.mp4'));
r = await call('GET', u.pathname + u.search);
assert.equal(r.status, 403, 'a single-clip link cannot be bent to another clip');

// coach keeps the held-back clip: now the parent sees it; hiding c003 removes it
r = await call('PUT', `/api/sessions/${sid}/tags`, { token: coach.token, body: { clips: {
  c001: { bowler: j1, batter: adultId }, c002: { bowler: j2, keep: true }, c003: { batter: j2, hide: true } } } });
pc = await mine(parent);
assert.deepEqual(pc.clips.map(c => c.clip).sort(), ['c001', 'c002']);

assert.ok(dispatched.length >= 3 && dispatched.at(-1).body.inputs.reason.startsWith('tags for'), 'saving tags starts a learning run');
// learning is queued after tagging
r = await call('GET', '/internal/pending', { headers: { 'X-Nets-Key': internalKey() } });
assert.deepEqual(r.data.learn, [sid]);

// CORS only for the app's own address
let rr = await worker.fetch(new Request(O + '/api', { headers: { Origin: 'https://app.example' } }), env);
assert.equal(rr.headers.get('Access-Control-Allow-Origin'), 'https://app.example');
rr = await worker.fetch(new Request(O + '/api', { headers: { Origin: 'https://evil.example' } }), env);
assert.equal(rr.headers.get('Access-Control-Allow-Origin'), null);

// untagged clean-up: a second session where only c001 is named; four weeks on, c002 and c003 go
const sid2 = '202702281830-net1';
await call('PUT', `/api/sessions/${sid2}`, { token: coach.token, body: { net: 'Net 1', date: '2027-02-28', clips: [] } });
for (const c of ['c001', 'c002', 'c003']) {
  await call('PUT', `/api/sessions/${sid2}/clips/${c}.mp4`, { token: coach.token, body: video, raw: true, headers: { 'Content-Type': 'video/mp4' } });
  await put(`sessions/${sid2}/out/view/${c}.mp4`, video, 'video/mp4'); await put(`sessions/${sid2}/out/img/${c}.jpg`, new Uint8Array([9]), 'image/jpeg');
  await put(`sessions/${sid2}/out/view/${c}_bat.mp4`, video, 'video/mp4'); await put(`sessions/${sid2}/out/img/${c}_pose.jpg`, new Uint8Array([9]), 'image/jpeg');
}
const results2 = JSON.parse(JSON.stringify(results)); results2.session.id = sid2;
results2.clips.forEach(c => { c.file = `clips/${c.id}.mp4`; c.thumb_bowler = `img/${c.id}.jpg`; c.closeup = `view/${c.id}_bat.mp4`; c.pose_img = `img/${c.id}_pose.jpg`; });
await put(`sessions/${sid2}/out/results.json`, JSON.stringify(results2), 'application/json');
await call('POST', `/api/sessions/${sid2}/process`, { token: coach.token });
await call('POST', `/internal/status?id=${sid2}`, { headers: { 'X-Nets-Key': internalKey() }, body: { state: 'ready' } });
await call('PUT', `/api/sessions/${sid2}/tags`, { token: coach.token, body: { clips: { c001: { batter: adultId } } } });
let cu = await clearUntagged(env);
assert.equal(cu.done.length, 0, 'nothing is deleted before four weeks');
cu = await clearUntagged(env, { nowMs: Date.now() + 29 * 86400_000 });
assert.deepEqual(cu.done.find(d => d.session === sid2), { session: sid2, deleted: 2 });
const left = (await env.BUCKET.list({ prefix: `sessions/${sid2}/` })).objects.map(o => o.key);
assert.ok(left.includes(`sessions/${sid2}/clips/c001.mp4`) && left.includes(`sessions/${sid2}/out/view/c001.mp4`));
assert.ok(left.includes(`sessions/${sid2}/out/img/c001_pose.jpg`), 'the tagged clip keeps its body-position picture');
assert.ok(!left.some(k => /c00[23]/.test(k)), 'untagged clips gone: ' + left.join(','));
const r2 = await (await env.BUCKET.get(`sessions/${sid2}/out/results.json`)).json();
assert.deepEqual(r2.clips.map(c => !!c.deleted), [false, true, true]);
assert.equal((await mine(adult)).clips.filter(c => c.session === sid2).length, 1, 'the tagged clip is still there');
cu = await clearUntagged(env, { nowMs: Date.now() + 30 * 86400_000 });
assert.ok(!cu.done.some(d => d.session === sid2), 'each session is only cleared once');
r = await call('PUT', '/api/settings', { token: coach.token, body: { delete_untagged: false } });
assert.equal(r.data.delete_untagged, false);
assert.deepEqual(await clearUntagged(env), { skipped: 'setting off' });
await call('PUT', '/api/settings', { token: coach.token, body: { delete_untagged: true } });
r = await call('PUT', '/api/settings', { token: adult.token, body: { delete_untagged: false } });
assert.equal(r.status, 403);
await call('DELETE', `/api/sessions/${sid2}`, { token: coach.token });

// storage: the processed files push the session past 80% of the (pretend) free allowance -> coaches get an email
r = await call('POST', `/internal/status?id=${sid}`, { headers: { 'X-Nets-Key': internalKey() }, body: { out_bytes: 12000000 } });
r = await call('GET', '/api/storage', { token: coach.token });
assert.ok(r.data.percent > 80 && r.data.percent < 100, JSON.stringify(r.data));
assert.equal(mails.filter(m => m.includes('storage getting full')).length, 1, 'one warning to the coach');
await call('POST', `/internal/status?id=${sid}`, { headers: { 'X-Nets-Key': internalKey() }, body: { out_bytes: 12100000 } });
assert.equal(mails.filter(m => m.includes('storage getting full')).length, 1, 'not repeated at the same level');
r = await call('GET', '/api/storage', { token: adult.token });
assert.equal(r.status, 403);

// deleting a session clears its files and takes it out of players' clip lists
r = await call('DELETE', `/api/sessions/${sid}`, { token: adult.token });
assert.equal(r.status, 403);
r = await call('DELETE', `/api/sessions/${sid}`, { token: coach.token });
assert.equal(r.status, 200); assert.ok(r.data.deleted >= 8);
assert.equal((await env.BUCKET.list({ prefix: `sessions/${sid}/` })).objects.length, 0);
pc = await mine(parent);
assert.equal(pc.clips.length, 0);
r = await call('GET', '/api/storage', { token: coach.token });
assert.ok(r.data.percent < 80);

// ---- a solo net with a bowling machine: the player uploads it and it's named by itself ----
{
  const msid = '202703051900-net2-mab12';
  const head = { headers: { 'X-Nets-Key': internalKey() } };
  const solo = { net: 'Net 2', date: '2027-03-05', bowling: 'machine', solo: { player: adultId },
    clips: [{ id: 'c001', file: 'clips/c001.mp4', launch_at: 1.2 }, { id: 'c002', file: 'clips/c002.mp4', launch_at: 0.9 }] };
  r = await call('PUT', `/api/sessions/${msid}`, { token: adult.token, body: { ...solo, bowling: 'bowlers' } });
  assert.equal(r.status, 403, 'players can only upload bowling machine sessions');
  r = await call('PUT', `/api/sessions/${msid}`, { token: parent.token, body: solo });
  assert.equal(r.status, 403, 'and only as one of their own players');
  r = await call('PUT', `/api/sessions/${msid}/clips/c001.mp4`, { token: adult.token, body: new Uint8Array([1]), raw: true });
  assert.equal(r.status, 403, 'no clips before the session');
  r = await call('PUT', `/api/sessions/${msid}`, { token: adult.token, body: solo });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  for (const c of ['c001', 'c002']) {
    r = await call('PUT', `/api/sessions/${msid}/clips/${c}.mp4`, { token: adult.token, body: new Uint8Array([1, 2]), raw: true, headers: { 'Content-Type': 'video/mp4' } });
    assert.equal(r.status, 200);
  }
  r = await call('PUT', `/api/sessions/${msid}/clips/c003.mp4`, { token: parent.token, body: new Uint8Array([1]), raw: true });
  assert.equal(r.status, 403, "someone else can't add to it");
  r = await call('PUT', `/api/sessions/${msid}`, { token: parent.token, body: { ...solo, solo: { player: j1 } } });
  assert.equal(r.status, 403, "or take it over");
  r = await call('POST', `/api/sessions/${msid}/process`, { token: adult.token });
  assert.equal(r.status, 200); assert.equal(r.data.started, true);
  r = await call('GET', `/api/sessions/${msid}/results`, { token: adult.token });
  assert.equal(r.status, 403, 'tagging pages stay with coaches');
  const stored = (await call('GET', `/internal/file?key=sessions/${msid}/session.json`, head)).data;
  assert.equal(stored.owner, 'adult@example.com'); assert.deepEqual(stored.solo, { player: adultId });

  const mres = { session: { id: msid, net: 'Net 2', date: '2027-03-05', bowling: 'machine' }, pitch_m: 20.12, clips: [
    { id: 'c001', status: 'delivery', hidden: false, ball, view: 'view/c001.mp4', poster: 'img/c001.jpg', recorded_at: '2027-03-05T19:01:00Z' },
    { id: 'c002', status: 'ball_not_tracked', hidden: false, view: 'view/c002.mp4', poster: 'img/c002.jpg', recorded_at: '2027-03-05T19:02:00Z' }] };
  await put(`sessions/${msid}/out/results.json`, JSON.stringify(mres), 'application/json');
  r = await call('POST', `/internal/status?id=${msid}`, { ...head, body: { state: 'ready' } });
  assert.equal(r.data.auto_tagged, 2, 'named by itself when processing finishes');
  const dispatchedBefore = dispatched.length;
  let ac = await mine(adult);
  const ms = ac.clips.filter(c => c.session === msid);
  assert.equal(ms.length, 2);
  assert.ok(ms.every(c => c.role === 'batter' && c.other === 'machine' && c.other_name === 'Bowling machine' && !c.other_bats));
  assert.equal(await env.BUCKET.get('index/players/machine.json'), null, 'the machine has no clip list of its own');
  assert.equal(dispatched.length, dispatchedBefore, 'no learning run for a machine session');

  // a coach can still change it, and processing again then leaves the coach's tags alone
  r = await call('PUT', `/api/sessions/${msid}/tags`, { token: coach.token, body: { clips: { c001: { batter: adultId, bowler: j1 }, c002: {} } } });
  assert.equal(r.status, 200); assert.equal(r.data.tagged, 1, 'the machine alone is not someone named');
  let tg = (await call('GET', `/api/sessions/${msid}/tags`, { token: coach.token })).data;
  assert.equal(tg.clips.c001.bowler, 'machine', 'a machine session keeps the machine as bowler');
  r = await call('POST', `/internal/status?id=${msid}`, { ...head, body: { state: 'ready' } });
  assert.equal(r.data.auto_tagged, undefined);
  ac = await mine(adult);
  assert.equal(ac.clips.filter(c => c.session === msid).length, 1);

  // four weeks on, the clip with only the machine named counts as untagged and goes
  cu = await clearUntagged(env, { nowMs: Date.now() + 29 * 86400_000 });
  assert.ok(cu.done.some(d => d.session === msid && d.deleted === 1), JSON.stringify(cu));

  // the player can delete their own session; someone else can't
  r = await call('DELETE', `/api/sessions/${msid}`, { token: parent.token });
  assert.equal(r.status, 403);
  r = await call('DELETE', `/api/sessions/${msid}`, { token: adult.token });
  assert.equal(r.status, 200);
  assert.equal((await mine(adult)).clips.filter(c => c.session === msid).length, 0);
}

// the browser asks first which request types the app may use: every one the app uses must be allowed
{
  const pre = await worker.fetch(new Request(O + '/api/sessions/x', { method: 'OPTIONS', headers: { Origin: 'https://app.example', 'Access-Control-Request-Method': 'DELETE' } }), env);
  const allowed = (pre.headers.get('Access-Control-Allow-Methods') || '').split(',');
  for (const m of ['GET', 'PUT', 'POST', 'DELETE']) assert.ok(allowed.includes(m), `browsers may send ${m}`);
}

log('all worker checks passed');
