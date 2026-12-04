// Regression tests for the black-box clue and operations fixes.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { BrowserSession, startIsolatedServer, uniqueName } from './helpers.mjs';

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const password = 'regression-pass-123';

async function activatedPlayer(server, name) {
  const session = new BrowserSession(server.boardBase, server.judgeBase);
  const signup = await session.request('board', '/api/signup', { method: 'POST', body: { username: name, password } });
  assert.equal(signup.status, 200);
  const activated = await session.request('board', '/api/activate', {
    method: 'POST', body: { activation: signup.data.activation },
  });
  assert.equal(activated.status, 200);
  return session;
}

test('black-box surface exposes an entry clue for every side challenge', async t => {
  const server = await startIsolatedServer(projectRoot);
  t.after(server.stop);
  const page = await (await fetch(server.boardBase)).text();
  assert.match(page, /\/api\/legacy\/download\?file=guide\.txt/, 'LFI entry link is missing from the page');
  const ticket = await (await fetch(`${server.boardBase}/api/legacy/ticket`)).json();
  assert.equal(ticket.restore_endpoint, '/api/legacy/restore');
  assert.equal(ticket.records_endpoint, '/api/legacy/records');
  assert.match(ticket.note, /archive_reader/);
  const player = await activatedPlayer(server, uniqueName('clue'));
  const feedback = await player.request('board', '/api/posts/3');
  assert.match(feedback.data.post.body, /recipient/);
  assert.match(feedback.data.post.body, /data/);
  const signupGuide = await player.request('board', '/api/posts/2');
  assert.match(signupGuide.data.post.body, /000/);
});

test('an unactivated username can be signed up again and is hidden from the scoreboard', async t => {
  const server = await startIsolatedServer(projectRoot);
  t.after(server.stop);
  const name = uniqueName('retry');
  const first = new BrowserSession(server.boardBase, server.judgeBase);
  const firstSignup = await first.request('board', '/api/signup', { method: 'POST', body: { username: name, password } });
  assert.equal(firstSignup.status, 200);
  const invalid = await fetch(`${server.boardBase}/api/signup`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'x', password: 'short' }),
  });
  assert.equal(invalid.status, 400);
  const board = () => spawnSync(process.execPath, ['--no-warnings', 'scripts/scoreboard.mjs'], {
    cwd: projectRoot, env: { ...process.env, DB_PATH: join(server.directory, 'challenge.sqlite') }, encoding: 'utf8',
  }).stdout;
  assert.doesNotMatch(board(), new RegExp(name), 'unactivated signup is listed');
  const second = new BrowserSession(server.boardBase, server.judgeBase);
  const secondSignup = await second.request('board', '/api/signup', {
    method: 'POST', body: { username: name, password: `${password}-new` },
  });
  assert.equal(secondSignup.status, 200, 'retrying an unactivated username must work');
  assert.equal(secondSignup.data.user.user_id, firstSignup.data.user.user_id, 'retry must keep the same number');
  const stale = await first.request('board', '/api/activate', {
    method: 'POST', body: { activation: firstSignup.data.activation },
  });
  assert.equal(stale.status, 403, 'the earlier activation token must be invalidated');
  const fresh = await second.request('board', '/api/activate', {
    method: 'POST', body: { activation: secondSignup.data.activation },
  });
  assert.equal(fresh.status, 200);
  const taken = await new BrowserSession(server.boardBase, server.judgeBase)
    .request('board', '/api/signup', { method: 'POST', body: { username: name, password } });
  assert.equal(taken.status, 409, 'an activated username stays taken');
  assert.match(board(), new RegExp(name));
});

test('photo inspection grant survives a re-login of the same account', async t => {
  const server = await startIsolatedServer(projectRoot);
  t.after(server.stop);
  const name = uniqueName('grant');
  const player = await activatedPlayer(server, name);
  const post = await player.request('board', '/api/posts/1?user_id=000');
  const catalog = post.data.post.source_catalog_url;
  const inspect = () => player.request('board', '/api/photo/inspect', { method: 'POST', body: { url: catalog } });
  assert.equal((await inspect()).status, 200);
  await player.request('board', '/api/logout', { method: 'POST' });
  const login = await player.request('board', '/api/login', { method: 'POST', body: { username: name, password } });
  assert.equal(login.status, 200);
  assert.equal((await inspect()).status, 200, 'grant was lost on re-login');
});

test('a slow search statement is stopped without freezing the board', async t => {
  process.env.SEARCH_TIMEOUT_MS = '700';
  const server = await startIsolatedServer(projectRoot);
  delete process.env.SEARCH_TIMEOUT_MS;
  t.after(server.stop);
  const player = await activatedPlayer(server, uniqueName('slow'));
  const slow = "x' UNION SELECT count(*) FROM (WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM c WHERE n < 4000000000) SELECT n FROM c)--";
  const started = Date.now();
  const pending = player.request('board', `/api/search?q=${encodeURIComponent(slow)}`);
  const config = await fetch(`${server.boardBase}/api/config`);
  assert.equal(config.status, 200);
  assert.ok(Date.now() - started < 500, 'board did not answer while the search was running');
  const stopped = await pending;
  assert.equal(stopped.status, 503);
  assert.ok(Date.now() - started < 4000, 'slow search was not stopped in time');
  const normal = await player.request('board', '/api/search?q=welcome');
  assert.equal(normal.status, 200);
  assert.equal(normal.data.character, 'W');
});
