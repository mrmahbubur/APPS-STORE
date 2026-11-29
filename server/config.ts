import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';

function getCliFlagValue(flags: string[]): string | undefined {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    for (const flag of flags) {
      if (arg === flag && i + 1 < args.length) {
        return args[i + 1];
      }
      if (arg.startsWith(`${flag}=`)) {
        return arg.slice(flag.length + 1);
      }
    }
  }
  return undefined;
}

function parseValidPort(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535) {
    return parsed;
  }
  return undefined;
}

function detectProductionMode(): boolean {
  const args = process.argv.slice(2);
  if (args.includes('--dev') || args.includes('--development')) return false;
  if (args.includes('--prod') || args.includes('--production')) return true;

  const nodeEnv = (process.env.NODE_ENV || '').toLowerCase();
  if (nodeEnv === 'production') return true;
  if (nodeEnv === 'development') return false;

  if (
    process.env.RENDER === 'true' ||
    Boolean(process.env.RENDER_SERVICE_ID) ||
    Boolean(process.env.K_SERVICE) ||
    Boolean(process.env.RAILWAY_ENVIRONMENT)
  ) {
    return true;
  }

  if (
    process.env.npm_lifecycle_event === 'start' &&
    fs.existsSync(path.resolve(process.cwd(), 'dist/index.html'))
  ) {
    return true;
  }

  return false;
}

function parseCsvOrigins(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      try {
        return new URL(entry).origin;
      } catch {
        return entry.replace(/\/+$/, '');
      }
    });
}

const isProduction = detectProductionMode();
const cliPort = parseValidPort(getCliFlagValue(['--port', '-p']));
const envPort =
  !isProduction && process.env.DEFAULT_APP_PORT
    ? parseValidPort(process.env.DEFAULT_APP_PORT)
    : parseValidPort(
        process.env.PORT && process.env.PORT !== process.env.NGINX_PORT
          ? process.env.PORT
          : process.env.DEFAULT_APP_PORT
      );

const appUrlRaw = (process.env.APP_URL || '').trim();
let appUrlOrigin = '';
if (appUrlRaw) {
  try {
    appUrlOrigin = new URL(appUrlRaw).origin;
  } catch {
    appUrlOrigin = '';
  }
}

export const serverConfig = {
  isProduction,
  port: cliPort ?? envPort ?? 3000,
  host: getCliFlagValue(['--host', '-H']) || process.env.HOST || '0.0.0.0',
  appUrl: appUrlRaw,
  appUrlOrigin,
  allowedOrigins: Array.from(
    new Set([
      ...parseCsvOrigins(process.env.ALLOWED_ORIGINS),
      ...(appUrlOrigin ? [appUrlOrigin] : []),
    ])
  ),
  mrsPaymentSecret: (process.env.MRS_PAYMENT_SECRET || '').trim(),
  mrsAdminKey: (process.env.MRS_ADMIN_KEY || '').trim(),
  publishingFeeEnv:
    (process.env.PUBLISHING_FEE_USD || process.env.VITE_PUBLISHING_FEE_USD || '').trim(),
  disableHmr: process.env.DISABLE_HMR || '',
} as const;
