(() => {
  'use strict';

  const $ = (selector) => document.querySelector(selector);
  const points = new Map([
    ['authorization', 15], ['ssrf', 15], ['sqli', 14], ['xss', 14],
    ['authentication', 10], ['directory_index', 6], ['lfi', 9],
    ['upload', 8], ['csrf', 9]
  ]);
  const categories = [...points.keys()];
  const victoryDialog = $('#victory-dialog');
  let toastTimer;

  async function api(path, options = {}) {
    const response = await fetch(path, {
      credentials: 'same-origin',
      ...options,
      headers: {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers || {})
      }
    });
    let data;
    try { data = await response.json(); } catch { data = {}; }
    return { ok: response.ok, status: response.status, data };
  }

  function showToast(message) {
    const toast = $('#toast');
    toast.textContent = message;
    toast.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('is-visible'), 3800);
  }

  async function setBoardLink() {
    const port = window.CTF_BOARD_PORT || '3100';
    $('#board-link').href = window.location.port === '3200'
      ? `${window.location.protocol}//${window.location.hostname}:${port}/`
      : `${window.location.origin}/`;
    try {
      const result = await api('/judge/api/config');
      if (result.ok && result.data?.success === true && result.data.board_origin) {
        $('#board-link').href = result.data.board_origin;
      }
    } catch { /* Keep the default local URL. */ }
  }

  function updateRole(role) {
    const admin = String(role || '').toLowerCase() === 'admin';
    const badge = $('#role-badge');
    badge.textContent = admin ? 'ADMIN' : 'USER';
    badge.classList.toggle('is-admin', admin);
    document.body.classList.toggle('is-admin', admin);
  }

  function solvedSet(data) {
    const raw = data.solved || data.completed || data.flags || data.progress?.solved || [];
    if (Array.isArray(raw)) return new Set(raw.map((value) => typeof value === 'string' ? value.toLowerCase() : String(value.category || '').toLowerCase()));
    if (raw && typeof raw === 'object') return new Set(Object.keys(raw).filter((key) => raw[key]).map((key) => key.toLowerCase()));
    return new Set();
  }

  function renderProgress(data) {
    const solved = solvedSet(data);
    let completed = 0;
    for (const category of categories) {
      const card = document.querySelector(`.challenge-card[data-category="${category}"]`);
      const isSolved = solved.has(category);
      card.classList.toggle('is-solved', isSolved);
      card.querySelector('.challenge-status').textContent = isSolved ? '완료' : '미제출';
      if (isSolved) completed += 1;
    }
    const score = Number.isFinite(Number(data.score))
      ? Number(data.score)
      : categories.reduce((total, category) => total + (solved.has(category) ? points.get(category) : 0), 0);
    const maxScore = Number.isFinite(Number(data.max_score)) ? Number(data.max_score) : 100;
    $('#score-value').textContent = String(score);
    $('.score-display span').textContent = `/ ${maxScore}`;
    $('#score-label').textContent = `${completed} / ${categories.length} WEB FLAGS`;
    $('#score-bar').style.width = `${Math.min(100, Math.max(0, (score / maxScore) * 100))}%`;
    updateRole(data.judge_role || data.role || data.user?.role || data.progress?.role);
  }

  async function refreshProgress() {
    try {
      const [identity, progress] = await Promise.all([api('/judge/api/me'), api('/judge/api/progress')]);
      if (identity.ok && identity.data?.success === true) {
        const user = identity.data.user || identity.data;
        $('#judge-identity').textContent = String(user.username || user.name || 'MEMBER');
      } else {
        $('#judge-identity').textContent = 'GUEST';
      }
      if (progress.ok && progress.data?.success === true) renderProgress(progress.data.progress || progress.data);
    } catch {
      showToast('진행 상황을 불러오지 못했습니다.');
    }
  }

  function celebrate() {
    const container = $('#confetti');
    container.replaceChildren();
    const colors = ['#baff5d', '#6eb5ff', '#ffe59c', '#ff8e98', '#ffffff'];
    for (let i = 0; i < 72; i += 1) {
      const piece = document.createElement('i');
      piece.style.left = `${Math.random() * 100}%`;
      piece.style.background = colors[i % colors.length];
      piece.style.animationDelay = `${Math.random() * 3}s`;
      piece.style.animationDuration = `${2.8 + Math.random() * 2.3}s`;
      piece.style.width = `${5 + Math.random() * 6}px`;
      piece.style.height = `${8 + Math.random() * 11}px`;
      container.append(piece);
    }
    victoryDialog.showModal();
  }

  async function submitFlag(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const category = form.dataset.category;
    const input = form.elements.flag;
    const feedback = form.querySelector('.submit-feedback') || form.parentElement.querySelector('.submit-feedback');
    const button = form.querySelector('button[type="submit"]');
    const flag = input.value.trim();
    if (!flag) return;
    button.disabled = true;
    feedback.textContent = '';
    feedback.classList.remove('is-success');
    try {
      const result = await api('/judge/api/submit', { method: 'POST', body: JSON.stringify({ category, flag }) });
      if (!result.ok || result.data?.success !== true) {
        feedback.textContent = result.data?.message || result.data?.error || '플래그를 확인하지 못했습니다.';
        return;
      }
      feedback.textContent = result.data?.message || '정답입니다. 제출이 기록되었습니다.';
      feedback.classList.add('is-success');
      input.value = '';
      await refreshProgress();
      if (result.data.celebrate === true) {
        updateRole('admin');
        celebrate();
      } else {
        showToast('플래그가 확인되었습니다.');
      }
    } catch {
      feedback.textContent = '서버에 연결할 수 없습니다.';
    } finally {
      button.disabled = false;
    }
  }

  function toggleHint(event) {
    const button = event.currentTarget;
    const panel = document.getElementById(button.getAttribute('aria-controls'));
    const opening = button.getAttribute('aria-expanded') !== 'true';
    button.setAttribute('aria-expanded', String(opening));
    panel.hidden = !opening;
    button.querySelector('.hint-symbol').textContent = opening ? '−' : '+';
    if (opening) {
      const next = document.querySelector(`[data-hint-item="${Number(button.dataset.hintStep) + 1}"]`);
      if (next) next.hidden = false;
    }
  }

  document.querySelectorAll('.flag-form').forEach((form) => form.addEventListener('submit', submitFlag));
  document.querySelectorAll('.hint-toggle').forEach((button) => button.addEventListener('click', toggleHint));
  document.querySelectorAll('[data-close-dialog]').forEach((button) => button.addEventListener('click', () => button.closest('dialog').close()));
  victoryDialog.addEventListener('click', (event) => { if (event.target === victoryDialog) victoryDialog.close(); });
  setBoardLink();
  refreshProgress();
})();
