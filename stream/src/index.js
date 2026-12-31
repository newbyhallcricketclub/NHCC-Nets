// NHCC stream consent: records who has agreed to a match being live streamed, and says
// whether the stream may go ahead. Runs in the club's Cloudflare account.
//
// Links: /m/<token>  the opposition's captain        /j/<token>  their players and parents
//        /h/<token>  Newby Hall's players and parents /a/<token>  change one person's answer
//        /admin      the club (login code by email)   /api/status  public: may we stream? (no names)
//
// The overlay on the stream hides the picture unless /api/status says "go".
import { page, PAGES } from './pages.js';
import { POLICY, PRIVACY, NOTICE, NOTICE_VERSION } from './pack.js';
import { ASSETS } from './assets.js';

const HOURS = 48;               // the ECB asks for agreement at least this long before the match
const KEEP_DAYS = 820;          // records go about 27 months after the match (recordings go at 2 years)
const LOGIN_DAYS = 30;
const HOME = 'Newby Hall';
const FIXTURES = 'https://raw.githubusercontent.com/newbyhallcricketclub/NHCC-Website/main/data/matches.json';

export default {
  async fetch(req, env) {
    return env.BOOK.get(env.BOOK.idFromName('club')).fetch(req);
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(env.BOOK.get(env.BOOK.idFromName('club')).fetch('https://internal/__daily', { method: 'POST' }));
  },
};

export class Book {
  constructor(state, env) {
    this.env = env;
    this.sql = state.storage.sql;
    for (const q of [
      `CREATE TABLE IF NOT EXISTS matches (id TEXT PRIMARY KEY, date TEXT, start TEXT, team TEXT, opposition TEXT, created INTEGER,
        captain_token TEXT UNIQUE, join_token TEXT UNIQUE,
        opp TEXT DEFAULT '', opp_name TEXT DEFAULT '', opp_role TEXT DEFAULT '', opp_at INTEGER, opp_by TEXT DEFAULT '',
        umpires TEXT DEFAULT '', umpires_note TEXT DEFAULT '', umpires_at INTEGER,
        scorers TEXT DEFAULT '', scorers_note TEXT DEFAULT '', scorers_at INTEGER,
        away_at INTEGER, away_missing INTEGER, home_at INTEGER, home_missing INTEGER,
        toss_at INTEGER, toss_by TEXT DEFAULT '', stopped TEXT DEFAULT '')`,
      `CREATE TABLE IF NOT EXISTS people (id TEXT PRIMARY KEY, token TEXT UNIQUE, side TEXT, club TEXT, name TEXT, key TEXT,
        under18 INTEGER, parent TEXT DEFAULT '', relation TEXT DEFAULT '', answer TEXT, season TEXT, match_id TEXT,
        notice TEXT, created INTEGER, updated INTEGER)`,
      `CREATE TABLE IF NOT EXISTS squads (match_id TEXT, side TEXT, person_id TEXT, PRIMARY KEY (match_id, person_id))`,
      `CREATE TABLE IF NOT EXISTS log (at INTEGER, match_id TEXT, who TEXT, what TEXT)`,
      `CREATE TABLE IF NOT EXISTS codes (email TEXT PRIMARY KEY, hash TEXT, exp INTEGER, tries INTEGER, sent INTEGER)`,
      `CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT)`,
    ]) this.sql.exec(q);
  }

  all(q, ...a) { return this.sql.exec(q, ...a).toArray(); }
  one(q, ...a) { return this.all(q, ...a)[0] || null; }
  now() { return Date.now(); }
  kv(k, v) {
    if (v !== undefined) this.sql.exec('INSERT INTO kv VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v', k, String(v));
    return this.one('SELECT v FROM kv WHERE k=?', k)?.v ?? '';
  }
  secret(k) { return this.kv(k) || this.kv(k, rand(32)); }
  log(matchId, who, what) { this.sql.exec('INSERT INTO log VALUES (?,?,?,?)', this.now(), matchId || '', who, what); }

  async fetch(req) {
    if (typeof req === 'string') req = new Request(req, arguments[1]);
    const url = new URL(req.url);
    try {
      return await this.route(req, url);
    } catch (e) {
      if (!e.status) console.log('error', e.stack || e);
      const msg = e.status ? e.message : 'Something went wrong. Please try again.';
      return url.pathname.startsWith('/api/') ? json({ error: msg }, e.status || 500)
        : page('Sorry', `<h1>Sorry</h1><p>${esc(msg)}</p>`, { status: e.status || 500 });
    }
  }

