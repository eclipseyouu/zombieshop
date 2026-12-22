#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createConfig, rootDir } from '../src/config.js';

const config = createConfig();
const backupsDir = path.join(rootDir, 'data', 'backups');
fs.mkdirSync(backupsDir, { recursive: true });

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const targets = [
  { label: 'zombieshop', source: config.databasePath },
  { label: 'zombiepay', source: config.zombiePay.databasePath }
];

let created = 0;
for (const target of targets) {
  if (!fs.existsSync(target.source)) {
    console.log(`— ${target.label}: база ${target.source} ещё не создана, пропускаю.`);
    continue;
  }
  const destination = path.join(backupsDir, `${target.label}-${stamp}.db`);
  const source = new DatabaseSync(target.source, { readOnly: true });
  try {
    source.exec(`VACUUM INTO '${destination.replace(/'/g, "''")}'`);
  } finally {
    source.close();
  }
  const size = fs.statSync(destination).size;
  console.log(`✓ ${target.label}: ${path.relative(rootDir, destination)} (${(size / 1024).toFixed(1)} КБ)`);
  created += 1;
}

if (created === 0) {
  console.log('Резервных копий не создано: баз данных пока нет.');
} else {
  console.log(`Готово: ${created} резервная копия в data/backups/.`);
}
