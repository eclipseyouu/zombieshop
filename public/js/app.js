(function () {
  'use strict';

  var reduceMotion = Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  function csrfToken() {
    var meta = document.querySelector('meta[name="csrf-token"]');
    return meta ? meta.getAttribute('content') || '' : '';
  }

  /* ---------- Шапка: тень при прокрутке ---------- */
  var header = document.getElementById('siteHeader');
  if (header) {
    var onScroll = function () {
      header.classList.toggle('is-scrolled', window.scrollY > 8);
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
  }

  /* ---------- Мобильное меню ---------- */
  var burger = document.getElementById('burger');
  var mobileMenu = document.getElementById('mobileMenu');

  function setMenu(open) {
    if (!burger || !mobileMenu) return;
    burger.setAttribute('aria-expanded', open ? 'true' : 'false');
    burger.setAttribute('aria-label', open ? 'Закрыть меню' : 'Открыть меню');
    mobileMenu.hidden = !open;
    mobileMenu.classList.toggle('is-open', open);
  }

  if (burger && mobileMenu) {
    burger.addEventListener('click', function () {
      setMenu(burger.getAttribute('aria-expanded') !== 'true');
    });
    mobileMenu.addEventListener('click', function (event) {
      if (event.target.closest('a, button[type="submit"]')) setMenu(false);
    });
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && burger.getAttribute('aria-expanded') === 'true') {
        setMenu(false);
        burger.focus();
      }
    });
    window.addEventListener('resize', function () {
      if (window.innerWidth > 860 && burger.getAttribute('aria-expanded') === 'true') setMenu(false);
    });
  }

  /* ---------- Появление блоков при прокрутке ---------- */
  var revealEls = Array.prototype.slice.call(document.querySelectorAll('[data-reveal]'));
  if (revealEls.length) {
    if (reduceMotion || !('IntersectionObserver' in window)) {
      revealEls.forEach(function (el) { el.classList.add('is-visible'); });
    } else {
      var groups = new Map();
      revealEls.forEach(function (el) {
        var arr = groups.get(el.parentElement);
        if (!arr) { arr = []; groups.set(el.parentElement, arr); }
        arr.push(el);
      });
      groups.forEach(function (arr) {
        if (arr.length < 2) return;
        arr.forEach(function (el, index) {
          el.style.setProperty('--reveal-delay', Math.min(index, 7) * 60 + 'ms');
        });
      });

      var io = new IntersectionObserver(function (entries) {
        entries.forEach(function (entry) {
          if (!entry.isIntersecting) return;
          entry.target.classList.add('is-visible');
          io.unobserve(entry.target);
        });
      }, { rootMargin: '0px 0px -6% 0px', threshold: 0.05 });

      revealEls.forEach(function (el) {
        var rect = el.getBoundingClientRect();
        if (rect.top < window.innerHeight && rect.bottom > 0) el.classList.add('is-visible');
        io.observe(el);
      });
    }
  }

  /* ---------- Скрыть уведомление ---------- */
  document.addEventListener('click', function (event) {
    var btn = event.target.closest('[data-flash-close]');
    if (!btn) return;
    var flash = btn.closest('.flash');
    if (!flash) return;
    flash.style.transition = 'opacity .2s ease, transform .2s ease';
    flash.style.opacity = '0';
    flash.style.transform = 'translateY(-6px)';
    window.setTimeout(function () { flash.remove(); }, reduceMotion ? 0 : 210);
  });

  /* ---------- Подтверждение опасных действий ---------- */
  document.addEventListener('submit', function (event) {
    var form = event.target;
    if (!form || !form.getAttribute) return;
    var message = form.getAttribute('data-confirm');
    if (!message) return;
    if (!window.confirm(message)) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);

  /* ---------- Количество: кнопки − / + ---------- */
  function clampQty(input, value) {
    var min = input.min !== '' && Number.isFinite(Number(input.min)) ? Number(input.min) : 1;
    var max = input.max !== '' && Number.isFinite(Number(input.max)) ? Number(input.max) : 99;
    var n = Math.round(Number(value));
    if (!Number.isFinite(n)) n = min;
    return Math.min(max, Math.max(min, n));
  }

  document.addEventListener('click', function (event) {
    var btn = event.target.closest('[data-qty-step]');
    if (!btn) return;
    var box = btn.closest('[data-qty]');
    if (!box) return;
    var input = box.querySelector('input[type="number"]');
    if (!input) return;
    event.preventDefault();
    var step = Number(btn.getAttribute('data-qty-step')) || 0;
    input.value = String(clampQty(input, (Number(input.value) || 0) + step));
    input.dispatchEvent(new Event('input', { bubbles: true }));

    var form = box.closest('form[data-autosubmit-form]');
    if (form) {
      if (typeof form.requestSubmit === 'function') form.requestSubmit();
      else form.submit();
    }
  });

  /* ---------- Автоотправка форм при изменении ---------- */
  document.addEventListener('change', function (event) {
    var el = event.target.closest('[data-autosubmit]');
    if (!el) return;
    if (el.type === 'number') el.value = String(clampQty(el, el.value));
    var form = el.closest('form');
    if (!form) return;
    if (typeof form.requestSubmit === 'function') form.requestSubmit();
    else form.submit();
  });

  /* ---------- Карточка товара: цена выбранного тарифа × количество ---------- */
  function formatRubles(value) {
    return String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0') + '\u00a0₽';
  }

  document.querySelectorAll('[data-buy-form]').forEach(function (form) {
    var priceEl = form.querySelector('[data-buy-price]');
    if (!priceEl) return;
    var qtyInput = form.querySelector('[data-qty] input[type="number"]');

    var update = function () {
      var checked = form.querySelector('[data-variant-input]:checked');
      var card = checked ? checked.closest('[data-variant]') : form.querySelector('[data-variant]');
      if (!card) return;
      var raw = card.getAttribute('data-price-now') || '';
      var unit = Number(raw.replace(/[^\d]/g, ''));
      var qty = Math.max(1, Number(qtyInput && qtyInput.value) || 1);
      priceEl.textContent = Number.isFinite(unit) && unit > 0 ? formatRubles(unit * qty) : raw;
    };

    form.addEventListener('change', function (event) {
      if (event.target && event.target.matches('[data-variant-input]')) update();
    });
    form.addEventListener('input', function (event) {
      if (event.target === qtyInput) update();
    });
    update();
  });

  /* ---------- Копирование кодов ---------- */
  function legacyCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-1000px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, ta.value.length);
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (err) { ok = false; }
    ta.remove();
    return ok;
  }

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).then(function () { return true; }, function () { return legacyCopy(text); });
    }
    return Promise.resolve(legacyCopy(text));
  }

  document.addEventListener('click', function (event) {
    var btn = event.target.closest('[data-copy]');
    if (!btn) return;
    var text = btn.getAttribute('data-copy') || '';
    if (!text) return;
    copyText(text).then(function (ok) {
      if (!ok) return;
      var label = btn.querySelector('span');
      if (label) {
        if (!btn.dataset.label) btn.dataset.label = label.textContent;
        label.textContent = 'Скопировано';
      }
      btn.classList.add('is-copied');
      window.clearTimeout(btn._copyTimer);
      btn._copyTimer = window.setTimeout(function () {
        btn.classList.remove('is-copied');
        if (label && btn.dataset.label) label.textContent = btn.dataset.label;
      }, 1800);
    });
  });

  /* ---------- Избранное без перезагрузки ---------- */
  function applyFavorite(form, btn, favorited) {
    btn.classList.toggle('is-active', favorited);
    btn.setAttribute('aria-pressed', favorited ? 'true' : 'false');

    var textNode = null;
    for (var i = 0; i < btn.childNodes.length; i += 1) {
      var node = btn.childNodes[i];
      if (node.nodeType === 3 && node.textContent.trim()) { textNode = node; break; }
    }

    if (btn.classList.contains('icon-btn')) {
      var label = favorited ? 'Убрать из избранного' : 'В избранное';
      btn.setAttribute('aria-label', label);
      btn.setAttribute('title', label);
      if (favorited) btn.title = 'В избранном';
    } else if (textNode) {
      textNode.textContent = favorited ? 'В избранном' : 'В избранное';
    }
  }

  document.addEventListener('submit', function (event) {
    var form = event.target;
    if (!form || !form.classList || !form.classList.contains('fav-form')) return;
    event.preventDefault();
    if (form.dataset.busy === '1') return;

    var btn = form.querySelector('button[type="submit"], button');
    if (!btn) return;

    var tokenField = form.querySelector('input[name="_csrf"]');
    var token = (tokenField && tokenField.value) || csrfToken();
    var body = new URLSearchParams();
    body.set('_csrf', token);
    var pid = form.querySelector('input[name="productId"]');
    if (pid) body.set('productId', pid.value);
    var back = form.querySelector('input[name="back"]');
    if (back) body.set('back', back.value);

    form.dataset.busy = '1';
    fetch(form.getAttribute('action') || '/favorites/toggle', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        'X-CSRF-Token': token
      },
      body: body.toString()
    }).then(function (res) {
      if (res.status === 401) {
        window.location.href = '/login?next=' + encodeURIComponent(window.location.pathname + window.location.search);
        return null;
      }
      return res.json().then(function (data) { return { ok: res.ok, data: data }; }, function () { return { ok: false, data: null }; });
    }).then(function (result) {
      if (!result) return;
      if (!result.ok || !result.data || result.data.notFound) {
        HTMLFormElement.prototype.submit.call(form);
        return;
      }
      var favorited = Boolean(result.data.favorited);
      applyFavorite(form, btn, favorited);

      if (!favorited && window.location.pathname === '/favorites') {
        var card = form.closest('.product-card');
        if (card) {
          var grid = card.parentElement;
          card.style.transition = 'opacity .2s ease, transform .2s ease';
          card.style.opacity = '0';
          card.style.transform = 'scale(.96)';
          window.setTimeout(function () {
            card.remove();
            if (grid && !grid.children.length) window.location.reload();
          }, reduceMotion ? 0 : 210);
        }
      }
    }).catch(function () {
      HTMLFormElement.prototype.submit.call(form);
    }).then(function () {
      form.dataset.busy = '';
    });
  });
})();
