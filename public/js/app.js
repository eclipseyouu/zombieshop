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

    form.addEventListener('submit', function (event) {
      event.preventDefault();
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
      var originalLabel = submitBtn ? submitBtn.innerHTML : '';
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = 'Создаём заказ...';
      }
      api('/api/orders', {
        method: 'POST',
        body: { email: email, customerName: customerName, idempotencyKey: idempotencyKey },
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
          if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.innerHTML = originalLabel;
            createIcons(submitBtn);
          }
        });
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
      return Number(nodes[nodes.length - 1].dataset.msgId) || 0;
    }

    function senderLabel(type) {
      if (type === 'customer') return 'Вы';
      if (type === 'operator') return 'Оператор';
      return 'Автоответ';
    }

    function append(message) {
      var wrap = document.createElement('div');
      wrap.className = 'chat-msg chat-' + (message.sender_type || 'system');
      wrap.dataset.msgId = String(message.id);
      var bubble = document.createElement('div');
      bubble.className = 'chat-bubble';
      bubble.textContent = message.body || '';
      var meta = document.createElement('small');
      meta.className = 'muted';
      meta.textContent = senderLabel(message.sender_type) + ' \u00B7 ' + formatDateTime(message.created_at);
      wrap.appendChild(bubble);
      wrap.appendChild(meta);
      box.appendChild(wrap);
    }

    var polling = true;
    document.addEventListener('visibilitychange', function () {
      polling = !document.hidden;
    });

    setInterval(function () {
      if (!polling) return;
      fetch('/api/support/chats/' + encodeURIComponent(chatId) + '/messages?after=' + lastId(), {
        headers: { 'Accept': 'application/json' },
        credentials: 'same-origin'
      })
        .then(function (response) {
          if (!response.ok) throw new Error('HTTP ' + response.status);
          return response.json();
        })
        .then(function (data) {
          if (!data || !data.success || !Array.isArray(data.messages)) return;
          var nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 120;
          var added = 0;
          data.messages.forEach(function (message) {
            if (message.sender_type === 'customer') return;
            if (qs('[data-msg-id="' + message.id + '"]', box)) return;
            append(message);
            added += 1;
          });
          if (added && nearBottom) box.scrollTop = box.scrollHeight;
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
        .catch(function () { /* ignore polling errors */ });
    }, 5000);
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

    var addBtn = target.closest('[data-add-variant]');
    if (addBtn) {
      event.preventDefault();
      var original = addBtn.innerHTML;
      addBtn.dataset.busy = '1';
      addBtn.disabled = true;
      addToCart(addBtn.dataset.addVariant, 1, null).then(function (data) {
        if (data) {
          addBtn.classList.add('added');
          setTimeout(function () {
            addBtn.classList.remove('added');
            if (addBtn.innerHTML !== original) addBtn.innerHTML = original;
            createIcons(addBtn);
          }, 1200);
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
    initSupportChat();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
