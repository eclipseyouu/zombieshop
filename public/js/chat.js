(function () {
  'use strict';

  var widget = document.getElementById('chatWidget');
  if (!widget) return;
  var fab = document.getElementById('chatFab');
  var panel = document.getElementById('chatPanel');
  var badge = document.getElementById('chatBadge');
  var closeBtn = document.getElementById('chatClose');
  var faqBox = document.getElementById('chatFaq');
  var messagesBox = document.getElementById('chatMessages');
  var form = document.getElementById('chatForm');
  var input = document.getElementById('chatInput');
  if (!fab || !panel || !messagesBox || !form || !input) return;
  var submitBtn = form.querySelector('button[type="submit"]');

  var TOKEN_KEY = 'zombieshop:chat-token';
  var TOKEN_RE = /^[a-zA-Z0-9_-]{16,64}$/;
  var authenticated = widget.getAttribute('data-authenticated') === '1';

  var memoryToken = '';
  function getGuestToken() {
    var token = '';
    try { token = window.localStorage.getItem(TOKEN_KEY) || ''; } catch (err) { token = memoryToken; }
    if (!TOKEN_RE.test(token)) {
      token = randomToken();
      memoryToken = token;
      try { window.localStorage.setItem(TOKEN_KEY, token); } catch (err) { /* приватный режим — токен живёт до перезагрузки */ }
    }
    return token;
  }

  function randomToken() {
    var alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';
    var bytes = new Uint8Array(24);
    if (window.crypto && window.crypto.getRandomValues) {
      window.crypto.getRandomValues(bytes);
    } else {
      for (var i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
    }
    var out = '';
    for (var j = 0; j < bytes.length; j += 1) out += alphabet.charAt(bytes[j] % alphabet.length);
    return out;
  }

  var guestToken = authenticated ? '' : getGuestToken();

  function csrfToken() {
    var meta = document.querySelector('meta[name="csrf-token"]');
    return meta ? meta.getAttribute('content') || '' : '';
  }

  function requestHeaders(json) {
    var headers = { 'Accept': 'application/json' };
    if (!authenticated) headers['X-Chat-Token'] = guestToken;
    if (json) {
      headers['Content-Type'] = 'application/json';
      headers['X-CSRF-Token'] = csrfToken();
    }
    return headers;
  }

  var state = {
    open: false,
    faqLoaded: false,
    faqLoading: false,
    lastId: 0,
    unread: 0,
    seen: new Set(),
    sending: false,
    polling: false,
    pollTimer: null,
    renderCount: 0,
    synced: false
  };

  /* ---------- Отрисовка сообщений ---------- */
  function hideEmpty() {
    var empty = messagesBox.querySelector('[data-empty]');
    if (empty) empty.remove();
  }

  function showEmpty() {
    if (messagesBox.querySelector('.chat-msg')) return;
    var box = document.createElement('div');
    box.className = 'chat-empty';
    box.setAttribute('data-empty', '');
    var img = document.createElement('img');
    img.src = '/img/logo.png';
    img.alt = '';
    img.width = 72;
    img.height = 72;
    var p = document.createElement('p');
    p.textContent = 'Здесь пока пусто. Напишите вопрос или выберите частый — оператор ответит сюда же.';
    box.appendChild(img);
    box.appendChild(p);
    messagesBox.appendChild(box);
  }

  function senderClass(sender) {
    if (sender === 'customer') return 'customer';
    if (sender === 'support') return 'support';
    return 'bot';
  }

  function senderLabel(sender) {
    if (sender === 'customer') return 'Вы';
    if (sender === 'support') return 'Поддержка';
    return 'Подсказка';
  }

  function nearBottom() {
    return messagesBox.scrollHeight - messagesBox.scrollTop - messagesBox.clientHeight < 90;
  }

  function scrollToBottom() {
    messagesBox.scrollTop = messagesBox.scrollHeight;
  }

  function renderMessage(message, options) {
    if (!message) return false;
    var id = message.id == null ? null : String(message.id);
    if (id && state.seen.has(id)) return false;
    if (id) state.seen.add(id);

    hideEmpty();

    var row = document.createElement('div');
    row.className = 'chat-msg chat-msg-' + senderClass(message.sender);
    if (id) row.setAttribute('data-msg-id', id);

    var bubble = document.createElement('div');
    bubble.className = 'chat-bubble';

    var text = document.createElement('p');
    text.textContent = String(message.body == null ? '' : message.body);
    bubble.appendChild(text);

    var meta = document.createElement('span');
    meta.className = 'chat-meta';
    var time = message.time || '';
    if (!time && message.createdAt) time = formatTime(message.createdAt);
    meta.textContent = senderLabel(message.sender) + (time ? ' · ' + time : '');
    bubble.appendChild(meta);

    row.appendChild(bubble);
    messagesBox.appendChild(row);
    state.renderCount += 1;

    if (id && Number(id) > state.lastId) state.lastId = Number(id);
    if (options && options.stick) scrollToBottom();
    return true;
  }

  function renderError(text) {
    var row = document.createElement('div');
    row.className = 'chat-msg chat-msg-bot';
    var bubble = document.createElement('div');
    bubble.className = 'chat-bubble';
    var p = document.createElement('p');
    p.textContent = text;
    var meta = document.createElement('span');
    meta.className = 'chat-meta';
    meta.textContent = 'Не отправлено';
    bubble.appendChild(p);
    bubble.appendChild(meta);
    row.appendChild(bubble);
    messagesBox.appendChild(row);
    scrollToBottom();
    state.renderCount += 1;
  }

  function formatTime(iso) {
    var d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    var pad = function (n) { return String(n).padStart(2, '0'); };
    return pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  /* ---------- FAQ ---------- */
  function loadFaq() {
    if (state.faqLoaded || state.faqLoading || !faqBox) return;
    state.faqLoading = true;
    fetch('/api/chat/faq', { headers: { 'Accept': 'application/json' }, credentials: 'same-origin' })
      .then(function (res) { return res.ok ? res.json() : null; })
      .then(function (data) {
        state.faqLoading = false;
        if (!data || !data.ok || !Array.isArray(data.items)) return;
        state.faqLoaded = true;
        faqBox.textContent = '';
        data.items.forEach(function (item) {
          var chip = document.createElement('button');
          chip.type = 'button';
          chip.className = 'chat-faq-chip';
          chip.setAttribute('data-faq-id', item.id);
          chip.textContent = item.q;
          faqBox.appendChild(chip);
        });
      })
      .catch(function () { state.faqLoading = false; });
  }

  function sendFaq(faqId, chip) {
    if (!faqId || state.sending) return;
    state.sending = true;
    if (chip) chip.disabled = true;
    fetch('/api/chat/faq', {
      method: 'POST',
      credentials: 'same-origin',
      headers: requestHeaders(true),
      body: JSON.stringify({ faqId: faqId, chatToken: guestToken })
    }).then(function (res) {
      return res.json().then(function (data) { return { ok: res.ok, data: data }; }, function () { return { ok: false, data: null }; });
    }).then(function (result) {
      if (!result.ok || !result.data || !result.data.ok) {
        renderError((result.data && result.data.error) || 'Не удалось отправить вопрос. Попробуйте ещё раз.');
        return;
      }
      (result.data.messages || []).forEach(function (m) { renderMessage(m, { stick: true }); });
    }).catch(function () {
      renderError('Нет связи с сервером. Проверьте интернет и попробуйте ещё раз.');
    }).then(function () {
      state.sending = false;
      if (chip) chip.disabled = false;
    });
  }

  if (faqBox) {
    faqBox.addEventListener('click', function (event) {
      var chip = event.target.closest('.chat-faq-chip');
      if (!chip) return;
      sendFaq(chip.getAttribute('data-faq-id'), chip);
    });
  }

  /* ---------- Отправка сообщения ---------- */
  function autoResize() {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight || 42, 110) + 'px';
  }

  function sendMessage() {
    var text = input.value.trim();
    if (!text || state.sending) return;
    state.sending = true;
    if (submitBtn) submitBtn.disabled = true;
    fetch('/api/chat/messages', {
      method: 'POST',
      credentials: 'same-origin',
      headers: requestHeaders(true),
      body: JSON.stringify({ body: text, chatToken: guestToken })
    }).then(function (res) {
      return res.json().then(function (data) { return { ok: res.ok, data: data }; }, function () { return { ok: false, data: null }; });
    }).then(function (result) {
      if (!result.ok || !result.data || !result.data.ok) {
        renderError((result.data && result.data.error) || 'Не удалось отправить сообщение. Попробуйте ещё раз.');
        return;
      }
      input.value = '';
      autoResize();
      renderMessage(result.data.message, { stick: true });
    }).catch(function () {
      renderError('Нет связи с сервером. Проверьте интернет и попробуйте ещё раз.');
    }).then(function () {
      state.sending = false;
      if (submitBtn) submitBtn.disabled = false;
      if (state.open) input.focus();
    });
  }

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    sendMessage();
  });

  input.addEventListener('keydown', function (event) {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      if (typeof form.requestSubmit === 'function') form.requestSubmit();
      else sendMessage();
    }
  });
  input.addEventListener('input', autoResize);

  /* ---------- Счётчик непрочитанных ---------- */
  function updateBadge() {
    if (!badge) return;
    badge.hidden = state.unread <= 0;
    badge.textContent = state.unread > 99 ? '99+' : String(state.unread);
  }

  /* ---------- Опрос новых сообщений ---------- */
  function poll() {
    if (state.polling) return Promise.resolve();
    state.polling = true;
    return fetch('/api/chat/messages?after=' + encodeURIComponent(String(state.lastId)), {
      headers: requestHeaders(false),
      credentials: 'same-origin',
      cache: 'no-store'
    }).then(function (res) {
      if (!res.ok) return null;
      return res.json();
    }).then(function (data) {
      if (!data || !data.ok || !Array.isArray(data.messages)) return;
      var firstSync = !state.synced;
      state.synced = true;
      var stick = state.open && nearBottom();
      var addedIncoming = 0;
      data.messages.forEach(function (m) {
        var fresh = renderMessage(m, { stick: stick });
        if (!fresh) return;
        if (!firstSync && !state.open && m.sender !== 'customer') addedIncoming += 1;
      });
      if (addedIncoming > 0) {
        state.unread += addedIncoming;
        updateBadge();
      }
      if (state.open) scrollToBottom();
      if (state.renderCount === 0) showEmpty();
    }).catch(function () {
      /* тихо переживаем обрыв связи — следующий опрос повторит попытку */
    }).then(function () {
      state.polling = false;
    });
  }

  function schedulePoll() {
    window.clearTimeout(state.pollTimer);
    var delay = state.open ? 3000 : 12000;
    state.pollTimer = window.setTimeout(function () {
      if (document.hidden) {
        schedulePoll();
        return;
      }
      poll().then(schedulePoll);
    }, delay);
  }

  /* ---------- Открытие и закрытие панели ---------- */
  function open() {
    state.open = true;
    state.unread = 0;
    updateBadge();
    panel.hidden = false;
    widget.classList.add('is-open');
    fab.setAttribute('aria-expanded', 'true');
    fab.setAttribute('aria-label', 'Закрыть чат поддержки');
    loadFaq();
    window.clearTimeout(state.pollTimer);
    poll().then(function () {
      if (state.renderCount === 0) showEmpty();
      scrollToBottom();
      window.setTimeout(scrollToBottom, 60);
      schedulePoll();
    });
    window.setTimeout(function () { input.focus(); }, 40);
  }

  function close() {
    state.open = false;
    panel.hidden = true;
    widget.classList.remove('is-open');
    fab.setAttribute('aria-expanded', 'false');
    fab.setAttribute('aria-label', 'Открыть чат поддержки');
    schedulePoll();
  }

  fab.addEventListener('click', function () {
    if (state.open) close();
    else open();
  });
  if (closeBtn) closeBtn.addEventListener('click', function () { close(); fab.focus(); });

  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && state.open) {
      close();
      fab.focus();
    }
  });

  document.addEventListener('click', function (event) {
    var opener = event.target.closest('[data-chat-open]');
    if (!opener) return;
    event.preventDefault();
    open();
  });

  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && !state.polling) poll();
  });

  showEmpty();
  schedulePoll();
})();
