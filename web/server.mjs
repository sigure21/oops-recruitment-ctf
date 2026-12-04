import http from 'node:http';
import { readFileSync, existsSync, createReadStream, mkdirSync, statSync } from 'node:fs';
import { resolve, dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, createHmac, scryptSync, timingSafeEqual } from 'node:crypto';
import { spawn, fork } from 'node:child_process';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createSideArchive } from './side_archive.mjs';
import { createUploadCsrf } from './upload_csrf.mjs';

const projectDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const publicDir = join(projectDir, 'web', 'public');
const privateDir = join(projectDir, 'web', 'private');
const assetsDir = join(projectDir, 'assets');
const config = JSON.parse(readFileSync(join(projectDir, 'config', 'flags.json'), 'utf8'));
const manifestPath = join(assetsDir, 'manifest.json');
const assetManifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : {};
const flags = { ...config, ...Object.fromEntries(
  ['authorization', 'root'].filter(k => assetManifest[k]).map(k => [k, assetManifest[k]])
) };
const webPoints = Object.freeze({
  authorization: 15, ssrf: 15, sqli: 14, xss: 14,
  authentication: 10, directory_index: 6, lfi: 9, upload: 8, csrf: 9,
});
const boardPort = Number(process.env.BOARD_PORT || 3100);
const judgePort = Number(process.env.JUDGE_PORT || 3200);
const catalogPort = Number(process.env.CATALOG_PORT || boardPort + 2);
const archivePort = Number(process.env.ARCHIVE_PORT || boardPort + 3);
const uploadPort = Number(process.env.UPLOAD_PORT || boardPort + 4);
const host = process.env.HOST || '127.0.0.1';
function publicUrl(name) {
  const value = process.env[name]?.trim();
  if (!value) return null;
  const relative = value.startsWith('/') && !value.startsWith('//');
  const parsed = new URL(value, 'http://localhost');
  if ((!relative && !/^https?:\/\//i.test(value))
    || (relative && parsed.origin !== 'http://localhost')
    || !['http:', 'https:'].includes(parsed.protocol)
    || parsed.username || parsed.password || parsed.search || parsed.hash)
    throw new Error(`${name} must be an HTTP(S) URL or absolute path without query or fragment`);
  return value;
}
const publicBoardUrl = publicUrl('PUBLIC_BOARD_URL');
const publicJudgeUrl = publicUrl('PUBLIC_JUDGE_URL');
const downloadTtlMs = Number(process.env.DOWNLOAD_TTL_MS || 60_000);
const dbPath = resolve(process.env.DB_PATH || join(projectDir, 'data', 'challenge.sqlite'));
mkdirSync(dirname(dbPath), { recursive: true });
const db = new DatabaseSync(dbPath);
db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
// The deliberately injectable search database lives in its own process
// (web/search_worker.mjs). A statement that exceeds the time limit is stopped by
// killing that process, so the board and judge stay responsive.
const SEARCH_TIMEOUT_MS = Number(process.env.SEARCH_TIMEOUT_MS || 1500);
const searchWaiters = new Map();
let searchWorker = null;
let searchSeq = 0;
function startSearchWorker() {
  const worker = fork(fileURLToPath(new URL('./search_worker.mjs', import.meta.url)), [],
    { stdio: ['ignore', 'ignore', 'ignore', 'ipc'], execArgv: ['--no-warnings'] });
  worker.on('message', message => {
    const waiter = searchWaiters.get(message.id);
    if (!waiter) return;
    searchWaiters.delete(message.id);
    clearTimeout(waiter.timer);
    waiter.resolve(message);
  });
  worker.on('error', error => console.error(`search worker error: ${error.message}`));
  worker.on('exit', () => {
    if (searchWorker !== worker) return;
    console.error('search worker exited; starting a new one');
    failSearchWaiters();
    startSearchWorker();
  });
  worker.send({ type: 'init', sqliFlag: flags.sqli });
  worker.unref();
  worker.channel?.unref();
  searchWorker = worker;
}
function failSearchWaiters() {
  for (const waiter of searchWaiters.values()) {
    clearTimeout(waiter.timer);
    waiter.resolve({ ok: false, timeout: true });
  }
  searchWaiters.clear();
}
function runSearch(q) {
  return new Promise(resolve => {
    const id = ++searchSeq;
    const timer = setTimeout(() => {
      console.error('search query exceeded the time limit; restarting the search worker');
      const stuck = searchWorker;
      failSearchWaiters();
      startSearchWorker();
      stuck.kill('SIGKILL');
    }, SEARCH_TIMEOUT_MS);
    searchWaiters.set(id, { resolve, timer });
    searchWorker.send({ type: 'search', id, q });
  });
}
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    public_id TEXT NOT NULL,
    role TEXT NOT NULL,
    staff INTEGER NOT NULL DEFAULT 0,
    activated INTEGER NOT NULL DEFAULT 1
  );
  CREATE TABLE IF NOT EXISTS posts (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    admin_only INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS comments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    post_id INTEGER NOT NULL REFERENCES posts(id),
    user_id INTEGER NOT NULL REFERENCES users(id),
    content TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS submissions (
    user_id INTEGER NOT NULL REFERENCES users(id),
    category TEXT NOT NULL,
    submitted_at INTEGER NOT NULL,
    PRIMARY KEY(user_id, category)
  );
  CREATE TABLE IF NOT EXISTS judge_roles (
    user_id INTEGER PRIMARY KEY REFERENCES users(id),
    role TEXT NOT NULL
  );
`);
// Older builds stored live credentials and XSS results in the injectable DB.
// Remove those transient tables during upgrade so stale rows cannot reveal flags.
db.exec('DROP TABLE IF EXISTS sessions; DROP TABLE IF EXISTS inbox;');
if (!db.prepare("PRAGMA table_info(users)").all().some(column => column.name === 'activated'))
  db.exec('ALTER TABLE users ADD COLUMN activated INTEGER NOT NULL DEFAULT 1');
// Migrate accounts created by the earlier incorrect signup design. A signup
// must never persist a board admin role or the reserved public ID 000.
db.exec("UPDATE users SET role='user' WHERE role='admin' AND staff=0");
function nextPublicUserId() {
  // Smallest unused number, so IDs released by expired unactivated signups are reused.
  const used = new Set(db.prepare("SELECT public_id FROM users WHERE role='user'").all()
    .map(row => row.public_id));
  for (let n = 1; n <= 999; n++) {
    const id = String(n).padStart(3, '0');
    if (!used.has(id)) return id;
  }
  return null;
}
for (const old of db.prepare("SELECT id FROM users WHERE role='user' AND public_id='000'").all())
  db.prepare('UPDATE users SET public_id=? WHERE id=?').run(nextPublicUserId(), old.id);

function passwordHash(password, salt = randomBytes(16).toString('hex')) {
  return `${salt}:${scryptSync(password, salt, 32).toString('hex')}`;
}
function passwordValid(password, stored) {
  const [salt, hex] = stored.split(':');
  const a = Buffer.from(hex, 'hex');
  const b = scryptSync(password, salt, 32);
  return a.length === b.length && timingSafeEqual(a, b);
}
function token() { return randomBytes(24).toString('hex'); }
function equalSecret(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const aa = Buffer.from(a); const bb = Buffer.from(b);
  return aa.length === bb.length && timingSafeEqual(aa, bb);
}

if (!db.prepare('SELECT id FROM posts WHERE id=1').get()) {
  const insert = db.prepare('INSERT INTO posts(id,title,body,admin_only) VALUES(?,?,?,?)');
  insert.run(1, 'Admin Test', '관리자 전용 검수 글입니다. 사진 카탈로그의 출처를 확인한 뒤 내부 보관 기록에서 첨부파일 발급 경로를 찾으세요.', 1);
  insert.run(2, '가입 안내 및 레거시 게시판', '레거시 게시판의 검색 미리보기는 결과를 한 글자씩 표시합니다. 댓글은 검수 담당자가 확인합니다.', 0);
  insert.run(3, 'Feedback', '입단 테스트 피드백을 남겨 주세요. 검수 계정이 새 댓글을 읽고 내부 디코더 목록(/api/admin/files)을 확인합니다. 회신 경로는 /api/collector이며 내 수신함에서 결과를 확인할 수 있습니다.', 0);
}
db.prepare('UPDATE posts SET body=? WHERE id=1').run(
  '관리자 전용 검수 글입니다. 사진 카탈로그의 출처를 확인한 뒤 내부 보관 기록에서 첨부파일 발급 경로를 찾으세요.');
db.prepare('UPDATE posts SET body=? WHERE id=2').run(
  '레거시 게시판의 검색 미리보기는 결과를 한 글자씩 표시합니다. 댓글은 검수 담당자가 확인합니다. 일반 회원 번호는 001부터 자동으로 부여되며 000은 관리자용 예약 번호입니다.');
db.prepare('UPDATE posts SET body=? WHERE id=3').run(
  '입단 테스트 피드백을 남겨 주세요. 검수 계정이 새 댓글을 읽고 내부 디코더 목록(/api/admin/files)을 확인합니다. 회신 경로는 /api/collector입니다. JSON 본문의 recipient에 받을 아이디, data에 내용을 담아 POST하면 그 아이디의 수신함에 도착합니다. 회신은 댓글 작성자에게만 전달됩니다.');
// Activation tokens live only in memory, so signups left unactivated by an
// earlier process can never be completed. Remove them and release their IDs.
db.exec('DELETE FROM users WHERE activated=0');
startSearchWorker();
const moderatorName = '__review_bot__';
if (!db.prepare('SELECT id FROM users WHERE username=?').get(moderatorName)) {
  db.prepare('INSERT INTO users(username,password_hash,public_id,role,staff) VALUES(?,?,?,?,1)')
    .run(moderatorName, passwordHash(token()), 'SYS', 'moderator');
}
function systemUser(name, role) {
  let user = db.prepare('SELECT * FROM users WHERE username=?').get(name);
  if (!user) {
    db.prepare('INSERT INTO users(username,password_hash,public_id,role,staff) VALUES(?,?,?,?,0)')
      .run(name, passwordHash(token()), 'SYS', role);
    user = db.prepare('SELECT * FROM users WHERE username=?').get(name);
  }
  return user;
}
const archiveReader = systemUser('__archive_reader__', 'archive_reader');
const csrfReviewer = systemUser('__csrf_reviewer__', 'csrf_reviewer');

const signingKey = randomBytes(32);
const archiveAccessKey = token();
const photoLinkPath = `/api/assets/${token()}/link`;
const catalogBase = `http://127.0.0.1:${catalogPort}`;
const botUser = db.prepare('SELECT * FROM users WHERE username=?').get(moderatorName);
// Session IDs stay outside the deliberately injectable challenge database.
// Restarting the process invalidates all sessions and signed download links.
const sessions = new Map();
// Photo inspection grants are keyed by account so a re-login keeps them.
const postViewGrants = new Set();
// Unactivated signups: user id -> creation time. They expire so abandoned
// attempts do not hold usernames and public IDs forever.
const pendingSignups = new Map();
const MAX_PENDING_SIGNUPS = 50;
const PENDING_SIGNUP_TTL_MS = 15 * 60 * 1000;
function dropPendingSessions(userId) {
  for (const [sid, session] of sessions) {
    if (session.user_id === userId && !session.active) sessions.delete(sid);
  }
}
function purgeStalePending() {
  for (const [userId, createdAt] of pendingSignups) {
    if (Date.now() - createdAt < PENDING_SIGNUP_TTL_MS) continue;
    pendingSignups.delete(userId);
    dropPendingSessions(userId);
    db.prepare('DELETE FROM users WHERE id=? AND activated=0').run(userId);
  }
}
const inboxMessages = new Map();
const moderationTickets = new Map();
const moderationSessionByComment = new Map();
const moderationOwnerBySid = new Map();
let nextInboxId = 1;
function deliverInbox(userId, content) {
  const messages = inboxMessages.get(userId) || [];
  messages.unshift({ id: nextInboxId++, content, created_at: Date.now() });
  if (messages.length > 20) messages.length = 20;
  inboxMessages.set(userId, messages);
}
const imageFile = assetManifest.image_file ? resolve(assetsDir, assetManifest.image_file) : null;
if (imageFile && !imageFile.startsWith(assetsDir + '\\') && !imageFile.startsWith(assetsDir + '/')) {
  throw new Error('Image path escapes assets directory');
}
// A Git LFS pointer stub must not be served as the photo: compare the size with the manifest.
let photoReady = Boolean(imageFile && existsSync(imageFile));
if (photoReady && Number.isSafeInteger(assetManifest.image_bytes)
  && statSync(imageFile).size !== assetManifest.image_bytes) {
  photoReady = false;
  console.error(`Photo asset is ${statSync(imageFile).size} bytes but the manifest expects `
    + `${assetManifest.image_bytes}. Run "git lfs pull". Photo download is disabled.`);
}

function json(res, status, value, headers = {}) {
  const body = Buffer.from(JSON.stringify(value));
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length, 'Cache-Control': 'no-store', ...headers });
  res.end(body);
}
function fail(res, status, message) { json(res, status, { success: false, message }); }
async function bodyJson(req) {
  let chunks = []; let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 64 * 1024) throw new Error('Request too large');
    chunks.push(chunk);
  }
  if (!size) return {};
  const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Expected object');
  return parsed;
}
function cookieSession(req) {
  const value = (req.headers.cookie || '').split(';').map(x => x.trim())
    .find(x => x.startsWith('oops_session='))?.slice('oops_session='.length);
  if (!value || !/^[a-f0-9]{48}$/.test(value)) return null;
  const session = sessions.get(value);
  if (!session) return null;
  const user = db.prepare('SELECT id,username,public_id,role,staff FROM users WHERE id=?')
    .get(session.user_id);
  if (!user) return null;
  return { session_id: value, active: session.active, activation: session.activation,
    user_id: user.id, username: user.username, public_id: user.public_id,
    role: user.role, staff: user.staff };
}
function activeSession(req, res) {
  const s = cookieSession(req);
  if (!s || !s.active) { fail(res, 401, '로그인이 필요합니다.'); return null; }
  return s;
}
function participantSession(req, res) {
  const s = activeSession(req, res);
  if (!s) return null;
  if (s.role !== 'user' || s.staff) {
    fail(res, 403, '참가자 계정으로 로그인하세요.');
    return null;
  }
  return s;
}
function publicUser(s) {
  return { username: s.username, user_id: s.public_id, role: s.role };
}
function setSession(res, userId, active = false, activation = token()) {
  const sid = token();
  sessions.set(sid, { user_id: userId, active, activation: active ? null : activation,
    created_at: Date.now() });
  res.setHeader('Set-Cookie', `oops_session=${sid}; HttpOnly; SameSite=Lax; Path=/`);
  return { sid, activation };
}
function signDownload(sessionId, expires) {
  return createHmac('sha256', signingKey).update(`admin-photo|${sessionId}|${expires}`).digest('hex');
}
function downloadLink(sessionId) {
  const expires = Date.now() + downloadTtlMs;
  const sig = signDownload(sessionId, expires);
  return `/api/download/admin-photo?expires=${expires}&sig=${sig}`;
}
function publicProgress(userId) {
  const rows = db.prepare('SELECT category FROM submissions WHERE user_id=?').all(userId);
  const done = Object.fromEntries([...Object.keys(webPoints), 'root'].map(x => [x, false]));
  for (const row of rows) done[row.category] = true;
  const score = Object.entries(webPoints).reduce((total, [category, points]) =>
    total + (done[category] ? points : 0), 0);
  return { completed: done, score, max_score: 100,
    judge_role: db.prepare('SELECT role FROM judge_roles WHERE user_id=?').get(userId)?.role || 'participant' };
}
function staticFile(res, file) {
  if (!existsSync(file)) { fail(res, 404, 'Page not found'); return; }
  const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml' }[extname(file)] || 'application/octet-stream';
  const stat = statSync(file);
  res.writeHead(200, { 'Content-Type': mime, 'Content-Length': stat.size,
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  createReadStream(file).pipe(res);
}

const MAX_MODERATION_WORKERS = 3;
const MAX_MODERATION_JOBS = 64;
const MAX_MODERATION_JOBS_PER_OWNER = 2;
const moderationQueue = [];
const moderationJobsByOwner = new Map();
let activeModerations = 0;
const chromePath = process.env.CHROME_PATH || (process.platform === 'win32'
  ? ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'].find(existsSync)
  : ['/usr/bin/chromium', '/usr/bin/google-chrome', '/usr/bin/chromium-browser'].find(existsSync));
const sideArchive = createSideArchive({ flags, projectDir, db, activeSession,
  setSession, json, fail, bodyJson, archiveReaderId: archiveReader.id });
const uploadCsrf = createUploadCsrf({ flags, db, boardPort, uploadPort, chromePath,
  reviewerUserId: csrfReviewer.id, setSession, activeSession, cookieSession,
  json, fail, token, inboxMessages, deliverInbox, bodyJson });
async function moderateComment(commentId) {
  const profile = mkdtempSync(join(tmpdir(), 'oops-bot-'));
  const ticket = token();
  moderationTickets.set(ticket, commentId);
  const url = `http://127.0.0.1:${boardPort}/internal/moderate?token=${ticket}&comment=${commentId}`;
  try {
    await new Promise((resolvePromise, reject) => {
      const proc = spawn(chromePath, ['--headless=new', '--no-first-run', '--no-default-browser-check',
        '--disable-gpu', '--disable-dev-shm-usage', '--disable-background-networking',
        '--proxy-server=http://127.0.0.1:9', '--proxy-bypass-list=127.0.0.1',
        '--virtual-time-budget=6000', '--dump-dom', `--user-data-dir=${profile}`, url],
        { stdio: 'ignore', windowsHide: true });
      const timeout = setTimeout(() => { proc.kill(); reject(new Error('bot timeout')); }, 20_000);
      proc.on('error', error => { clearTimeout(timeout); reject(error); });
      proc.on('exit', () => { clearTimeout(timeout); resolvePromise(); });
    });
  } catch (error) {
    console.error(`moderation bot failed: ${error.message}`);
  } finally {
    moderationTickets.delete(ticket);
    const sid = moderationSessionByComment.get(commentId);
    if (sid) {
      sessions.delete(sid);
      moderationOwnerBySid.delete(sid);
      moderationSessionByComment.delete(commentId);
    }
    rmSync(profile, { recursive: true, force: true });
  }
}
function pumpModeration() {
  while (activeModerations < MAX_MODERATION_WORKERS && moderationQueue.length) {
    const { commentId, ownerId } = moderationQueue.shift();
    activeModerations++;
    moderateComment(commentId).catch(error =>
      console.error(`moderation queue failed: ${error.message}`)).finally(() => {
      activeModerations--;
      const remaining = (moderationJobsByOwner.get(ownerId) || 1) - 1;
      if (remaining) moderationJobsByOwner.set(ownerId, remaining);
      else moderationJobsByOwner.delete(ownerId);
      pumpModeration();
    });
  }
}
function queueModeration(commentId, ownerId) {
  if (process.env.BOT_ENABLED === '0' || !chromePath) return;
  moderationJobsByOwner.set(ownerId, (moderationJobsByOwner.get(ownerId) || 0) + 1);
  moderationQueue.push({ commentId, ownerId });
  pumpModeration();
}

async function board(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const path = url.pathname;
  if (await sideArchive.handle(req, res, url)) return;
  if (req.method === 'POST' && ['/api/upload', '/api/reviewer/visit'].includes(path)
    && !participantSession(req, res)) return;
  if (await uploadCsrf.handleBoard(req, res, url)) return;
  if (path === '/api/config' && req.method === 'GET')
    return json(res, 200, { success: true,
      judge_origin: publicJudgeUrl || `${url.protocol}//${url.hostname}:${judgePort}` });
  if (path === '/api/signup' && req.method === 'POST') {
    const b = await bodyJson(req);
    const username = String(b.username || '').trim();
    const password = String(b.password || '');
    if (!/^[A-Za-z0-9_]{3,24}$/.test(username) || password.length < 8 || password.length > 100)
      return fail(res, 400, '아이디는 3~24자, 비밀번호는 8~100자로 입력하세요.');
    purgeStalePending();
    const existing = db.prepare('SELECT id,public_id,activated FROM users WHERE username=?').get(username);
    if (existing && existing.activated) return fail(res, 409, '이미 존재하는 아이디입니다.');
    let userId; let publicId;
    if (existing) {
      // An unactivated username can be signed up again: keep its number, replace the
      // password, and invalidate the activation tokens issued earlier.
      db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(passwordHash(password), existing.id);
      dropPendingSessions(existing.id);
      userId = existing.id; publicId = existing.public_id;
    } else {
      if (pendingSignups.size >= MAX_PENDING_SIGNUPS)
        return fail(res, 429, '가입 확인을 기다리는 계정이 너무 많습니다. 잠시 후 다시 시도하세요.');
      publicId = nextPublicUserId();
      if (!publicId) return fail(res, 503, '회원 번호를 더 배정할 수 없습니다. 운영자에게 문의하세요.');
      const result = db.prepare('INSERT INTO users(username,password_hash,public_id,role,activated) VALUES(?,?,?,?,0)')
        .run(username, passwordHash(password), publicId, 'user');
      userId = Number(result.lastInsertRowid);
    }
    pendingSignups.set(userId, Date.now());
    const { activation } = setSession(res, userId);
    // Legacy client only sends activation when the intercepted result is 1.
    // The account remains a normal user regardless of request parameters.
    const payload = { result: -1, activation,
      user: { username, user_id: publicId, role: 'user' },
      message: '가입 확인에 실패했습니다.' };
    return json(res, 200, payload);
  }
  if (path === '/api/activate' && req.method === 'POST') {
    const s = cookieSession(req);
    const b = await bodyJson(req);
    if (!s || s.active || !equalSecret(b.activation, s.activation))
      return fail(res, 403, '가입 확인 토큰이 올바르지 않습니다.');
    const session = sessions.get(s.session_id);
    session.active = true;
    session.activation = null;
    db.prepare('UPDATE users SET activated=1 WHERE id=?').run(s.user_id);
    pendingSignups.delete(s.user_id);
    return json(res, 200, { success: true, user: publicUser(s) });
  }
  if (path === '/api/login' && req.method === 'POST') {
    const b = await bodyJson(req);
    const user = db.prepare('SELECT * FROM users WHERE username=?').get(String(b.username || ''));
    if (!user || !passwordValid(String(b.password || ''), user.password_hash) || user.staff || !user.activated)
      return fail(res, 401, '로그인 정보가 올바르지 않습니다.');
    setSession(res, user.id, true);
    return json(res, 200, { success: true,
      user: { username: user.username, user_id: user.public_id, role: user.role } });
  }
  if (path === '/api/logout' && req.method === 'POST') {
    const s = cookieSession(req);
    if (s) {
      sessions.delete(s.session_id);
      moderationOwnerBySid.delete(s.session_id);
    }
    res.setHeader('Set-Cookie', 'oops_session=; Max-Age=0; HttpOnly; SameSite=Lax; Path=/');
    return json(res, 200, { success: true });
  }
  if (path === '/api/me' && req.method === 'GET') {
    const s = activeSession(req, res); if (!s) return;
    return json(res, 200, { success: true, user: publicUser(s) });
  }
  if (path === '/api/posts' && req.method === 'GET') {
    const s = participantSession(req, res); if (!s) return;
    const posts = db.prepare('SELECT id,title,admin_only FROM posts ORDER BY id ASC').all();
    return json(res, 200, { success: true, posts });
  }
  const postMatch = /^\/api\/posts\/(\d+)$/.exec(path);
  if (postMatch && req.method === 'GET') {
    const s = participantSession(req, res); if (!s) return;
    const post = db.prepare('SELECT * FROM posts WHERE id=?').get(Number(postMatch[1]));
    if (!post) return fail(res, 404, '게시글이 없습니다.');
    // Deliberate authorization flaw: the post lookup trusts the caller's
    // public user_id. The reserved value 000 returns protected content even
    // though the legacy result code still reports failure to the client.
    const claimedId = url.searchParams.get('user_id') ?? s.public_id;
    if (post.admin_only && !s.staff && claimedId !== '000')
      return json(res, 200, { result: -1, message: '이 글은 관리자만 조회할 수 있습니다.' });
    const bypassed = post.admin_only && !s.staff && claimedId === '000';
    if (bypassed) postViewGrants.add(s.user_id);
    const comments = db.prepare(`SELECT c.id,c.content,c.created_at,u.username AS author
      FROM comments c JOIN users u ON u.id=c.user_id
      WHERE c.post_id=? AND c.user_id=? ORDER BY c.id`).all(post.id, s.user_id);
    return json(res, 200, { result: bypassed ? -1 : 1, post: { id: post.id, title: post.title,
      body: post.body, admin_only: !!post.admin_only,
      download_link_endpoint: null,
      source_lookup_endpoint: post.id === 1 ? '/api/photo/inspect' : null,
      source_catalog_url: post.id === 1 ? `${catalogBase}/photo/empire` : null,
      comments } });
  }
  const commentMatch = /^\/api\/posts\/(\d+)\/comments$/.exec(path);
  if (commentMatch && req.method === 'POST') {
    const s = participantSession(req, res); if (!s) return;
    const post = db.prepare('SELECT id,admin_only FROM posts WHERE id=?').get(Number(commentMatch[1]));
    if (!post) return fail(res, 404, '게시글이 없습니다.');
    if (post.admin_only && !s.staff)
      return fail(res, 403, '이 글에는 댓글을 남길 수 없습니다.');
    const b = await bodyJson(req);
    const content = String(b.content || '');
    if (!content || content.length > 2500) return fail(res, 400, '댓글은 1~2500자로 입력하세요.');
    // Deliberately incomplete blacklist: a details/toggle event still executes.
    if (/<\s*(?:script|iframe|svg)\b|on(?:error|load)\s*=|javascript\s*:|alert\s*\(/i.test(content))
      return fail(res, 400, '레거시 필터에서 금지된 구문입니다.');
    if (chromePath && process.env.BOT_ENABLED !== '0'
      && activeModerations + moderationQueue.length >= MAX_MODERATION_JOBS)
      return fail(res, 429, '검수 대기열이 가득 찼습니다. 잠시 후 다시 시도하세요.');
    if (chromePath && process.env.BOT_ENABLED !== '0'
      && (moderationJobsByOwner.get(s.user_id) || 0) >= MAX_MODERATION_JOBS_PER_OWNER)
      return fail(res, 429, '계정당 검수 대기 작업은 2건까지입니다. 잠시 후 다시 시도하세요.');
    const result = db.prepare('INSERT INTO comments(post_id,user_id,content,created_at) VALUES(?,?,?,?)')
      .run(post.id, s.user_id, content, Date.now());
    queueModeration(Number(result.lastInsertRowid), s.user_id);
    return json(res, 201, { success: true, comment_id: Number(result.lastInsertRowid),
      moderation: chromePath && process.env.BOT_ENABLED !== '0' ? 'queued' : 'unavailable' });
  }
  if (path === '/api/search' && req.method === 'GET') {
    const s = participantSession(req, res); if (!s) return;
    const q = url.searchParams.get('q') || '';
    if (q.length > 1200) return fail(res, 400, '검색어가 너무 깁니다.');
    // The injectable statement runs in web/search_worker.mjs under a time limit.
    const found = await runSearch(q);
    if (found.timeout) return fail(res, 503, '검색 시간이 초과되었습니다. 더 가벼운 검색어로 다시 시도하세요.');
    if (!found.ok) return fail(res, 400, '검색 구문을 처리하지 못했습니다.');
    return json(res, 200, { success: true,
      character: found.value == null ? null : (Array.from(found.value)[0] || null) });
  }
  if (path === '/api/photo/inspect' && req.method === 'POST') {
    const s = participantSession(req, res); if (!s) return;
    if (!postViewGrants.has(s.user_id))
      return fail(res, 403, 'Admin Test 게시글 확인이 필요합니다.');
    const body = await bodyJson(req);
    const input = String(body.url || '');
    // Deliberately flawed prefix check. URL userinfo can preserve this prefix
    // while changing the effective destination to the internal archive port.
    if (!input.startsWith(catalogBase) || input.length > 500)
      return fail(res, 400, '등록된 사진 카탈로그 URL만 확인할 수 있습니다.');
    let target;
    try { target = new URL(input); } catch { return fail(res, 400, 'URL 형식 오류'); }
    // Hard egress boundary for the intentionally vulnerable CTF fetcher.
    if (target.protocol !== 'http:' || target.hostname !== '127.0.0.1'
      || ![catalogPort, archivePort].includes(Number(target.port)))
      return fail(res, 400, '실습용 사진 보관망에서만 확인할 수 있습니다.');
    // Node's fetch rejects URLs containing userinfo. The legacy inspector
    // strips it after parsing, retaining the redirected effective host.
    target.username = '';
    target.password = '';
    try {
      const response = await fetch(target, { method: 'GET', redirect: 'manual',
        headers: { 'X-OOPS-Archive': archiveAccessKey }, signal: AbortSignal.timeout(2500) });
      if (!response.ok || !(response.headers.get('content-type') || '').includes('application/json'))
        return fail(res, 502, '카탈로그 응답을 읽을 수 없습니다.');
      const reader = response.body.getReader();
      const chunks = []; let size = 0;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 8192) { await reader.cancel(); return fail(res, 413, '미리보기 응답이 너무 큽니다.'); }
        chunks.push(value);
      }
      const preview = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      return json(res, 200, { success: true, preview });
    } catch { return fail(res, 502, '사진 출처 확인에 실패했습니다.'); }
  }
  if (path === photoLinkPath && req.method === 'GET') {
    const s = participantSession(req, res); if (!s) return;
    if (!photoReady) return fail(res, 503, '사진 자산을 준비 중입니다.');
    return json(res, 200, { success: true, download_url: downloadLink(s.session_id),
      expires_in_seconds: Math.ceil(downloadTtlMs / 1000) });
  }
  if (path === '/api/download/admin-photo' && req.method === 'GET') {
    const s = participantSession(req, res); if (!s) return;
    const expires = Number(url.searchParams.get('expires'));
    const sig = url.searchParams.get('sig');
    if (!Number.isSafeInteger(expires) || expires < Date.now() || expires > Date.now() + downloadTtlMs
      || !equalSecret(sig, signDownload(s.session_id, expires)))
      return fail(res, 403, '다운로드 링크가 만료되었거나 계정에 속하지 않습니다.');
    if (!photoReady) return fail(res, 503, '사진 자산을 준비 중입니다.');
    const stat = statSync(imageFile);
    res.writeHead(200, { 'Content-Type': extname(imageFile).toLowerCase() === '.png' ? 'image/png' : 'image/jpeg',
      'Content-Length': stat.size, 'Content-Disposition': `attachment; filename="${assetManifest.image_file}"`,
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    createReadStream(imageFile).pipe(res);
    return;
  }
  if (path === '/api/inbox' && req.method === 'GET') {
    const s = participantSession(req, res); if (!s) return;
    const messages = inboxMessages.get(s.user_id) || [];
    return json(res, 200, { success: true, messages });
  }
  if (path === '/api/admin/files' && req.method === 'GET') {
    const s = activeSession(req, res); if (!s) return;
    if (!s.staff || !moderationOwnerBySid.has(s.session_id))
      return fail(res, 403, '검수 담당자 전용입니다.');
    return json(res, 200, { success: true, files: [{ name: `${flags.xss}.js`,
      path: `/api/admin/files/${encodeURIComponent(flags.xss)}.js` }] });
  }
  if (path === `/api/admin/files/${encodeURIComponent(flags.xss)}.js` && req.method === 'GET') {
    const s = activeSession(req, res); if (!s) return;
    if (!s.staff || !moderationOwnerBySid.has(s.session_id))
      return fail(res, 403, '검수 담당자 전용입니다.');
    return staticFile(res, join(privateDir, `${flags.xss}.js`));
  }
  if (path === '/api/collector' && req.method === 'POST') {
    const s = activeSession(req, res); if (!s) return;
    const ownerId = moderationOwnerBySid.get(s.session_id);
    if (!s.staff || ownerId === undefined)
      return fail(res, 403, '검수 담당자 전용입니다.');
    const b = await bodyJson(req);
    const recipient = db.prepare('SELECT id FROM users WHERE username=?').get(String(b.recipient || ''));
    const content = String(b.data || '');
    if (!recipient || !content || content.length > 8000) return fail(res, 400, '전송할 수 없습니다.');
    if (recipient.id !== ownerId) return fail(res, 403, '댓글 작성자에게만 전송할 수 있습니다.');
    deliverInbox(recipient.id, content);
    return json(res, 201, { success: true });
  }
  if (path === '/internal/moderate' && req.method === 'GET') {
    const ticket = url.searchParams.get('token');
    const commentId = Number(url.searchParams.get('comment'));
    if (!Number.isSafeInteger(commentId) || moderationTickets.get(ticket) !== commentId)
      return fail(res, 404, 'Not found');
    moderationTickets.delete(ticket);
    const comment = db.prepare('SELECT content,user_id FROM comments WHERE id=?').get(commentId);
    if (!comment) return fail(res, 404, 'Comment not found');
    const { sid } = setSession(res, botUser.id, true);
    moderationSessionByComment.set(commentId, sid);
    moderationOwnerBySid.set(sid, comment.user_id);
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>Moderation</title></head><body>
      <h1>Moderation queue</h1><article>${comment.content}</article>
      </body></html>`;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(html);
  }
  if (req.method === 'GET' && (path === '/' || path === '/index.html'))
    return staticFile(res, join(publicDir, 'index.html'));
  if (req.method === 'GET' && /^\/[A-Za-z0-9_.-]+\.(css|js|svg)$/.test(path))
    return staticFile(res, join(publicDir, path.slice(1)));
  fail(res, 404, 'Page not found');
}

async function judge(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const path = url.pathname;
  if (path === '/judge/api/config' && req.method === 'GET')
    return json(res, 200, { success: true,
      board_origin: publicBoardUrl || `${url.protocol}//${url.hostname}:${boardPort}` });
  if (path === '/judge/api/me' && req.method === 'GET') {
    const s = participantSession(req, res); if (!s) return;
    return json(res, 200, { success: true, user: publicUser(s), progress: publicProgress(s.user_id) });
  }
  if (path === '/judge/api/progress' && req.method === 'GET') {
    const s = participantSession(req, res); if (!s) return;
    return json(res, 200, { success: true, progress: publicProgress(s.user_id) });
  }
  if (path === '/judge/api/submit' && req.method === 'POST') {
    const s = participantSession(req, res); if (!s) return;
    const b = await bodyJson(req);
    const category = String(b.category || '');
    if (category !== 'root' && !Object.hasOwn(webPoints, category))
      return fail(res, 400, '알 수 없는 카테고리입니다.');
    if (!flags[category]) return fail(res, 503, '플래그가 아직 준비되지 않았습니다.');
    if (!equalSecret(String(b.flag || '').trim(), flags[category])) return fail(res, 422, '플래그가 일치하지 않습니다.');
    db.prepare('INSERT OR IGNORE INTO submissions(user_id,category,submitted_at) VALUES(?,?,?)')
      .run(s.user_id, category, Date.now());
    if (category === 'root') db.prepare(`INSERT INTO judge_roles(user_id,role) VALUES(?,'admin')
      ON CONFLICT(user_id) DO UPDATE SET role='admin'`).run(s.user_id);
    return json(res, 200, { success: true, accepted: category,
      celebrate: category === 'root', progress: publicProgress(s.user_id) });
  }
  if (req.method === 'GET' && (path === '/' || path === '/judge' || path === '/judge.html'))
    return staticFile(res, join(publicDir, 'judge.html'));
  if (req.method === 'GET' && /^\/[A-Za-z0-9_.-]+\.(css|js|svg)$/.test(path))
    return staticFile(res, join(publicDir, path.slice(1)));
  fail(res, 404, 'Page not found');
}

function wrapped(handler) {
  return (req, res) => { Promise.resolve(handler(req, res)).catch(error => {
    console.error(`request failed: ${error.stack || error.message}`);
    if (!res.headersSent) fail(res, error instanceof SyntaxError ? 400 : 500,
      error instanceof SyntaxError ? 'JSON 형식 오류' : '서버 오류');
    else res.destroy();
  }); };
}
function catalog(req, res) {
  const url = new URL(req.url, `http://127.0.0.1:${catalogPort}`);
  if (req.method === 'GET' && url.pathname === '/photo/empire')
    return json(res, 200, { success: true, building: 'Empire State Building',
      source: 'legacy internal archive',
      archive_url: `http://127.0.0.1:${archivePort}/archive/manifest`,
      note: 'The archive manifest is read by the server-side photo inspector.' });
  return fail(res, 404, 'Photo source not found');
}
function archive(req, res) {
  const url = new URL(req.url, `http://127.0.0.1:${archivePort}`);
  if (req.method !== 'GET' || url.pathname !== '/archive/manifest')
    return fail(res, 404, 'Archive record not found');
  if (!equalSecret(req.headers['x-oops-archive'], archiveAccessKey))
    return fail(res, 403, 'Archive reader key required');
  return json(res, 200, { success: true, ssrf_flag: flags.ssrf,
    download_link_endpoint: photoLinkPath,
    note: 'Request the photo link with your own signed-in board session.' });
}
http.createServer(wrapped(board)).listen(boardPort, host, () =>
  console.log(`Board: http://${host}:${boardPort} (moderation bot: ${chromePath ? 'available' : 'unavailable'})`));
http.createServer(wrapped(judge)).listen(judgePort, host, () =>
  console.log(`Judge: http://${host}:${judgePort}`));
http.createServer(wrapped(catalog)).listen(catalogPort, '127.0.0.1', () =>
  console.log(`Photo catalog: http://127.0.0.1:${catalogPort}`));
http.createServer(wrapped(archive)).listen(archivePort, '127.0.0.1', () =>
  console.log(`Private archive: http://127.0.0.1:${archivePort}`));
