// Every rule that decides whether a match can be streamed: node stream/test/consent.test.mjs
import assert from 'node:assert/strict';
import { makeBook } from './mock.mjs';
import { clubKey, kickoff } from '../src/index.js';
const O = 'https://stream.test';
let n = 0; const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };
const T = s => Date.parse(s);
const MATCH = '2027-05-08', EARLY = T('2027-05-03T09:00:00Z');       // 1pm BST start = 12:00Z; deadline 6 May 12:00Z

async function setup() {
  const book = makeBook(); let clock = EARLY; book.now = () => clock;
  const s = { book, at: t => { clock = T(t); }, cookie: '' };
  s.req = async (p, b, h = {}) => {
    const r = await book.fetch(new Request(O + p, b === undefined ? { headers: { Cookie: s.cookie, ...h } } : { method: 'POST', body: JSON.stringify(b), headers: { 'Content-Type': 'application/json', Origin: O, Cookie: s.cookie, ...h } }));
    const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
    return { status: r.status, j, h: r.headers };
  };
  await s.req('/api/login', { email: 'chair@example.com' });
  const v = await s.req('/api/verify', { email: 'chair@example.com', code: book.sent[0].text.match(/\d{6}/)[0] });
  s.cookie = v.h.get('Set-Cookie').split(';')[0]; book.sent.length = 0;
  s.admin = b => s.req('/api/admin', b);
  s.m = async () => (await s.req('/api/admin')).j.matches[0];
  s.status = async () => (await s.req('/api/status', undefined, { Cookie: '' })).j.stream;
  s.state = async id => (await s.m()).check.steps.find(x => x.id === id).state;
  await s.admin({ do: 'add', date: MATCH, start: '13:00', team: '2nd XI', opposition: 'Pateley Bridge CC - 2nd XI' });
  const m = await s.m(); s.id = m.id; s.cap = m.captain.split('/').pop(); s.join = m.join.split('/').pop();
  s.home = (await s.req('/api/admin')).j.home_link.split('/').pop();
  s.say = (side, name, o = {}) => s.req(`/api/join/${side === 'home' ? 'h/' + s.home : 'j/' + s.join}`, { name, under18: false, answer: 'yes', read: true, ...o });
  s.kid = (side, name, o = {}) => s.say(side, name, { under18: true, parent: 'Pat Parent', relation: 'Parent', child: true, ...o });
  s.perm = (answer = 'agreed') => s.req(`/api/captain/${s.cap}`, { do: 'permission', answer, name: 'Cap Tain', role: 'Captain', authority: true });
  s.pickAway = async (names, missing = 0) => { const v = (await s.req(`/api/captain/${s.cap}`)).j; return s.req(`/api/captain/${s.cap}`, { do: 'team', short: true, missing, players: v.players.filter(p => names.includes(p.name)).map(p => p.id) }); };
  s.pickHome = async (names, missing = 0) => { const v = await s.m(); return s.admin({ do: 'team', short: true, match: s.id, missing, players: v.players.filter(p => names.includes(p.name)).map(p => p.id) }); };
  s.off = (which, value, note = 'Jo by text') => s.admin({ do: 'officials', match: s.id, which, value, note });
  s.toss = () => s.admin({ do: 'toss', match: s.id, changes: true, notice: true, captains: true });
  s.ready = async () => {
    await s.perm(); await s.off('umpires', 'none', ''); await s.off('scorers', 'agreed');
    for (const x of ['Home One', 'Home Two']) await s.say('home', x);
    for (const x of ['Away One', 'Away Two']) await s.say('away', x);
    await s.kid('away', 'Young Three');
    await s.pickHome(['Home One', 'Home Two']); await s.pickAway(['Away One', 'Away Two', 'Young Three']);
  };
  s.go = async () => { await s.ready(); s.at('2027-05-08T11:40:00Z'); await s.toss(); };
  return s;
}
const token = r => r.j.link.split('/').pop();

