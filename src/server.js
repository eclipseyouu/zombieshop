import { createConfig } from './config.js';
import { createApp } from './app.js';
import { createLogger } from './utils/logger.js';
import { createScheduler } from './jobs/scheduler.js';

const config = createConfig(process.env);
const logger = createLogger('zombieshop');
const { app, services, db } = createApp({ config, logger });
const scheduler = createScheduler({ orderService: services.orderService, sessions: services.sessionsRepo, logger });
scheduler.start();

const server = app.listen(config.port, () => {
  logger.info('server.started', {
    url: config.appUrl,
    port: config.port,
    provider: config.paymentProvider,
    gateway: config.zombiePay.url,
    deliveryMode: config.deliveryMode,
    nodeEnv: config.nodeEnv
  });
});

function shutdown(signal) {
  logger.info('server.stopping', { signal });
  scheduler.stop();
  server.close(() => {
    try { db.close(); } catch { /* ignore */ }
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 5000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
