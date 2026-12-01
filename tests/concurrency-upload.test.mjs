import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createSideArchive } from '../web/side_archive.mjs';
import { createUploadCsrf } from '../web/upload_csrf.mjs';

function token() { return randomBytes(24).toString('hex'); }

async function listen(server, port = 0) {
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

async function unusedPort() {
  const server = http.createServer();
  const port = await listen(server);
  await new Promise(resolve => server.close(resolve));
  return port;
}

function sendJson(res, status, value) {
  const bytes = Buffer.from(JSON.stringify(value));
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': bytes.length });
  res.end(bytes);
}

async function bounded(promise, label) {
  let timeout;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error(`${label} timed out`)), 10_000);
    })]);
  } finally {
    clearTimeout(timeout);
  }
}

test('seven upload owners get isolated bounded reviews and private inbox delivery', async t => {
  const previous = Object.fromEntries(['PREVIEW_ORIGIN', 'UPLOAD_BIND_HOST',
    'UPLOAD_REVIEW_CONCURRENCY', 'BOT_ENABLED'].map(key => [key, process.env[key]]));
  process.env.PREVIEW_ORIGIN = 'https://preview.example.test';
  process.env.UPLOAD_BIND_HOST = '0.0.0.0';
  delete process.env.UPLOAD_REVIEW_CONCURRENCY;
  delete process.env.BOT_ENABLED;
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const usernames = new Map(Array.from({ length: 7 }, (_, index) =>
    [index + 1, `member_${index + 1}`]));
  const userIds = new Map([...usernames].map(([id, name]) => [name, id]));
  const sessions = new Map();
  const memberCookies = new Map();
  for (const id of usernames.keys()) {
    const sid = token();
    sessions.set(sid, id);
    memberCookies.set(id, `oops_session=${sid}`);
  }
  const inboxMessages = new Map();
  const flags = { upload: 'UPLOAD_TEST_FLAG', csrf: 'CSRF_TEST_FLAG' };
  const fail = (res, status, message) => sendJson(res, status, { success: false, message });
  function activeSession(req, res) {
    const sid = /(?:^|;\s*)oops_session=([a-f0-9]{48})/.exec(req.headers.cookie || '')?.[1];
    const userId = sessions.get(sid);
    if (!userId) { fail(res, 401, 'Login required'); return null; }
    return { user_id: userId, session_id: sid };
  }
  function setSession(res, userId) {
    const sid = token();
    sessions.set(sid, userId);
    res.setHeader('Set-Cookie', `oops_session=${sid}; Path=/`);
    return { sid };
  }
  const db = { prepare() { return { get(name) {
    const id = userIds.get(name);
    return id ? { id } : undefined;
  } }; } };
  async function bodyJson(req) {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }
  function deliverInbox(userId, content) {
    inboxMessages.set(userId, [...(inboxMessages.get(userId) || []), content]);
  }

  let plugin;
  let boardBase;
  const boardServer = http.createServer((req, res) => {
    void plugin.handleBoard(req, res, new URL(req.url, boardBase))
      .then(handled => { if (!handled) fail(res, 404, 'Not found'); })
      .catch(error => fail(res, 500, error.message));
  });
  const boardPort = await listen(boardServer);
  boardBase = `http://127.0.0.1:${boardPort}`;
  const uploadPort = await unusedPort();

  let active = 0;
  let maximumActive = 0;
  let started = 0;
  let completed = 0;
  const runnerErrors = [];
  let releaseReviews;
  const holdReviews = new Promise(resolve => { releaseReviews = resolve; });
  let resolveStarted;
  let resolveCompleted;
  const allStarted = new Promise(resolve => { resolveStarted = resolve; });
  const allCompleted = new Promise(resolve => { resolveCompleted = resolve; });
  async function reviewRunner(item, bootstrap) {
    active++;
    maximumActive = Math.max(maximumActive, active);
    if (++started === 3) resolveStarted();
    try {
      await holdReviews;
      const entry = await fetch(bootstrap, { redirect: 'manual' });
      assert.equal(entry.status, 303);
      assert.equal(entry.headers.get('location'),
        `http://127.0.0.1:${uploadPort}/pages/${item.id}`);
      const botCookie = entry.headers.get('set-cookie')?.split(';', 1)[0];
      assert.match(botCookie || '', /^oops_session=[a-f0-9]{48}$/);
      if (item.ownerId === 1) {
        const foreign = await fetch(`${boardBase}/api/reviewer/release`, {
          method: 'POST', headers: {
            Cookie: botCookie, 'Content-Type': 'application/x-www-form-urlencoded',
          }, body: new URLSearchParams({ recipient: usernames.get(2) }),
        });
        assert.equal(foreign.status, 404);
      }
      const own = await fetch(`${boardBase}/api/reviewer/release`, {
        method: 'POST', headers: {
          Cookie: botCookie, 'Content-Type': 'application/x-www-form-urlencoded',
        }, body: new URLSearchParams({ recipient: usernames.get(item.ownerId) }),
      });
      assert.equal(own.status, 200);
    } catch (error) {
      runnerErrors.push(error);
    } finally {
      active--;
      if (++completed === 7) resolveCompleted();
    }
  }

  plugin = createUploadCsrf({ flags, db, boardPort, uploadPort, chromePath: 'test-runner',
    reviewerUserId: 99, setSession, activeSession, cookieSession: () => null,
    json: sendJson, fail, token, inboxMessages, deliverInbox, bodyJson, reviewRunner });
  t.after(async () => {
    releaseReviews();
    await new Promise(resolve => plugin.uploadServer.close(resolve));
    await new Promise(resolve => boardServer.close(resolve));
  });
  if (!plugin.uploadServer.listening) await once(plugin.uploadServer, 'listening');
  assert.equal(plugin.uploadServer.address().address, '0.0.0.0');

  async function upload(ownerId, filename = 'proof.html.png') {
    const form = new FormData();
    form.append('file', new File(['<html>test</html>'], filename, { type: 'image/png' }));
    const response = await fetch(`${boardBase}/api/upload`, {
      method: 'POST', headers: { Cookie: memberCookies.get(ownerId) }, body: form,
    });
    assert.equal(response.status, 201);
    return response.json();
  }
  async function visit(ownerId, id) {
    return fetch(`${boardBase}/api/reviewer/visit`, {
      method: 'POST', headers: {
        Cookie: memberCookies.get(ownerId), 'Content-Type': 'application/json',
      }, body: JSON.stringify({ upload_id: id }),
    });
  }

  const files = await Promise.all([...usernames.keys()].map(id => upload(id)));
  for (const file of files)
    assert.match(file.page_url, /^https:\/\/preview\.example\.test\/pages\/[a-f0-9]{48}$/);
  const requests = await Promise.all(files.map((file, index) => visit(index + 1, file.upload_id)));
  for (const response of requests) assert.equal(response.status, 202);
  await bounded(allStarted, 'three reviewer starts');
  assert.equal(maximumActive, 3);

  assert.equal((await visit(1, files[0].upload_id)).status, 429,
    'One participant should not occupy multiple reviewer slots');
  assert.equal((await visit(2, files[0].upload_id)).status, 404,
    'Another participant should not control an upload');

  const extras = [];
  for (let index = 0; index < 20; index++)
    extras.push(await upload(1, `extra${index}.html.png`));
  assert.equal((await fetch(`http://127.0.0.1:${uploadPort}/pages/${extras[0].upload_id}`)).status,
    404, 'An owner should evict their own oldest inactive upload');
  assert.equal((await fetch(`http://127.0.0.1:${uploadPort}/pages/${extras.at(-1).upload_id}`)).status,
    200);
  for (const file of files) {
    const preview = await fetch(`http://127.0.0.1:${uploadPort}/pages/${file.upload_id}`);
    assert.equal(preview.status, 200, 'A pending review must survive upload eviction');
  }

  releaseReviews();
  await bounded(allCompleted, 'seven reviewer completions');
  assert.equal(started, 7);
  assert.equal(maximumActive, 3);
  assert.deepEqual(runnerErrors, []);
  for (const id of usernames.keys())
    assert.deepEqual(inboxMessages.get(id), [flags.csrf], `Inbox ${id} mixed with another owner`);
});

