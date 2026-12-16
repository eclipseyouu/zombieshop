(function () {
  'use strict';

  var card = document.getElementById('returnCard');
  if (!card) return;

  var pollUrl = card.getAttribute('data-poll-url');
  if (!pollUrl) return;

  var titleEl = card.querySelector('[data-return-title]');
  var textEl = card.querySelector('[data-return-text]');
  var spinnerEl = card.querySelector('[data-return-spinner]');
  var statusLabelEl = card.querySelector('[data-return-status-label]');
  var keysBox = card.querySelector('[data-return-keys]');
  var keysList = card.querySelector('[data-return-keys-list]');
  var mascotEl = card.querySelector('[data-return-mascot]');

  var state = {
    status: card.getAttribute('data-status') || 'awaiting_payment',
    done: false,
    busy: false,
    attempts: 0,
    timer: null
  };

  function isTerminal(status) {
    return status === 'paid' || status === 'payment_failed' || status === 'refunded' || status === 'refund_pending';
  }

  function setText(el, value) {
    if (el) el.textContent = value;
  }

  function setTitle(value) {
    setText(titleEl, value);
    document.title = value + ' · ZombieShop';
  }

  function setSpinner(visible) {
    if (spinnerEl) spinnerEl.hidden = !visible;
  }

  function renderKeys(codes) {
    if (!keysList || !keysBox || !Array.isArray(codes) || codes.length === 0) return;
    var existing = {};
    Array.prototype.forEach.call(keysList.querySelectorAll('.key-code'), function (el) {
      existing[el.textContent.trim()] = true;
    });
    codes.forEach(function (code) {
      if (!code || existing[code]) return;
      existing[code] = true;

      var row = document.createElement('div');
      row.className = 'key-row';

      var codeEl = document.createElement('code');
      codeEl.className = 'key-code';
      codeEl.textContent = code;

      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'copy-btn';
      btn.setAttribute('data-copy', code);
      btn.setAttribute('aria-label', 'Скопировать код ' + code);
      btn.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg><span>Копировать</span>';

      row.appendChild(codeEl);
      row.appendChild(btn);
      keysList.appendChild(row);
    });
    keysBox.hidden = false;
  }

  function apply(data) {
    if (!data || !data.ok) return;
    var status = data.status || 'awaiting_payment';
    var previous = state.status;
    state.status = status;

    if (status === 'paid') {
      if (previous !== 'paid' || !titleEl.textContent.trim()) setTitle('Оплата прошла — вы великолепны!');
      setText(textEl, 'Шлюз подтвердил платёж, коды активации уже готовы.');
      setSpinner(false);
      renderKeys(data.keys);
    } else if (status === 'payment_failed') {
      if (previous !== 'payment_failed') setTitle('Оплата не прошла');
      var reason = data.paymentError ? ' Причина: ' + data.paymentError + '.' : '';
      setText(textEl, 'Банк или шлюз отклонили платёж — деньги не списаны.' + reason + ' Можно попробовать другую карту: откройте заказ и нажмите «Оплатить снова».');
      setSpinner(false);
    } else if (status === 'refunded') {
      if (previous !== 'refunded') setTitle('Возврат выполнен');
      setText(textEl, 'Деньги вернулись тем же способом, которым вы платили.');
      setSpinner(false);
    } else if (status === 'refund_pending') {
      if (previous !== 'refund_pending') setTitle('Возврат обрабатывается');
      setText(textEl, 'Деньги вернутся тем же способом, которым вы платили, — обычно в течение нескольких рабочих дней.');
      setSpinner(false);
    } else {
      if (previous !== status) setTitle('Проверяем оплату…');
      setText(textEl, 'Это займёт несколько секунд. Не закрывайте страницу — как только шлюз подтвердит платёж, здесь появятся коды.');
      setSpinner(true);
      var label = data.statusLabel || 'Ожидает оплаты';
      var extra = data.paymentStatusLabel && data.paymentStatus !== 'pending' ? ' · платёж: ' + data.paymentStatusLabel : '';
      setText(statusLabelEl, 'Статус заказа: ' + label + extra);
    }

    if (isTerminal(status)) {
      state.done = true;
      window.clearTimeout(state.timer);
    }
  }

  function schedule(delay) {
    window.clearTimeout(state.timer);
    if (state.done) return;
    state.timer = window.setTimeout(poll, delay);
  }

  function poll() {
    if (state.busy || state.done) return;
    state.busy = true;
    state.attempts += 1;

    fetch(pollUrl, {
      headers: { 'Accept': 'application/json' },
      credentials: 'same-origin',
      cache: 'no-store'
    }).then(function (res) {
      if (res.status === 404) {
        state.done = true;
        setTitle('Заказ не найден');
        setText(textEl, 'Ссылка доступа устарела или заказ удалён. Вернитесь в каталог или откройте личный кабинет.');
        setSpinner(false);
        return null;
      }
      return res.json().then(function (data) { return res.ok ? data : null; }, function () { return null; });
    }).then(function (data) {
      if (data) apply(data);
    }).catch(function () {
      /* сеть моргнула — попробуем ещё раз */
    }).then(function () {
      state.busy = false;
      if (!state.done) schedule(state.attempts < 24 ? 2500 : 6000);
    });
  }

  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && !state.done) poll();
  });

  if (mascotEl) mascotEl.setAttribute('aria-hidden', 'true');
  if (isTerminal(state.status)) {
    state.done = true;
  } else {
    schedule(700);
  }
})();