  async route(req, url) {
    const p = url.pathname.replace(/\/+$/, '') || '/', m = req.method;
    if (url.hostname === 'internal' && p === '/__daily') { await this.daily(); return json({ ok: true }); }
    if (p === '/__daily') throw oops(404, 'Page not found');

    if (m === 'GET') {
      const a = ASSETS[p];
      if (a) return new Response(Uint8Array.from(atob(a.data), c => c.charCodeAt(0)),
        { headers: { 'Content-Type': a.type, 'Cache-Control': 'public, max-age=604800' } });
      if (p === '/api/status') return json(this.status(), 200, { 'Access-Control-Allow-Origin': '*' });
      if (p === '/') return Response.redirect(url.origin + '/privacy', 302);
      if (p === '/policy') return page('Live streaming policy', POLICY);
      if (p === '/privacy') return page('Live streaming privacy notice', PRIVACY);
      if (p === '/notice') return page('Notice for the ground', NOTICE, { print: true });
      if (p === '/admin') return page('Stream consents', PAGES.admin, { wide: true, script: 'admin' });
      if (/^\/m\/[\w-]+$/.test(p)) { this.byToken('captain_token', p.slice(3)); return page('Live streaming: your permission', PAGES.captain, { script: 'captain' }); }
      if (/^\/[jh]\/[\w-]+$/.test(p)) { this.joinInfo(p.slice(1)); return page('Live streaming: your answer', PAGES.join, { script: 'join' }); }
      if (/^\/a\/[\w-]+$/.test(p)) { this.person(p.slice(3)); return page('Change your answer', PAGES.change, { script: 'change' }); }
    }
    if (!p.startsWith('/api/')) throw oops(404, 'Page not found');

    // Only this site's own pages may change anything
    let b = {};
    if (m === 'POST') {
      if (!(req.headers.get('Content-Type') || '').startsWith('application/json')) throw oops(415, 'Not allowed');
      const o = req.headers.get('Origin');
      if (o && o !== url.origin) throw oops(403, 'Not allowed');
      const t = await req.text();
      if (t.length > 20000) throw oops(413, 'Too much information');
      try { b = JSON.parse(t || '{}') || {}; } catch { throw oops(400, 'Not understood'); }
    }

    let r = p.match(/^\/api\/join\/([jh])\/([\w-]+)$/);
    if (r) {
      const info = this.joinInfo(`${r[1]}/${r[2]}`);
      return json(m === 'POST' ? await this.answer(info, b, url) : info.view);
    }
    r = p.match(/^\/api\/answer\/([\w-]+)$/);
    if (r) {
      const x = this.person(r[1]);
      if (m === 'POST') { await this.change(x, b.answer === 'yes' ? 'yes' : 'no', url); }
      return json(this.personView(this.person(r[1])));
    }
    r = p.match(/^\/api\/captain\/([\w-]+)$/);
    if (r) {
      const x = this.byToken('captain_token', r[1]);
      if (m === 'POST') await this.captain(x, b, url);
      return json(this.captainView(this.match(x.id), url));
    }

    if (p === '/api/login' && m === 'POST') return this.login(b);
    if (p === '/api/verify' && m === 'POST') return this.verify(b, url);
    if (p === '/api/logout' && m === 'POST') return json({ ok: true }, 200, { 'Set-Cookie': cookie('', 0, url) });

    const me = await this.who(req);
    if (p === '/api/admin' && m === 'GET') return json(this.adminView(me, url));
    if (p === '/api/admin/fixtures' && m === 'GET') return json(await this.fixtures());
    if (p === '/api/admin' && m === 'POST') { await this.admin(me, b, url); return json(this.adminView(me, url)); }
    throw oops(404, 'Page not found');
  }

  // ------------------------------------------------------------------ looking things up

  match(id) { const x = this.one('SELECT * FROM matches WHERE id=?', String(id || '')); if (!x) throw oops(404, 'That match isn’t here any more'); return x; }
  byToken(col, t) {
    const x = this.one(`SELECT * FROM matches WHERE ${col}=?`, t);
    if (!x) throw oops(404, 'This link isn’t right, or the match has been removed. Ask your Newby Hall contact for a new one.');
    if (x.date < addDays(today(this.now()), -2)) throw oops(410, 'This match has finished, so the link has closed.');
    return x;
  }
  person(t) { const x = this.one('SELECT * FROM people WHERE token=?', t); if (!x) throw oops(404, 'This link isn’t right, or the record has been deleted.'); return x; }

