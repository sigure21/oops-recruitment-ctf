import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dbPath = resolve(process.env.DB_PATH || join(projectRoot, 'data', 'challenge.sqlite'));
const webPoints = Object.freeze({
  authorization: 15, ssrf: 15, sqli: 14, xss: 14,
  authentication: 10, directory_index: 6, lfi: 9, upload: 8, csrf: 9,
});

function lastSubmission(timestamp) {
  if (timestamp === null) return '-';
  return new Date(timestamp).toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, ' UTC');
}

function printTable(players) {
  const columns = [
    ['USERNAME', player => player.username],
    ['USER_ID', player => player.publicId],
    ['WEB_SCORE', player => `${player.score}/100`],
    ['ROOT', player => player.root ? 'YES' : 'NO'],
    ['LAST_SUBMISSION_UTC', player => lastSubmission(player.lastSubmittedAt)],
  ];
  const widths = columns.map(([heading, value]) => Math.max(
    heading.length, ...players.map(player => String(value(player)).length),
  ));
  console.log(columns.map(([heading], index) => heading.padEnd(widths[index])).join(' | '));
  console.log(widths.map(width => '-'.repeat(width)).join('-+-'));
  for (const player of players)
    console.log(columns.map(([, value], index) =>
      String(value(player)).padEnd(widths[index])).join(' | '));
  if (!players.length) console.log('(no participants)');
}

function main() {
  if (!existsSync(dbPath)) throw new Error(`Challenge DB does not exist: ${dbPath}`);
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    // Signups that never completed activation are not participants.
    const activatedOnly = db.prepare('PRAGMA table_info(users)').all()
      .some(column => column.name === 'activated') ? 'AND u.activated = 1' : '';
    const rows = db.prepare(`
      SELECT u.id, u.username, u.public_id, s.category, s.submitted_at
      FROM users AS u
      LEFT JOIN submissions AS s ON s.user_id = u.id
      WHERE u.role = 'user' AND u.staff = 0 ${activatedOnly}
      ORDER BY CAST(u.public_id AS INTEGER), u.id, s.submitted_at
    `).all();
    const players = new Map();
    for (const row of rows) {
      let player = players.get(row.id);
      if (!player) {
        player = { username: row.username, publicId: row.public_id,
          score: 0, root: false, lastSubmittedAt: null, completed: new Set() };
        players.set(row.id, player);
      }
      if (row.category === 'root') player.root = true;
      else if (Object.hasOwn(webPoints, row.category) && !player.completed.has(row.category)) {
        player.score += webPoints[row.category];
        player.completed.add(row.category);
      }
      if (row.submitted_at !== null && (player.lastSubmittedAt === null
        || row.submitted_at > player.lastSubmittedAt))
        player.lastSubmittedAt = row.submitted_at;
    }
    printTable([...players.values()]);
  } finally {
    db.close();
  }
}

try { main(); }
catch (error) {
  console.error(`Scoreboard unavailable: ${error.message}`);
  process.exitCode = 1;
}
