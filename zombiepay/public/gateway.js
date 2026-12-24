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
  var payLabel = payBtn ? payBtn.textContent : '';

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
    if (small) small.textContent = message || 'Подтверждение поступит автоматически. Страница обновится сама.';
    setPill('processing', 'Обрабатывается');
    if (desc) desc.textContent = message || 'Банк обрабатывает платёж. Подтверждение поступит автоматически.';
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

  function digitsOnly(value) {
    return String(value || '').replace(/\D/g, '');
  }

  function fieldError(input, message) {
    var error = document.getElementById(input.id + '-error');
    if (error) {
      error.textContent = message || '';
      error.hidden = !message;
    }
    input.classList.toggle('is-invalid', Boolean(message));
    if (message) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  }

  function clearFieldErrors() {
    if (!form) return;
    Array.prototype.slice.call(form.querySelectorAll('input')).forEach(function (input) {
      fieldError(input, '');
    });
  }

  function validateCard() {
    var number = document.getElementById('gw-card-number');
    var expiry = document.getElementById('gw-card-expiry');
    var cvc = document.getElementById('gw-card-cvc');
    var holder = document.getElementById('gw-card-holder');
    var cardDigits = digitsOnly(number.value);
    var expiryDigits = digitsOnly(expiry.value);
    var cvcDigits = digitsOnly(cvc.value);
    var firstInvalid = null;

    clearFieldErrors();
    if (cardDigits.length !== 16) {
      fieldError(number, 'Введите 16 цифр номера карты');
      firstInvalid = firstInvalid || number;
    }
    var month = Number(expiryDigits.slice(0, 2));
    var year = Number(expiryDigits.slice(2, 4));
    var now = new Date();
    var expired = year < (now.getFullYear() % 100) || (year === now.getFullYear() % 100 && month < now.getMonth() + 1);
    if (expiryDigits.length !== 4 || month < 1 || month > 12 || expired) {
      fieldError(expiry, 'Укажите срок действия в формате ММ/ГГ');
      firstInvalid = firstInvalid || expiry;
    }
    if (cvcDigits.length < 3 || cvcDigits.length > 4) {
      fieldError(cvc, 'Введите 3 или 4 цифры с обратной стороны карты');
      firstInvalid = firstInvalid || cvc;
    }
    if (holder.value.trim().length < 2) {
      fieldError(holder, 'Укажите имя, как на карте');
      firstInvalid = firstInvalid || holder;
    }
    if (firstInvalid) {
      showError('Проверьте данные карты и попробуйте ещё раз.');
      firstInvalid.focus();
      return null;
    }
    return cardDigits;
  }

  if (form) {
    var numberInput = document.getElementById('gw-card-number');
    var expiryInput = document.getElementById('gw-card-expiry');
    var cvcInput = document.getElementById('gw-card-cvc');
    var holderInput = document.getElementById('gw-card-holder');

    numberInput.addEventListener('input', function () {
      var digits = digitsOnly(numberInput.value).slice(0, 16);
      numberInput.value = digits.replace(/(.{4})/g, '$1 ').trim();
      fieldError(numberInput, '');
    });
    expiryInput.addEventListener('input', function () {
      var digits = digitsOnly(expiryInput.value).slice(0, 4);
      expiryInput.value = digits.length > 2 ? digits.slice(0, 2) + '/' + digits.slice(2) : digits;
      fieldError(expiryInput, '');
    });
    cvcInput.addEventListener('input', function () {
      cvcInput.value = digitsOnly(cvcInput.value).slice(0, 4);
      fieldError(cvcInput, '');
    });
    holderInput.addEventListener('input', function () {
      holderInput.value = holderInput.value.replace(/[^A-Za-zА-Яа-яЁё .'-]/g, '').toUpperCase();
      fieldError(holderInput, '');
    });

    form.addEventListener('submit', function (event) {
      event.preventDefault();
      hideError();
      var cardDigits = validateCard();
      if (!cardDigits) return;
      if (payBtn) {
        payBtn.disabled = true;
        payBtn.textContent = 'Обрабатываем платёж…';
      }
      postJson('/checkout/' + encodeURIComponent(token) + '/pay', { cardLast4: cardDigits.slice(-4) })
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
            payBtn.textContent = payLabel;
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

  if (!form && status === 'processing') {
    startPolling(card.querySelector('#gw-return-link') ? card.querySelector('#gw-return-link').getAttribute('href') : null);
  }

  if (status === 'processing') {
    setPill('processing', 'Обрабатывается');
  }
})();