  joinInfo(path) {
    const [kind, t] = path.split('/');
    if (kind === 'h') {
      if (t !== this.secret('home_token')) throw oops(404, 'This link isn’t right. Ask the club for a new one.');
      return { side: 'home', club: HOME, match: null, view: { club: 'Newby Hall', home: true, season: season(this.now()) } };
    }
    const x = this.byToken('join_token', t);
    return { side: 'away', club: x.opposition, match: x, view: { club: x.opposition, home: false, season: x.date.slice(0, 4),
      match: { date: x.date, start: x.start, team: x.team, opposition: x.opposition } } };
  }

  // Everyone who has answered for one side of a match: for this match, or for the season
  answered(x, side) {
    const club = side === 'home' ? clubKey(HOME) : clubKey(x.opposition);
    return this.all(`SELECT * FROM people WHERE side=? AND club=? AND (match_id=? OR (match_id='' AND season=?)) ORDER BY name`,
      side, club, x.id, x.date.slice(0, 4));
  }
  squad(x, side) { return this.all('SELECT p.* FROM squads s JOIN people p ON p.id=s.person_id WHERE s.match_id=? AND s.side=?', x.id, side); }

  // ------------------------------------------------------------------ the rules

  // Each step is done, waiting or stop. The stream may run only when every step is done.
  check(x) {
    const steps = [], deadline = kickoff(x) - HOURS * 3600e3, now = this.now();
    const add = (id, title, state, detail) => steps.push({ id, title, state, detail });
    const agreed = (id, title, val, at, waiting) => {
      if (val === 'objected') add(id, title, 'stop', 'Objected, so this match can’t be streamed.');
      else if (val === 'none') add(id, title, 'done', 'None appointed.');
      else if (val === 'agreed' && at <= deadline) add(id, title, 'done', `Agreed ${when(at)}.`);
      else if (val === 'agreed') add(id, title, 'stop', `Agreed ${when(at)}, which is less than ${HOURS} hours before the match.`);
      else if (now > deadline) add(id, title, 'stop', `No answer by the deadline (${when(deadline)}).`);
      else add(id, title, 'waiting', `${waiting} Deadline ${when(deadline)}.`);
    };
    agreed('opposition', x.opposition, x.opp, x.opp_at, x.opp_by === 'sent' ? 'Asked, no answer yet.' : 'Not answered yet.');
    agreed('umpires', 'Umpires', x.umpires, x.umpires_at, 'Not recorded yet.');
    agreed('scorers', 'Scorers', x.scorers, x.scorers_at, 'Not recorded yet.');
    for (const [side, title] of [['home', 'Our players'], ['away', 'Their players']]) {
      const at = x[side + '_at'], missing = x[side + '_missing'] || 0, sq = this.squad(x, side), ids = new Set(sq.map(p => p.id));
      const no = sq.filter(p => p.answer !== 'yes');
      // An objection sent in after the team was picked needs someone to look at it, even if they aren't listed
      const late = this.answered(x, side).filter(p => p.answer === 'no' && !ids.has(p.id) && at && p.updated > at);
      if (no.length) add(side, title, 'stop', `${no.length === 1 ? 'One player' : no.length + ' players'} in the team said no.`);
      else if (late.length) add(side, title, 'stop', 'An objection came in after the team was confirmed. Confirm the team again if that person isn’t playing.');
      else if (!at) add(side, title, 'waiting', `Team not confirmed. ${this.answered(x, side).filter(p => p.answer === 'yes').length} have said yes so far.`);
      else if (missing) add(side, title, 'waiting', `${missing} still to answer.`);
      else if (!sq.length) add(side, title, 'waiting', 'No players picked yet.');
      else add(side, title, 'done', `All ${sq.length} agreed${sq.some(p => p.under18) ? `, including ${sq.filter(p => p.under18).length} under 18 (by a parent or carer)` : ''}.`);
    }
    if (x.toss_at) add('toss', 'Check at the toss', 'done', `Done ${when(x.toss_at)} by ${x.toss_by}.`);
    else add('toss', 'Check at the toss', 'waiting', 'Do this on the day, just before the stream starts.');
    if (x.stopped) add('stopped', 'Stopped', 'stop', x.stopped);
    const before = steps.filter(s => s.id !== 'toss');
    return { steps, go: steps.every(s => s.state === 'done'), blocked: steps.some(s => s.state === 'stop'),
      ready: before.every(s => s.state === 'done'), deadline };
  }

  status() {
    const day = today(this.now());
    const go = this.all('SELECT * FROM matches WHERE date=?', day).some(x => this.check(x).go);
    return { stream: go ? 'go' : 'no', date: day };
  }

