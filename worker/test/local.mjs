// Run the Worker on this computer with in-memory storage: node worker/test/local.mjs [port]
// Login codes are printed here instead of being emailed.
import http from 'node:http';
import worker from '../src/index.js';
import { MockR2 } from './mock-r2.mjs';

const port = Number(process.argv[2] || 8787);
export const codes = {};
const env = { BUCKET: new MockR2(), NETS_SECRET: process.env.NETS_SECRET || 'local-test-secret',
  COACHES: process.env.COACHES || 'coach@example.com', APP_ORIGINS: '' };
const realLog = console.log;
console.log = (...a) => {
  const s = a.join(' ');
  const m = s.match(/\[mail not configured\] to=(\S+) .*Your code is (\d{6})/s);
  if (m) codes[m[1]] = m[2];
  realLog(...a);
};
http.createServer(async (req, res) => {
  const url = `http://localhost:${port}${req.url}`;
  if (req.url.startsWith('/__test/code')) {       // test helper only: last code sent to an email
    const email = new URL(url).searchParams.get('email');
    res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    return res.end(JSON.stringify({ code: codes[email] || null }));
  }
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = chunks.length ? Buffer.concat(chunks) : undefined;
  const r = await worker.fetch(new Request(url, { method: req.method, headers: req.headers,
    body: ['GET', 'HEAD'].includes(req.method) ? undefined : body }), env);
  const h = {};
  r.headers.forEach((v, k) => { h[k] = v; });
  res.writeHead(r.status, h);
  res.end(r.body ? Buffer.from(await r.arrayBuffer()) : undefined);
}).listen(port, () => realLog(`nets worker on http://localhost:${port}`));