{ // clock and names
  eq(kickoff({ date: '2027-05-08', start: '13:00' }), T('2027-05-08T12:00:00Z')); eq(kickoff({ date: '2027-01-08', start: '13:00' }), T('2027-01-08T13:00:00Z'));
  for (const x of ['Pateley Bridge CC - 2nd XI', 'Pateley Bridge Cricket Club', 'pateley bridge', 'Pateley Bridge C.C. 1st XI']) eq(clubKey(x), 'pateleybridge', x);
}
{ // the whole thing, start to finish
  const s = await setup(); eq(await s.status(), 'no');
  await s.ready(); let m = await s.m(); eq(m.check.ready, true); eq(m.check.go, false); eq(await s.status(), 'no');
  eq((await s.toss()).status, 400, 'no toss check before the day');
  s.at('2027-05-08T11:40:00Z'); eq((await s.admin({ do: 'toss', match: s.id, changes: true, notice: false, captains: true })).status, 400);
  eq(await s.status(), 'no'); eq((await s.toss()).status, 200); eq(await s.status(), 'go');
  eq(Object.keys((await s.req('/api/status')).j).sort(), ['date', 'stream'], 'public status names nobody');
  s.at('2027-05-08T22:59:00Z'); eq(await s.status(), 'go'); s.at('2027-05-08T23:01:00Z'); eq(await s.status(), 'no', 'ends with the day');
}
{ // each missing piece stops it
  for (const [what, undo] of [
    ['opposition refuses', s => s.perm('objected')], ['umpire objects', s => s.off('umpires', 'objected')], ['scorer cleared', s => s.off('scorers', '')],
    ['one of ours missing', s => s.pickHome(['Home One'], 1)], ['one of theirs missing', s => s.pickAway(['Away One'], 1)], ['stopped', s => s.admin({ do: 'stop', match: s.id, reason: 'Injury' })]]) {
    const s = await setup(); await s.go(); eq(await s.status(), 'go'); s.book.sent.length = 0; await undo(s); eq(await s.status(), 'no', what); eq(s.book.sent.length, 2, what + ' emails both admins');
    const t = await s.toss(); eq(t.status, 400, what + ' can’t be cleared again');
  }
}
{ // the 48 hour rule
  let s = await setup(); s.at('2027-05-06T12:00:00Z'); await s.perm(); eq(await s.state('opposition'), 'done', 'exactly 48 hours');
  s = await setup(); s.at('2027-05-06T12:00:01Z'); eq(await s.state('opposition'), 'stop'); await s.perm(); eq(await s.state('opposition'), 'stop', 'a second late');
  s = await setup(); await s.perm(); s.at('2027-05-07T12:00:00Z'); await s.perm(); eq(await s.state('opposition'), 'done', 'agreeing again keeps the first time');
  await s.perm('objected'); await s.perm(); eq(await s.state('opposition'), 'stop', 'refusing then agreeing late doesn’t count');
  s = await setup(); await s.off('scorers', 'agreed'); s.at('2027-05-07T12:00:00Z'); await s.off('scorers', 'agreed', 'Jo again'); eq(await s.state('scorers'), 'done');
}
{ // changing your mind during the match
  const s = await setup(); await s.perm(); const a = await s.say('away', 'Away Nine'); await s.go(); await s.pickAway(['Away One', 'Away Nine']);
  eq(await s.status(), 'go'); s.book.sent.length = 0; await s.req(`/api/answer/${token(a)}`, { answer: 'no' }); eq(await s.status(), 'no'); eq(s.book.sent.length, 2); eq(/hides the picture/.test(s.book.sent[0].text), true);
  await s.req(`/api/answer/${token(a)}`, { answer: 'yes' }); eq(await s.status(), 'no', 'needs a new toss check'); eq((await s.toss()).status, 200); eq(await s.status(), 'go');
}
{ // an objection from someone who isn't listed
  const s = await setup(); await s.go(); s.at('2027-05-08T11:50:00Z'); await s.say('away', 'Late Sub', { answer: 'no' }); eq(await s.status(), 'no');
  s.at('2027-05-08T11:55:00Z'); await s.pickAway(['Away One', 'Away Two', 'Young Three']); eq((await s.toss()).status, 200, 'fine once the team is confirmed without them'); eq(await s.status(), 'go');
}
{ // yes and no under the same name
  const s = await setup(); const a = await s.say('away', 'Sam Same'); eq((await s.say('away', 'sam  same', { answer: 'no' })).j.link, null, 'the private link isn’t shown to whoever repeats the name');
  eq((await s.say('away', 'Sam Same')).status, 409, 'can’t turn a no into a yes without the link'); eq((await s.say('away', 'Sam Same', { scope: 'match' })).status, 409);
  await s.req(`/api/answer/${token(a)}`, { answer: 'yes' }); eq((await s.req(`/api/answer/${token(a)}`)).j.answer, 'yes');
  await s.say('away', 'Two Answers'); await s.say('away', 'Two Answers', { scope: 'match' }); await s.say('away', 'Two Answers', { answer: 'no' });
  eq((await s.m()).away.filter(p => p.name === 'Two Answers').every(p => p.answer === 'no'), true, 'a no covers every answer under the name');
}
{ // under 18s
  const s = await setup(); eq((await s.kid('home', 'Kid One', { parent: '' })).status, 400); eq((await s.kid('home', 'Kid One', { relation: '' })).status, 400); eq((await s.kid('home', 'Kid One', { child: false })).status, 400);
  eq((await s.kid('home', 'Kid One')).status, 200); eq((await s.say('home', 'Kid One')).status, 409, 'the child can’t replace the parent’s answer'); eq((await s.say('home', 'Kid One', { answer: 'no' })).status, 200, 'but can say no');
  const p = (await s.m()).players.find(x => x.name === 'Kid One'); eq([p.under18, p.answer], [true, 'no']);
  eq((await s.say('home', 'NoSurname')).status, 400); eq((await s.say('home', 'No Read', { read: false })).status, 400); eq((await s.say('home', 'No Age', { under18: undefined })).status, 400);
}
{ // season answers carry over, one-match answers don't, and other clubs never see them
  const s = await setup(); await s.say('away', 'Season Sal'); await s.say('away', 'Once Olly', { scope: 'match' });
  await s.admin({ do: 'add', date: '2027-06-12', start: '13:00', team: '1st XI', opposition: 'Pateley Bridge' }); await s.admin({ do: 'add', date: '2027-06-19', start: '13:00', team: '1st XI', opposition: 'Goldsborough' });
  await s.admin({ do: 'add', date: '2028-05-06', start: '13:00', team: '1st XI', opposition: 'Pateley Bridge' });
  const ms = (await s.req('/api/admin')).j.matches; eq(ms.map(m => m.away.map(p => p.name)), [['Once Olly', 'Season Sal'], ['Season Sal'], [], []]);
}
{ // October to December answers count for next summer
  const s = await setup(); s.at('2026-12-31T09:00:00Z'); eq((await s.req('/api/admin')).j.season, '2027');
}
{ // who can do what
  const s = await setup(); const c = s.cookie;
  s.cookie = ''; eq((await s.req('/api/admin')).status, 401); eq((await s.admin({ do: 'toss', match: s.id })).status, 401); s.cookie = c.slice(0, -3) + 'abc'; eq((await s.req('/api/admin')).status, 401);
  eq((await s.req('/api/captain/nope')).status, 404); eq((await s.req(`/api/captain/${s.join}`)).status, 404, 'players can’t open the captain’s page'); eq((await s.req('/api/join/h/nope')).status, 404); eq((await s.req('/__daily', {})).status, 404);
  eq((await s.req('/api/login', { email: 'x@example.com' }, { Origin: 'https://evil.test' })).status, 403); eq((await s.req('/api/login', { email: 'stranger@example.com' })).status, 200); eq(s.book.sent.length, 0, 'strangers get no code');
  await s.req('/api/login', { email: 'second@example.com' }); for (let i = 0; i < 5; i++) await s.req('/api/verify', { email: 'second@example.com', code: '000000' });
  eq((await s.req('/api/verify', { email: 'second@example.com', code: s.book.sent[0].text.match(/\d{6}/)[0] })).status, 400, 'locked after five wrong codes');
  s.cookie = c; const v = (await s.req(`/api/captain/${s.cap}`)).j; eq(v.players, [], 'names only after permission'); eq((await s.pickAway([], 0)).status, 400);
  s.at('2027-05-11T09:00:00Z'); eq((await s.req(`/api/captain/${s.cap}`)).status, 410, 'links close after the match');
}
{ // a short team has to be deliberate
  const s = await setup(); await s.say('home', 'Home One'); const players = [(await s.m()).players[0].id];
  eq((await s.admin({ do: 'team', match: s.id, missing: 0, players })).status, 409); eq((await s.admin({ do: 'team', match: s.id, missing: 10, players })).status, 200); eq(await s.state('home'), 'waiting');
}
{ // names from another club can't be slipped into a team
  const s = await setup(); await s.perm(); await s.say('home', 'Home One'); const id = (await s.m()).players[0].id;
  eq((await s.req(`/api/captain/${s.cap}`, { do: 'team', missing: 0, players: [id] })).status, 400);
}
{ // deleting someone's record
  const s = await setup(); await s.ready(); const id = (await s.m()).away.find(p => p.name === 'Away One').id; await s.admin({ do: 'forget', person: id });
  eq(await s.state('away'), 'waiting'); eq(JSON.stringify(await s.m()).includes('Away One'), false);
}
{ // the morning email, and clearing out
  const s = await setup(); s.book.sent.length = 0; await s.book.daily(); eq(s.book.sent.length, 2); eq(/Not answered yet/.test(s.book.sent[0].text), true);
  await s.ready(); s.book.sent.length = 0; s.at('2027-05-07T07:00:00Z'); await s.book.daily(); eq(s.book.sent.length, 0, 'quiet when it’s all done'); s.at('2027-05-08T07:00:00Z'); await s.book.daily(); eq(/toss check/.test(s.book.sent[0].text), true);
  s.at('2029-07-01T07:00:00Z'); await s.book.daily(); eq((await s.book.all('SELECT * FROM matches')).length, 1, 'kept for two years'); s.at('2030-02-01T07:00:00Z'); await s.book.daily();
  for (const t of ['matches', 'people', 'squads', 'log']) eq(s.book.all(`SELECT * FROM ${t}`).length, 0, t + ' deleted');
}
{ // pages open, and can't be used to run someone else's script
  const s = await setup(); for (const p of ['/admin', '/policy', '/privacy', '/notice', `/m/${s.cap}`, `/j/${s.join}`, `/h/${s.home}`, '/assets/crest.png']) eq((await s.req(p)).status, 200, p);
  eq((await s.req('/m/nope')).status, 404); eq(/nonce-/.test((await s.req('/admin')).h.get('Content-Security-Policy')), true);
  await s.say('away', '<img src=x> Bob'); eq((await s.m()).away[0].name, 'img src=x Bob');
}
console.log(`${n} checks passed`);