  // Run a change, record it, and email the club if a match that was cleared no longer is
  async watch(ids, fn) {
    const was = ids.map(id => [id, this.check(this.match(id))]);
    fn();
    for (const [id, a] of was) {
      const x = this.match(id), b = this.check(x);
      if (a.go && !b.go) { this.sql.exec(`UPDATE matches SET toss_at=NULL, toss_by='' WHERE id=?`, id); this.log(id, 'system', 'Clearance withdrawn'); }
      if ((a.go && !b.go) || (!a.blocked && b.blocked)) {
        await this.tell(`Don't stream: ${x.team} v ${x.opposition}, ${nice(x.date)}`,
          `${a.go ? 'This match was cleared to stream, but it isn’t any more. The overlay hides the picture automatically within about 15 seconds. End the stream in OBS as well.' : 'This match can’t be streamed as things stand.'}\n\n${b.steps.filter(s => s.state === 'stop').map(s => `- ${s.title}: ${s.detail}`).join('\n')}\n\nDetails: ${this.kv('origin')}/admin`);
      }
    }
  }
  affected(p) {     // matches from today on that this person's answer could matter to
    const day = today(this.now());
    return this.all('SELECT * FROM matches WHERE date>=?', day).filter(x =>
      p.match_id ? x.id === p.match_id : p.season === x.date.slice(0, 4) && p.club === clubKey(p.side === 'home' ? HOME : x.opposition)).map(x => x.id);
  }

  // ------------------------------------------------------------------ players and parents

  async answer(info, b, url) {
    this.kv('origin', url.origin);
    const name = clean(b.name), under18 = b.under18 === true, answer = b.answer === 'yes' ? 'yes' : b.answer === 'no' ? 'no' : '';
    const parent = under18 ? clean(b.parent) : '', relation = under18 ? (b.relation === 'Carer' ? 'Carer' : b.relation === 'Parent' ? 'Parent' : '') : '';
    if (name.split(' ').length < 2) throw oops(400, 'Please give the player’s first name and surname');
    if (typeof b.under18 !== 'boolean') throw oops(400, 'Please say whether the player is under 18');
    if (!answer) throw oops(400, 'Please choose yes or no');
    if (under18 && (parent.split(' ').length < 2 || !relation)) throw oops(400, 'A parent or carer needs to answer for anyone under 18. Please give your name and whether you’re their parent or carer');
    if (under18 && answer === 'yes' && b.child !== true) throw oops(400, 'Please confirm that you’ve talked to your child about this');
    if (answer === 'yes' && b.read !== true) throw oops(400, 'Please confirm you’ve read how the stream works');
    const club = clubKey(info.club), whole = info.side === 'home' || b.scope !== 'match', yr = info.view.season, mid = whole ? '' : info.match.id, now = this.now();
    if (this.one('SELECT count(*) n FROM people WHERE side=? AND club=? AND season=?', info.side, club, yr).n >= 200) throw oops(429, 'Too many answers for this club. Please contact Newby Hall.');
    // The newest answer replaces an older one under the same name, except that a "no" can only be
    // turned into a "yes" by the person holding its link.
    const same = this.all('SELECT * FROM people WHERE side=? AND club=? AND season=? AND key=?', info.side, club, yr, nameKey(name));
    if (answer === 'yes' && same.some(p => p.answer === 'no')) throw oops(409, 'There’s already a “no” under this name. To change it, use the link shown when that answer was given, or contact Newby Hall.');
    let who = same.find(p => p.match_id === mid) || (answer === 'no' ? same[0] : null);
    if (who && answer === 'yes' && who.under18 && !under18) throw oops(409, 'A parent or carer has already answered under this name. If you’re a different player, add your middle initial.');
    const token = who ? who.token : rand(16), id = who ? who.id : rand(8);
    const p = { id, side: info.side, club, match_id: who ? who.match_id : mid, season: yr };
    const ids = [...new Set([...this.affected(p), ...same.flatMap(s => this.affected(s))])];
    await this.watch(ids, () => {
      if (who) this.sql.exec('UPDATE people SET name=?,under18=?,parent=?,relation=?,answer=?,notice=?,updated=? WHERE id=?', name, under18 || who.under18 ? 1 : 0, parent || who.parent, relation || who.relation, answer, NOTICE_VERSION, now, id);
      else this.sql.exec('INSERT INTO people VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', id, token, info.side, club, name, nameKey(name), under18 ? 1 : 0, parent, relation, answer, yr, mid, NOTICE_VERSION, now, now);
      if (answer === 'no') for (const s of same) if (s.id !== id) this.sql.exec(`UPDATE people SET answer='no', updated=? WHERE id=?`, now, s.id);
      this.log(info.match?.id, under18 ? `${parent} for ${name}` : name, `Answered ${answer}${whole ? ` for the ${yr} season` : ''}`);
    });
    // Someone who's replacing an existing answer isn't shown that answer's private link
    return { ok: true, answer, link: who ? null : `${url.origin}/a/${token}` };
  }
  personView(p) { return { name: p.name, under18: !!p.under18, parent: p.parent, answer: p.answer, season: p.season, whole: !p.match_id, updated: when(p.updated) }; }
  async change(p, answer) {
    if (p.answer === answer) return;
    await this.watch(this.affected(p), () => {
      this.sql.exec('UPDATE people SET answer=?, notice=?, updated=? WHERE id=?', answer, NOTICE_VERSION, this.now(), p.id);
      this.log(p.match_id, p.parent ? `${p.parent} for ${p.name}` : p.name, `Changed answer to ${answer}`);
    });
  }

