import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase, applySchema, nowIso } from './connection.js';
import { rootDir } from '../config.js';

const migrationsDir = path.join(rootDir, 'src/database/migrations');

export function migrate(db) {
  applySchema(db);
  db.exec(`CREATE TABLE IF NOT EXISTS migrations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    applied_at TEXT NOT NULL
  );`);
  const files = fs.existsSync(migrationsDir)
    ? fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort()
    : [];
  const applied = new Set(db.prepare('SELECT name FROM migrations').all().map((r) => r.name));
  const insert = db.prepare('INSERT INTO migrations (name, applied_at) VALUES (?, ?)');
  const newlyApplied = [];
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(sql);
      insert.run(file, nowIso());
      db.exec('COMMIT');
      newlyApplied.push(file);
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  // Mark the baseline migration even if schema.sql already created the tables.
  if (!applied.has('001_initial.sql') && files.includes('001_initial.sql') && !newlyApplied.includes('001_initial.sql')) {
    insert.run('001_initial.sql', nowIso());
    newlyApplied.push('001_initial.sql');
  }
  return newlyApplied;
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  const { createConfig } = await import('../config.js');
  const config = createConfig(process.env);
  const db = openDatabase(config.databasePath);
  const applied = migrate(db);
  console.log(applied.length ? `Применены миграции: ${applied.join(', ')}` : 'Миграции уже применены.');
  db.close();
}
