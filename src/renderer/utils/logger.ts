import { api } from '../api';

let installed = false;

function send(level: 'debug' | 'info' | 'warn' | 'error', scope: string, message: string, detail?: string): void {
  // Logging must never throw or recurse into itself.
  try {
    void api.logs.write({ level, scope, message, detail }).catch(() => undefined);
  } catch {
    /* preload unavailable (tests / browser) */
  }
}

function stringify(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value instanceof Error) return value.stack || value.message;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/**
 * Mirrors renderer warnings/errors and uncaught exceptions into the main-process
 * diagnostic log, so Settings → Logs shows one timeline across both processes.
 */
export function installRendererLogging(): void {
  if (installed) return;
  installed = true;

  const originalWarn = console.warn.bind(console);
  const originalError = console.error.bind(console);

  console.warn = (...args: unknown[]): void => {
    originalWarn(...args);
    send('warn', 'console', args.map(stringify).join(' '));
  };
  console.error = (...args: unknown[]): void => {
    originalError(...args);
    send('error', 'console', args.map(stringify).join(' '));
  };

  window.addEventListener('error', (event) => {
    send(
      'error',
      'window',
      event.message || 'Uncaught error',
      event.error instanceof Error ? event.error.stack : undefined,
    );
  });
  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason;
    send('error', 'window', 'Unhandled promise rejection', reason instanceof Error ? reason.stack : stringify(reason));
  });
}

export function rendererLog(
  level: 'debug' | 'info' | 'warn' | 'error',
  scope: string,
  message: string,
  detail?: string,
): void {
  send(level, scope, message, detail);
}