  // ------------------------------------------------------------------ picking a team

  pick(x, side, b, who) {
    const ok = new Map(this.answered(x, side).map(p => [p.id, p]));
    const ids = [...new Set(Array.isArray(b.players) ? b.players : [])].filter(i => ok.has(i)).slice(0, 15);
    const missing = Math.max(0, Math.min(15, Math.floor(Number(b.missing))));
    if (!Number.isFinite(missing) || b.missing === '' || b.missing === null) throw oops(400, 'Say how many players aren’t on the list. Put 0 if everyone is.');
    if (!ids.length) throw oops(400, 'Tick the players who are in the team');
    if (ids.length + missing < 11 && b.short !== true) throw oops(409, `That’s only ${ids.length + missing} players.`);
    this.sql.exec('DELETE FROM squads WHERE match_id=? AND side=?', x.id, side);
    for (const i of ids) this.sql.exec('INSERT INTO squads VALUES (?,?,?)', x.id, side, i);
    this.sql.exec(`UPDATE matches SET ${side}_at=?, ${side}_missing=? WHERE id=?`, this.now(), missing, x.id);
    this.log(x.id, who, `Confirmed the ${side === 'home' ? 'Newby Hall' : x.opposition} team: ${ids.length} listed, ${missing} still to answer`);
  }
  listView(x, side) {
    const sq = new Set(this.squad(x, side).map(p => p.id));
    return this.answered(x, side).map(p => ({ id: p.id, name: p.name, under18: !!p.under18, answer: p.answer, picked: sq.has(p.id) }));
  }

  // ------------------------------------------------------------------ the opposition's captain

  async captain(x, b, url) {
    this.kv('origin', url.origin);
    if (b.do === 'permission') {
      const name = clean(b.name), role = clean(b.role).slice(0, 40);
      if (!name || !role) throw oops(400, 'Please give your name and role at the club');
      if (b.answer !== 'agreed' && b.answer !== 'objected') throw oops(400, 'Please choose an answer');
      if (b.answer === 'agreed' && b.authority !== true) throw oops(400, 'Please confirm that you can answer for your club');
      await this.watch([x.id], () => {
        // Repeating an agreement keeps its original time, so the 48 hours still counts from then
        const at = x.opp === 'agreed' && b.answer === 'agreed' ? x.opp_at : this.now();
        this.sql.exec(`UPDATE matches SET opp=?, opp_name=?, opp_role=?, opp_at=?, opp_by='link' WHERE id=?`, b.answer, name, role, at, x.id);
        this.log(x.id, `${name} (${role}, ${x.opposition})`, b.answer === 'agreed' ? 'Gave the club’s permission' : 'Refused permission');
      });
    } else if (b.do === 'team') {
      if (x.opp !== 'agreed') throw oops(400, 'Please give your club’s permission first');
      await this.watch([x.id], () => this.pick(x, 'away', b, x.opp_name || x.opposition));
    } else throw oops(400, 'Not understood');
  }
  captainView(x, url) {
    const c = this.check(x);
    return { match: { date: x.date, start: x.start, team: x.team, opposition: x.opposition }, permission: x.opp, name: x.opp_name, role: x.opp_role,
      deadline: when(c.deadline), late: this.now() > c.deadline && !x.opp, join: `${url.origin}/j/${x.join_token}`,
      players: x.opp === 'agreed' ? this.listView(x, 'away') : [], confirmed: x.away_at ? when(x.away_at) : '', missing: x.away_missing,
      steps: c.steps.filter(s => ['opposition', 'away'].includes(s.id)) };
  }

  // ------------------------------------------------------------------ the club

