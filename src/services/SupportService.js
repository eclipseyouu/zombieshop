import { nowIso } from '../database/connection.js';
import { AppError } from '../utils/errors.js';
import { sanitizeText } from '../utils/validation.js';

export const QUICK_ANSWERS = {
  how_to_get: 'После подтверждения оплаты код появится на странице заказа и в разделе «Мои ключи» личного кабинета. Если заказ оформлен как гость, сохраните ссылку на страницу заказа.',
  payment_failed: 'Если оплата не прошла, откройте страницу заказа и нажмите «Повторить оплату». Если ошибка повторяется или деньги списались, а статус не обновился, напишите оператору.',
  activate: 'Скопируйте код на странице заказа и следуйте инструкции. Если код не активируется, напишите оператору — поможем разобраться.',
  refund: 'Откройте оплаченный заказ и нажмите «Запросить возврат». Администратор рассмотрит заявку, а статус отобразится в личном кабинете.',
  promo: 'Доступны промокоды BRAINS10 (10% от 500 ₽), ZOMBIE500 (−500 ₽ от 2 000 ₽) и SLIME15 (15% от 3 000 ₽).',
  operator: 'Сообщение передано оператору. Ответ появится в этом чате, когда оператор подключится.'
};

export const OPERATOR_ACK = 'Оператор скоро с вами свяжется.';

export class SupportRepository {
  constructor(db) {
    this.db = db;
  }

  createChat({ userId = null, sessionId = null, orderId = null, subject }) {
    const now = nowIso();
    const info = this.db.prepare(`
      INSERT INTO support_chats (user_id, session_id, order_id, subject, status, created_at, updated_at, last_message_at)
      VALUES (?, ?, ?, ?, 'open', ?, ?, ?)
    `).run(userId, sessionId, orderId, subject, now, now, now);
    return this.getChat(Number(info.lastInsertRowid));
  }

  getChat(id) {
    return this.db.prepare(`
      SELECT sc.*, o.order_number, o.public_id AS order_public_id, u.name AS user_name, u.email AS user_email
      FROM support_chats sc
      LEFT JOIN orders o ON o.id = sc.order_id
      LEFT JOIN users u ON u.id = sc.user_id
      WHERE sc.id = ?
    `).get(id) || null;
  }

  listForActor({ userId = null, sessionId = null }) {
    return this.db.prepare(`
      SELECT sc.*, o.order_number,
        (SELECT COUNT(*) FROM support_messages m WHERE m.chat_id = sc.id AND m.sender_type IN ('operator', 'system') AND m.is_read = 0) AS unread,
        (SELECT body FROM support_messages m WHERE m.chat_id = sc.id ORDER BY m.id DESC LIMIT 1) AS last_message
      FROM support_chats sc LEFT JOIN orders o ON o.id = sc.order_id
      WHERE (sc.user_id IS NOT NULL AND sc.user_id = ?) OR (sc.session_id IS NOT NULL AND sc.session_id = ?)
      ORDER BY sc.updated_at DESC, sc.id DESC
    `).all(userId ?? -1, sessionId ?? '');
  }

  listForAdmin({ status = '' } = {}) {
    const where = status ? 'WHERE sc.status = ?' : '';
    const params = status ? [status] : [];
    return this.db.prepare(`
      SELECT sc.*, o.order_number, u.name AS user_name, u.email AS user_email,
        (SELECT COUNT(*) FROM support_messages m WHERE m.chat_id = sc.id AND m.sender_type = 'customer' AND m.is_read = 0) AS unread,
        (SELECT body FROM support_messages m WHERE m.chat_id = sc.id ORDER BY m.id DESC LIMIT 1) AS last_message,
        (SELECT COUNT(*) FROM support_messages m WHERE m.chat_id = sc.id) AS messages_count
      FROM support_chats sc
      LEFT JOIN orders o ON o.id = sc.order_id
      LEFT JOIN users u ON u.id = sc.user_id
      ${where} ORDER BY sc.status = 'open' DESC, sc.updated_at DESC, sc.id DESC
    `).all(...params);
  }

  getMessages(chatId, afterId = 0) {
    return this.db.prepare(`
      SELECT * FROM support_messages WHERE chat_id = ? AND id > ? ORDER BY id
    `).all(chatId, afterId);
  }

