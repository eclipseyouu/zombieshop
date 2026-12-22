(function () {
  'use strict';

  var data = window.__GATEWAY__ || {};
  var card = document.getElementById('gw-pay-card');
  if (!card) return;

  var token = data.token || card.dataset.token;
  var status = data.status || card.dataset.status;
  var errorBox = document.getElementById('gw-error');
  var pill = document.getElementById('gw-status-pill');
  var desc = document.getElementById('gw-status-desc');
  var form = document.getElementById('gw-pay-form');
  var payBtn = document.getElementById('gw-pay-btn');
  var cancelBtn = document.getElementById('gw-cancel-btn');
  var pollTimer = null;

  function showError(message) {
    if (!errorBox) return;
    errorBox.textContent = message;
    errorBox.hidden = false;
  }

  function hideError() {
    if (!errorBox) return;
    errorBox.hidden = true;
    errorBox.textContent = '';
  }

  function setPill(nextStatus, label) {
    if (!pill) return;
    pill.className = 'gw-status gw-status--' + nextStatus;
    pill.textContent = label || nextStatus;
  }

  function redirectTo(url) {
    if (url) window.location.assign(url);
  }

  function postJson(url, body) {
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body || {})
    }).then(function (response) {
      return response.json().catch(function () { return {}; }).then(function (json) {
        if (!response.ok) {
          var message = (json && json.error && json.error.message) || 'Не удалось выполнить запрос. Попробуйте ещё раз.';
          var error = new Error(message);
          error.payload = json;
          throw error;
        }
        return json;
      });
    });
  }

  function showProcessing(message, url) {
    if (form) form.hidden = true;
    var existing = document.getElementById('gw-processing');
    if (!existing) {
      existing = document.createElement('div');
      existing.id = 'gw-processing';
      existing.className = 'gw-processing';
      existing.innerHTML = '<span class="gw-spinner" aria-hidden="true"></span><div><strong>Банк обрабатывает платёж…</strong><small></small></div>';
      card.insertBefore(existing, card.querySelector('.gw-pay-foot'));
    }
    var small = existing.querySelector('small');
    if (small) small.textContent = message || 'Подтверждение придёт в магазин с задержкой. Страница обновится автоматически.';
    setPill('processing', 'Обрабатывается');
    if (desc) desc.textContent = message || 'Банк обрабатывает платёж. Подтверждение придёт с задержкой.';
    startPolling(url);
  }

  function startPolling(fallbackUrl) {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(function () {
      fetch('/checkout/' + encodeURIComponent(token) + '/status', { headers: { Accept: 'application/json' } })
        .then(function (r) { return r.json(); })
        .then(function (json) {
          if (json && json.status && json.status !== 'pending' && json.status !== 'processing') {
            clearInterval(pollTimer);
            pollTimer = null;
            redirectTo(json.redirect_url || fallbackUrl);
          }
        })
        .catch(function () { /* keep polling */ });
    }, 800);
  }

  if (form) {
    var radios = Array.prototype.slice.call(form.querySelectorAll('input[name="scenario"]'));
    radios.forEach(function (radio) {
      radio.addEventListener('change', function () {
        form.querySelectorAll('.gw-scenario').forEach(function (label) {
          label.classList.toggle('is-active', label.querySelector('input').checked);
        });
      });
    });

    form.addEventListener('submit', function (event) {
      event.preventDefault();
      hideError();
      var selected = form.querySelector('input[name="scenario"]:checked');
      var scenario = selected ? selected.value : 'success';
      if (payBtn) {
        payBtn.disabled = true;
        payBtn.textContent = 'Обрабатываем платёж…';
      }
      postJson('/checkout/' + encodeURIComponent(token) + '/pay', { scenario: scenario })
        .then(function (result) {
          if (result.pending || result.status === 'processing') {
            showProcessing(result.message, result.redirect_url);
            return;
          }
          if (pill) {
            var labels = { succeeded: 'Оплачен', failed: 'Отклонён', cancelled: 'Отменён', expired: 'Истёк' };
            setPill(result.status, labels[result.status] || result.status);
          }
          if (desc) {
            desc.textContent = result.status === 'succeeded'
              ? 'Платёж подтверждён. Возвращаем вас в магазин…'
              : (result.error_message || 'Платёж не завершён. Возвращаем вас в магазин…');
          }
          setTimeout(function () { redirectTo(result.redirect_url); }, 550);
        })
        .catch(function (error) {
          showError(error.message || 'Не удалось оплатить. Попробуйте ещё раз.');
          if (payBtn) {
            payBtn.disabled = false;
            payBtn.textContent = 'Оплатить ' + (data.amountLabel || '');
          }
        });
    });
  }

  if (cancelBtn) {
    cancelBtn.addEventListener('click', function () {
      hideError();
      cancelBtn.disabled = true;
      if (payBtn) payBtn.disabled = true;
      postJson('/checkout/' + encodeURIComponent(token) + '/cancel', {})
        .then(function (result) {
          if (desc) desc.textContent = 'Платёж отменён. Возвращаем вас в магазин…';
          setTimeout(function () { redirectTo(result.redirect_url); }, 400);
        })
        .catch(function (error) {
          showError(error.message || 'Не удалось отменить платёж.');
          cancelBtn.disabled = false;
          if (payBtn) payBtn.disabled = false;
        });
    });
  }

  // If the checkout page is opened (or refreshed) while the bank is still processing a delayed payment, poll for completion.
  if (!form && status === 'processing') {
    startPolling(card.querySelector('#gw-return-link') ? card.querySelector('#gw-return-link').getAttribute('href') : null);
  }

  if (status === 'processing') {
    setPill('processing', 'Обрабатывается');
  }
})();