  adminView(me, url) {
    const day = today(this.now()), yr = season(this.now());
    const home = this.all('SELECT * FROM people WHERE side=? AND season=? ORDER BY name', 'home', yr);
    return {
      me, today: day, season: yr, home_link: `${url.origin}/h/${this.secret('home_token')}`, league: this.kv('league_' + yr),
      status: this.status().stream,
      home: home.map(p => ({ id: p.id, name: p.name, under18: !!p.under18, parent: p.parent, answer: p.answer, updated: when(p.updated) })),
      matches: this.all('SELECT * FROM matches WHERE date>=? ORDER BY date, start', addDays(day, -14)).map(x => ({
        id: x.id, date: x.date, start: x.start, team: x.team, opposition: x.opposition, past: x.date < day, is_today: x.date === day,
        captain: `${url.origin}/m/${x.captain_token}`, join: `${url.origin}/j/${x.join_token}`, sent: x.opp_by === 'sent', opp: x.opp, opp_name: x.opp_name, opp_role: x.opp_role,
        umpires: x.umpires, umpires_note: x.umpires_note, scorers: x.scorers, scorers_note: x.scorers_note, stopped: x.stopped,
        home_missing: x.home_missing, home_at: !!x.home_at, players: this.listView(x, 'home'), away: this.listView(x, 'away'),
        deadline: when(this.check(x).deadline), check: this.check(x),
        log: this.all('SELECT * FROM log WHERE match_id=? ORDER BY at DESC LIMIT 60', x.id).map(l => ({ at: when(l.at), who: l.who, what: l.what })) })),
    };
  }

