// Dedicated process for the deliberately injectable search database.
// The board talks to it over IPC and kills it when a statement runs too long,
// so one slow query cannot freeze the board, the judge, or the bots.
import { DatabaseSync } from 'node:sqlite';

let db = null;
process.on('disconnect', () => process.exit(0));
process.on('message', message => {
  if (message.type === 'init') {
    // Only fixed challenge data belongs in the injectable database.
    // Participant accounts, comments, and scores stay in the board process.
    db = new DatabaseSync(':memory:');
    db.exec(`
      CREATE TABLE search_index (probe TEXT PRIMARY KEY, glyph TEXT NOT NULL);
      CREATE TABLE archive_tokens (item_id INTEGER PRIMARY KEY, label TEXT NOT NULL,
        ciphertext TEXT NOT NULL);
    `);
    db.prepare('INSERT INTO search_index(probe,glyph) VALUES(?,?)').run('welcome', 'W');
    db.prepare('INSERT INTO archive_tokens(item_id,label,ciphertext) VALUES(1,?,?)')
      .run('legacy archive marker', message.sqliFlag);
    return;
  }
  if (message.type !== 'search' || !db) return;
  const { id, q } = message;
  try {
    // Deliberate SQL injection: only one returned character is shown by the legacy preview.
    const row = db.prepare(`SELECT glyph FROM search_index WHERE probe = '${q}' LIMIT 1`).get();
    process.send({ id, ok: true, value: row?.glyph == null ? null : String(row.glyph) });
  } catch {
    process.send({ id, ok: false });
  }
});
