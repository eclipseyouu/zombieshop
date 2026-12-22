import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { rootDir } from '../config.js';

export function openDatabase(databasePath) {
  if (databasePath !== ':memory:') {
    fs.mkdirSync(path.dirname(databasePath), { recursive: true });
  }
  const db = new DatabaseSync(databasePath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  if (databasePath !== ':memory:') {
    try {
      db.exec('PRAGMA journal_mode = WAL;');
      db.exec('PRAGMA synchronous = NORMAL;');
    } catch {
      // WAL may be unavailable on some filesystems; the app still works in journal mode.
    }
  }
  return db;
}

const txState = new WeakMap();

// Re-entrant transaction helper: top-level calls use BEGIN IMMEDIATE, nested calls use savepoints.
export function withTransaction(db, fn) {
  let state = txState.get(db);
  if (!state) {
    state = { depth: 0 };
    txState.set(db, state);
  }
  if (state.depth === 0) {
    db.exec('BEGIN IMMEDIATE');
    state.depth = 1;
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore rollback errors
      }
      throw error;
    } finally {
      state.depth = 0;
    }
  }
  const savepoint = `zmb_sp_${state.depth}`;
  db.exec(`SAVEPOINT ${savepoint}`);
  state.depth += 1;
  try {
    const result = fn();
    db.exec(`RELEASE ${savepoint}`);
    return result;
  } catch (error) {
    try {
      db.exec(`ROLLBACK TO ${savepoint}`);
      db.exec(`RELEASE ${savepoint}`);
    } catch {
      // ignore savepoint rollback errors
    }
    throw error;
  } finally {
    state.depth -= 1;
  }
}

export function nowIso() {
  return new Date().toISOString();
}

export function applySchema(db) {
  const schema = fs.readFileSync(path.join(rootDir, 'src/database/schema.sql'), 'utf8');
  db.exec(schema);
}

export function makeTestDbPath(prefix = 'zombieshop-test') {
  const dir = path.join(rootDir, '.tmp-test');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${prefix}-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
  return file;
}