  async admin(me, b, url) {
    this.kv('origin', url.origin);
    if (b.do === 'add') {
      const team = clean(b.team), opposition = clean(b.opposition);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(b.date) || isNaN(Date.parse(b.date))) throw oops(400, 'Choose the date');
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(b.start)) throw oops(400, 'Choose the start time');
      if (!team || !opposition || !clubKey(opposition)) throw oops(400, 'Fill in both teams');
      if (b.date < today(this.now())) throw oops(400, 'That date has passed');
      if (this.one('SELECT id FROM matches WHERE date=? AND team=? AND opposition=?', b.date, team, opposition)) throw oops(409, 'That match is already on the list');
      const id = rand(8);
      this.sql.exec('INSERT INTO matches (id,date,start,team,opposition,created,captain_token,join_token) VALUES (?,?,?,?,?,?,?,?)', id, b.date, b.start, team, opposition, this.now(), rand(16), rand(16));
      return this.log(id, me, 'Added the match');
    }
    if (b.do === 'league') return void this.kv('league_' + season(this.now()), b.value ? `Recorded ${when(this.now())} by ${me}` : '');
    if (b.do === 'forget') {     // someone asks for their record to go
      const p = this.one('SELECT * FROM people WHERE id=?', String(b.person || ''));
      if (!p) return;
      const ids = this.affected(p);
      return this.watch(ids, () => {
        for (const i of ids) if (this.one('SELECT 1 y FROM squads WHERE match_id=? AND person_id=?', i, p.id)) this.sql.exec(`UPDATE matches SET ${p.side}_missing=coalesce(${p.side}_missing,0)+1 WHERE id=?`, i);
        this.sql.exec('DELETE FROM squads WHERE person_id=?', p.id);
        this.sql.exec('DELETE FROM log WHERE who=? OR who=?', p.name, `${p.parent} for ${p.name}`);
        this.sql.exec('DELETE FROM people WHERE id=?', p.id);
        this.log('', me, 'Deleted one person’s record at their request');
      });
    }
    const x = this.match(b.match);
    await this.watch([x.id], () => {
      const now = this.now();
      if (b.do === 'sent') { if (!x.opp) this.sql.exec(`UPDATE matches SET opp_by='sent' WHERE id=?`, x.id); this.log(x.id, me, 'Sent the link to the opposition'); }
      else if (b.do === 'officials') {
        const k = b.which === 'umpires' ? 'umpires' : 'scorers', v = ['agreed', 'none', 'objected', ''].includes(b.value) ? b.value : '';
        if (v === 'none' && k === 'scorers') throw oops(400, 'Someone has to score, so record their answer');
        const note = clean(b.note);
        if (v === 'agreed' && !note) throw oops(400, 'Add who agreed and how, for example “Jo Smith by text”');
        this.sql.exec(`UPDATE matches SET ${k}=?, ${k}_note=?, ${k}_at=? WHERE id=?`, v, note, x[k] === v && v ? x[k + '_at'] : now, x.id);
        this.log(x.id, me, `${k === 'umpires' ? 'Umpires' : 'Scorers'}: ${v || 'cleared'}${note ? ` (${note})` : ''}`);
      } else if (b.do === 'team') this.pick(x, 'home', b, me);
      else if (b.do === 'toss') {
        if (x.date !== today(now)) throw oops(400, 'The toss check can only be done on the day of the match');
        if (b.changes !== true || b.notice !== true || b.captains !== true) throw oops(400, 'Tick all three before clearing the stream');
        if (!this.check(x).ready) throw oops(400, 'Something above still needs sorting before this match can be cleared');
        this.sql.exec('UPDATE matches SET toss_at=?, toss_by=? WHERE id=?', now, me, x.id);
        this.log(x.id, me, 'Toss check done, stream cleared');
      } else if (b.do === 'stop') {
        this.sql.exec(`UPDATE matches SET stopped=?, toss_at=NULL, toss_by='' WHERE id=?`, clean(b.reason) || 'Stopped by the club', x.id);
        this.log(x.id, me, `Stopped the stream: ${clean(b.reason) || 'no reason given'}`);
      } else if (b.do === 'resume') { this.sql.exec(`UPDATE matches SET stopped='' WHERE id=?`, x.id); this.log(x.id, me, 'Removed the stop'); }
      else if (b.do !== 'remove') throw oops(400, 'Not understood');
    });
    if (b.do === 'remove') {
      if (x.date <= today(this.now()) && (x.opp || x.home_at)) throw oops(400, 'Keep the record of a match that’s been played. It’s deleted automatically later.');
      this.drop(x.id);
    }
  }
  drop(id) {
    this.sql.exec('DELETE FROM squads WHERE match_id=?', id);
    this.sql.exec('DELETE FROM people WHERE match_id=?', id);
    this.sql.exec('DELETE FROM log WHERE match_id=?', id);
    this.sql.exec('DELETE FROM matches WHERE id=?', id);
  }

  async fixtures() {            // home games from the website's weekly Play-Cricket update: no extra API calls
    const day = today(this.now());
    let list = [];
    try {
      const r = await fetch(FIXTURES);
      if (r.ok) list = (await r.json()).fixtures || [];
    } catch { /* leave it empty: matches can be added by hand */ }
    const have = new Set(this.all('SELECT date, team, opposition FROM matches').map(x => `${x.date}|${x.team}|${x.opposition}`));
    return { fixtures: list.filter(f => f.home && f.date >= day).map(f => ({ date: f.date, start: /^\d\d:\d\d$/.test(f.time) ? f.time : '13:00', team: clean(f.team), opposition: clean(f.opponent) }))
      .filter(f => !have.has(`${f.date}|${f.team}|${f.opposition}`)).slice(0, 40) };
  }

  // ------------------------------------------------------------------ every morning

  async daily() {
    const day = today(this.now()), old = addDays(day, -KEEP_DAYS), lines = [];
    for (const x of this.all('SELECT * FROM matches WHERE date>=? AND date<=? ORDER BY date', day, addDays(day, 6))) {
      const c = this.check(x);
      if (c.ready || c.go) { if (x.date === day) lines.push(`${x.team} v ${x.opposition}, today: everything's agreed. Do the toss check before you start the stream.`); continue; }
      lines.push(`${x.team} v ${x.opposition}, ${nice(x.date)}${c.blocked ? ' (can’t be streamed as things stand)' : ''}\n` + c.steps.filter(s => s.state !== 'done' && s.id !== 'toss').map(s => `  - ${s.title}: ${s.detail}`).join('\n'));
    }
    if (lines.length) await this.tell('Stream consents: what needs doing', `${lines.join('\n\n')}\n\n${this.kv('origin')}/admin`);
    for (const x of this.all('SELECT id FROM matches WHERE date<?', old)) this.drop(x.id);
    // Season answers go once every match they could cover has gone
    this.sql.exec(`DELETE FROM people WHERE match_id='' AND season<?`, season(this.now() - KEEP_DAYS * 86400e3));
    this.sql.exec('DELETE FROM squads WHERE person_id NOT IN (SELECT id FROM people)');
    this.sql.exec('DELETE FROM log WHERE at<?', this.now() - KEEP_DAYS * 86400e3);
    this.sql.exec('DELETE FROM codes WHERE exp<?', this.now());
  }

  // ------------------------------------------------------------------ login and email

  admins() { return String(this.env.STREAM_ADMINS || '').toLowerCase().split(/[,\s]+/).filter(Boolean); }
  async login(b) {
    const email = String(b.email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(email)) throw oops(400, 'Enter your email address');
    const c = this.one('SELECT * FROM codes WHERE email=?', email);
    if (this.admins().includes(email) && !(c && this.now() - c.sent < 30e3)) {
      const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0');
      this.sql.exec('INSERT INTO codes VALUES (?,?,?,0,?) ON CONFLICT(email) DO UPDATE SET hash=excluded.hash,exp=excluded.exp,tries=0,sent=excluded.sent',
        email, await hmac(this.secret('key'), email + code), this.now() + 15 * 60e3, this.now());
      await this.mail(email, 'Your stream consents login code', `Your code is ${code}\n\nIt works for 15 minutes. If you didn't ask for it, you can ignore this email.\n\nNewby Hall Cricket Club`);
    }
    return json({ ok: true });     // the same answer whoever asks
  }
  async verify(b, url) {
    const email = String(b.email || '').trim().toLowerCase(), code = String(b.code || '').replace(/\D/g, '');
    const c = this.one('SELECT * FROM codes WHERE email=?', email);
    if (!c || c.exp < this.now() || c.tries >= 5) throw oops(400, 'That code isn’t right or has expired. Ask for a new one.');
    this.sql.exec('UPDATE codes SET tries=tries+1 WHERE email=?', email);
    if (c.hash !== await hmac(this.secret('key'), email + code)) throw oops(400, 'That code isn’t right');
    this.sql.exec('DELETE FROM codes WHERE email=?', email);
    const body = b64(`${email}|${this.now() + LOGIN_DAYS * 86400e3}`);
    return json({ ok: true }, 200, { 'Set-Cookie': cookie(`${body}.${await hmac(this.secret('key'), 'login' + body)}`, LOGIN_DAYS * 86400, url) });
  }
  async who(req) {
    const t = (req.headers.get('Cookie') || '').match(/(?:^|;\s*)nhcc_stream=([^;]+)/)?.[1] || '', [body, sig] = t.split('.');
    if (!body || sig !== await hmac(this.secret('key'), 'login' + body)) throw oops(401, 'Please log in');
    const [email, exp] = atob(body.replace(/-/g, '+').replace(/_/g, '/')).split('|');
    if (Number(exp) < this.now() || !this.admins().includes(email)) throw oops(401, 'Please log in');
    return email;
  }
  async tell(subject, text) { for (const a of this.admins()) await this.mail(a, subject, text); }
  async mail(to, subject, text) {
    if (!this.env.MAIL_URL) { console.log(`[mail not set up] to=${to} ${subject}\n${text}`); return; }
    try {
      const r = await fetch(this.env.MAIL_URL, { method: 'POST', body: JSON.stringify({ secret: this.env.MAIL_KEY, to, subject, text }) });
      if (!r.ok) console.log('mail failed', r.status);
    } catch (e) { console.log('mail failed', String(e)); }      // a failed email never undoes an answer
  }
}

