const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

export function createLogger(scope = 'app', minLevel = process.env.LOG_LEVEL || 'info') {
  const threshold = LEVELS[minLevel] ?? LEVELS.info;
  const write = (level, message, meta) => {
    if ((LEVELS[level] ?? 20) < threshold) return;
    const line = JSON.stringify({
      time: new Date().toISOString(),
      level,
      scope,
      message,
      ...(meta ? { meta } : {})
    });
    if (level === 'error') console.error(line);
    else if (level === 'warn') console.warn(line);
    else console.log(line);
  };
  return {
    debug: (m, meta) => write('debug', m, meta),
    info: (m, meta) => write('info', m, meta),
    warn: (m, meta) => write('warn', m, meta),
    error: (m, meta) => write('error', m, meta)
  };
}
