(function () {
  'use strict';

  var root = document.getElementById('adminChat');
  if (!root) return;
  var box = document.getElementById('adminChatMessages');
  var pollUrl = root.getAttribute('data-poll-url');
  if (!box || !pollUrl) return;

  var lastId = Number(root.getAttribute('data-last-id')) || 0;
  var seen = new Set();
  Array.prototype.forEach.call(box.querySelectorAll('[data-msg-id]'), function (el) {
    seen.add(el.getAttribute('data-msg-id'));
  });

  var busy = false;
  var timer = null;

  function nearBottom() {
    return box.scrollHeight - box.scrollTop - box.clientHeight < 90;
  }

  function scrollBottom() {
    box.scrollTop = box.scrollHeight;
  }

  function pad(n) { return String(n).padStart(2, '0'); }

  function timeOf(iso) {
    var d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function senderClass(sender) {
    if (sender === 'customer') return 'customer';
    if (sender === 'support') return 'support';
    return 'bot';
  }

  function senderLabel(sender) {
    if (sender === 'customer') return 'Покупатель';
    if (sender === 'support') return 'Поддержка';
    return 'Бот-подсказка';
  }

  function render(message) {
    if (!message || message.id == null) return false;
    var id = String(message.id);
    if (seen.has(id)) return false;
    seen.add(id);

    var row = document.createElement('div');
    row.className = 'chat-msg chat-msg-' + senderClass(message.sender);
    row.setAttribute('data-msg-id', id);

    var bubble = document.createElement('div');
    bubble.className = 'chat-bubble';

    var text = document.createElement('p');
    text.textContent = String(message.body == null ? '' : message.body);

    var meta = document.createElement('span');
    meta.className = 'chat-meta';
    var time = timeOf(message.created_at || message.createdAt);
    meta.textContent = senderLabel(message.sender) + (time ? ' · ' + time : '');

    bubble.appendChild(text);
    bubble.appendChild(meta);
    row.appendChild(bubble);
    box.appendChild(row);

    if (Number(id) > lastId) lastId = Number(id);
    return true;
  }

  function poll() {
    if (busy) return Promise.resolve();
    busy = true;
    return fetch(pollUrl + '?after=' + encodeURIComponent(String(lastId)), {
      headers: { 'Accept': 'application/json' },
      credentials: 'same-origin',
      cache: 'no-store'
    }).then(function (res) {
      if (res.status === 401) {
        window.location.href = '/admin/login?next=' + encodeURIComponent(window.location.pathname + window.location.search);
        return null;
      }
      if (!res.ok) return null;
      return res.json();
    }).then(function (data) {
      if (!data || !data.ok || !Array.isArray(data.messages)) return;
      var stick = nearBottom();
      var added = 0;
      data.messages.forEach(function (message) {
        if (render(message)) added += 1;
      });
      if (added > 0) {
        var empty = box.querySelector('[data-empty]');
        if (empty) empty.remove();
        root.setAttribute('data-last-id', String(lastId));
        if (stick) scrollBottom();
      }
    }).catch(function () {
      /* следующий опрос повторит попытку */
    }).then(function () {
      busy = false;
    });
  }

  function schedule() {
    window.clearTimeout(timer);
    timer = window.setTimeout(function () {
      if (document.hidden) {
        schedule();
        return;
      }
      poll().then(schedule);
    }, 3000);
  }

  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && !busy) poll();
  });

  if (box.querySelector('[data-msg-id]')) scrollBottom();
  schedule();
})();
