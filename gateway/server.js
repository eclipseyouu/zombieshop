import 'dotenv/config';
import { createGateway } from './app.js';

const port = Number(process.env.GATEWAY_PORT || 4000);

const settings = {
  apiKey: process.env.MERCHANT_API_KEY || 'zshop_emulator_key',
  webhookSecret: process.env.MERCHANT_WEBHOOK_SECRET || 'zshop_emulator_secret',
  publicBaseUrl: process.env.GATEWAY_PUBLIC_URL || `http://localhost:${port}`,
  webhookUrl: process.env.MERCHANT_WEBHOOK_URL || 'http://localhost:3000/api/payments/webhook',
  webhookDelayMs: Number(process.env.WEBHOOK_DELAY_MS || 700),
  webhookRetryDelaysMs: String(process.env.WEBHOOK_RETRY_DELAYS_MS || '500,1500,3000,6000')
    .split(',').map((value) => Number(value.trim())).filter((value) => Number.isFinite(value)),
  webhookTimeoutMs: Number(process.env.WEBHOOK_TIMEOUT_MS || 3000),
  dataFile: process.env.GATEWAY_DATA_PATH || './data/gateway.json',
  logger: console,
};

const { app } = createGateway(settings);
const server = app.listen(port, () => {
  console.log(`[ZombiePay] тестовый платёжный шлюз запущен: http://localhost:${port}`);
  console.log(`[ZombiePay] вебхуки: ${settings.webhookUrl}`);
});

const shutdown = () => {
  server.close(() => process.exit(0));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
