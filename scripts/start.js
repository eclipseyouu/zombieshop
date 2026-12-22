#!/usr/bin/env node
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const isWindows = process.platform === 'win32';

function startProcess(name, script, color) {
  const child = spawn(process.execPath, [script], {
    cwd: rootDir,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });
  const prefix = `\x1b[${color}m[${name}]\x1b[0m`;
  const pipe = (stream, target) => {
    let buffer = '';
    stream.on('data', (chunk) => {
      buffer += chunk.toString();
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (line.trim()) target.write(`${prefix} ${line}\n`);
      }
    });
    stream.on('end', () => {
      if (buffer.trim()) target.write(`${prefix} ${buffer}\n`);
    });
  };
  pipe(child.stdout, process.stdout);
  pipe(child.stderr, process.stderr);
  child.on('exit', (code, signal) => {
    if (!shuttingDown) {
      process.stdout.write(`${prefix} завершился (code=${code}, signal=${signal}). Останавливаю второй процесс…\n`);
      shutdown(code ?? 1);
    }
  });
  return child;
}

const children = [];
let shuttingDown = false;

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    if (!child.killed) {
      try {
        if (isWindows) child.kill();
        else child.kill('SIGTERM');
      } catch { /* ignore */ }
    }
  }
  setTimeout(() => process.exit(code), 600).unref();
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

children.push(startProcess('zombiepay', path.join('zombiepay', 'server.js'), '35'));
children.push(startProcess('shop', path.join('src', 'server.js'), '32'));
