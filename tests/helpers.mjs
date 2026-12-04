import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export class BrowserSession {
  #cookies = new Map();

  constructor(boardBase, judgeBase) {
    this.boardBase = boardBase;
    this.judgeBase = judgeBase;
  }

  async request(service, path, { method = 'GET', body, headers = {} } = {}) {
    const base = service === 'judge' ? this.judgeBase : this.boardBase;
    const outgoing = { ...headers };
    if (this.#cookies.size) {
      outgoing.Cookie = [...this.#cookies].map(([name, value]) => `${name}=${value}`).join('; ');
    }
    if (body !== undefined) outgoing['Content-Type'] = 'application/json';
    const response = await fetch(new URL(path, base), {
      method,
      headers: outgoing,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual',
    });
    for (const header of response.headers.getSetCookie()) {
      const pair = header.split(';', 1)[0];
      const separator = pair.indexOf('=');
      if (separator > 0) {
        const name = pair.slice(0, separator);
        const value = pair.slice(separator + 1);
        if (value) this.#cookies.set(name, value);
        else this.#cookies.delete(name);
      }
    }
    const contentType = response.headers.get('content-type') ?? '';
    let data;
    if (contentType.includes('application/json')) {
      data = await response.json();
    } else if (contentType.includes('image/') || contentType.includes('application/octet-stream')) {
      data = { byteLength: Number(response.headers.get('content-length') || 0) };
      await response.body?.cancel();
    } else {
      data = await response.arrayBuffer();
    }
    return { status: response.status, headers: response.headers, data };
  }
}

// Ports are picked at random; retry when a neighbouring test server already holds one.
export async function startIsolatedServer(projectRoot, options = {}) {
  for (let attempt = 0; ; attempt++) {
    try { return await startIsolatedServerOnce(projectRoot, options); }
    catch (error) {
      if (attempt >= 3 || !/EADDRINUSE/.test(error.message)) throw error;
    }
  }
}

async function startIsolatedServerOnce(projectRoot, {
  ttlMs = 900, publicBoardUrl = '', publicJudgeUrl = '',
} = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'oops-ctf-test-'));
  const boardPort = 24000 + Math.floor(Math.random() * 10000);
  const judgePort = boardPort + 1;
  const boardBase = `http://127.0.0.1:${boardPort}`;
  const judgeBase = `http://127.0.0.1:${judgePort}`;
  let output = '';
  const child = spawn(process.execPath, ['web/server.mjs'], {
    cwd: projectRoot,
    env: {
      ...process.env,
      BOARD_PORT: String(boardPort),
      JUDGE_PORT: String(judgePort),
      DB_PATH: join(directory, 'challenge.sqlite'),
      DOWNLOAD_TTL_MS: String(ttlMs),
      PUBLIC_BOARD_URL: publicBoardUrl,
      PUBLIC_JUDGE_URL: publicJudgeUrl,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  child.stdout.on('data', chunk => { output = (output + chunk).slice(-6000); });
  child.stderr.on('data', chunk => { output = (output + chunk).slice(-6000); });
  try {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (child.exitCode !== null) throw new Error(`Server exited early: ${output}`);
      try {
        const [board, judge] = await Promise.all([
          fetch(boardBase),
          fetch(judgeBase),
        ]);
        if (board.ok && judge.ok) return {
          boardBase,
          judgeBase,
          directory,
          child,
          stop: async () => {
            child.kill();
            await Promise.race([new Promise(resolve => child.once('exit', resolve)), delay(3000)]);
            rmSync(directory, { recursive: true, force: true });
          },
        };
      } catch { /* startup in progress */ }
      await delay(100);
    }
    throw new Error(`Server did not become ready: ${output}`);
  } catch (error) {
    child.kill();
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}

export function uniqueName(prefix) {
  return `${prefix.slice(0, 8)}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}
