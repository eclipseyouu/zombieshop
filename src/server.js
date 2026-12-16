import 'dotenv/config';
import { loadConfig, createRuntime } from './runtime.js';
import { createApp } from './app.js';
import { seedDatabase } from './seed.js';

const config = loadConfig();
const rt = createRuntime(config);

const productsCount = Number(rt.db.prepare('SELECT COUNT(*) AS c FROM products').get().c);
if (productsCount === 0) {
  seedDatabase(rt.db);
  console.log('[zombieshop] база была пустой — добавлены демо-каталог и пользователи');
}

const app = createApp(rt);
const server = app.listen(config.port, () => {
  console.log(`[zombieshop] магазин запущен: ${config.baseUrl}`);
  console.log(`[zombieshop] платёжный провайдер: ${rt.payments.provider}`);
});

const shutdown = () => {
  server.close(() => {
    try { rt.db.close(); } catch { /* ignore */ }
    process.exit(0);
  });
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
