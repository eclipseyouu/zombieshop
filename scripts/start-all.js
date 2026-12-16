import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const children = [];
let shuttingDown = false;

function pipeLines(stream, prefix, target) {
  let buffer = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    buffer += chunk;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || '';
    for (const line of lines) target.write(`${prefix}${line}\n`);
  });
  stream.on('end', () => {
    if (buffer) target.write(`${prefix}${buffer}\n`);
  });
}

function launch(name, script, extraEnv = {}) {
  const child = spawn(process.execPath, [script], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ...extraEnv },
  });
  const prefix = `[${name}] `;
  pipeLines(child.stdout, prefix, process.stdout);
  pipeLines(child.stderr, prefix, process.stderr);
  child.on('exit', (code, signal) => {
    if (shuttingDown) return;
    console.log(`${prefix}процесс завершился (${signal || code}), останавливаю остальные`);
    shutdown(typeof code === 'number' ? code : 1);
  });
  child.on('error', (error) => {
    console.error(`${prefix}не удалось запустить: ${error.message}`);
    shutdown(1);
  });
  children.push(child);
  return child;
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    if (!child.killed) {
      try { child.kill(); } catch { /* уже завершился */ }
    }
  }
  setTimeout(() => process.exit(code), 300);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

launch('gateway', 'gateway/server.js');
setTimeout(() => {
  if (!shuttingDown) launch('shop', 'src/server.js');
}, 400);
