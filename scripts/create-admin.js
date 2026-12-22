#!/usr/bin/env node
import { createConfig } from '../src/config.js';
import { openDatabase } from '../src/database/connection.js';
import { migrate } from '../src/database/migrate.js';
import { hashPassword, generatePassword } from '../src/utils/crypto.js';
import { isValidEmail, validatePassword } from '../src/utils/validation.js';

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) {
      args[key] = next;
      i += 1;
    } else {
      args[key] = true;
    }
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const email = String(args.email || process.env.ADMIN_EMAIL || '').trim().toLowerCase();
const name = String(args.name || process.env.ADMIN_NAME || 'Администратор').trim().slice(0, 60) || 'Администратор';
let password = String(args.password || process.env.ADMIN_PASSWORD || '');
let generated = false;

if (!email || !isValidEmail(email)) {
  console.error('Укажите корректный email: node scripts/create-admin.js --email admin@example.com [--password <пароль>] [--name <имя>]');
  process.exit(1);
}
if (!password) {
  password = generatePassword(16);
  generated = true;
}
const passwordError = validatePassword(password);
if (passwordError) {
  console.error(passwordError);
  process.exit(1);
}

const config = createConfig();
const db = openDatabase(config.databasePath);
try {
  migrate(db);
  const { UserRepository } = await import('../src/repositories/UserRepository.js');
  const users = new UserRepository(db);
  const existing = users.findByEmail(email);
  if (existing) {
    users.setRole(existing.id, 'admin');
    users.setBlocked(existing.id, false);
    users.updatePassword(existing.id, hashPassword(password));
    console.log(`✓ Пользователь ${email} повышен до администратора, пароль обновлён.`);
  } else {
    users.create({ name, email, passwordHash: hashPassword(password), role: 'admin' });
    console.log(`✓ Создан администратор: ${email}`);
  }
  if (generated) {
    console.log(`  Сгенерированный пароль: ${password}`);
    console.log('  Сохраните его — больше он показан не будет.');
  }
  console.log('  Вход: http://localhost:3000/login → /admin');
} finally {
  db.close();
}
