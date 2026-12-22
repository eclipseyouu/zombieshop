#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { randomToken } from '../src/utils/crypto.js';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envPath = path.join(rootDir, '.env');
const examplePath = path.join(rootDir, '.env.example');

function ensureEnv() {
  const example = fs.readFileSync(examplePath, 'utf8');
  if (!fs.existsSync(envPath)) {
    const lines = example.split(/\r?\n/).map((line) => {
      if (line.startsWith('SESSION_SECRET=')) return `SESSION_SECRET=${randomToken(32)}`;
      if (line.startsWith('ZOMBIEPAY_API_SECRET=')) return `ZOMBIEPAY_API_SECRET=${randomToken(24)}`;
      if (line.startsWith('ZOMBIEPAY_WEBHOOK_SECRET=')) return `ZOMBIEPAY_WEBHOOK_SECRET=${randomToken(24)}`;
      return line;
    });
    fs.writeFileSync(envPath, lines.join('\n'), 'utf8');
    console.log('✓ Создан .env со случайными секретами.');
    return;
  }
  let content = fs.readFileSync(envPath, 'utf8');
  let changed = false;
  for (const key of ['SESSION_SECRET', 'ZOMBIEPAY_API_SECRET', 'ZOMBIEPAY_WEBHOOK_SECRET']) {
    const re = new RegExp(`^${key}=$`, 'm');
    if (re.test(content)) {
      content = content.replace(re, `${key}=${randomToken(24)}`);
      changed = true;
    }
  }
  if (changed) {
    fs.writeFileSync(envPath, content, 'utf8');
    console.log('✓ В .env заполнены пустые секреты.');
  } else {
    console.log('✓ .env уже настроен.');
  }
}

async function main() {
  ensureEnv();
  for (const dir of ['data', path.join('data', 'backups'), 'logs']) {
    fs.mkdirSync(path.join(rootDir, dir), { recursive: true });
  }
  const { createConfig } = await import('../src/config.js');
  const config = createConfig();
  const { openDatabase } = await import('../src/database/connection.js');
  const { migrate } = await import('../src/database/migrate.js');
  const { seed } = await import('../src/database/seed.js');
  const db = openDatabase(config.databasePath);
  try {
    migrate(db);
    seed(db);
  } finally {
    db.close();
  }
  const { createGatewayApp } = await import('../zombiepay/app.js');
  const { createLogger } = await import('../src/utils/logger.js');
  const gateway = createGatewayApp({ config, logger: createLogger('zombiepay') });
  gateway.db.close();
  console.log('✓ Базы данных магазина и платёжного шлюза готовы.');
  console.log('\nДальше:');
  console.log('  1. npm run create-admin -- --email admin@zombieshop.local --password <пароль>');
  console.log('  2. npm start');
  console.log('     Магазин:  http://localhost:3000');
  console.log('     ZombiePay: http://localhost:4000');
}

main().catch((error) => {
  console.error('Ошибка настройки:', error);
  process.exit(1);
});
