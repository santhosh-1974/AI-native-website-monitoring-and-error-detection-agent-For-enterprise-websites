import pino, { type DestinationStream, type Logger } from 'pino';

export const REDACT_PATHS = [
  'password',
  'passwordHash',
  'token',
  'rawToken',
  'secret',
  'credential',
  'credentials',
  'authorization',
  'cookie',
  'cookies',
  'prompt',
  'pageContent',
  '*.password',
  '*.passwordHash',
  '*.token',
  '*.rawToken',
  '*.secret',
  '*.credential',
  '*.authorization',
  '*.cookie',
  '*.apiKey',
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-csrf-token"]',
  'res.headers["set-cookie"]',
];

export function createLogger(stream?: DestinationStream): Logger {
  const options: pino.LoggerOptions = {
    level: process.env['NODE_ENV'] === 'test' && !stream ? 'silent' : 'info',
    redact: {
      paths: REDACT_PATHS,
      censor: '[REDACTED]',
    },
    base: { service: 'api' },
  };
  return stream ? pino(options, stream) : pino(options);
}
