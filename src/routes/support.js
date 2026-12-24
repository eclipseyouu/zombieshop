import express from 'express';
import { AppError } from '../utils/errors.js';
import { setFlash } from '../middleware/flash.js';
import { QUICK_ANSWERS } from '../services/SupportService.js';

const QUICK_LABELS = {
  how_to_get: 'Как получить товар?',
  payment_failed: 'Не прошла оплата',
  activate: 'Как активировать код?',
  refund: 'Как оформить возврат?',
  promo: 'Есть промокоды?',
  operator: 'Связаться с оператором'
};

function asyncSafe(handler) {
  return (req, res, next) => {
    try {
      const result = handler(req, res, next);
      if (result && typeof result.catch === 'function') result.catch(next);
    } catch (error) {
      next(error);
    }
  };
}

export function createSupportRouter({ services, config }) {
  const router = express.Router();
  const { supportService, orderService } = services;

  router.use(['/support', '/api/support'], (req, res, next) => {
    if (!config.supportEnabled) {
      if (req.path.startsWith('/api/')) return res.status(404).json({ success: false, error: { code: 'SUPPORT_DISABLED', message: 'Поддержка отключена' } });
      return next(new AppError('SUPPORT_DISABLED', 'Раздел поддержки временно отключён', 404));
    }
    return next();
  });

  router.get('/support', (req, res) => {
    const chats = supportService.listForActor(req);
    let activeChat = null;
    let loadError = null;
    const chatId = Number(req.query.chat);
    if (Number.isInteger(chatId) && chatId > 0) {
      try {
        activeChat = supportService.getChatView(chatId, req);
      } catch (error) {
        loadError = error instanceof AppError ? error.message : 'Не удалось открыть диалог';
      }
    }
    const orderPublicId = String(req.query.order || '');
    res.render('support/index', {
      title: 'Поддержка — ZombieShop',
      metaDescription: 'Задайте вопрос поддержке ZombieShop: выдача кодов, оплата, возвраты.',
      chats,
      activeChat,
      loadError,
      orderPublicId,
      quickEntries: Object.entries(QUICK_ANSWERS).map(([key, answer]) => ({ key, label: QUICK_LABELS[key] || key, answer })),
      pageClass: 'page-support'
    });
  });

  router.post('/support/chats', (req, res, next) => {
    try {
      const view = supportService.createChat(req, {
        message: req.body?.message,
        subject: req.body?.subject,
        quickKey: req.body?.quickKey,
        orderPublicId: req.body?.orderPublicId
      });
      setFlash(res, 'success', 'Обращение создано. Ответ появится в этом диалоге.');
      res.redirect(`/support?chat=${view.chat.id}`);
    } catch (error) {
      if (error instanceof AppError) {
        setFlash(res, error.message, 'error');
        res.redirect(req.body?.orderPublicId ? `/support?order=${encodeURIComponent(req.body.orderPublicId)}` : '/support');
        return;
      }
      next(error);
    }
  });

  router.post('/support/chats/:id/messages', (req, res, next) => {
    try {
      supportService.addCustomerMessage(Number(req.params.id), req, { body: req.body?.body, quickKey: req.body?.quickKey || '' });
      res.redirect(`/support?chat=${encodeURIComponent(req.params.id)}`);
    } catch (error) {
      if (error instanceof AppError) {
        setFlash(res, error.message, 'error');
        res.redirect('/support');
        return;
      }
      next(error);
    }
  });

  router.get('/api/support/chats', asyncSafe((req, res) => {
    const chats = supportService.listForActor(req);
    res.json({ success: true, chats });
  }));

  router.post('/api/support/chats', asyncSafe((req, res) => {
    const view = supportService.createChat(req, {
      message: req.body?.message,
      subject: req.body?.subject || 'Чат с сайта',
      quickKey: req.body?.quickKey || '',
      orderPublicId: req.body?.orderPublicId || ''
    });
    res.status(201).json({
      success: true,
      chat: { id: view.chat.id, status: view.chat.status, subject: view.chat.subject },
      messages: view.messages,
      typing: view.typing
    });
  }));

  router.get('/api/support/chats/:id/messages', asyncSafe((req, res) => {
    const view = supportService.getChatView(Number(req.params.id), req, Number(req.query.after) || 0);
    res.json({
      success: true,
      chat: { id: view.chat.id, status: view.chat.status, subject: view.chat.subject },
      messages: view.messages,
      typing: view.typing,
      readIds: view.readIds
    });
  }));

  router.post('/api/support/chats/:id/messages', asyncSafe((req, res) => {
    const added = supportService.addCustomerMessage(Number(req.params.id), req, { body: req.body?.body, quickKey: req.body?.quickKey || '' });
    res.status(201).json({ success: true, messages: added });
  }));

  router.post('/api/support/chats/:id/typing', asyncSafe((req, res) => {
    const result = supportService.markTyping(Number(req.params.id), req);
    res.json({ success: true, typing: result.typing, role: result.role });
  }));

  return router;
}
