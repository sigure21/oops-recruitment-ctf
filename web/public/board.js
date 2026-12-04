(() => {
  'use strict';

  const $ = (selector) => document.querySelector(selector);
  const state = { user: null, authMode: 'login', openPostId: null, lastUploadId: null, toastTimer: null };
  const authDialog = $('#auth-dialog');
  const postDialog = $('#post-dialog');

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  }

  function showToast(message) {
    const toast = $('#toast');
    toast.textContent = message;
    toast.classList.add('is-visible');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => toast.classList.remove('is-visible'), 3700);
  }

  async function api(path, options = {}) {
    const response = await fetch(path, {
      credentials: 'same-origin',
      ...options,
      headers: {
        ...(options.body && !(options.body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers || {})
      }
    });
    let data;
    try { data = await response.json(); } catch { data = {}; }
    return { status: response.status, ok: response.ok, data };
  }

  function errorMessage(result, fallback) {
    return result.data?.message || result.data?.error || fallback;
  }

  function setUser(user) {
    state.user = user || null;
    $('#guest-actions').classList.toggle('hidden', !!state.user);
    $('#user-actions').classList.toggle('hidden', !state.user);
    if (state.user) {
      const name = state.user.username || state.user.name || 'MEMBER';
      const id = state.user.user_id || state.user.id || '';
      $('#user-badge').textContent = `${name}${id ? ` · ${id}` : ''}`;
    }
  }

  async function refreshUser() {
    try {
      const result = await api('/api/me');
      setUser(result.ok && result.data?.success ? (result.data.user || result.data) : null);
    } catch { setUser(null); }
  }

  function setAuthMode(mode) {
    state.authMode = mode;
    const isSignup = mode === 'signup';
    $('#auth-title').textContent = isSignup ? '회원가입' : '로그인';
    $('#auth-description').textContent = isSignup ? '일반 회원 번호는 가입 시 자동으로 부여됩니다.' : 'ØOPS 계정으로 게시판에 접속하세요.';
    $('#auth-submit').textContent = isSignup ? '계정 만들기' : '로그인';
    $('#login-tab').setAttribute('aria-selected', String(!isSignup));
    $('#signup-tab').setAttribute('aria-selected', String(isSignup));
    $('#password').autocomplete = isSignup ? 'new-password' : 'current-password';
    $('#auth-error').textContent = '';
  }

  function openAuth(mode = 'login') {
    setAuthMode(mode);
    authDialog.showModal();
    $('#username').focus();
  }

  async function submitAuth(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const submit = $('#auth-submit');
    const username = form.elements.namedItem('username').value.trim();
    const password = form.elements.namedItem('password').value;
    const signup = state.authMode === 'signup';
    const payload = { username, password };
    submit.disabled = true;
    $('#auth-error').textContent = '';
    try {
      const result = await api(signup ? '/api/signup' : '/api/login', { method: 'POST', body: JSON.stringify(payload) });
      const accepted = signup
        ? result.ok && result.data?.result === 1
        : result.ok && result.data?.success === true;
      if (!accepted) {
        $('#auth-error').textContent = errorMessage(result, signup ? '회원가입에 실패했습니다.' : '로그인에 실패했습니다.');
        return;
      }
      if (signup) {
        // Activation is intentionally gated on the signup response. The challenge uses this client transition.
        const activation = result.data.activation;
        if (!activation) {
          $('#auth-error').textContent = '계정 활성화 정보가 없습니다.';
          return;
        }
        const activated = await api('/api/activate', { method: 'POST', body: JSON.stringify({ activation }) });
        if (!activated.ok || activated.data?.success !== true) {
          $('#auth-error').textContent = errorMessage(activated, '계정 활성화에 실패했습니다.');
          return;
        }
      }
      authDialog.close();
      form.reset();
      await refreshUser();
      await loadPosts();
      showToast(signup ? '계정이 활성화되었습니다.' : '로그인되었습니다.');
    } catch {
      $('#auth-error').textContent = '서버에 연결할 수 없습니다.';
    } finally {
      submit.disabled = false;
    }
  }

  function formatDate(value) {
    if (!value) return '';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? String(value) : new Intl.DateTimeFormat('ko-KR', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
  }

  function normalizePosts(data) {
    const list = Array.isArray(data) ? data : (data.posts || data.items || []);
    return Array.isArray(list) ? list : [];
  }

  function renderPosts(posts) {
    $('#post-count').textContent = String(posts.length).padStart(2, '0');
    if (!posts.length) {
      $('#post-list').innerHTML = '<div class="empty-state">아직 표시할 게시글이 없습니다.</div>';
      return;
    }
    $('#post-list').innerHTML = posts.map((post) => {
      const id = escapeHtml(post.id);
      const title = escapeHtml(post.title || '제목 없음');
      const author = escapeHtml(post.author || post.username || 'ØOPS');
      const category = escapeHtml(post.category || 'BOARD');
      const date = escapeHtml(formatDate(post.created_at || post.createdAt));
      const admin = post.is_admin || /admin test/i.test(post.title || '');
      return `<button type="button" class="post-row${admin ? ' is-admin' : ''}" data-post-id="${id}"><span class="post-category">${category}</span><span class="post-title-block"><strong>${title}</strong><small>${author}</small></span><span class="post-date">${date}</span></button>`;
    }).join('');
  }

  async function loadPosts() {
    $('#feed-status').textContent = '게시글을 불러오는 중입니다.';
    try {
      const result = await api('/api/posts');
      if (result.status === 401) {
        $('#post-list').innerHTML = '<div class="empty-state">게시글을 보려면 로그인하세요.</div>';
        $('#feed-status').textContent = '계정이 필요한 게시판입니다.';
        $('#post-count').textContent = '—';
        return;
      }
      if (result.status === 403) {
        $('#post-list').innerHTML = '<div class="empty-state">참가자 계정으로 다시 로그인하세요.</div>';
        $('#feed-status').textContent = errorMessage(result, '참가자 계정이 필요합니다.');
        $('#post-count').textContent = '—';
        return;
      }
      if (!result.ok || result.data?.success === false) throw new Error();
      renderPosts(normalizePosts(result.data));
      $('#feed-status').textContent = '';
    } catch {
      $('#post-list').innerHTML = '<div class="empty-state">게시글을 불러오지 못했습니다.</div>';
      $('#feed-status').textContent = '서버 연결을 확인해주세요.';
    }
  }

  function renderComments(comments) {
    const list = Array.isArray(comments) ? comments : [];
    $('#comment-count').textContent = String(list.length).padStart(2, '0');
    $('#comment-list').innerHTML = list.length ? list.map((comment) => {
      const author = escapeHtml(comment.author || comment.username || 'MEMBER');
      const date = escapeHtml(formatDate(comment.created_at || comment.createdAt));
      // Deliberate CTF sink: the server's legacy blacklist filters content before storage.
      const bodyHtml = String(comment.content_html ?? comment.content ?? '');
      return `<article class="comment"><div><span class="comment-author">${author}</span><span class="comment-time">${date}</span></div><div class="comment-body">${bodyHtml}</div></article>`;
    }).join('') : '<p class="feed-status">첫 댓글을 남겨보세요.</p>';
  }

  function renderPost(post) {
    $('#post-category').textContent = post.category || 'BOARD';
    $('#post-meta').textContent = [post.author || post.username, formatDate(post.created_at || post.createdAt)].filter(Boolean).join(' · ');
    $('#post-title').textContent = post.title || '제목 없음';
    $('#post-content').textContent = post.content || post.body || '';
    const box = $('#post-attachment');
    if (post.source_lookup_endpoint) {
      box.classList.remove('hidden');
      box.innerHTML = `<strong>사진 출처 확인</strong><p>게시글에 기록된 출처 주소를 확인하면 사진 자료를 받을 수 있습니다.</p><p class="source-default">등록된 출처: <code id="source-catalog-url"></code></p><form id="source-form" class="source-form"><label for="source-url">확인할 출처 URL</label><div class="source-controls"><input id="source-url" name="url" type="text" inputmode="url" autocomplete="off" spellcheck="false" required><button type="submit" class="button button-outline">출처 확인</button></div><p id="source-error" class="form-error" role="alert"></p></form><div id="source-preview" class="source-preview hidden"><span>출처 응답</span><pre id="source-preview-data"></pre></div><div class="download-controls"><button type="button" class="button button-outline" id="download-photo" disabled>사진 다운로드</button><small>링크 발급 후 1분 이내에 다운로드하세요.</small></div><p id="download-error" class="form-error" role="alert"></p>`;
      const defaultUrl = String(post.source_catalog_url || '');
      box.querySelector('#source-catalog-url').textContent = defaultUrl || '등록된 주소 없음';
      box.querySelector('#source-url').value = defaultUrl;
      box.querySelector('#source-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const button = form.querySelector('button[type="submit"]');
        const url = form.elements.namedItem('url').value.trim();
        const download = box.querySelector('#download-photo');
        button.disabled = true;
        download.disabled = true;
        download.dataset.endpoint = '';
        box.querySelector('#source-error').textContent = '';
        box.querySelector('#source-preview').classList.add('hidden');
        try {
          const result = await api(post.source_lookup_endpoint, { method: 'POST', body: JSON.stringify({ url }) });
          if (!result.ok || result.data?.success !== true) {
            box.querySelector('#source-error').textContent = errorMessage(result, '출처를 확인하지 못했습니다.');
            return;
          }
          const preview = result.data.preview || {};
          box.querySelector('#source-preview-data').textContent = JSON.stringify(preview, null, 2);
          box.querySelector('#source-preview').classList.remove('hidden');
          if (preview.download_link_endpoint) {
            download.dataset.endpoint = String(preview.download_link_endpoint);
            download.disabled = false;
          }
        } catch { box.querySelector('#source-error').textContent = '출처 확인 서버에 연결할 수 없습니다.'; }
        finally { button.disabled = false; }
      });
      box.querySelector('#download-photo').addEventListener('click', async (event) => {
        const button = event.currentTarget;
        const endpoint = button.dataset.endpoint;
        if (!endpoint) return;
        button.disabled = true;
        box.querySelector('#download-error').textContent = '';
        try {
          const result = await api(endpoint);
          if (!result.ok || result.data?.success !== true || !result.data.download_url) {
            $('#download-error').textContent = errorMessage(result, '다운로드 링크를 발급하지 못했습니다.');
            return;
          }
          window.location.assign(result.data.download_url);
        } catch { $('#download-error').textContent = '다운로드 서버에 연결할 수 없습니다.'; }
        finally { button.disabled = false; }
      });
    } else if (post.attachment?.url) {
      box.classList.remove('hidden');
      box.innerHTML = `<strong>첨부파일</strong><a href="${escapeHtml(post.attachment.url)}" download>${escapeHtml(post.attachment.filename || '파일 다운로드')}</a>`;
    } else {
      box.classList.add('hidden');
      box.replaceChildren();
    }
    renderComments(post.comments);
  }

  function postDetailPath(id) {
    return `/api/posts/${encodeURIComponent(id)}?user_id=${encodeURIComponent(String(state.user?.user_id || ''))}`;
  }

  async function openPost(id) {
    if (!state.user?.user_id) await refreshUser();
    if (!state.user?.user_id) { openAuth('login'); return; }
    try {
      const result = await api(postDetailPath(id));
      if (!result.ok || result.data?.result !== 1 || !result.data?.post) {
        showToast(errorMessage(result, '게시글에 접근할 수 없습니다.'));
        if (result.status === 401) openAuth('login');
        return;
      }
      state.openPostId = id;
      renderPost(result.data.post);
      postDialog.showModal();
    } catch { showToast('게시글을 불러오지 못했습니다.'); }
  }

  async function submitComment(event) {
    event.preventDefault();
    if (!state.openPostId) return;
    const content = $('#comment-input').value;
    const button = event.currentTarget.querySelector('button[type="submit"]');
    button.disabled = true;
    $('#comment-error').textContent = '';
    try {
      const result = await api(`/api/posts/${encodeURIComponent(state.openPostId)}/comments`, { method: 'POST', body: JSON.stringify({ content }) });
      if (!result.ok || result.data?.success !== true) {
        $('#comment-error').textContent = errorMessage(result, '댓글을 등록하지 못했습니다.');
        return;
      }
      $('#comment-input').value = '';
      const refreshed = await api(postDetailPath(state.openPostId));
      if (refreshed.ok && refreshed.data?.result === 1 && refreshed.data.post) renderComments(refreshed.data.post.comments);
      showToast('댓글이 등록되었습니다.');
    } catch { $('#comment-error').textContent = '서버에 연결할 수 없습니다.'; }
    finally { button.disabled = false; }
  }

  async function search(event) {
    event.preventDefault();
    const q = $('#search-input').value;
    if (!q.trim()) {
      $('#feed-status').textContent = '';
      return;
    }
    $('#feed-status').textContent = '검색 중입니다.';
    try {
      const result = await api(`/api/search?q=${encodeURIComponent(q)}`);
      if (!result.ok || result.data?.success !== true) {
        $('#feed-status').textContent = errorMessage(result, '검색하지 못했습니다.');
        return;
      }
      const character = result.data.character;
      $('#feed-status').textContent = character == null ? '검색 결과가 없습니다.' : `한 글자 미리보기: ${String(character)}`;
    } catch { $('#feed-status').textContent = '검색 서버에 연결할 수 없습니다.'; }
  }

  async function logout() {
    try { await api('/api/logout', { method: 'POST' }); } catch { /* Local state still clears. */ }
    setUser(null);
    if (postDialog.open) postDialog.close();
    $('#search-input').value = '';
    state.lastUploadId = null;
    $('#upload-form').reset();
    $('#upload-outcome').classList.add('hidden');
    $('#reviewer-visit').disabled = true;
    $('#upload-error').textContent = '';
    await loadPosts();
    showToast('로그아웃되었습니다.');
  }

  async function submitUpload(event) {
    event.preventDefault();
    if (!state.user) { openAuth('login'); return; }
    const form = event.currentTarget;
    const file = form.elements.namedItem('file').files[0];
    if (!file) return;
    const button = form.querySelector('button[type="submit"]');
    const data = new FormData();
    data.append('file', file);
    button.disabled = true;
    $('#upload-error').textContent = '';
    $('#upload-outcome').classList.add('hidden');
    $('#reviewer-visit').disabled = true;
    state.lastUploadId = null;
    try {
      const result = await api('/api/upload', { method: 'POST', body: data });
      if (!result.ok || result.data?.success !== true) {
        $('#upload-error').textContent = errorMessage(result, '자료를 업로드하지 못했습니다.');
        return;
      }
      const uploadId = result.data.upload_id;
      if (uploadId == null) {
        $('#upload-error').textContent = '등록 ID가 응답에 없습니다.';
        return;
      }
      state.lastUploadId = uploadId;
      $('#upload-id').textContent = String(uploadId);
      $('#upload-url').textContent = String(result.data.page_url || '—');
      $('#upload-flag').textContent = String(result.data.upload_flag || '—');
      $('#reviewer-feedback').textContent = '';
      $('#reviewer-visit').disabled = false;
      $('#upload-outcome').classList.remove('hidden');
      showToast('자료가 등록되었습니다.');
    } catch { $('#upload-error').textContent = '업로드 서버에 연결할 수 없습니다.'; }
    finally { button.disabled = false; }
  }

  async function requestReviewerVisit() {
    if (state.lastUploadId == null) return;
    const button = $('#reviewer-visit');
    button.disabled = true;
    $('#reviewer-feedback').textContent = '검수 요청 중입니다.';
    try {
      const result = await api('/api/reviewer/visit', {
        method: 'POST', body: JSON.stringify({ upload_id: state.lastUploadId })
      });
      $('#reviewer-feedback').textContent = result.ok && result.data?.success === true
        ? (result.data.message || '검수 요청이 접수되었습니다.')
        : errorMessage(result, '검수 요청에 실패했습니다.');
    } catch { $('#reviewer-feedback').textContent = '검수 서버에 연결할 수 없습니다.'; }
    finally { button.disabled = false; }
  }

  async function openInbox() {
    const dialog = $('#inbox-dialog');
    const list = $('#inbox-list');
    list.textContent = '수신함을 불러오는 중입니다.';
    dialog.showModal();
    try {
      const result = await api('/api/inbox');
      if (!result.ok || result.data?.success !== true) {
        list.textContent = errorMessage(result, '수신함을 불러오지 못했습니다.');
        return;
      }
      const messages = Array.isArray(result.data.messages) ? result.data.messages : [];
      if (!messages.length) {
        list.innerHTML = '<p class="feed-status">새 메시지가 없습니다.</p>';
        return;
      }
      list.innerHTML = messages.map((message) => `<article class="inbox-message"><time>${escapeHtml(formatDate(message.created_at))}</time><pre>${escapeHtml(message.content)}</pre></article>`).join('');
    } catch { list.textContent = '수신함 서버에 연결할 수 없습니다.'; }
  }

  async function setJudgeLink() {
    const host = window.location.hostname;
    const protocol = window.location.protocol;
    const port = window.CTF_JUDGE_PORT || '3200';
    const fallback = window.location.port === '3100'
      ? `${protocol}//${host}:${port}/` : `${window.location.origin}/judge`;
    $('#judge-link').href = fallback;
    try {
      const result = await api('/api/config');
      if (result.ok && result.data?.success === true && result.data.judge_origin) {
        $('#judge-link').href = result.data.judge_origin;
      }
    } catch { /* Keep the default local URL. */ }
  }

  document.querySelectorAll('[data-auth]').forEach((button) => button.addEventListener('click', () => openAuth(button.dataset.auth)));
  $('#login-tab').addEventListener('click', () => setAuthMode('login'));
  $('#signup-tab').addEventListener('click', () => setAuthMode('signup'));
  $('#auth-form').addEventListener('submit', submitAuth);
  $('#search-form').addEventListener('submit', search);
  $('#post-list').addEventListener('click', (event) => {
    const button = event.target.closest('[data-post-id]');
    if (button) openPost(button.dataset.postId);
  });
  $('#comment-form').addEventListener('submit', submitComment);
  $('#upload-form').addEventListener('submit', submitUpload);
  $('#reviewer-visit').addEventListener('click', requestReviewerVisit);
  $('#logout-button').addEventListener('click', logout);
  $('#inbox-button').addEventListener('click', openInbox);
  document.querySelectorAll('[data-close-dialog]').forEach((button) => button.addEventListener('click', () => button.closest('dialog').close()));
  for (const dialog of [authDialog, postDialog, $('#inbox-dialog')]) {
    dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
  }
  setJudgeLink();
  refreshUser();
  loadPosts();
})();
