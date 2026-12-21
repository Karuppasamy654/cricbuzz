function writeLog(level, msg, meta = {}) {
  if (process.env.NODE_ENV === 'test' && level === 'debug') return;
  const line = JSON.stringify({
    level,
    msg,
    ts: new Date().toISOString(),
    ...meta
  });
  if (level === 'error') {
    process.stderr.write(line + '\n');
  } else {
    process.stdout.write(line + '\n');
  }
}

export const logger = {
  info: (msg, meta) => writeLog('info', msg, meta),
  warn: (msg, meta) => writeLog('warn', msg, meta),
  error: (msg, meta) => writeLog('error', msg, meta),
  debug: (msg, meta) => writeLog('debug', msg, meta)
};
