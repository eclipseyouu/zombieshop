(function () {
  'use strict';

  var reduceMotion = Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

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
      return;
    }
    var submitBtn = form.querySelector('button[type="submit"]');
    if (submitBtn) {
      window.setTimeout(function () {
        submitBtn.disabled = true;
        submitBtn.setAttribute('aria-busy', 'true');
      }, 0);
    }
  }, true);
})();
