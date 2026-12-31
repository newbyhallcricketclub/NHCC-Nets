// Try it on this computer: node stream/test/local.mjs [port]. Emails, with login codes, are printed here.
import http from 'node:http';
import { makeBook } from './mock.mjs';
const port = Number(process.argv[2] || 8788), book = makeBook();
book.mail = async (to, s, t) => console.log(`\n--- email to ${to}: ${s}\n${t}`);
http.createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c);
  if (req.url === '/__clock') { const t = Number(Buffer.concat(chunks)); book.now = () => t; return res.end('ok'); }
  const r = await book.fetch(new Request(`http://localhost:${port}${req.url}`, { method: req.method, headers: req.headers, body: chunks.length ? Buffer.concat(chunks) : undefined }));
  const h = {}; r.headers.forEach((v, k) => { h[k] = v; });
  res.writeHead(r.status, h); res.end(Buffer.from(await r.arrayBuffer()));
}).listen(port, () => console.log(`http://localhost:${port}/admin (log in as chair@example.com)`));
