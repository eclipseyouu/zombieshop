import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TEST_DIR = path.join(ROOT, 'test');
const OUT_FILE = path.join(ROOT, 'docs', 'testing', 'protocol.md');

const files = fs.readdirSync(TEST_DIR).filter((name) => name.endsWith('.test.js')).sort();

function parseTap(output) {
  const tests = [];
  const lines = output.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const match = lines[i].match(/^(not ok|ok) (\d+) - (.+)$/);
    if (!match) continue;
    let duration = null;
    if (lines[i + 1] && lines[i + 1].trim() === '---') {
      for (let j = i + 2; j < lines.length && lines[j].trim() !== '...'; j += 1) {
        const dm = lines[j].match(/^\s+duration_ms:\s*([\d.]+)/);
        if (dm) duration = Number(dm[1]);
      }
    }
    tests.push({ ok: match[1] === 'ok', name: match[3].trim(), duration });
  }
  return tests;
}

function plural(n, one, few, many) {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

const startedAt = new Date();
const results = [];
let totalPassed = 0;
let totalFailed = 0;
let totalDuration = 0;
let hadFailure = false;

for (const file of files) {
  const run = spawnSync(process.execPath, ['--test', '--test-concurrency=1', '--test-reporter=tap', path.join('test', file)], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 300000,
  });
  const tests = parseTap(run.stdout || '');
  if (run.status !== 0) hadFailure = true;
  const passed = tests.filter((t) => t.ok).length;
  const failed = tests.length - passed;
  const duration = tests.reduce((sum, t) => sum + (t.duration || 0), 0);
  totalPassed += passed;
  totalFailed += failed;
  totalDuration += duration;
  results.push({ file, tests, passed, failed, duration, exitCode: run.status });
  process.stdout.write(`${file}: ${passed}/${tests.length} (${duration.toFixed(1)} ms)\n`);
}

const totalTests = totalPassed + totalFailed;
const fmtDuration = (ms) => ms.toFixed(1).replace('.', ',');
const fmtDateTime = (date) => new Intl.DateTimeFormat('ru-RU', {
  dateStyle: 'long', timeStyle: 'medium', timeZone: 'Europe/Moscow',
}).format(date);