test('legacy archive only lists the active snapshot across concurrent readers', async t => {
  const projectDir = mkdtempSync(join(tmpdir(), 'oops-archive-concurrency-'));
  const snapshots = join(projectDir, 'web', 'private', 'legacy', 'snapshots');
  mkdirSync(snapshots, { recursive: true });
  writeFileSync(join(snapshots, 'OOPS{OLD_DIRECTORY_FLAG}.txt'), 'Previous run\n');
  t.after(() => rmSync(projectDir, { recursive: true, force: true }));
  const archive = createSideArchive({
    flags: { directory_index: 'OOPS{CURRENT_DIRECTORY_FLAG}',
      lfi: 'OOPS{CURRENT_LFI_FLAG}', authentication: 'OOPS{CURRENT_AUTH_FLAG}' },
    projectDir, db: {}, activeSession: () => ({ user_id: 1 }),
    setSession: () => ({ sid: token() }), json: sendJson,
    fail: (res, status, message) => sendJson(res, status, { success: false, message }),
    bodyJson: async () => ({}), archiveReaderId: 99,
  });
  let base;
  const server = http.createServer((req, res) => {
    void archive.handle(req, res, new URL(req.url, base))
      .then(handled => { if (!handled) sendJson(res, 404, { success: false }); });
  });
  const port = await listen(server);
  base = `http://127.0.0.1:${port}`;
  t.after(() => new Promise(resolve => server.close(resolve)));
  const listings = await Promise.all(Array.from({ length: 7 }, () =>
    fetch(`${base}/legacy/snapshots/`).then(response => response.text())));
  for (const listing of listings) {
    assert.match(listing, /OOPS\{CURRENT_DIRECTORY_FLAG\}\.txt/);
    assert.doesNotMatch(listing, /OLD_DIRECTORY_FLAG/);
  }
  assert.equal((await fetch(`${base}/legacy/snapshots/OOPS%7BOLD_DIRECTORY_FLAG%7D.txt`)).status,
    404);
  assert.equal((await fetch(`${base}/legacy/snapshots/OOPS%7BCURRENT_DIRECTORY_FLAG%7D.txt`)).status,
    200);
});
