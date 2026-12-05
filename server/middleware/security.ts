import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import { serverConfig } from '../config.ts';
import {
  BUILTIN_APP_IDS,
  DEVICE_MOBILE_HEADER,
  DEVICE_PLATFORM_HEADER,
} from '../../shared/store-metadata.ts';
import type { AppItem, DeveloperSubmission } from '../../shared/types.ts';

const BUILTIN_ID_SET = new Set<string>(BUILTIN_APP_IDS);

export function enforceHttpsInProduction(req: Request, res: Response, next: NextFunction) {
  if (!serverConfig.isProduction || req.path === '/api/health') {
    return next();
  }
  const forwardedProto = req.headers['x-forwarded-proto'];
  const proto = Array.isArray(forwardedProto) ? forwardedProto[0] : forwardedProto;
  if (typeof proto === 'string' && proto.split(',')[0].trim().toLowerCase() === 'http') {
    const host = req.headers.host;
    if (host) {
      return res.redirect(301, `https://${host}${req.originalUrl}`);
    }
  }
  return next();
}

export const securityHeadersMiddleware = helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: [
        "'self'",
        "'unsafe-inline'",
        'https://www.googletagmanager.com',
        'https://*.googletagmanager.com',
        'https://www.google-analytics.com',
      ],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
      fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
      imgSrc: [
        "'self'",
        'data:',
        'blob:',
        'https:',
      ],
      connectSrc: [
        "'self'",
        'https://bsc-dataseed.binance.org',
        'https://bsc-rpc.publicnode.com',
        'https://bsc-dataseed1.defibit.io',
        'https://gravatar.com',
        'https://*.gravatar.com',
        'https://www.googletagmanager.com',
        'https://*.googletagmanager.com',
        'https://www.google-analytics.com',
        'https://*.google-analytics.com',
        'https://*.analytics.google.com',
        'https://stats.g.doubleclick.net',
        'https://www.google.com',
      ],
      frameSrc: [
        "'self'",
        'https://www.googletagmanager.com',
        'https://*.googletagmanager.com',
      ],
      frameAncestors: ["'self'", 'https:'],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      upgradeInsecureRequests: null,
    },
  },
  // Allow embedding inside AI Studio preview iframe while retaining other hardening headers
  frameguard: false,
  crossOriginEmbedderPolicy: false,
  crossOriginOpenerPolicy: false,
  crossOriginResourcePolicy: { policy: 'cross-origin' },
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  xContentTypeOptions: true,
  hsts: serverConfig.isProduction
    ? { maxAge: 31536000, includeSubDomains: true }
    : false,
});

function isAllowedApiOrigin(origin: string, req: Request): boolean {
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }

  if (serverConfig.allowedOrigins.includes(parsed.origin)) {
    return true;
  }

  const secFetchSite = req.headers['sec-fetch-site'];
  if (secFetchSite === 'same-origin') {
    return true;
  }

  const candidateHostHeaders = [
    req.headers['x-forwarded-host'],
    req.headers.host,
  ];
  for (const rawHeader of candidateHostHeaders) {
    const first = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader || '';
    const cleanHost = first.split(',')[0].trim().toLowerCase();
    if (cleanHost && parsed.host.toLowerCase() === cleanHost) {
      return true;
    }
  }

  if (!serverConfig.isProduction) {
    if (
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === '[::1]'
    ) {
      return true;
    }
  }

  return false;
}

export function restrictedCorsMiddleware(req: Request, res: Response, next: NextFunction) {
  const originHeader = req.headers.origin;
  const origin = Array.isArray(originHeader) ? originHeader[0] : originHeader;

  res.setHeader(
    'Access-Control-Expose-Headers',
    `${DEVICE_PLATFORM_HEADER}, ${DEVICE_MOBILE_HEADER}`
  );

  if (!origin) {
    return next();
  }

  if (!isAllowedApiOrigin(origin, req)) {
    return res.status(403).json({
      success: false,
      message: 'Cross-origin request blocked by CORS policy.',
    });
  }

  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    `Content-Type, Authorization, X-Admin-Key, X-Payment-Token, X-Tx-Hash, X-Payment-Method, X-Platform, X-File-Name, ${DEVICE_PLATFORM_HEADER}, ${DEVICE_MOBILE_HEADER}`
  );

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  return next();
}

export const apiRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 180,
  standardHeaders: true,
  legacyHeaders: false,
  validate: { xForwardedForHeader: false },
  message: {
    success: false,
    message: 'Too many requests. Please wait a moment and try again.',
  },
});

export const publishRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 25,
  standardHeaders: true,
  legacyHeaders: false,
  validate: { xForwardedForHeader: false },
  message: {
    success: false,
    message: 'Too many publishing requests from this address. Please try again later.',
  },
});

export const writeRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  validate: { xForwardedForHeader: false },
  message: {
    success: false,
    message: 'Too many submissions. Please try again later.',
  },
});

export function isAdminAuthorized(req: Request): boolean {
  const configuredKey = serverConfig.mrsAdminKey;
  if (!configuredKey || configuredKey.length < 16) {
    return false;
  }

  const authHeader = req.headers.authorization;
  const bearer =
    typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
      ? authHeader.slice(7).trim()
      : '';
  const headerKey =
    typeof req.headers['x-admin-key'] === 'string' ? req.headers['x-admin-key'].trim() : '';
  const supplied = bearer || headerKey;
  if (!supplied) return false;

  const suppliedBuf = Buffer.from(supplied, 'utf-8');
  const expectedBuf = Buffer.from(configuredKey, 'utf-8');
  return (
    suppliedBuf.length === expectedBuf.length &&
    crypto.timingSafeEqual(suppliedBuf, expectedBuf)
  );
}

export function maskEmailAddress(email: string): string {
  const clean = String(email || '').trim();
  const atIdx = clean.indexOf('@');
  if (atIdx <= 0) return 'Verified Owner';
  const local = clean.slice(0, atIdx);
  const domain = clean.slice(atIdx + 1);
  const prefix = local.slice(0, Math.min(2, local.length));
  return `${prefix}***@${domain}`;
}

export function maskTransactionReference(ref: string | undefined): string | undefined {
  const clean = String(ref || '').trim();
  if (!clean) return undefined;
  if (clean.length <= 12) return `${clean.slice(0, 3)}***${clean.slice(-2)}`;
  return `${clean.slice(0, 8)}...${clean.slice(-6)}`;
}

export function sanitizeSubmissionForPublic(sub: DeveloperSubmission): DeveloperSubmission {
  return {
    ...sub,
    developerEmail: maskEmailAddress(sub.developerEmail),
    targetAdminEmail: '',
    paymentDetails: {
      cryptoNetwork: sub.paymentDetails?.cryptoNetwork,
      cryptoTxHash: maskTransactionReference(sub.paymentDetails?.cryptoTxHash),
    },
  };
}

export function sanitizeAppForPublic(app: AppItem): AppItem {
  if (BUILTIN_ID_SET.has(app.id)) {
    return app;
  }
  return {
    ...app,
    developerEmail: maskEmailAddress(app.developerEmail),
  };
}

export function logSecurityEvent(event: string, details: Record<string, unknown> = {}) {
  const safePayload = {
    ts: new Date().toISOString(),
    event,
    ...details,
  };
  console.info('[MRS-SECURITY]', JSON.stringify(safePayload));
}
