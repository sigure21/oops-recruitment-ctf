import http from 'node:http';
import { spawn } from 'node:child_process';
import { timingSafeEqual } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const MAX_MULTIPART_BYTES = 96 * 1024;
const MAX_FILE_BYTES = 64 * 1024;
const MAX_FORM_BYTES = 2048;
const MAX_UPLOADS = 128;
const MAX_UPLOADS_PER_OWNER = 16;
const MAX_VISITS_PER_UPLOAD = 3;
const MAX_WAITING_REVIEWS = 28;

class BodyTooLarge extends Error {}

async function readLimited(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new BodyTooLarge();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function sameSecret(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function plain(res, status, message) {
  const body = Buffer.from(message);
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

export function createUploadCsrf({
  flags, db, boardPort, uploadPort, chromePath, reviewerUserId,
  setSession, activeSession, cookieSession, json, fail, token,
  inboxMessages, deliverInbox, bodyJson, reviewRunner,
}) {
  if (!flags?.upload || !flags?.csrf) throw new Error('Upload and CSRF flags are required');
  if (!Number.isSafeInteger(uploadPort) || uploadPort < 1 || uploadPort > 65535)
    throw new Error('Invalid upload port');
  if (!Number.isSafeInteger(boardPort) || boardPort < 1 || boardPort > 65535)
    throw new Error('Invalid board port');
  if (!Number.isSafeInteger(reviewerUserId)) throw new Error('Reviewer user is required');
  if (typeof deliverInbox !== 'function' || !(inboxMessages instanceof Map))
    throw new Error('Inbox delivery interface is required');
  if (reviewRunner !== undefined && typeof reviewRunner !== 'function')
    throw new Error('Invalid reviewer runner');

  const boardOrigin = `http://127.0.0.1:${boardPort}`;
  const internalUploadOrigin = `http://127.0.0.1:${uploadPort}`;
  const configuredPreviewOrigin = process.env.PREVIEW_ORIGIN?.trim();
  let uploadOrigin = internalUploadOrigin;
  if (configuredPreviewOrigin) {
    const preview = new URL(configuredPreviewOrigin);
    if (!['http:', 'https:'].includes(preview.protocol) || preview.username || preview.password
      || preview.pathname !== '/' || preview.search || preview.hash)
      throw new Error('PREVIEW_ORIGIN must be an HTTP(S) origin without a path');
    uploadOrigin = preview.origin;
  }
  const uploadBindHost = process.env.UPLOAD_BIND_HOST?.trim() || '127.0.0.1';
  const configuredConcurrency = Number(process.env.UPLOAD_REVIEW_CONCURRENCY || 3);
  if (!Number.isSafeInteger(configuredConcurrency) || configuredConcurrency < 1
    || configuredConcurrency > 7)
    throw new Error('UPLOAD_REVIEW_CONCURRENCY must be between 1 and 7');
  const bootstrapSecret = token();
  const uploads = new Map();
  const waitingReviews = [];
  const pendingOwners = new Set();
  const pendingUploads = new Set();
  const reviewerSessions = new Map();
  let activeReviews = 0;

  const uploadServer = http.createServer((req, res) => {
    const url = new URL(req.url, internalUploadOrigin);
    if (req.method === 'GET' && url.pathname === '/')
      return plain(res, 200, 'Upload preview service');
    const match = /^\/pages\/([a-f0-9]{48})$/.exec(url.pathname);
    if (!match || req.method !== 'GET') return plain(res, 404, 'Not found');
    const item = uploads.get(match[1]);
    if (!item) return plain(res, 404, 'Not found');
    const isHtml = item.storedName.endsWith('.html');
    const headers = {
      'Content-Type': isHtml ? 'text/html; charset=utf-8' : 'application/octet-stream',
      'Content-Length': item.bytes.length,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': isHtml
        ? `default-src 'none'; script-src 'unsafe-inline'; connect-src 'none'; img-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action ${boardOrigin}`
        : "default-src 'none'; sandbox",
    };
    if (!isHtml) headers['Content-Disposition'] = `attachment; filename="${item.storedName}"`;
    res.writeHead(200, headers);
    res.end(item.bytes);
  }).listen(uploadPort, uploadBindHost);

  function trimUploads(ownerId) {
    if (ownerId !== undefined) {
      let ownerCount = [...uploads.values()].filter(item => item.ownerId === ownerId).length;
      for (const [id, item] of uploads) {
        if (ownerCount <= MAX_UPLOADS_PER_OWNER) break;
        if (item.ownerId === ownerId && !pendingUploads.has(id)) {
          uploads.delete(id);
          ownerCount--;
        }
      }
    }
    for (const id of uploads.keys()) {
      if (uploads.size <= MAX_UPLOADS) break;
      if (!pendingUploads.has(id)) uploads.delete(id);
    }
  }

  async function runReview(item) {
    const bootstrap = `${boardOrigin}/internal/reviewer/bootstrap?token=${bootstrapSecret}&upload=${item.id}`;
    if (reviewRunner) return reviewRunner(item, bootstrap);
    const profile = mkdtempSync(join(tmpdir(), 'oops-upload-review-'));
    try {
      await new Promise((resolve, reject) => {
        const proc = spawn(chromePath, [
          '--headless=new', '--no-first-run', '--no-default-browser-check',
          '--disable-gpu', '--disable-dev-shm-usage', '--disable-background-networking',
          '--proxy-server=http://127.0.0.1:9', '--proxy-bypass-list=127.0.0.1',
          '--virtual-time-budget=8000', '--dump-dom', `--user-data-dir=${profile}`,
          bootstrap,
        ], { stdio: 'ignore', windowsHide: true });
        let settled = false;
        const finish = error => {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          if (error) reject(error);
          else resolve();
        };
        const timeout = setTimeout(() => {
          proc.kill();
          finish(new Error('reviewer bot timeout'));
        }, 25_000);
        proc.once('error', finish);
        proc.once('exit', code => finish(code === 0 ? null : new Error(`reviewer bot exit ${code}`)));
      });
    } finally {
      rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    }
  }

  function startWaitingReviews() {
    while (activeReviews < configuredConcurrency && waitingReviews.length) {
      const item = waitingReviews.shift();
      activeReviews++;
      void (async () => {
        try {
          await runReview(item);
        } catch (error) {
          console.error(`upload reviewer failed: ${error.message}`);
        } finally {
          for (const [sid, context] of reviewerSessions) {
            if (context.uploadId === item.id) reviewerSessions.delete(sid);
          }
          pendingOwners.delete(item.ownerId);
          pendingUploads.delete(item.id);
          activeReviews--;
          trimUploads();
          startWaitingReviews();
        }
      })().catch(error => console.error(`upload review queue failed: ${error.message}`));
    }
  }

  async function handleBoard(req, res, url) {
    const path = url.pathname;
    if (path === '/api/upload' && req.method === 'POST') {
      const session = activeSession(req, res);
      if (!session) return true;
      const type = req.headers['content-type'];
      if (typeof type !== 'string' || !/^multipart\/form-data\s*;/i.test(type)) {
        fail(res, 415, 'multipart/form-data 파일이 필요합니다.');
        return true;
      }
      let form;
      try {
        const raw = await readLimited(req, MAX_MULTIPART_BYTES);
        form = await new Request('http://upload.invalid/', {
          method: 'POST', headers: { 'Content-Type': type }, body: raw,
        }).formData();
      } catch (error) {
        if (error instanceof BodyTooLarge) req.resume();
        fail(res, error instanceof BodyTooLarge ? 413 : 400,
          error instanceof BodyTooLarge ? '파일이 너무 큽니다.' : '업로드 형식이 올바르지 않습니다.');
        return true;
      }
      const parts = [...form.entries()];
      if (parts.length !== 1 || parts[0][0] !== 'file' || !(parts[0][1] instanceof File)) {
        fail(res, 400, 'file 필드에 파일 한 개만 제출하세요.');
        return true;
      }
      const file = parts[0][1];
      const filename = file.name;
      if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}\.png$/.test(filename)
        || file.type !== 'image/png') {
        fail(res, 400, 'PNG 파일명과 image/png 형식만 허용합니다.');
        return true;
      }
      if (!file.size || file.size > MAX_FILE_BYTES) {
        fail(res, 413, '파일 크기는 1~65536바이트여야 합니다.');
        return true;
      }
      // Deliberate challenge flaw: the final .png suffix is dropped after the
      // upload check, and the stored extension controls the serving MIME type.
      const storedName = filename.slice(0, -4);
      const id = token();
      const item = {
        id, ownerId: session.user_id, storedName,
        bytes: Buffer.from(await file.arrayBuffer()), visits: 0,
      };
      uploads.set(id, item);
      trimUploads(session.user_id);
      const payload = {
        success: true, upload_id: id, stored_name: storedName,
        page_url: `${uploadOrigin}/pages/${id}`,
      };
      if (storedName.endsWith('.html')) payload.upload_flag = flags.upload;
      json(res, 201, payload);
      return true;
    }

    if (path === '/api/reviewer/visit' && req.method === 'POST') {
      const session = activeSession(req, res);
      if (!session) return true;
      const body = await bodyJson(req);
      const item = uploads.get(String(body.upload_id || ''));
      if (!item || item.ownerId !== session.user_id) {
        fail(res, 404, '업로드가 없습니다.');
        return true;
      }
      if (!item.storedName.endsWith('.html')) {
        fail(res, 400, 'HTML 미리보기만 검수할 수 있습니다.');
        return true;
      }
      if (!chromePath || process.env.BOT_ENABLED === '0') {
        fail(res, 503, '검수 브라우저를 사용할 수 없습니다.');
        return true;
      }
      if (item.visits >= MAX_VISITS_PER_UPLOAD) {
        fail(res, 429, '이 업로드의 검수 횟수를 초과했습니다.');
        return true;
      }
      if (pendingOwners.has(session.user_id)) {
        fail(res, 429, '이 계정의 검수가 이미 진행 중입니다.');
        return true;
      }
      if (waitingReviews.length >= MAX_WAITING_REVIEWS) {
        fail(res, 503, '검수 대기열이 가득 찼습니다. 잠시 후 다시 요청하세요.');
        return true;
      }
      item.visits++;
      pendingOwners.add(session.user_id);
      pendingUploads.add(item.id);
      waitingReviews.push(item);
      startWaitingReviews();
      json(res, 202, { success: true, review: 'queued',
        message: '검수 요청이 접수되었습니다. 검수 담당자는 미리보기를 연 뒤 승인 폼'
          + '(POST /api/reviewer/release, 폼 필드 recipient=받을 아이디)으로 결과를 수신함에 보냅니다.' });
      return true;
    }

    if (path === '/api/reviewer/release' && req.method === 'POST') {
      const session = activeSession(req, res);
      if (!session) return true;
      if (session.user_id !== reviewerUserId) {
        fail(res, 403, '검수 계정 전용입니다.');
        return true;
      }
      if (!/^application\/x-www-form-urlencoded(?:\s*;|$)/i.test(String(req.headers['content-type'] || ''))) {
        fail(res, 415, '폼 제출만 허용합니다.');
        return true;
      }
      let raw;
      try {
        raw = await readLimited(req, MAX_FORM_BYTES);
      } catch (error) {
        if (error instanceof BodyTooLarge) req.resume();
        fail(res, error instanceof BodyTooLarge ? 413 : 400, '폼을 처리할 수 없습니다.');
        return true;
      }
      const form = new URLSearchParams(raw.toString('utf8'));
      const review = reviewerSessions.get(session.session_id);
      if (!review) {
        fail(res, 403, '검수 세션이 아닙니다.');
        return true;
      }
      const recipient = String(form.get('recipient') || '');
      const recipientUser = db.prepare('SELECT id FROM users WHERE username=?').get(recipient);
      if (!recipientUser || recipientUser.id !== review.ownerId) {
        fail(res, 404, '수신 계정이 없습니다.');
        return true;
      }
      // Deliberate CSRF flaw: no Origin, Referer, or CSRF token verification.
      await deliverInbox(recipientUser.id, flags.csrf);
      json(res, 200, { success: true, delivered: true });
      return true;
    }

    if (path === '/internal/reviewer/bootstrap' && req.method === 'GET') {
      const id = url.searchParams.get('upload');
      if (!sameSecret(url.searchParams.get('token'), bootstrapSecret)
        || !/^[a-f0-9]{48}$/.test(id || '') || !pendingUploads.has(id)
        || !uploads.has(id)) {
        fail(res, 404, 'Not found');
        return true;
      }
      const { sid } = setSession(res, reviewerUserId, true);
      reviewerSessions.set(sid, { uploadId: id, ownerId: uploads.get(id).ownerId });
      res.writeHead(303, {
        Location: `${internalUploadOrigin}/pages/${id}`,
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
      });
      res.end();
      return true;
    }

    return false;
  }

  return { handleBoard, uploadOrigin, uploadServer };
}
