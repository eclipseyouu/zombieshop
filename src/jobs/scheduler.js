import { createLogger } from '../utils/logger.js';

export function createScheduler({ orderService, sessions, logger = createLogger('jobs') }) {
  let timers = [];
  let running = false;

  async function tickExpireOrders() {
    if (running) return;
    running = true;
    try {
      const expired = await orderService.expireOverdueOrders();
      if (expired.length) logger.info('orders.expired', { count: expired.length });
    } catch (error) {
      logger.error('orders.expire_failed', { error: error.message });
    } finally {
      running = false;
    }
  }

  function tickCleanupSessions() {
    try {
      const removed = sessions.deleteExpired();
      if (removed) logger.debug('sessions.cleaned', { removed });
    } catch (error) {
      logger.warn('sessions.cleanup_failed', { error: error.message });
    }
  }

  return {
    start({ ordersIntervalMs = 30000, sessionsIntervalMs = 10 * 60 * 1000 } = {}) {
      if (timers.length) return;
      const t1 = setInterval(tickExpireOrders, ordersIntervalMs);
      const t2 = setInterval(tickCleanupSessions, sessionsIntervalMs);
      if (typeof t1.unref === 'function') t1.unref();
      if (typeof t2.unref === 'function') t2.unref();
      timers = [t1, t2];
      tickCleanupSessions();
      tickExpireOrders();
    },
    stop() {
      for (const timer of timers) clearInterval(timer);
      timers = [];
    },
    tickExpireOrders,
    tickCleanupSessions
  };
}