  getCustomerReadIds(chatId) {
    return this.db.prepare(`
      SELECT id FROM support_messages WHERE chat_id = ? AND sender_type = 'customer' AND is_read = 1 ORDER BY id
    `).all(chatId).map((row) => row.id);
  }

  hasSystemMessage(chatId, body) {
    return Boolean(this.db.prepare(`
      SELECT 1 FROM support_messages WHERE chat_id = ? AND sender_type = 'system' AND body = ? LIMIT 1
    `).get(chatId, body));
  }

  addMessage({ chatId, senderType, senderUserId = null, body, isRead = 0 }) {
    const now = nowIso();
    const info = this.db.prepare(`
      INSERT INTO support_messages (chat_id, sender_type, sender_user_id, body, is_read, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(chatId, senderType, senderUserId, body, isRead ? 1 : 0, now);
    this.db.prepare('UPDATE support_chats SET updated_at = ?, last_message_at = ? WHERE id = ?').run(now, now, chatId);
    return this.db.prepare('SELECT * FROM support_messages WHERE id = ?').get(Number(info.lastInsertRowid));
  }

  markRead(chatId, senderTypes) {
    for (const type of senderTypes) {
      this.db.prepare('UPDATE support_messages SET is_read = 1 WHERE chat_id = ? AND sender_type = ? AND is_read = 0').run(chatId, type);
    }
  }

  closeChat(chatId) {
    const now = nowIso();
    this.db.prepare("UPDATE support_chats SET status = 'closed', closed_at = ?, updated_at = ? WHERE id = ?").run(now, now, chatId);
  }

  mergeSession(sessionId, userId) {
    this.db.prepare('UPDATE support_chats SET user_id = ?, session_id = NULL WHERE session_id = ? AND user_id IS NULL').run(userId, sessionId);
  }

  countOpen() {
    return this.db.prepare("SELECT COUNT(*) AS count FROM support_chats WHERE status = 'open'").get().count;
  }
}

export class SupportService {
  constructor(db, supportRepository, orderRepository) {
    this.db = db;
    this.repo = supportRepository;
    this.orders = orderRepository;
    this.typing = new Map();
  }

  setTyping(chatId, role, durationMs = 4000) {
    const key = String(chatId);
    const state = this.typing.get(key) || {};
    if (durationMs > 0) state[role] = Date.now() + durationMs;
    else delete state[role];
    if (!state.customer && !state.operator) this.typing.delete(key);
    else this.typing.set(key, state);
  }

  clearTyping(chatId, role) {
    this.setTyping(chatId, role, 0);
  }

  getTyping(chatId) {
    const state = this.typing.get(String(chatId)) || {};
    const now = Date.now();
    return {
      customer: Boolean(state.customer && state.customer > now),
      operator: Boolean(state.operator && state.operator > now)
    };
  }

  markTyping(chatId, req, durationMs = 4000) {
    const chat = this.repo.getChat(chatId);
    if (!chat || !this.canAccess(chat, req)) throw new AppError('CHAT_NOT_FOUND', 'Диалог не найден', 404);
    const role = req.user?.role === 'admin' ? 'operator' : 'customer';
    this.setTyping(chatId, role, durationMs);
    return { role, typing: this.getTyping(chatId) };
  }

  actor(req) {
    return { userId: req.user?.id || null, sessionId: req.sessionId };
  }

  canAccess(chat, req) {
    if (!chat) return false;
    if (req.user?.role === 'admin') return true;
    if (chat.user_id && req.user?.id === chat.user_id) return true;
    return Boolean(chat.session_id && chat.session_id === req.sessionId);
  }

  createChat(req, { message = '', subject = '', quickKey = '', orderPublicId = '' } = {}) {
    const actor = this.actor(req);
    let orderId = null;
    if (orderPublicId) {
      const order = this.orders.findByPublicId(orderPublicId);
      if (order && this.orderAccess(order, req)) orderId = order.id;
    }
    const cleanSubject = sanitizeText(subject, 120) || 'Обращение в поддержку';
    const chat = this.repo.createChat({ ...actor, orderId, subject: cleanSubject });
    let body = sanitizeText(message, 1000);
    if (!body && quickKey) body = QUICK_ANSWERS[quickKey] ? this.questionLabel(quickKey) : 'Здравствуйте! Нужна помощь.';
    if (!body && !quickKey) throw new AppError('EMPTY_MESSAGE', 'Напишите сообщение', 400);
    if (quickKey && QUICK_ANSWERS[quickKey]) {
      this.repo.addMessage({ chatId: chat.id, senderType: 'customer', senderUserId: actor.userId, body: this.questionLabel(quickKey), isRead: 0 });
      this.repo.addMessage({ chatId: chat.id, senderType: 'system', body: QUICK_ANSWERS[quickKey], isRead: 0 });
    } else {
      this.repo.addMessage({ chatId: chat.id, senderType: 'customer', senderUserId: actor.userId, body, isRead: 0 });
      this.repo.addMessage({ chatId: chat.id, senderType: 'system', body: OPERATOR_ACK, isRead: 0 });
    }
    return this.getChatView(chat.id, req);
  }

  questionLabel(key) {
    return {
      how_to_get: 'Как получить товар?',
      payment_failed: 'Не прошла оплата',
      activate: 'Как активировать код?',
      refund: 'Как оформить возврат?',
      promo: 'Есть промокоды?',
      operator: 'Связаться с оператором'
    }[key] || 'Вопрос';
  }

  orderAccess(order, req) {
    if (req.user?.role === 'admin') return true;
    if (order.user_id && req.user?.id === order.user_id) return true;
    return Boolean(order.session_id && order.session_id === req.sessionId);
  }

  getChatView(chatId, req, afterId = 0) {
    const chat = this.repo.getChat(chatId);
    if (!chat || !this.canAccess(chat, req)) {
      throw new AppError('CHAT_NOT_FOUND', 'Диалог не найден', 404);
    }
    const isAdmin = req.user?.role === 'admin';
    this.repo.markRead(chatId, isAdmin ? ['customer'] : ['operator', 'system']);
    const messages = this.repo.getMessages(chatId, afterId);
    return {
      chat,
      messages,
      typing: this.getTyping(chatId),
      readIds: this.repo.getCustomerReadIds(chatId),
      quickAnswers: isAdmin ? null : QUICK_ANSWERS
    };
  }

  listForActor(req) {
    return this.repo.listForActor(this.actor(req));
  }

  addCustomerMessage(chatId, req, { body, quickKey = '' }) {
    const chat = this.repo.getChat(chatId);
    if (!chat || !this.canAccess(chat, req)) throw new AppError('CHAT_NOT_FOUND', 'Диалог не найден', 404);
    if (req.user?.role === 'admin') throw new AppError('FORBIDDEN', 'Используйте ответ оператора', 403);
    if (chat.status === 'closed') throw new AppError('CHAT_CLOSED', 'Обращение закрыто. Создайте новое обращение в чате.', 409);
    const cleanBody = sanitizeText(body, 1000);
    if (!cleanBody) throw new AppError('EMPTY_MESSAGE', 'Введите сообщение', 400);
    const added = [];
    added.push(this.repo.addMessage({ chatId, senderType: 'customer', senderUserId: req.user?.id || null, body: cleanBody, isRead: 0 }));
    if (quickKey && QUICK_ANSWERS[quickKey]) {
      added.push(this.repo.addMessage({ chatId, senderType: 'system', body: QUICK_ANSWERS[quickKey], isRead: 0 }));
    } else if (!this.repo.hasSystemMessage(chatId, OPERATOR_ACK)) {
      added.push(this.repo.addMessage({ chatId, senderType: 'system', body: OPERATOR_ACK, isRead: 0 }));
    }
    return added;
  }

  adminReply(chatId, adminId, body) {
    const chat = this.repo.getChat(chatId);
    if (!chat) throw new AppError('CHAT_NOT_FOUND', 'Диалог не найден', 404);
    if (chat.status === 'closed') throw new AppError('CHAT_CLOSED', 'Диалог закрыт', 409);
    const cleanBody = sanitizeText(body, 1500);
    if (!cleanBody) throw new AppError('EMPTY_MESSAGE', 'Введите сообщение', 400);
    return this.repo.addMessage({ chatId, senderType: 'operator', senderUserId: adminId, body: cleanBody, isRead: 0 });
  }

  closeChat(chatId) {
    const chat = this.repo.getChat(chatId);
    if (!chat) throw new AppError('CHAT_NOT_FOUND', 'Диалог не найден', 404);
    this.repo.closeChat(chatId);
    return this.repo.getChat(chatId);
  }

  mergeSession(sessionId, userId) {
    if (!sessionId || !userId) return;
    this.repo.mergeSession(sessionId, userId);
  }
}
