import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { marked } from 'marked';
import { ROOT_DIR } from '../runtime.js';

export const DOC_ENTRIES = [
  {
    slug: 'architecture',
    title: 'Архитектура и запуск',
    summary: 'Структура проекта, стек, запуск магазина и шлюза, учётные данные демо-стенда.',
    file: 'README.md',
  },
  {
    slug: 'integration',
    title: 'Интеграция с платёжным шлюзом',
    summary: 'Диаграмма последовательности, форматы запросов, подписи вебхуков, идемпотентность, сверка, возвраты и тестовые карты.',
    file: 'docs/integration.md',
  },
  {
    slug: 'testing',
    title: 'Протокол тестирования',
    summary: 'Автоматически сформированный протокол прогона интеграционных тестов платёжного модуля и магазина.',
    file: 'docs/testing/protocol.md',
  },
  {
    slug: 'debug-report',
    title: 'Отчёт об отладке',
    summary: 'Журнал реальных проблем, найденных при отладке, их причин и исправлений.',
    file: 'docs/debug-report.md',
  },
  {
    slug: 'interface',
    title: 'Интерфейс и дизайн-система',
    summary: 'Токены темы, типографика, компоненты, доступность и адаптивность интерфейса ZombieShop.',
    file: 'docs/interface.md',
  },
];

export function buildDocsRouter() {
  const router = express.Router();
  const rootDir = ROOT_DIR;

  function loadDoc(entry) {
    const filePath = path.join(rootDir, entry.file);
    if (!fs.existsSync(filePath)) return null;
    const markdown = fs.readFileSync(filePath, 'utf8');
    const html = marked.parse(markdown, { gfm: true, breaks: false, async: false });
    return { markdown, html };
  }

  router.get('/', (req, res) => {
    const docs = DOC_ENTRIES.map((entry) => ({ ...entry, available: fs.existsSync(path.join(rootDir, entry.file)) }));
    res.render('docs', { title: 'Документация', description: 'Документация ZombieShop: архитектура, интеграция с платёжным шлюзом, тестирование и отладка.', docs });
  });

  router.get('/:slug', (req, res, next) => {
    const entry = DOC_ENTRIES.find((item) => item.slug === req.params.slug);
    if (!entry) return next();
    const doc = loadDoc(entry);
    const docs = DOC_ENTRIES.map((item) => ({ ...item, available: fs.existsSync(path.join(rootDir, item.file)) }));
    res.render('doc', {
      title: `${entry.title} — документация ZombieShop`,
      description: entry.summary,
      entry,
      docs,
      html: doc ? doc.html : null,
    });
  });

  return router;
}
