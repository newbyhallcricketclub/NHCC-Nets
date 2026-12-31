// The Book running on this computer with an in-memory database
import { DatabaseSync } from 'node:sqlite';
import { Book } from '../src/index.js';
export function makeBook(env = {}) {
  const db = new DatabaseSync(':memory:');
  const sql = { exec: (q, ...a) => { const rows = db.prepare(q).all(...a).map(r => ({ ...r })); return { toArray: () => rows }; } };
  const book = new Book({ storage: { sql } }, { STREAM_ADMINS: 'chair@example.com, second@example.com', ...env });
  book.sent = [];
  book.mail = async (to, subject, text) => { book.sent.push({ to, subject, text }); };
  return book;
}
