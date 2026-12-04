import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const command = join(projectRoot, 'scripts', 'scoreboard.mjs');

test('scoreboard reads participant progress without flags or system accounts', t => {
  const directory = mkdtempSync(join(tmpdir(), 'oops-scoreboard-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'challenge.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT, public_id TEXT,
      role TEXT, staff INTEGER, activated INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE submissions (user_id INTEGER, category TEXT,
      submitted_at INTEGER, flag TEXT);
  `);
  const user = db.prepare('INSERT INTO users(id,username,public_id,role,staff) VALUES(?,?,?,?,?)');
  db.prepare("INSERT INTO users VALUES(6,'ghost','004','user',0,0)").run();
  user.run(1, 'alice', '001', 'user', 0);
  user.run(2, 'bob', '002', 'user', 0);
  user.run(3, 'carol', '003', 'user', 0);
  user.run(4, '__review_bot__', 'SYS', 'moderator', 1);
  user.run(5, '__archive_reader__', 'SYS', 'archive_reader', 0);
  const submission = db.prepare('INSERT INTO submissions VALUES(?,?,?,?)');
  submission.run(1, 'authorization', Date.UTC(2026, 0, 1), 'SECRET_SENTINEL');
  submission.run(1, 'ssrf', Date.UTC(2026, 0, 2), 'SECRET_SENTINEL');
  submission.run(1, 'root', Date.UTC(2026, 0, 3), 'SECRET_SENTINEL');
  submission.run(2, 'sqli', Date.UTC(2026, 0, 2), 'SECRET_SENTINEL');
  submission.run(4, 'root', Date.UTC(2026, 0, 4), 'SECRET_SENTINEL');
  db.close();

  const result = spawnSync(process.execPath, [command], {
    cwd: projectRoot, env: { ...process.env, DB_PATH: dbPath }, encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /alice\s+\|\s+001\s+\|\s+30\/100\s+\|\s+YES\s+\|\s+2026-01-03 00:00:00 UTC/);
  assert.match(result.stdout, /bob\s+\|\s+002\s+\|\s+14\/100\s+\|\s+NO\s+\|\s+2026-01-02 00:00:00 UTC/);
  assert.match(result.stdout, /carol\s+\|\s+003\s+\|\s+0\/100\s+\|\s+NO\s+\|\s+-/);
  assert.doesNotMatch(result.stdout, /__review_bot__|__archive_reader__|SECRET_SENTINEL/);
  assert.doesNotMatch(result.stdout, /ghost/, 'unactivated signups must not appear');

  const missing = join(directory, 'missing.sqlite');
  const denied = spawnSync(process.execPath, [command], {
    cwd: projectRoot, env: { ...process.env, DB_PATH: missing }, encoding: 'utf8',
  });
  assert.equal(denied.status, 1);
  assert.equal(existsSync(missing), false, 'Read-only scoreboard created a missing DB');
});
