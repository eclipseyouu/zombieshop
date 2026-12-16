import { TEST_CARDS, formatCardNumber } from './scenarios.js';

export function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildReturnUrl(returnUrl, paymentId, status) {
  const url = new URL(returnUrl);
  url.searchParams.set('payment_id', paymentId);
  url.searchParams.set('status', status);
  return url.toString();
}

function formatDate(iso) {
  const d = new Date(iso);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const STYLES = `
:root{--bg:#0b1020;--panel:#131a2d;--panel2:#1a2440;--line:#2b3a5e;--text:#eef2ff;--muted:#93a1c4;--accent:#ffb547;--accent-ink:#1c1300;--ok:#35e0a1;--bad:#ff6b6b}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;background:radial-gradient(900px 500px at 15% -10%,#1b2a55 0%,transparent 60%),radial-gradient(700px 400px at 100% 0%,#3a2450 0%,transparent 55%),var(--bg);color:var(--text);font:16px/1.5 "Segoe UI",Roboto,Arial,sans-serif}
a{color:var(--accent)}
.top{display:flex;align-items:center;justify-content:space-between;padding:20px clamp(16px,4vw,48px);border-bottom:1px solid var(--line)}
.brand{display:flex;align-items:center;gap:12px;font-weight:800;font-size:20px;letter-spacing:.3px}
.zp{display:grid;place-items:center;width:38px;height:38px;border-radius:11px;background:linear-gradient(135deg,#ffb547,#ff7a3d);color:#1c1300;font-weight:900;font-size:15px}
.badge{font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.6px;padding:4px 9px;border-radius:999px;background:#2b3a5e;color:#c9d6ff}
.mode{font:700 12px/1 "Consolas",monospace;letter-spacing:1.4px;color:var(--accent);border:1px dashed var(--accent);padding:7px 10px;border-radius:8px}
.wrap{display:grid;grid-template-columns:1fr 1.15fr;gap:24px;max-width:1040px;margin:34px auto 0;padding:0 20px}
@media(max-width:820px){.wrap{grid-template-columns:1fr}}
.summary,.panel{background:linear-gradient(180deg,var(--panel),#101728);border:1px solid var(--line);border-radius:20px;padding:28px}
.eyebrow{margin:0 0 6px;color:var(--muted);font-size:13px;text-transform:uppercase;letter-spacing:1px}
h1{margin:0 0 18px;font-size:24px;line-height:1.25}
.amount{font-size:46px;font-weight:900;letter-spacing:-1px;color:#fff}
.amount small{font-size:20px;font-weight:700;color:var(--muted);margin-left:6px}
.meta{margin:22px 0 0;display:grid;gap:10px}
.meta div{display:flex;justify-content:space-between;gap:12px;border-bottom:1px dashed var(--line);padding-bottom:9px;font-size:14px}
.meta dt{color:var(--muted)}
.meta dd{margin:0;text-align:right;font-family:"Consolas",monospace;font-size:13px;word-break:break-all}
.note{margin:22px 0 0;font-size:13px;color:var(--muted);background:var(--panel2);border-radius:12px;padding:12px 14px}
label{display:block;font-size:13px;color:var(--muted);margin:0 0 6px}
input[type=text]{width:100%;padding:13px 15px;border-radius:12px;border:1px solid var(--line);background:#0d1426;color:var(--text);font-size:16px;outline:none;transition:border-color .15s,box-shadow .15s}
input[type=text]:focus{border-color:var(--accent);box-shadow:0 0 0 3px rgba(255,181,71,.2)}
.field{margin-bottom:14px}
.row{display:grid;grid-template-columns:1fr 1fr;gap:14px}
.pay{width:100%;margin-top:8px;padding:15px 18px;border:0;border-radius:13px;background:linear-gradient(135deg,#ffc45c,#ff9a3d);color:var(--accent-ink);font:800 17px/1 inherit;cursor:pointer;transition:transform .12s,filter .15s}
.pay:hover{filter:brightness(1.06)}
.pay:active{transform:translateY(1px)}
.cancel{width:100%;margin-top:10px;padding:13px 18px;border:1px solid var(--line);border-radius:13px;background:transparent;color:var(--muted);font:600 15px/1 inherit;cursor:pointer;transition:border-color .15s,color .15s}
.cancel:hover{border-color:var(--bad);color:var(--bad)}
.error{margin:0 0 16px;padding:12px 14px;border-radius:12px;background:rgba(255,107,107,.12);border:1px solid rgba(255,107,107,.4);color:#ffc2c2;font-size:14px}
.cards{max-width:1040px;margin:24px auto 0;padding:0 20px 10px}
.cards h2{font-size:15px;text-transform:uppercase;letter-spacing:1px;color:var(--muted);margin:0 0 12px}
.chips{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:10px}
.chip{text-align:left;background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:12px 14px;color:var(--text);cursor:pointer;transition:border-color .15s,transform .12s}
.chip:hover{border-color:var(--accent);transform:translateY(-1px)}
.chip.active{border-color:var(--accent);box-shadow:0 0 0 2px rgba(255,181,71,.25)}
.chip b{display:block;font-size:14px}
.chip span{display:block;color:var(--muted);font-size:12px;margin-top:3px}
.chip code{font-family:"Consolas",monospace;color:var(--accent);font-size:13px}
footer{max-width:1040px;margin:26px auto 0;padding:18px 20px 40px;color:var(--muted);font-size:12px;border-top:1px solid var(--line);text-align:center}
.result{text-align:center;padding:22px 6px}
.result .ico{width:74px;height:74px;border-radius:50%;display:grid;place-items:center;margin:0 auto 16px;font-size:34px;font-weight:900}
.result.ok .ico{background:rgba(53,224,161,.14);color:var(--ok);border:2px solid var(--ok)}
.result.bad .ico{background:rgba(255,107,107,.12);color:var(--bad);border:2px solid var(--bad)}
.result h2{margin:0 0 8px;font-size:22px}
.result p{color:var(--muted);margin:0 0 20px;font-size:14px}
.back{display:inline-block;padding:13px 22px;border-radius:12px;background:var(--accent);color:var(--accent-ink);font-weight:800;text-decoration:none}
.return-to{display:block;text-align:center;margin-top:14px;font-size:13px;color:var(--muted)}
.return-to a{color:var(--accent)}
`;

const CLIENT_SCRIPT = `
(function(){
  var input = document.getElementById('card');
  if (!input) return;
  var chips = document.querySelectorAll('.chip');
  function format(v){ return v.replace(/\\D+/g,'').slice(0,16).replace(/(.{4})/g,'$1 ').trim(); }
  input.addEventListener('input', function(){ input.value = format(input.value); });
  chips.forEach(function(chip){
    chip.addEventListener('click', function(){
      chips.forEach(function(c){ c.classList.remove('active'); });
      chip.classList.add('active');
      input.value = format(chip.getAttribute('data-card'));
      input.focus();
      var expiry = document.getElementById('expiry');
      var cvc = document.getElementById('cvc');
      if (expiry && !expiry.value) expiry.value = '12/29';
      if (cvc && !cvc.value) cvc.value = '123';
    });
  });
})();
`;

function renderResult(payment, returnUrl) {
  if (payment.status === 'succeeded') {
    return `
      <div class="result ok">
        <div class="ico">✓</div>
        <h2>Платёж прошёл успешно</h2>
        <p>${escapeHtml(payment.amount.value)} ₽ зачислены магазину ZombieShop. Подтверждение отправлено магазину вебхуком.</p>
        <a class="back" href="${escapeHtml(returnUrl)}">Вернуться в магазин</a>
      </div>`;
  }
  const reason = payment.error_message
    ? `${escapeHtml(payment.error_code || 'error')}: ${escapeHtml(payment.error_message)}`
    : 'Платёж был отменён.';
  return `
    <div class="result bad">
      <div class="ico">✕</div>
      <h2>Платёж не прошёл</h2>
      <p>${reason}</p>
      <a class="back" href="${escapeHtml(returnUrl)}">Вернуться в магазин и попробовать снова</a>
    </div>`;
}

export function renderCheckoutPage({ payment, error = null, returnUrl }) {
  const isPending = payment.status === 'pending';
  const orderId = payment.metadata && payment.metadata.order_id ? payment.metadata.order_id : '—';
  const chips = TEST_CARDS.map((card) => `
      <button type="button" class="chip" data-card="${card.number}">
        <b>${escapeHtml(card.label)} · <code>${escapeHtml(formatCardNumber(card.number))}</code></b>
        <span>${escapeHtml(card.hint)}</span>
      </button>`).join('');

  const form = isPending ? `
      <form method="post" action="/checkout/${escapeHtml(payment.id)}" autocomplete="off">
        ${error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : ''}
        <div class="field">
          <label for="card">Номер карты</label>
          <input type="text" id="card" name="card_number" inputmode="numeric" maxlength="19" placeholder="4242 4242 4242 4242" required>
        </div>
        <div class="row">
          <div class="field">
            <label for="expiry">Срок действия</label>
            <input type="text" id="expiry" name="expiry" maxlength="5" placeholder="MM/YY" required>
          </div>
          <div class="field">
            <label for="cvc">CVC</label>
            <input type="text" id="cvc" name="cvc" inputmode="numeric" maxlength="3" placeholder="123" required>
          </div>
        </div>
        <div class="field">
          <label for="holder">Держатель карты</label>
          <input type="text" id="holder" name="cardholder" maxlength="40" placeholder="IVAN ZOMBIEV" required>
        </div>
        <button type="submit" name="action" value="pay" class="pay">Оплатить ${escapeHtml(payment.amount.value)} ₽</button>
        <button type="submit" name="action" value="cancel" class="cancel" formnovalidate>Отменить платёж</button>
      </form>` : renderResult(payment, buildReturnUrl(returnUrl, payment.id, payment.status));

  return `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex">
  <title>ZombiePay — оплата ${escapeHtml(payment.id)}</title>
  <style>${STYLES}</style>
</head>
<body>
  <header class="top">
    <div class="brand"><span class="zp">ZP</span> ZombiePay <span class="badge">тестовый платёжный шлюз</span></div>
    <span class="mode">TEST MODE</span>
  </header>
  <main class="wrap">
    <section class="summary">
      <p class="eyebrow">Оплата заказа</p>
      <h1>${escapeHtml(payment.description)}</h1>
      <div class="amount">${escapeHtml(payment.amount.value)} <small>${escapeHtml(payment.amount.currency)}</small></div>
      <div class="meta">
        <div><dt>Магазин</dt><dd>ZombieShop</dd></div>
        <div><dt>Номер заказа</dt><dd>${escapeHtml(orderId)}</dd></div>
        <div><dt>ID платежа</dt><dd>${escapeHtml(payment.id)}</dd></div>
        <div><dt>Создан</dt><dd>${escapeHtml(formatDate(payment.created_at))}</dd></div>
        <div><dt>Статус</dt><dd>${escapeHtml(payment.status)}</dd></div>
      </div>
      <p class="note">Это песочница платёжного шлюза: реальные деньги не списываются. Выберите тестовую карту из списка ниже, чтобы воспроизвести нужный сценарий оплаты.</p>
    </section>
    <section class="panel">
      ${form}
    </section>
  </main>
  <section class="cards">
    <h2>Тестовые карты — нажмите, чтобы подставить</h2>
    <div class="chips">${chips}</div>
  </section>
  <footer>ZombiePay Emulator · учебный платёжный шлюз для проекта ZombieShop · протокол и подпись вебхуков описаны в docs/integration.md</footer>
  <script>${CLIENT_SCRIPT}</script>
</body>
</html>`;
}
