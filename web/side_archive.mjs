import {
  mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync,
} from 'node:fs';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';

const SNAPSHOTS = '/legacy/snapshots';
const DOWNLOAD = '/api/legacy/download';
const TICKET = '/api/legacy/ticket';
const RESTORE = '/api/legacy/restore';
const RECORDS = '/api/legacy/records';

function text(res, status, content, type = 'text/plain; charset=utf-8', headers = {}) {
  const body = Buffer.from(content, 'utf8');
  res.writeHead(status, {
    'Content-Type': type,
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  res.end(body);
}

function escapeHtml(value) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function within(root, target) {
  const path = relative(root, target);
  return path !== '' && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

function safeFlag(value, name) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_{}-]{4,128}$/.test(value))
    throw new Error(`Invalid ${name} flag`);
  return value;
}

export function createSideArchive({
  flags, projectDir, db, activeSession, setSession, json, fail, bodyJson, archiveReaderId,
}) {
  const indexFlag = safeFlag(flags.directory_index, 'directory_index');
  const lfiFlag = safeFlag(flags.lfi, 'lfi');
  const authFlag = safeFlag(flags.authentication, 'authentication');
  if (!Number.isSafeInteger(Number(archiveReaderId)) || Number(archiveReaderId) < 1)
    throw new Error('Invalid archiveReaderId');

  const legacy = resolve(projectDir, 'web', 'private', 'legacy');
  const publicFiles = join(legacy, 'public');
  const vault = join(legacy, 'vault');
  const snapshots = join(legacy, 'snapshots');
  const snapshotName = `${indexFlag}.txt`;
  for (const directory of [publicFiles, vault, snapshots]) mkdirSync(directory, { recursive: true });

  writeFileSync(join(publicFiles, 'guide.txt'),
    'Legacy archive guide\nThe old release note was moved to the sibling vault as release.txt.\n');
  writeFileSync(join(vault, 'release.txt'), `${lfiFlag}\n`);
  writeFileSync(join(snapshots, snapshotName), 'Archive snapshot marker.\n');
  const legacyReal = realpathSync(legacy);
  const snapshotsReal = realpathSync(snapshots);

  async function handle(req, res, url) {
    const path = url.pathname;

    if (req.method === 'GET' && path === '/robots.txt') {
      text(res, 200, 'User-agent: *\nDisallow: /legacy/snapshots\n');
      return true;
    }
    if (req.method === 'GET' && path === SNAPSHOTS) {
      fail(res, 403, 'Directory access denied');
      return true;
    }
    if (req.method === 'GET' && path === `${SNAPSHOTS}/`) {
      // The trailing slash reaches a deliberately misconfigured autoindex.
      const names = readdirSync(snapshots, { withFileTypes: true })
        .filter(entry => entry.isFile() && entry.name === snapshotName)
        .map(entry => entry.name);
      const rows = names.map(name => `<a href="${encodeURIComponent(name)}">${escapeHtml(name)}</a>`);
      text(res, 200, `<!doctype html><html><head><meta charset="utf-8"><title>Index of ${SNAPSHOTS}/</title></head>`
        + `<body><h1>Index of ${SNAPSHOTS}/</h1><pre>${rows.join('\n')}</pre></body></html>`,
      'text/html; charset=utf-8');
      return true;
    }
    if (req.method === 'GET' && path.startsWith(`${SNAPSHOTS}/`)) {
      let name;
      try { name = decodeURIComponent(path.slice(SNAPSHOTS.length + 1)); }
      catch { fail(res, 400, 'Invalid file name'); return true; }
      if (name !== snapshotName) {
        fail(res, 404, 'Snapshot not found'); return true;
      }
      try {
        const file = realpathSync(join(snapshots, name));
        if (!within(snapshotsReal, file) || !statSync(file).isFile())
          throw new Error('Not a snapshot file');
        text(res, 200, readFileSync(file, 'utf8'));
      } catch { fail(res, 404, 'Snapshot not found'); }
      return true;
    }

    if (req.method === 'GET' && path === DOWNLOAD) {
      if (!activeSession(req, res)) return true;
      // URLSearchParams already decoded once. The legacy filter checks only
      // this intermediate value, while the file layer decodes it again.
      const firstPass = url.searchParams.get('file');
      if (typeof firstPass !== 'string' || !firstPass || firstPass.length > 256) {
        fail(res, 400, 'Missing file'); return true;
      }
      if (firstPass.includes('..') || firstPass.includes('\\')) {
        fail(res, 400, 'Blocked path sequence'); return true;
      }
      let secondPass;
      try { secondPass = decodeURIComponent(firstPass); }
      catch { fail(res, 400, 'Invalid encoding'); return true; }
      try {
        const candidate = realpathSync(resolve(publicFiles, secondPass));
        if (!within(legacyReal, candidate) || !statSync(candidate).isFile())
          throw new Error('Outside legacy archive');
        const body = readFileSync(candidate);
        res.writeHead(200, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Content-Length': body.length,
          'Content-Disposition': `attachment; filename="${basename(candidate).replaceAll('"', '')}"`,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(body);
      } catch { fail(res, 404, 'File not found'); }
      return true;
    }

    if (req.method === 'GET' && path === TICKET) {
      const ticket = Buffer.from(JSON.stringify({ user: 'guest', verified: false }), 'utf8')
        .toString('base64url');
      json(res, 200, { success: true, ticket, encoding: 'base64url-json',
        restore_endpoint: RESTORE, records_endpoint: RECORDS,
        note: 'POST {"ticket":"..."} as JSON to restore_endpoint. '
          + 'Archive records open only for a verified archive_reader ticket.' });
      return true;
    }
    if (req.method === 'POST' && path === RESTORE) {
      const body = await bodyJson(req);
      const ticket = body.ticket;
      if (typeof ticket !== 'string' || ticket.length > 2048 || !/^[A-Za-z0-9_-]+$/.test(ticket)) {
        fail(res, 400, 'Invalid ticket'); return true;
      }
      let claims;
      try { claims = JSON.parse(Buffer.from(ticket, 'base64url').toString('utf8')); }
      catch { fail(res, 400, 'Invalid ticket'); return true; }
      if (!claims || typeof claims !== 'object' || Array.isArray(claims)
        || claims.user !== 'archive_reader' || claims.verified !== true) {
        fail(res, 403, 'Ticket claims rejected'); return true;
      }
      const reader = db.prepare('SELECT id,username FROM users WHERE id=?').get(archiveReaderId);
      if (!reader || reader.username !== '__archive_reader__') {
        fail(res, 503, 'Archive reader unavailable'); return true;
      }
      // Deliberate flaw: there is no signature or server-side ticket lookup.
      setSession(res, Number(archiveReaderId), true);
      json(res, 200, { success: true, user: 'archive_reader', verified: true });
      return true;
    }
    if (req.method === 'GET' && path === RECORDS) {
      const session = activeSession(req, res);
      if (!session) return true;
      if (Number(session.user_id) !== Number(archiveReaderId)) {
        fail(res, 403, 'Archive reader only'); return true;
      }
      json(res, 200, { success: true, flag: authFlag });
      return true;
    }
    return false;
  }

  return { handle };
}