const md = [];
md.push('# Протокол тестирования');
md.push('');
md.push('Автоматизированный протокол интеграционного и модульного тестирования ZombieShop. Документ формируется скриптом `scripts/make-protocol.js` командой `npm run protocol` и содержит фактические результаты последнего прогона.');
md.push('');
md.push('## Условия проведения');
md.push('');
md.push('| Параметр | Значение |');
md.push('| --- | --- |');
md.push(`| Дата и время запуска | ${fmtDateTime(startedAt)} (МСК) |`);
md.push(`| Node.js | ${process.version} |`);
md.push(`| Операционная система | ${os.type()} ${os.release()} (${os.arch()}) |`);
md.push('| Команда полного прогона | `npm test` (`node --test --test-concurrency=1 "test/*.test.js"`) |');
md.push('| Тестовый стенд | приложение поднимается на свободных портах, платёжный шлюз ZombiePay Emulator — в том же процессе на отдельном порту, БД SQLite создаётся заново во временном каталоге для каждого теста |');
md.push('| Отчётность | встроенный TAP-репортёр Node.js (`--test-reporter=tap`) |');
md.push('');
md.push('## Сводка по наборам тестов');
md.push('');
md.push('| Набор | Тестов | Пройдено | Провалено | Длительность, мс | Код выхода |');
md.push('| --- | ---: | ---: | ---: | ---: | ---: |');
for (const result of results) {
  md.push(`| \`test/${result.file}\` | ${result.tests.length} | ${result.passed} | ${result.failed} | ${fmtDuration(result.duration)} | ${result.exitCode ?? '—'} |`);
}
md.push(`| **Итого** | **${totalTests}** | **${totalPassed}** | **${totalFailed}** | **${fmtDuration(totalDuration)}** | ${hadFailure ? '**есть ошибки**' : '**0**'} |`);
md.push('');
md.push('## Итог');
md.push('');
if (totalFailed === 0) {
  md.push(`Все ${totalTests} ${plural(totalTests, 'тест', 'теста', 'тестов')} пройдены успешно. Суммарное время выполнения — ${fmtDuration(totalDuration)} мс.`);
} else {
  md.push(`Пройдено ${totalPassed} из ${totalTests}, провалено ${totalFailed}. Требуется анализ и исправление.`);
}
md.push('');
md.push('## Детализация по тестам');
md.push('');
for (const result of results) {
  md.push(`### \`test/${result.file}\``);
  md.push('');
  md.push('| № | Тест | Результат | Время, мс |');
  md.push('| ---: | --- | --- | ---: |');
  result.tests.forEach((t, index) => {
    md.push(`| ${index + 1} | ${t.name.replace(/\|/g, '\\|')} | ${t.ok ? 'Пройден' : '**Провален**'} | ${t.duration == null ? '—' : fmtDuration(t.duration)} |`);
  });
  if (result.tests.length === 0) md.push('| — | Тесты не обнаружены | — | — |');
  md.push('');
}
md.push('## Что покрывают тесты');
md.push('');
md.push('- **Платёжный сценарий (`payment-flow.test.js`)** — полный путь заказа: каталог → корзина → оформление → создание платежа → страница шлюза → оплата картой → вебхук → выдача ключей; повторная оплата после отказа; отмена платежа; сценарии потери вебхука, задержки и дублирования; переиспользование ожидающего платежа.');
md.push('- **Безопасность вебхуков (`webhooks-security.test.js`)** — HMAC-подпись, защита от повторов (replay), допустимое окно метки времени, подделка тела, несовпадение `event_id`, проверка суммы и валюты, конфликты состояний, идемпотентность, CSRF-защита форм, недоступность статуса заказа без токена.');
md.push('- **Возвраты (`refunds.test.js`)** — заявка покупателя, одобрение и отклонение оператором, прямой возврат администратором, разграничение доступа, повторное одобрение и отсутствие двойных возвратов, отсутствие доступа к действиям администратора без входа.');
md.push('- **Адаптеры (`adapters.test.js`)** — контракт адаптера эмулятора и адаптера ЮKassa (через stub-сервер API): заголовки авторизации, `Idempotence-Key`, маппинг ошибок, повторяемость, проверка подписи и перезапрос статуса по API для уведомлений ЮKassa.');
md.push('- **Сайт и магазин (`site.test.js`)** — страницы, SEO-файлы, каталог (фильтры, поиск, сортировка, пагинация), корзина, промокоды, оформление заказа со скидкой, избранное, отзывы только от покупателей, чат поддержки (FAQ, сообщения, ответ оператора), регистрация и вход.');
md.push('');
md.push('## Примечания');
md.push('');
md.push('- Внешние сервисы не используются: тестовый шлюз ZombiePay Emulator и приложение запускаются на свободных портах `127.0.0.1`/`localhost`, таймеры доставки вебхуков сокращены до десятков миллисекунд, база данных для каждого теста создаётся заново из сида и удаляется после завершения.');
md.push('- Тесты выполняются последовательно (`--test-concurrency=1`), чтобы разные наборы не конкурировали за порты и временные файлы.');
md.push('- Протокол отражает состояние кода на момент запуска; после изменений его нужно сформировать заново командой `npm run protocol`.');
md.push('');

fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
fs.writeFileSync(OUT_FILE, md.join('\n'), 'utf8');
process.stdout.write(`\nИтого: ${totalPassed}/${totalTests} пройдено, провалено ${totalFailed}. Протокол: ${path.relative(ROOT, OUT_FILE)}\n`);
process.exit(hadFailure ? 1 : 0);
