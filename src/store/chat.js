import { nowIso } from '../db.js';
import { ValidationError } from '../lib/errors.js';

export const FAQ_ITEMS = [
  {
    id: 'delivery',
    q: 'Когда придёт код после оплаты?',
    a: 'Цифровой код появляется в разделе «Мои покупки» сразу после подтверждения оплаты — обычно в течение 1–5 минут. Если код не появился, обновите страницу заказа: магазин сам сверит статус платежа со шлюзом.',
  },
  {
    id: 'not-activated',
    q: 'Оплата прошла, но кода всё нет',
    a: 'Откройте заказ и нажмите «Проверить оплату» — магазин запросит актуальный статус у платёжного шлюза. Если код так и не появился, напишите оператору номер заказа (формат ZM-XXXXXX), и мы разберёмся вручную.',
  },
  {
    id: 'refund',
    q: 'Как оформить возврат?',
    a: 'Откройте оплаченный заказ в личном кабинете и нажмите «Оформить возврат», укажите причину. Оператор рассмотрит заявку; после одобрения деньги вернутся тем же способом, которым вы платили.',
  },
  {
    id: 'payment-failed',
    q: 'Оплата не прошла — что делать?',
    a: 'Откройте заказ и нажмите «Оплатить снова» — создастся новая попытка оплаты. Если банк отклоняет карту, попробуйте другую карту или свяжитесь с поддержкой.',
  },
  {
    id: 'promo',
    q: 'Где ввести промокод?',
    a: 'Промокод вводится в корзине или на странице оформления заказа — скидка пересчитается сразу. Один промокод действует на один заказ.',
  },
];

export function createChatStore(db) {
  const threadById = db.prepare('SELECT * FROM chat_threads WHERE id = :id');
  const insertThread = db.prepare(`
    INSERT INTO chat_threads (user_id, guest_token, customer_name, customer_email, status, created_at, updated_at)
    VALUES (:userId, :guestToken, :name, :email, 'open', :createdAt, :updatedAt)
  `);
  const insertMessage = db.prepare('INSERT INTO chat_messages (thread_id, sender, body, created_at, is_read) VALUES (:threadId, :sender, :body, :createdAt, 0)');
  const messageById = db.prepare('SELECT * FROM chat_messages WHERE id = :id');

  function post(threadId, sender, body) {
    const info = insertMessage.run({ threadId, sender, body, createdAt: nowIso() });
    db.prepare('UPDATE chat_threads SET updated_at = :updatedAt, status = :status WHERE id = :id').run({
      updatedAt: nowIso(), status: sender === 'customer' ? 'open' : 'in_progress', id: threadId,
    });
    return messageById.get({ id: Number(info.lastInsertRowid) });
  }

  function cleanBody(body) {
    const text = String(body || '').trim();
    if (!text) throw new ValidationError('Введите сообщение');
    if (text.length > 1000) throw new ValidationError('Сообщение слишком длинное — максимум 1000 символов');
    return text;
  }

  return {
    faq: FAQ_ITEMS,
    getThread(id) {
      return threadById.get({ id }) || null;
    },
    getOrCreateThread({ userId = null, guestToken = null, name = null, email = null } = {}) {
      if (userId) {
        const existing = db.prepare("SELECT * FROM chat_threads WHERE user_id = :userId ORDER BY id DESC LIMIT 1").get({ userId });
        if (existing) return existing;
        const info = insertThread.run({ userId, guestToken: null, name: String(name || '').slice(0, 80) || null, email: String(email || '').slice(0, 120) || null, createdAt: nowIso(), updatedAt: nowIso() });
        return threadById.get({ id: Number(info.lastInsertRowid) });
      }
      if (!guestToken) throw new ValidationError('Не удалось определить посетителя чата');
      const existing = db.prepare('SELECT * FROM chat_threads WHERE guest_token = :guestToken ORDER BY id DESC LIMIT 1').get({ guestToken });
      if (existing) return existing;
      const info = insertThread.run({ userId: null, guestToken, name: String(name || '').slice(0, 80) || null, email: String(email || '').slice(0, 120) || null, createdAt: nowIso(), updatedAt: nowIso() });
      return threadById.get({ id: Number(info.lastInsertRowid) });
    },
    messages(threadId, afterId = 0) {
      return db.prepare('SELECT * FROM chat_messages WHERE thread_id = :threadId AND id > :afterId ORDER BY id').all({ threadId, afterId: Number(afterId) || 0 });
    },
    postCustomerMessage(threadId, body) {
      return post(threadId, 'customer', cleanBody(body));
    },
    postFaq(threadId, faqId) {
      const item = FAQ_ITEMS.find((entry) => entry.id === faqId);
      if (!item) throw new ValidationError('Такого вопроса нет в списке');
      const question = post(threadId, 'customer', item.q);
      const answer = post(threadId, 'bot', item.a);
      return { question, answer };
    },
    postSupportMessage(threadId, body) {
      return post(threadId, 'support', cleanBody(body));
    },
    markCustomerRead(threadId) {
      db.prepare("UPDATE chat_messages SET is_read = 1 WHERE thread_id = :threadId AND sender = 'customer' AND is_read = 0").run({ threadId });
    },
    markSupportRead(threadId) {
      db.prepare("UPDATE chat_messages SET is_read = 1 WHERE thread_id = :threadId AND sender IN ('support', 'bot') AND is_read = 0").run({ threadId });
    },
    threads() {
      return db.prepare(`
        SELECT t.*,
          COALESCE(u.name, t.customer_name, '') AS display_name,
          COALESCE(u.email, t.customer_email, 'Гость') AS display_email,
          (SELECT body FROM chat_messages m WHERE m.thread_id = t.id ORDER BY m.id DESC LIMIT 1) AS last_message,
          (SELECT COUNT(*) FROM chat_messages m WHERE m.thread_id = t.id) AS messages_count,
          (SELECT COUNT(*) FROM chat_messages m WHERE m.thread_id = t.id AND m.sender = 'customer' AND m.is_read = 0) AS unread_count
        FROM chat_threads t LEFT JOIN users u ON u.id = t.user_id
        ORDER BY t.updated_at DESC, t.id DESC
      `).all();
    },
    unreadForAdmin() {
      return Number(db.prepare("SELECT COUNT(*) AS c FROM chat_messages WHERE sender = 'customer' AND is_read = 0").get().c);
    },
    unreadForCustomer(threadId) {
      return Number(db.prepare("SELECT COUNT(*) AS c FROM chat_messages WHERE thread_id = :threadId AND sender IN ('support', 'bot') AND is_read = 0").get({ threadId }).c);
    },
  };
}