// -------------------------------------------------------------------- helpers

function oops(status, message) { return Object.assign(new Error(message), { status }); }
function json(o, status = 200, h = {}) {
  return new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...h } });
}
function cookie(v, age, url) { return `nhcc_stream=${v}; Path=/; Max-Age=${age}; HttpOnly; SameSite=Strict${url.protocol === 'https:' ? '; Secure' : ''}`; }
function esc(s) { return String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`); }
function clean(s) { return String(s ?? '').normalize('NFC').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80); }
function nameKey(s) { return s.toLowerCase().normalize('NFD').replace(/[^a-z0-9]/g, ''); }
// "Pateley Bridge CC - 2nd XI" and "Pateley Bridge" are the same club
export function clubKey(s) {
  return String(s).toLowerCase().normalize('NFD').replace(/\b(cricket club|c\.?c\.?|(1st|2nd|3rd|4th|first|second|third|fourth)( (xi|team))?|xi|women|ladies|midweek|evening)\b/g, ' ').replace(/[^a-z0-9]/g, '');
}
function rand(n) { return b64(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(n)))); }
function b64(s) { return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
async function hmac(key, msg) {
  const e = new TextEncoder(), k = await crypto.subtle.importKey('raw', e.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign('HMAC', k, e.encode(msg)))));
}
const LONDON = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
function parts(t) { return Object.fromEntries(LONDON.formatToParts(t).map(p => [p.type, p.value])); }
function today(t) { const p = parts(t); return `${p.year}-${p.month}-${p.day}`; }
// From October, answers count for the following summer
function season(t) { const [y, m] = today(t).split('-').map(Number); return String(m >= 10 ? y + 1 : y); }
function addDays(d, n) { return new Date(Date.parse(d + 'T12:00:00Z') + n * 86400e3).toISOString().slice(0, 10); }
export function kickoff(x) {          // UK clock time to a moment, allowing for summer time
  const guess = Date.parse(`${x.date}T${x.start}:00Z`), p = parts(guess);
  return guess - (Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`) - guess);
}
function nice(d) { return new Date(d + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }); }
function when(t) { return new Date(t).toLocaleString('en-GB', { timeZone: 'Europe/London', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }).replace(/\s?([ap])\.?m\.?/i, (_, a) => a.toLowerCase() + 'm'); }
