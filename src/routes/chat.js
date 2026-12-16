import express from 'express';
import { FAQ_ITEMS } from '../store/chat.js';
import { formatTime } from '../lib/format.js';
import { ValidationError } from '../lib/errors.js';

const GUEST_TOKEN_RE = /^[a-zA-Z0-9_-]{16,64}$/;

function toPublicMessage(message) {
  return { id: message.id, sender: message.sender, body: message.body, createdAt: message.created_at, time: formatTime(message.created_at) };
}

export function buildChatRouter(rt) {
  const router = express.Router();

  function resolveThread(req) {
    if (req.user) return rt.chat.getOrCreateThread({ userId: req.user.id, name: req.user.name, email: req.user.email });
    const guestToken = String(req.get('x-chat-token') || (req.body && req.body.chatToken) || '').trim();
    if (!GUEST_TOKEN_RE.test(guestToken)) throw new ValidationError('Не удалось определить посетителя чата — обновите страницу');
    return rt.chat.getOrCreateThread({ guestToken });
  }

  router.get('/api/chat/faq', (req, res) => {
    res.json({ ok: true, items: FAQ_ITEMS.map(({ id, q }) => ({ id, q })) });
  });

  router.get('/api/chat/messages', (req, res) => {
    const thread = resolveThread(req);
    const after = Number(req.query.after) || 0;
    const messages = rt.chat.messages(thread.id, after);
    rt.chat.markSupportRead(thread.id);
    res.json({
      ok: true,
      threadId: thread.id,
      messages: messages.map(toPublicMessage),
      authenticated: Boolean(req.user),
    });
  });

  router.post('/api/chat/messages', (req, res) => {
    const thread = resolveThread(req);
    const message = rt.chat.postCustomerMessage(thread.id, req.body && req.body.body);
    res.json({ ok: true, threadId: thread.id, message: toPublicMessage(message) });
  });

  router.post('/api/chat/faq', (req, res) => {
    const thread = resolveThread(req);
    const { question, answer } = rt.chat.postFaq(thread.id, String((req.body && req.body.faqId) || ''));
    res.json({ ok: true, threadId: thread.id, messages: [toPublicMessage(question), toPublicMessage(answer)] });
  });

  return router;
}
