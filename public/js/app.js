(function () {
  'use strict';

  var csrfMeta = document.querySelector('meta[name="csrf-token"]');
  var csrfToken = csrfMeta ? csrfMeta.getAttribute('content') : '';

  function qs(selector, root) {
    return (root || document).querySelector(selector);
  }

  function qsa(selector, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(selector));
  }

  function createIcons(root) {
    if (window.lucide && typeof window.lucide.createIcons === 'function') {
      try {
        window.lucide.createIcons({ root: root || document.body });
      } catch (error) {
        window.lucide.createIcons();
      }
    }
  }

  function formatRub(kopecks) {
    var value = Number(kopecks || 0) / 100;
    var fractionDigits = Math.round(value * 100) % 100 === 0 ? 0 : 2;
    try {
      return value.toLocaleString('ru-RU', { minimumFractionDigits: fractionDigits, maximumFractionDigits: 2 }) + ' \u20BD';
    } catch (error) {
      return value.toFixed(fractionDigits) + ' \u20BD';
    }
  }

  function formatDateTime(iso) {
    if (!iso) return '';
    var date = new Date(iso);
    if (Number.isNaN(date.getTime())) return String(iso);
    try {
      return date.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    } catch (error) {
      return date.toISOString();
    }
  }

  function toast(message, type) {
    var container = qs('#toasts');
    if (!container) {
      container = document.createElement('div');
      container.id = 'toasts';
      container.className = 'toasts';
      container.setAttribute('aria-live', 'polite');
      document.body.appendChild(container);
    }
    var node = document.createElement('div');
    node.className = 'toast ' + (type === 'error' ? 'toast-error' : 'toast-success');
    node.setAttribute('role', type === 'error' ? 'alert' : 'status');
    var text = document.createElement('span');
    text.textContent = String(message || '');
    node.appendChild(text);
    var close = document.createElement('button');
    close.type = 'button';
    close.className = 'toast-close';
    close.setAttribute('aria-label', 'Закрыть уведомление');
    close.textContent = '\u00D7';
    close.addEventListener('click', function () { remove(); });
    node.appendChild(close);
    container.appendChild(node);
    var removed = false;
    function remove() {
      if (removed) return;
      removed = true;
      node.classList.add('toast-out');
      setTimeout(function () { if (node.parentNode) node.parentNode.removeChild(node); }, 220);
    }
    setTimeout(remove, 3800);
  }

  function api(path, options) {
    var opts = options || {};
    var method = (opts.method || 'GET').toUpperCase();
    var headers = { 'Accept': 'application/json', 'X-CSRF-Token': csrfToken };
    var fetchOptions = { method: method, headers: headers, credentials: 'same-origin' };
    if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      fetchOptions.body = JSON.stringify(opts.body);
    }
    if (opts.headers) {
      Object.keys(opts.headers).forEach(function (key) { headers[key] = opts.headers[key]; });
    }
    return fetch(path, fetchOptions).then(function (response) {
      return response.text().then(function (text) {
        var data = null;
        try { data = text ? JSON.parse(text) : null; } catch (error) { data = null; }
        if (!response.ok || !data || data.success === false) {
          var message = data && data.error && data.error.message
            ? data.error.message
            : (response.status === 403 ? 'Сессия устарела. Обновите страницу и попробуйте снова.' : 'Не удалось выполнить запрос (' + response.status + '). Попробуйте ещё раз.');
          var err = new Error(message);
          err.code = data && data.error ? data.error.code : 'HTTP_' + response.status;
          err.status = response.status;
          err.details = data && data.error ? data.error.details : null;
          throw err;
        }
        return data;
      });
    });
  }

  function setBadge(id, count) {
    var el = document.getElementById(id);
    if (!el) return;
    var value = Number(count || 0);
    el.textContent = value > 0 ? String(value) : '';
  }

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).then(function () { return true; }).catch(function () { return fallbackCopy(text); });
    }
    return Promise.resolve(fallbackCopy(text));
  }

  function fallbackCopy(text) {
    try {
      var area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      var ok = document.execCommand('copy');
      document.body.removeChild(area);
      return ok;
    } catch (error) {
      return false;
    }
  }

  // ---------- Favorites & catalog add-to-cart ----------

  function handleFavorite(button) {
    if (button.dataset.busy === '1') return;
    var productId = button.dataset.fav;
    button.dataset.busy = '1';
    api('/api/favorites/' + encodeURIComponent(productId), { method: 'POST', body: {} })
      .then(function (data) {
        var favorited = Boolean(data.favorited);
        qsa('[data-fav="' + productId + '"]').forEach(function (btn) {
          btn.classList.toggle('selected', favorited);
          btn.setAttribute('aria-pressed', favorited ? 'true' : 'false');
          btn.setAttribute('aria-label', favorited ? 'Убрать из избранного' : 'В избранное');
        });
        setBadge('favCount', data.favoritesCount);
        toast(favorited ? 'Товар добавлен в избранное' : 'Товар убран из избранного');
        if (document.body.classList.contains('page-favorites') && !favorited) {
          window.location.reload();
        }
      })
      .catch(function (error) { toast(error.message, 'error'); })
      .finally(function () { button.dataset.busy = ''; });
  }

  function addToCart(variantId, quantity, button) {
    if (button && button.dataset.busy === '1') return Promise.resolve(null);
    if (button) button.dataset.busy = '1';
    return api('/api/cart/items', { method: 'POST', body: { variantId: Number(variantId), quantity: Number(quantity) || 1 } })
      .then(function (data) {
        if (data.cart) setBadge('cartCount', data.cart.count);
        toast(data.message || 'Товар добавлен в корзину');
        return data;
      })
      .catch(function (error) {
        toast(error.message, 'error');
        if (error.code === 'OUT_OF_STOCK' || error.code === 'INSUFFICIENT_STOCK' || error.code === 'VARIANT_UNAVAILABLE') {
          setTimeout(function () { window.location.reload(); }, 1200);
        }
        return null;
      })
      .finally(function () { if (button) button.dataset.busy = ''; });
  }

  // ---------- Product page ----------

  function initProductPage() {
    var root = qs('[data-product-page]');
    if (!root) return;
    var form = qs('[data-buy-form]', root);
    if (!form) return;
    var priceEl = qs('[data-buy-price]', form);
    var oldEl = qs('[data-buy-old]', form);
    var stockEl = qs('[data-buy-stock]', form);
    var qtyEl = qs('[data-buy-qty]', form);
    var submitBtn = qs('[data-buy-submit]', form);
    var goCart = qs('[data-go-cart]', form);
    var radios = qsa('input[name="variantId"]', form);

    function selectedRadio() {
      return radios.find(function (r) { return r.checked; }) || null;
    }

    function sync() {
      var radio = selectedRadio();
      qsa('.variant-option', form).forEach(function (label) {
        var input = qs('input[name="variantId"]', label);
        label.classList.toggle('active', Boolean(input && input.checked));
      });
      if (!radio) {
        if (submitBtn) submitBtn.disabled = true;
        return;
      }
      var price = Number(radio.dataset.price || 0);
      var old = radio.dataset.old ? Number(radio.dataset.old) : 0;
      var available = Number(radio.dataset.available || 0);
      if (priceEl) priceEl.textContent = formatRub(price);
      if (oldEl) oldEl.innerHTML = old > price ? formatRub(old) : '&nbsp;';
      if (stockEl) stockEl.textContent = radio.dataset.stockLabel || (available > 0 ? 'В наличии' : 'Нет в наличии');
      if (stockEl) stockEl.classList.toggle('out', available <= 0);
      if (qtyEl) {
        qtyEl.max = String(Math.max(1, available));
        var current = Number(qtyEl.value) || 1;
        if (available > 0 && current > available) qtyEl.value = String(available);
        if (available <= 0) qtyEl.value = '1';
        qtyEl.disabled = available <= 0;
      }
      if (submitBtn) submitBtn.disabled = available <= 0;
    }

    radios.forEach(function (radio) {
      radio.addEventListener('change', sync);
    });
    sync();

    form.addEventListener('submit', function (event) {
      event.preventDefault();
      var radio = selectedRadio();
      if (!radio) {
        toast('Выберите тариф', 'error');
        return;
      }
      var quantity = Math.max(1, Number(qtyEl ? qtyEl.value : 1) || 1);
      var label = submitBtn ? submitBtn.innerHTML : '';
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.dataset.busy = '1';
      }
      addToCart(radio.value, quantity, null).then(function (data) {
        if (data && submitBtn) {
          submitBtn.classList.add('added');
          setTimeout(function () { submitBtn.classList.remove('added'); }, 1400);
        }
        if (data && goCart) {
          goCart.hidden = false;
          createIcons(goCart);
        }
      }).finally(function () {
        if (submitBtn) {
          submitBtn.dataset.busy = '';
          sync();
          if (submitBtn.innerHTML !== label) submitBtn.innerHTML = label;
        }
      });
    });
  }

  // ---------- Cart page ----------

  function updateCartItem(id, quantity) {
    return api('/api/cart/items/' + encodeURIComponent(id), { method: 'PATCH', body: { quantity: Number(quantity) } })
      .then(function (data) {
        if (data.cart) setBadge('cartCount', data.cart.count);
        window.location.reload();
      })
      .catch(function (error) {
        toast(error.message, 'error');
        setTimeout(function () { window.location.reload(); }, 1000);
      });
  }

  function initCartPage() {
    var root = qs('[data-cart-page]');
    if (!root) return;

    qsa('[data-cart-inc]', root).forEach(function (btn) {
      btn.addEventListener('click', function () {
        updateCartItem(btn.dataset.cartInc, Number(btn.dataset.qty || 1) + 1);
      });
    });

    qsa('[data-cart-dec]', root).forEach(function (btn) {
      btn.addEventListener('click', function () {
        var next = Number(btn.dataset.qty || 1) - 1;
        if (next < 1) return;
        updateCartItem(btn.dataset.cartDec, next);
      });
    });

    qsa('[data-cart-qty-input]', root).forEach(function (input) {
      input.addEventListener('change', function () {
        var max = Number(input.max) || 1;
        var value = Math.max(1, Math.min(max, Math.floor(Number(input.value) || 1)));
        input.value = String(value);
        updateCartItem(input.dataset.cartQtyInput, value);
      });
    });

    qsa('[data-cart-remove]', root).forEach(function (btn) {
      btn.addEventListener('click', function () {
        btn.disabled = true;
        api('/api/cart/items/' + encodeURIComponent(btn.dataset.cartRemove), { method: 'DELETE' })
          .then(function (data) {
            if (data.cart) setBadge('cartCount', data.cart.count);
            window.location.reload();
          })
          .catch(function (error) {
            toast(error.message, 'error');
            btn.disabled = false;
          });
      });
    });

    var clearBtn = qs('[data-cart-clear]', root);
    if (clearBtn) {
      clearBtn.addEventListener('click', function () {
        if (!window.confirm('Очистить корзину?')) return;
        clearBtn.disabled = true;
        api('/api/cart', { method: 'DELETE' })
          .then(function (data) {
            if (data.cart) setBadge('cartCount', data.cart.count);
            toast(data.message || 'Корзина очищена');
            window.location.reload();
          })
          .catch(function (error) {
            toast(error.message, 'error');
            clearBtn.disabled = false;
          });
      });
    }

    var promoForm = qs('[data-promo-form]', root);
    if (promoForm) {
      promoForm.addEventListener('submit', function (event) {
        event.preventDefault();
        var input = qs('input[name="code"]', promoForm);
        var code = input ? input.value.trim() : '';
        var oldError = qs('.field-error', promoForm);
        if (oldError) oldError.remove();
        if (!code) {
          showPromoError(promoForm, 'Введите промокод');
          return;
        }
        var submit = qs('button[type="submit"]', promoForm);
        if (submit) submit.disabled = true;
        api('/api/cart/promo', { method: 'POST', body: { code: code } })
          .then(function () { window.location.reload(); })
          .catch(function (error) {
            showPromoError(promoForm, error.message);
            if (submit) submit.disabled = false;
          });
      });
    }

    var removePromo = qs('[data-cart-remove-promo]', root);
    if (removePromo) {
      removePromo.addEventListener('click', function () {
        removePromo.disabled = true;
        api('/api/cart/promo', { method: 'DELETE' })
          .then(function () { window.location.reload(); })
          .catch(function (error) {
            toast(error.message, 'error');
            removePromo.disabled = false;
          });
      });
    }
  }

  function showPromoError(form, message) {
    var row = qs('.promo-input-row', form);
    var error = document.createElement('div');
    error.className = 'field-error';
    error.setAttribute('role', 'alert');
    error.textContent = message;
    if (row && row.parentNode) row.parentNode.insertBefore(error, row.nextSibling);
    else form.appendChild(error);
  }

  // ---------- Checkout ----------

  function initCheckout() {
    var form = qs('[data-checkout-form]');
    if (!form) return;
    var errorBox = qs('[data-checkout-error]', form);
    var submitBtn = qs('[data-checkout-submit]', form);
    var idempotencyInput = qs('input[name="idempotencyKey"]', form);
    var initialLabel = submitBtn ? submitBtn.innerHTML : '';

    function setBusy(busy) {
      if (!submitBtn) return;
      submitBtn.disabled = busy;
      if (!busy) {
        submitBtn.innerHTML = initialLabel;
        createIcons(submitBtn);
      } else {
        submitBtn.textContent = 'Создаём заказ...';
      }
    }

    function submitCheckout() {
      if (errorBox) { errorBox.hidden = true; errorBox.textContent = ''; }
      var emailInput = qs('input[name="email"]', form);
      var nameInput = qs('input[name="customerName"]', form);
      var email = emailInput ? emailInput.value.trim() : '';
      var customerName = nameInput ? nameInput.value.trim() : '';
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        if (errorBox) { errorBox.hidden = false; errorBox.textContent = 'Укажите корректный email — на него сохранится заказ.'; }
        if (emailInput) emailInput.focus();
        return;
      }
      var idempotencyKey = idempotencyInput ? idempotencyInput.value.trim() : '';
      setBusy(true);
      api('/api/orders', {
        method: 'POST',
        body: {
          email: email,
          customerName: customerName,
          idempotencyKey: idempotencyKey
        },
        headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined
      })
        .then(function (data) {
          var target = data.redirect_url || ('/order/' + encodeURIComponent(data.order.public_id));
          window.location.href = target + '?pay=1';
        })
        .catch(function (error) {
          if (errorBox) {
            errorBox.hidden = false;
            errorBox.textContent = error.message;
          } else {
            toast(error.message, 'error');
          }
          setBusy(false);
        });
    }

    form.addEventListener('submit', function (event) {
      event.preventDefault();
      submitCheckout();
    });
  }

  // ---------- Order page ----------

  function initOrderPage() {
    var root = qs('[data-order-page]');
    if (!root) return;
    var orderId = root.dataset.orderId;
    var initialStatus = root.dataset.orderStatus;
    var canPay = root.dataset.canPay === '1';
    var autoPay = root.dataset.autoPay === '1';
    var shouldPoll = root.dataset.poll === '1';
    var payBtn = qs('[data-pay-order]', root);
    var cancelBtn = qs('[data-cancel-order]', root);

    function cleanPayParam() {
      try {
        var url = new URL(window.location.href);
        if (url.searchParams.has('pay')) {
          url.searchParams.delete('pay');
          window.history.replaceState({}, '', url.pathname + url.search + url.hash);
        }
      } catch (error) { /* ignore */ }
    }

    function pay() {
      if (!orderId) return;
      if (payBtn) {
        if (payBtn.dataset.busy === '1') return;
        payBtn.dataset.busy = '1';
        payBtn.disabled = true;
        var original = payBtn.innerHTML;
        payBtn.textContent = 'Создаём платёж...';
        payBtn.dataset.original = original;
      }
      api('/api/orders/' + encodeURIComponent(orderId) + '/pay', { method: 'POST', body: {} })
        .then(function (data) {
          if (data.redirect_url) window.location.href = data.redirect_url;
          else window.location.reload();
        })
        .catch(function (error) {
          toast(error.message, 'error');
          if (payBtn) {
            payBtn.dataset.busy = '';
            payBtn.disabled = false;
            if (payBtn.dataset.original) {
              payBtn.innerHTML = payBtn.dataset.original;
              createIcons(payBtn);
            }
          }
          if (error.code === 'INSUFFICIENT_STOCK' || error.code === 'ORDER_NOT_PAYABLE') {
            setTimeout(function () { window.location.reload(); }, 1500);
          }
        });
    }

    if (payBtn) {
      payBtn.addEventListener('click', pay);
    }

    if (cancelBtn) {
      cancelBtn.addEventListener('click', function () {
        if (!window.confirm('Отменить заказ? Резерв товара будет снят.')) return;
        cancelBtn.disabled = true;
        api('/api/orders/' + encodeURIComponent(orderId) + '/cancel', { method: 'POST', body: {} })
          .then(function () { window.location.reload(); })
          .catch(function (error) {
            toast(error.message, 'error');
            cancelBtn.disabled = false;
          });
      });
    }

    if (autoPay && canPay) {
      cleanPayParam();
      pay();
    }

    if (shouldPoll) {
      var attempts = 0;
      var maxAttempts = 80;
      var timer = setInterval(function () {
        attempts += 1;
        if (attempts > maxAttempts) {
          clearInterval(timer);
          return;
        }
        fetch('/api/orders/' + encodeURIComponent(orderId) + '/status', {
          headers: { 'Accept': 'application/json' },
          credentials: 'same-origin'
        })
          .then(function (response) { return response.ok ? response.json() : null; })
          .then(function (data) {
            if (data && data.success && data.order_status && data.order_status !== initialStatus) {
              clearInterval(timer);
              if (data.paid && new URLSearchParams(window.location.search).get('payment') !== 'return') {
                var url = new URL(window.location.href);
                url.searchParams.set('payment', 'return');
                window.location.href = url.toString();
              } else {
                window.location.reload();
              }
            }
          })
          .catch(function () { /* network hiccup — keep polling */ });
      }, 2500);
    }
  }

  // ---------- Support chat ----------

  function supportSenderLabel(type, adminView) {
    if (adminView) {
      if (type === 'customer') return 'Покупатель';
      if (type === 'operator') return 'Оператор';
      return 'Автоответ';
    }
    if (type === 'customer') return 'Вы';
    return 'Поддержка';
  }

  function buildChatMessageNode(message, options) {
    var adminView = Boolean(options && options.admin);
    var wrap = document.createElement('div');
    wrap.className = 'chat-msg chat-' + (message.sender_type || 'system');
    wrap.dataset.msgId = String(message.id);
    var bubble = document.createElement('div');
    bubble.className = 'chat-bubble';
    bubble.textContent = message.body || '';
    var meta = document.createElement('small');
    meta.className = 'muted';
    meta.appendChild(document.createTextNode(supportSenderLabel(message.sender_type, adminView) + ' \u00B7 ' + formatDateTime(message.created_at)));
    if (message.sender_type === 'customer' && !adminView) {
      var ticks = document.createElement('span');
      ticks.className = 'chat-ticks' + (message.is_read ? ' read' : '');
      ticks.textContent = message.is_read ? '\u2713\u2713' : '\u2713';
      ticks.setAttribute('aria-label', message.is_read ? 'Прочитано' : 'Отправлено');
      meta.appendChild(document.createTextNode(' '));
      meta.appendChild(ticks);
    }
    wrap.appendChild(bubble);
    wrap.appendChild(meta);
    return wrap;
  }

  function createTypingIndicator(text) {
    var node = document.createElement('div');
    node.className = 'chat-typing';
    node.setAttribute('data-typing-indicator', '');
    var dots = document.createElement('span');
    dots.className = 'typing-dots';
    dots.innerHTML = '<i></i><i></i><i></i>';
    node.appendChild(dots);
    node.appendChild(document.createTextNode(text || 'Поддержка печатает\u2026'));
    return node;
  }

  function markMessageRead(box, id) {
    var node = qs('[data-msg-id="' + id + '"]', box);
    if (!node) return;
    var ticks = qs('.chat-ticks', node);
    if (!ticks) return;
    ticks.textContent = '\u2713\u2713';
    ticks.classList.add('read');
    ticks.setAttribute('aria-label', 'Прочитано');
  }

  function initSupportWidget() {
    var root = qs('[data-support-widget]');
    if (!root) return;
    var toggle = qs('[data-support-toggle]', root);
    var win = qs('[data-support-window]', root);
    var closeBtn = qs('[data-support-close]', root);
    var box = qs('[data-support-messages]', root);
    var form = qs('[data-support-form]', root);
    var input = form ? qs('input[name="body"]', form) : null;
    var statusEl = qs('[data-support-status]', root);
    var badge = qs('[data-support-unread]', root);
    var quickButtons = qsa('[data-quick-key]', root);
    if (!toggle || !win || !box || !form || !input) return;

    var chatId = null;
    var chatStatus = 'open';
    var lastFetchedId = 0;
    var rendered = {};
    var pending = {};
    var typingUntil = 0;
    var typingTimer = null;
    var pollTimer = null;
    var pollInFlight = false;
    var isOpen = false;
    var loaded = false;
    var sending = false;
    var serverTyping = false;
    var lastTypingSent = 0;

    function scrollToBottom() {
      box.scrollTop = box.scrollHeight;
    }

    function clearWelcome() {
      var welcome = qs('.support-welcome', box);
      if (welcome && welcome.parentNode) welcome.parentNode.removeChild(welcome);
    }

    function renderWelcome() {
      box.innerHTML = '';
      var node = document.createElement('div');
      node.className = 'support-welcome';
      node.textContent = 'Здравствуйте! Напишите вопрос — обычно отвечаем быстро.';
      box.appendChild(node);
    }

    function isTyping() {
      return Date.now() < typingUntil || serverTyping;
    }

    function updateStatus() {
      var typing = isTyping();
      root.classList.toggle('is-typing', typing);
      if (statusEl) {
        if (typing) statusEl.textContent = 'печатает\u2026';
        else if (chatStatus === 'closed') statusEl.textContent = 'диалог закрыт';
        else statusEl.textContent = 'онлайн \u00B7 обычно отвечаем быстро';
      }
      if (chatStatus === 'closed' && chatId) {
        input.disabled = true;
        input.placeholder = 'Диалог закрыт';
      } else {
        input.disabled = false;
        input.placeholder = 'Напишите сообщение...';
      }
      var indicator = qs('[data-typing-indicator]', box);
      if (typing) {
        if (!indicator) {
          indicator = createTypingIndicator('Поддержка печатает\u2026');
          box.appendChild(indicator);
          scrollToBottom();
        }
      } else if (indicator && indicator.parentNode) {
        indicator.parentNode.removeChild(indicator);
      }
    }

    function renderMessage(message) {
      if (!message || message.id == null || rendered[message.id]) return;
      rendered[message.id] = true;
      delete pending[message.id];
      clearWelcome();
      box.appendChild(buildChatMessageNode(message));
      scrollToBottom();
    }

    function flushPending() {
      typingTimer = null;
      var ids = Object.keys(pending).map(Number).sort(function (a, b) { return a - b; });
      if (!ids.length) {
        updateStatus();
        return;
      }
      ids.forEach(function (id) {
        var message = pending[id];
        delete pending[id];
        rendered[id] = true;
        clearWelcome();
        box.appendChild(buildChatMessageNode(message));
      });
      typingUntil = 0;
      scrollToBottom();
      updateStatus();
    }

    function scheduleFlush() {
      if (typingTimer) clearTimeout(typingTimer);
      if (!Object.keys(pending).length) {
        typingTimer = null;
        updateStatus();
        return;
      }
      var delay = Math.max(0, typingUntil - Date.now());
      typingTimer = setTimeout(flushPending, delay + 30);
      updateStatus();
    }

    function queuePending(message, delayMs) {
      if (!message || message.id == null || rendered[message.id] || pending[message.id]) return;
      pending[message.id] = message;
      if (delayMs > 0) {
        var target = Date.now() + delayMs;
        if (target > typingUntil) typingUntil = target;
      }
      scheduleFlush();
    }

    function applyMessages(messages, options) {
      var opts = options || {};
      (messages || []).forEach(function (message) {
        if (!message || message.id == null) return;
        lastFetchedId = Math.max(lastFetchedId, message.id);
        if (rendered[message.id] || pending[message.id]) return;
        if (opts.initial) {
          renderMessage(message);
          return;
        }
        if (message.sender_type === 'customer') {
          renderMessage(message);
          return;
        }
        if (message.sender_type === 'system' && opts.systemDelay) {
          queuePending(message, opts.systemDelay);
          return;
        }
        queuePending(message, isTyping() ? 0 : 900);
      });
    }

    function applyReadIds(ids) {
      (ids || []).forEach(function (id) { markMessageRead(box, id); });
    }

    function resetChatState() {
      chatId = null;
      chatStatus = 'open';
      lastFetchedId = 0;
      rendered = {};
      pending = {};
      typingUntil = 0;
      serverTyping = false;
      if (typingTimer) {
        clearTimeout(typingTimer);
        typingTimer = null;
      }
      box.innerHTML = '';
    }

    function selectChat(id) {
      resetChatState();
      chatId = id;
      return api('/api/support/chats/' + encodeURIComponent(id) + '/messages')
        .then(function (data) {
          if (data.chat) chatStatus = data.chat.status;
          serverTyping = Boolean(data.typing && data.typing.operator);
          applyMessages(data.messages || [], { initial: true });
          applyReadIds(data.readIds || []);
          if (!(data.messages || []).length) renderWelcome();
          updateStatus();
          scrollToBottom();
          startPolling();
        })
        .catch(function (error) {
          toast(error.message, 'error');
          resetChatState();
          renderWelcome();
          updateStatus();
        });
    }

    function updateUnread(chats) {
      if (!badge) return;
      var count = (chats || []).reduce(function (sum, chat) { return sum + (Number(chat.unread) || 0); }, 0);
      badge.textContent = String(count);
      badge.hidden = count <= 0 || isOpen;
    }

    function refreshUnread() {
      return api('/api/support/chats')
        .then(function (data) { updateUnread(data.chats || []); })
        .catch(function () { /* ignore background errors */ });
    }

    function loadLatestChat() {
      return api('/api/support/chats')
        .then(function (data) {
          var chats = data.chats || [];
          updateUnread(chats);
          var openChat = chats.find(function (chat) { return chat.status === 'open'; }) || null;
          if (openChat) return selectChat(openChat.id);
          resetChatState();
          renderWelcome();
          updateStatus();
          return null;
        })
        .catch(function () {
          resetChatState();
          renderWelcome();
          updateStatus();
        });
    }

    function pollMessages() {
      if (!chatId || pollInFlight) return;
      pollInFlight = true;
      api('/api/support/chats/' + encodeURIComponent(chatId) + '/messages?after=' + lastFetchedId)
        .then(function (data) {
          if (data.chat) chatStatus = data.chat.status;
          serverTyping = Boolean(data.typing && data.typing.operator);
          applyReadIds(data.readIds || []);
          applyMessages(data.messages || [], {});
          updateStatus();
        })
        .catch(function () { /* keep polling */ })
        .finally(function () { pollInFlight = false; });
    }

    function startPolling() {
      if (pollTimer) clearInterval(pollTimer);
      pollTimer = setInterval(function () {
        if (isOpen && chatId) pollMessages();
      }, 1200);
    }

    function setComposerBusy(busy) {
      input.disabled = busy;
      var submit = qs('button[type="submit"]', form);
      if (submit) submit.disabled = busy;
      quickButtons.forEach(function (button) { button.disabled = busy; });
    }

    function sendMessage(body, quickKey) {
      var text = String(body || '').trim();
      if (sending || (!text && !quickKey)) return;
      sending = true;
      setComposerBusy(true);
      var request;
      if (!chatId) {
        request = api('/api/support/chats', {
          method: 'POST',
          body: {
            message: text,
            quickKey: quickKey || '',
            subject: text.slice(0, 60) || 'Чат с сайта'
          }
        }).then(function (data) {
          resetChatState();
          chatId = data.chat.id;
          chatStatus = data.chat.status;
          serverTyping = Boolean(data.typing && data.typing.operator);
          applyMessages(data.messages || [], { systemDelay: quickKey ? 1600 : 0 });
          startPolling();
        });
      } else {
        request = api('/api/support/chats/' + encodeURIComponent(chatId) + '/messages', {
          method: 'POST',
          body: { body: text, quickKey: quickKey || '' }
        }).then(function (data) {
          applyMessages(data.messages || [], { systemDelay: quickKey ? 1600 : 0 });
        });
      }
      request
        .then(function () {
          if (isOpen) scrollToBottom();
        })
        .catch(function (error) {
          toast(error.message, 'error');
        })
        .finally(function () {
          sending = false;
          setComposerBusy(false);
          updateStatus();
        });
    }

    function notifyTyping() {
      if (!chatId || sending) return;
      var now = Date.now();
      if (now - lastTypingSent < 1200) return;
      lastTypingSent = now;
      api('/api/support/chats/' + encodeURIComponent(chatId) + '/typing', { method: 'POST', body: {} })
        .catch(function () { /* typing is best-effort */ });
    }

    function setOpen(open) {
      isOpen = open;
      win.hidden = !open;
      win.classList.toggle('open', open);
      root.classList.toggle('open', open);
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (open) {
        if (badge) badge.hidden = true;
        if (!loaded || (chatId && chatStatus === 'closed')) {
          loaded = true;
          loadLatestChat();
        } else if (chatId) {
          pollMessages();
          startPolling();
        } else {
          renderWelcome();
          updateStatus();
        }
        setTimeout(function () { if (!input.disabled) input.focus(); }, 50);
      } else {
        if (pollTimer) {
          clearInterval(pollTimer);
          pollTimer = null;
        }
        refreshUnread();
      }
    }

    toggle.addEventListener('click', function () { setOpen(!isOpen); });
    if (closeBtn) closeBtn.addEventListener('click', function () { setOpen(false); });
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      var text = input.value.trim();
      if (!text) return;
      input.value = '';
      sendMessage(text, '');
    });
    input.addEventListener('input', notifyTyping);
    quickButtons.forEach(function (button) {
      button.addEventListener('click', function () {
        var key = button.dataset.quickKey || '';
        var label = button.textContent.trim();
        sendMessage(label, key);
      });
    });

    renderWelcome();
    updateStatus();
    refreshUnread();
    setInterval(function () {
      if (!isOpen) refreshUnread();
    }, 5000);
  }

  function initSupportChat() {
    var head = qs('[data-support-chat]');
    if (!head) return;
    var chatId = head.dataset.supportChat;
    var box = qs('[data-chat-messages]');
    if (!box || !chatId) return;

    box.scrollTop = box.scrollHeight;

    function lastId() {
      var nodes = qsa('[data-msg-id]', box);
      if (!nodes.length) return 0;
      var max = 0;
      nodes.forEach(function (node) { max = Math.max(max, Number(node.dataset.msgId) || 0); });
      return max;
    }

    function setTyping(active) {
      var indicator = qs('[data-typing-indicator]', box);
      if (active) {
        if (!indicator) {
          indicator = createTypingIndicator('Поддержка печатает\u2026');
          box.appendChild(indicator);
          box.scrollTop = box.scrollHeight;
        }
      } else if (indicator && indicator.parentNode) {
        indicator.parentNode.removeChild(indicator);
      }
    }

    var polling = true;
    var pollInFlight = false;
    var lastTypingSent = 0;
    document.addEventListener('visibilitychange', function () {
      polling = !document.hidden;
    });

    function poll() {
      if (!polling || pollInFlight) return;
      pollInFlight = true;
      api('/api/support/chats/' + encodeURIComponent(chatId) + '/messages?after=' + lastId())
        .then(function (data) {
          if (!data || !data.success || !Array.isArray(data.messages)) return;
          var nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 120;
          var added = 0;
          data.messages.forEach(function (message) {
            if (qs('[data-msg-id="' + message.id + '"]', box)) return;
            box.appendChild(buildChatMessageNode(message));
            added += 1;
          });
          (data.readIds || []).forEach(function (id) { markMessageRead(box, id); });
          if (added && nearBottom) box.scrollTop = box.scrollHeight;
          setTyping(Boolean(data.typing && data.typing.operator));
          if (data.chat && data.chat.status === 'closed') {
            var form = qs('.chat-form-row');
            if (form) {
              var note = document.createElement('div');
              note.className = 'inline-note';
              note.innerHTML = '<p>Диалог закрыт. Создайте новое обращение, если вопрос остался.</p>';
              form.parentNode.replaceChild(note, form);
            }
          }
        })
        .catch(function () { /* ignore polling errors */ })
        .finally(function () { pollInFlight = false; });
    }

    var pageForm = qs('[data-support-page-form]');
    if (pageForm) {
      var pageInput = qs('input[name="body"]', pageForm);
      pageForm.addEventListener('submit', function (event) {
        event.preventDefault();
        if (!pageInput) return;
        var body = pageInput.value.trim();
        if (!body) return;
        pageInput.value = '';
        api('/api/support/chats/' + encodeURIComponent(chatId) + '/messages', {
          method: 'POST',
          body: { body: body }
        }).then(function (data) {
          var delayed = [];
          (data.messages || []).forEach(function (message) {
            if (qs('[data-msg-id="' + message.id + '"]', box)) return;
            if (message.sender_type === 'system') {
              delayed.push(message);
              return;
            }
            box.appendChild(buildChatMessageNode(message));
          });
          box.scrollTop = box.scrollHeight;
          if (delayed.length) {
            setTyping(true);
            setTimeout(function () {
              delayed.forEach(function (message) {
                if (!qs('[data-msg-id="' + message.id + '"]', box)) box.appendChild(buildChatMessageNode(message));
              });
              setTyping(false);
              box.scrollTop = box.scrollHeight;
            }, 900);
          }
        }).catch(function (error) { toast(error.message, 'error'); });
      });
      if (pageInput) {
        pageInput.addEventListener('input', function () {
          var now = Date.now();
          if (now - lastTypingSent < 1200) return;
          lastTypingSent = now;
          api('/api/support/chats/' + encodeURIComponent(chatId) + '/typing', { method: 'POST', body: {} })
            .catch(function () { /* best-effort */ });
        });
      }
    }

    setInterval(poll, 1500);
  }

  function initAdminSupportChat() {
    var box = qs('[data-admin-chat]');
    if (!box) return;
    var chatId = box.dataset.adminChat;
    if (!chatId) return;

    function lastId() {
      var max = 0;
      qsa('[data-msg-id]', box).forEach(function (node) { max = Math.max(max, Number(node.dataset.msgId) || 0); });
      return max;
    }

    function setTyping(active) {
      var indicator = qs('[data-typing-indicator]', box);
      if (active) {
        if (!indicator) {
          indicator = createTypingIndicator('Покупатель печатает\u2026');
          box.appendChild(indicator);
          box.scrollTop = box.scrollHeight;
        }
      } else if (indicator && indicator.parentNode) {
        indicator.parentNode.removeChild(indicator);
      }
    }

    var pollInFlight = false;
    function poll() {
      if (pollInFlight) return;
      pollInFlight = true;
      api('/api/support/chats/' + encodeURIComponent(chatId) + '/messages?after=' + lastId())
        .then(function (data) {
          if (!data || !data.success || !Array.isArray(data.messages)) return;
          data.messages.forEach(function (message) {
            if (qs('[data-msg-id="' + message.id + '"]', box)) return;
            var empty = qs('.muted.small', box);
            if (empty && empty.textContent.trim() === 'Сообщений нет.') empty.remove();
            box.appendChild(buildChatMessageNode(message, { admin: true }));
          });
          setTyping(Boolean(data.typing && data.typing.customer));
          box.scrollTop = box.scrollHeight;
        })
        .catch(function () { /* ignore polling errors */ })
        .finally(function () { pollInFlight = false; });
    }

    var form = qs('[data-admin-chat-form]');
    var textarea = form ? qs('textarea[name="body"]', form) : null;
    if (textarea) {
      var lastTypingSent = 0;
      textarea.addEventListener('input', function () {
        var now = Date.now();
        if (now - lastTypingSent < 1200) return;
        lastTypingSent = now;
        api('/api/support/chats/' + encodeURIComponent(chatId) + '/typing', { method: 'POST', body: {} })
          .catch(function () { /* best-effort */ });
      });
    }

    setInterval(poll, 1500);
  }

  // ---------- Global delegated handlers ----------

  document.addEventListener('click', function (event) {
    var target = event.target instanceof Element ? event.target : null;
    if (!target) return;

    var copyBtn = target.closest('[data-copy]');
    if (copyBtn) {
      event.preventDefault();
      var value = copyBtn.dataset.copy || '';
      copyText(value).then(function (ok) {
        if (ok) toast('Код скопирован в буфер обмена');
        else toast('Не удалось скопировать автоматически — выделите код вручную', 'error');
      });
      return;
    }

    var dismiss = target.closest('[data-dismiss-flash]');
    if (dismiss) {
      var flash = dismiss.closest('[data-flash]');
      if (flash && flash.parentNode) flash.parentNode.removeChild(flash);
      return;
    }

    var favBtn = target.closest('[data-fav]');
    if (favBtn) {
      event.preventDefault();
      handleFavorite(favBtn);
      return;
    }

    var passwordToggle = target.closest('[data-password-toggle]');
    if (passwordToggle) {
      event.preventDefault();
      var passwordControl = passwordToggle.closest('.password-control');
      var passwordInput = passwordControl ? qs('input', passwordControl) : null;
      if (!passwordInput) return;
      var showPassword = passwordInput.type === 'password';
      passwordInput.type = showPassword ? 'text' : 'password';
      passwordToggle.setAttribute('aria-label', showPassword ? 'Скрыть пароль' : 'Показать пароль');
      passwordToggle.setAttribute('aria-pressed', showPassword ? 'true' : 'false');
      passwordToggle.innerHTML = '<i data-lucide="' + (showPassword ? 'eye-off' : 'eye') + '" class="icon"></i>';
      createIcons(passwordToggle);
      return;
    }

    var addBtn = target.closest('[data-add-variant]');
    if (addBtn) {
      event.preventDefault();
      var original = addBtn.innerHTML;
      addBtn.dataset.busy = '1';
      addBtn.disabled = true;
      addToCart(addBtn.dataset.addVariant, 1, null).then(function (data) {
        if (data) {
          var card = addBtn.closest('.card');
          var goCart = card ? qs('[data-go-cart]', card) : null;
          if (goCart) {
            goCart.hidden = false;
            addBtn.hidden = true;
          } else {
            addBtn.classList.add('added');
            setTimeout(function () {
              addBtn.classList.remove('added');
              if (addBtn.innerHTML !== original) addBtn.innerHTML = original;
              createIcons(addBtn);
            }, 1200);
          }
        }
      }).finally(function () {
        addBtn.dataset.busy = '';
        addBtn.disabled = false;
      });
      return;
    }
  });

  document.addEventListener('submit', function (event) {
    var form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    if (form.hasAttribute('data-confirm')) {
      var message = form.getAttribute('data-confirm') || 'Вы уверены?';
      if (!window.confirm(message)) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }
  }, true);

  document.addEventListener('keydown', function (event) {
    if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
    var active = document.activeElement;
    var tag = active && active.tagName ? active.tagName.toLowerCase() : '';
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || (active && active.isContentEditable)) return;
    var search = document.getElementById('globalSearch');
    if (search) {
      event.preventDefault();
      search.focus();
      search.select();
    }
  });

  function init() {
    createIcons();
    initProductPage();
    initCartPage();
    initCheckout();
    initOrderPage();
    initSupportWidget();
    initSupportChat();
    initAdminSupportChat();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
