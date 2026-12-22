import { createConfig } from '../src/config.js';
import { createLogger } from '../src/utils/logger.js';
import { createGatewayApp } from './app.js';

const config = createConfig(process.env);
const logger = createLogger('zombiepay');

const { app, service, db } = createGatewayApp({ config, logger });
const stopWorker = service.startWorker(250);
const server = app.listen(config.zombiePay.port, () => {
  logger.info('gateway.started', {
    port: config.zombiePay.port,
    url: config.zombiePay.url,
    webhookUrl: config.zombiePay.webhookUrl
  });
});

function shutdown(signal) {
  logger.info('gateway.stopping', { signal });
  stopWorker();
  server.close(() => {
    try { db.close(); } catch { /* ignore */ }
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 5000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
