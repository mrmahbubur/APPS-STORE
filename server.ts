import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { serverConfig } from './server/config.ts';
import { AppDatabase } from './server/db.ts';
import {
  apiRateLimiter,
  enforceHttpsInProduction,
  isAdminAuthorized,
  logSecurityEvent,
  publishRateLimiter,
  restrictedCorsMiddleware,
  sanitizeAppForPublic,
  sanitizeSubmissionForPublic,
  securityHeadersMiddleware,
  writeRateLimiter,
} from './server/middleware/security.ts';
import {
  createReviewBodySchema,
  parseWithSchema,
  publishSubmitBodySchema,
  verifyPaymentBodySchema,
} from './server/middleware/validation.ts';
import {
  checkBscRpcHealth,
  fetchGravatarProfileByHandle,
  inspectPackageBinary,
  issuePaymentVerificationToken,
  verifyBscUsdtPayment,
  verifyExternalApkUrl,
  verifyPaymentVerificationToken,
} from './server/publish-service.ts';
import {
  buildRobotsTxt,
  buildSitemapXml,
  injectSeoIntoHtml,
  resolveRequestOrigin,
} from './server/seo.ts';

import {
  SUPPORTED_PACKAGE_EXTENSIONS,
  filterCatalogApps,
  getBuiltinPackageFile,
  getPackageExtension,
  getPackageMimeType,
} from './shared/package-utils.ts';
import {
  DEVICE_MOBILE_HEADER,
  DEVICE_PLATFORM_HEADER,
  getDefaultReviewDeviceLabel,
  getPublishingFeeLabels,
  getPublishingFeeUsd,
  groupSponsorsForSpotlight,
  parseSecChUaMobile,
  pickContextualSponsor,
  resolveDeviceContext,
} from './shared/store-metadata.ts';
import type { SponsorGroupingOptions } from './shared/types.ts';

function readHeaderString(req: Request, name: string): string | undefined {
  const value = req.headers[name.toLowerCase()];
  if (Array.isArray(value)) return value[0];
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function getRequestSponsorGroupingOptions(req: Request): SponsorGroupingOptions {
  const { tab, platform, device, preferredDevice } = req.query;
  return {
    tab: typeof tab === 'string' ? tab : undefined,
    platform: typeof platform === 'string' ? platform : undefined,
    preferredDevice:
      typeof device === 'string'
        ? device
        : typeof preferredDevice === 'string'
        ? preferredDevice
        : undefined,
    headerDevice: readHeaderString(req, DEVICE_PLATFORM_HEADER),
    headerMobile: readHeaderString(req, DEVICE_MOBILE_HEADER),
    chPlatform: readHeaderString(req, 'sec-ch-ua-platform'),
    chMobile: readHeaderString(req, 'sec-ch-ua-mobile'),
    userAgent: readHeaderString(req, 'user-agent'),
  };
}

const app = express();
const { isProduction, port: PORT, host: HOST } = serverConfig;

app.set('trust proxy', 1);
app.disable('x-powered-by');

// Security headers, HTTPS enforcement, body limits & CORS
app.use(enforceHttpsInProduction);
app.use(securityHeadersMiddleware);
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));

app.use((_req, res, next) => {
  res.setHeader('Accept-CH', 'Sec-CH-UA-Platform, Sec-CH-UA-Mobile');
  next();
});

app.use('/api', restrictedCorsMiddleware);
app.use('/api', apiRateLimiter);

app.use('/api', (req: Request, res: Response, next: NextFunction) => {
  const ctx = getRequestSponsorGroupingOptions(req);
  const resolvedDevice = resolveDeviceContext(ctx);
  const resolvedMobile =
    parseSecChUaMobile(ctx.headerMobile) ??
    parseSecChUaMobile(ctx.chMobile) ??
    resolvedDevice === 'Android';

  res.locals.deviceGroupingOptions = ctx;
  res.locals.resolvedDevice = resolvedDevice;
  res.locals.resolvedMobile = resolvedMobile;

  res.setHeader('Cache-Control', 'no-store');
  res.setHeader(DEVICE_PLATFORM_HEADER, resolvedDevice);
  res.setHeader(DEVICE_MOBILE_HEADER, resolvedMobile ? '?1' : '?0');
  next();
});

// API Routes

// 1. Get apps catalog (exclusively genuine M R S apps)
app.get('/api/apps', (req: Request, res: Response) => {
  const { search, category, platform, sort, sortBy } = req.query;
  const rawSort =
    typeof sortBy === 'string'
      ? sortBy
      : typeof sort === 'string'
      ? sort
      : undefined;

  const apps = filterCatalogApps(AppDatabase.getAllApps(), {
    category: typeof category === 'string' ? category : undefined,
    platform: typeof platform === 'string' ? platform : undefined,
    search: typeof search === 'string' ? search : undefined,
    sortBy: rawSort,
  });

  const adminAuthorized = isAdminAuthorized(req);
  const responseApps = adminAuthorized ? apps : apps.map(sanitizeAppForPublic);

  res.setHeader('Cache-Control', 'public, max-age=5, stale-while-revalidate=30');
  res.json({
    success: true,
    total: responseApps.length,
    apps: responseApps,
  });
});

// Static route for direct APK & Windows package files with strict download & MIME headers
app.use('/apks', express.static(path.resolve(process.cwd(), 'public/apks'), {
  maxAge: '1d',
  setHeaders: (res, filePath) => {
    res.setHeader('Content-Type', getPackageMimeType(filePath));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `attachment; filename="${path.basename(filePath)}"`);
  }
}));

// Static route for uploaded app icons (image MIME enforcement, never executed as HTML/JS)
app.use('/assets/uploads', express.static(path.resolve(process.cwd(), 'public/assets/uploads'), {
  maxAge: '7d',
  setHeaders: (res, filePath) => {
    const ext = path.extname(filePath).toLowerCase();
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (ext !== '.png' && ext !== '.jpg' && ext !== '.jpeg' && ext !== '.webp') {
      res.setHeader('Content-Disposition', `attachment; filename="${path.basename(filePath)}"`);
    }
  }
}));

// 2. Direct download handling - streams APK directly from server storage
app.get('/api/download/:id', (req: Request, res: Response) => {
  const appItem = AppDatabase.getAppById(req.params.id);
  if (!appItem) {
    return res.status(404).send('Application package not found.');
  }

  const recordDownload = () => {
    if (req.method !== 'HEAD') {
      AppDatabase.incrementDownload(appItem.id);
    }
  };

  const builtinPackageFile = getBuiltinPackageFile(appItem.id);
  if (builtinPackageFile) {
    const filePath = path.resolve(process.cwd(), 'public/apks', builtinPackageFile);
    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      recordDownload();
      res.setHeader('Content-Type', getPackageMimeType(appItem.fileName || filePath));
      res.setHeader('Content-Disposition', `attachment; filename="${appItem.fileName}"`);
      return res.sendFile(filePath, { cacheControl: false });
    }
  }

  // Serve developer-uploaded local packages stored inside public/apks/
  if (appItem.localApkPath && appItem.localApkPath.startsWith('/apks/')) {
    const safeRel = appItem.localApkPath.replace(/^\/apks\//, '').replace(/\.\./g, '');
    const apksRoot = path.resolve(process.cwd(), 'public/apks');
    const filePath = path.resolve(apksRoot, safeRel);
    if (
      (filePath.startsWith(apksRoot + path.sep) || filePath === apksRoot) &&
      fs.existsSync(filePath) &&
      fs.statSync(filePath).isFile()
    ) {
      recordDownload();
      res.setHeader('Content-Type', getPackageMimeType(appItem.fileName || filePath));
      res.setHeader('Content-Disposition', `attachment; filename="${appItem.fileName}"`);
      return res.sendFile(filePath, { cacheControl: false });
    }
  }

  // External HTTPS fallback only if it is a safe absolute HTTP(S) URL
  if (
    appItem.directDownloadUrl &&
    (appItem.directDownloadUrl.startsWith('https://') || appItem.directDownloadUrl.startsWith('http://'))
  ) {
    recordDownload();
    return res.redirect(302, appItem.directDownloadUrl);
  }

  return res.status(404).send('Application package binary not found on server storage.');
});

// Direct package download route by filename
app.get('/download/:filename', (req: Request, res: Response) => {
  const safeName = path.basename(req.params.filename);
  const filePath = path.resolve(process.cwd(), 'public/apks', safeName);
  if (fs.existsSync(filePath)) {
    res.setHeader('Content-Type', getPackageMimeType(safeName));
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    return res.sendFile(filePath);
  }
  return res.status(404).send('Application package file not found.');
});

// 3. Real Inbuilt App Publishing Pipeline: Details -> Payment Verification -> Binary Upload -> Publish Live

// 3a-0. Lookup optional Gravatar profile for app owner
app.get('/api/publish/gravatar/:handle', async (req: Request, res: Response) => {
  const result = await fetchGravatarProfileByHandle(req.params.handle || '');
  if (!result.success) {
    return res.status(404).json({ success: false, message: result.message });
  }
  return res.json({ success: true, profile: result.profile });
});

// 3a-1. Real Payment Verification Gate (USDT BEP-20 On-Chain or Binance Pay Order Record)
app.post('/api/publish/verify-payment', publishRateLimiter, async (req: Request, res: Response) => {
  try {
    const parsedBody = parseWithSchema(verifyPaymentBodySchema, req.body);
    if (!parsedBody.success) {
      return res.status(400).json({
        success: false,
        verified: false,
        message: parsedBody.message,
      });
    }

    const { feeUsd: activeFeeUsd, exactUsd: activeFeeExactUsd } = getPublishingFeeLabels(
      AppDatabase.getSiteMeta()
    );
    const { paymentMethod, txHash, appDetails } = parsedBody.data;
    const cleanTx = txHash.trim();

    if (AppDatabase.isPaymentProofUsed(cleanTx)) {
      logSecurityEvent('payment_replay_rejected', { paymentMethod });
      return res.status(409).json({
        success: false,
        message: 'This transaction hash / order ID has already been redeemed for a prior submission.',
      });
    }

    if (paymentMethod === 'USDT (BEP-20)') {
      const check = await verifyBscUsdtPayment(cleanTx, activeFeeUsd);
      if (!check.verified) {
        logSecurityEvent('bep20_verification_failed', { reason: check.message });
        return res.status(400).json({
          success: false,
          verified: false,
          message: check.message,
        });
      }

      const token = issuePaymentVerificationToken({
        txHash: cleanTx,
        paymentMethod,
        amountPaidUsd: check.amountPaidUsd || activeFeeUsd,
        fromAddress: check.fromAddress,
        blockNumber: check.blockNumber,
        confirmations: check.confirmations,
        explorerUrl: check.explorerUrl,
        issuedAt: Date.now(),
      });

      logSecurityEvent('bep20_verification_succeeded', {
        amountPaidUsd: check.amountPaidUsd,
        blockNumber: check.blockNumber,
      });

      return res.json({
        success: true,
        verified: true,
        verificationToken: token,
        verification: check,
        message: check.message,
      });
    }

    // Binance Pay Order ID check (no unauthenticated public Binance Pay API without private merchant credentials)
    if (!/^[a-zA-Z0-9_-]{8,64}$/.test(cleanTx)) {
      return res.status(400).json({
        success: false,
        verified: false,
        message: 'Enter a valid Binance Pay Order ID (8–64 alphanumeric characters).',
      });
    }

    const appTitle = String(appDetails?.appTitle || '').trim();
    const developerName = String(
      appDetails?.developerName || appDetails?.ownerName || appTitle
    ).trim();
    const developerEmail = String(appDetails?.developerEmail || '').trim();

    if (!appTitle || !developerEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(developerEmail)) {
      return res.status(400).json({
        success: false,
        verified: false,
        message: 'Complete Step 1 (App Name and Owner Email) before submitting a Binance Pay Order ID.',
      });
    }

    const submission = AppDatabase.createSubmission(
      {
        appTitle,
        packageId: appDetails?.packageId ? String(appDetails.packageId).trim() : undefined,
        apkDownloadUrl: 'Awaiting owner payment confirmation before package upload',
        category: appDetails?.category ? String(appDetails.category).trim() : 'Entertainment',
        platform: appDetails?.platform ? String(appDetails.platform).trim() : 'Smart TV & Android Mobile',
        version: appDetails?.version ? String(appDetails.version).trim() : '1.0.0',
        description: appDetails?.description ? String(appDetails.description).trim() : `${appTitle} application package.`,
        developerName: developerName || appTitle,
        developerEmail,
        targetAdminEmail: 'mr216873@gmail.com',
        tier: 'Standard',
        amountPaidUsd: activeFeeUsd,
        paymentMethod: 'Binance Pay',
        paymentDetails: {
          cryptoTxHash: cleanTx,
          cryptoNetwork: 'Binance Pay',
        },
      },
      'Under Review'
    );

    logSecurityEvent('binance_pay_submission_recorded', {
      submissionId: submission.id,
      amountPaidUsd: activeFeeUsd,
    });

    const mailtoUrl = `mailto:mr216873@gmail.com?subject=${encodeURIComponent(
      `[Binance Pay Verification] ${submission.appTitle} (${submission.invoiceNumber})`
    )}&body=${encodeURIComponent(
      `Dear Store Owner (mr216873@gmail.com),\n\nA developer submitted a Binance Pay Order ID for payment confirmation.\n\nInvoice Number: ${submission.invoiceNumber}\nTransaction ID: ${submission.transactionId}\nRecipient: M R S\nBinance Pay Order ID: ${cleanTx}\nAmount: ${activeFeeExactUsd}\nApp Name: ${submission.appTitle}\nPlatform: ${submission.platform}\nVersion: ${submission.version}\nDeveloper / Owner: ${submission.developerName} (${submission.developerEmail})\nSubmitted At: ${submission.submittedAt}`
    )}`;

    return res.json({
      success: true,
      verified: false,
      pendingOwnerReview: true,
      submission,
      mailtoUrl,
      message:
        'Binance Pay Order ID recorded under review. Personal Binance Pay orders require manual confirmation by M R S (mr216873@gmail.com); for instant automated on-chain verification and immediate package upload (.apk, .exe, .msi, .msix, .appx, .zip), pay with USDT (BEP-20).',
    });
  } catch (err: any) {
    console.error('[verify-payment] Unexpected error:', err);
    return res.status(500).json({
      success: false,
      message: 'Payment verification could not be completed. Please try again.',
    });
  }
});

// 3a-2. Upload App Icon Image (PNG / JPEG / WebP up to 3 MB)
app.post(
  '/api/publish/upload-icon',
  publishRateLimiter,
  express.raw({ type: 'application/octet-stream', limit: '4mb' }),
  (req: Request, res: Response) => {
    try {
      const buf = req.body as Buffer;
      if (!Buffer.isBuffer(buf) || buf.length < 32) {
        return res.status(400).json({ success: false, message: 'Invalid image file.' });
      }

      let ext = '';
      if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
        ext = 'png';
      } else if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
        ext = 'jpg';
      } else if (
        buf.toString('ascii', 0, 4) === 'RIFF' &&
        buf.toString('ascii', 8, 12) === 'WEBP'
      ) {
        ext = 'webp';
      } else {
        return res.status(400).json({
          success: false,
          message: 'Unsupported icon format. Upload a PNG, JPG, or WebP image.',
        });
      }

      const iconDir = path.resolve(process.cwd(), 'public/assets/uploads');
      if (!fs.existsSync(iconDir)) {
        fs.mkdirSync(iconDir, { recursive: true });
      }
      const storedName = `app-icon-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.${ext}`;
      fs.writeFileSync(path.join(iconDir, storedName), buf);

      return res.status(201).json({
        success: true,
        iconUrl: `/assets/uploads/${storedName}`,
      });
    } catch (err: any) {
      console.error('[upload-icon] Unexpected error:', err);
      return res.status(500).json({
        success: false,
        message: 'Failed to upload app icon.',
      });
    }
  }
);

// 3b. Inbuilt Binary Package Upload Endpoint (Android APK + Windows EXE/MSI/MSIX/APPX/ZIP)
app.post(
  ['/api/publish/upload-apk', '/api/publish/upload-package'],
  publishRateLimiter,
  express.raw({ type: 'application/octet-stream', limit: '150mb' }),
  (req: Request, res: Response) => {
    try {
      const token = String(req.headers['x-payment-token'] || '');
      const txHash = String(req.headers['x-tx-hash'] || '');
      const paymentMethod = String(req.headers['x-payment-method'] || 'USDT (BEP-20)');
      const targetPlatform = String(req.headers['x-platform'] || '');

      const tokenCheck = verifyPaymentVerificationToken(token, txHash, paymentMethod);
      if (!tokenCheck.valid || !tokenCheck.payload) {
        return res.status(403).json({
          success: false,
          message: tokenCheck.message || 'Complete payment verification in Step 2 before uploading your app package.',
        });
      }
      const { feeUsd: activeFeeUsd, exactUsd: activeFeeExactUsd } = getPublishingFeeLabels(
        AppDatabase.getSiteMeta()
      );
      const paidUsd = Number(tokenCheck.payload.amountPaidUsd || 0);
      if (paidUsd + 0.0001 < activeFeeUsd) {
        const shortfall = Math.max(0.01, activeFeeUsd - paidUsd).toFixed(2);
        return res.status(403).json({
          success: false,
          message: `Verified payment ($${paidUsd.toFixed(2)} USD) is $${shortfall} USD short of the current ${activeFeeExactUsd} publishing fee.`,
        });
      }
      if (AppDatabase.isPaymentProofUsed(txHash)) {
        return res.status(409).json({
          success: false,
          message: 'Payment transaction hash has already been redeemed.',
        });
      }

      const buf = req.body as Buffer;
      if (!Buffer.isBuffer(buf) || buf.length < 128) {
        return res.status(400).json({
          success: false,
          message: 'Please upload a valid .apk or Windows (.exe, .msi, .msix, .appx, .zip) package file.',
        });
      }

      const rawHeaderName = String(
        req.headers['x-file-name'] || (/windows/i.test(targetPlatform) ? 'app.exe' : 'app.apk')
      );
      const decodedName = decodeURIComponent(rawHeaderName);

      const inspection = inspectPackageBinary(buf, decodedName, targetPlatform);
      if (!inspection.isValid) {
        return res.status(400).json({
          success: false,
          message:
            inspection.reason ||
            'Invalid binary package signature. Upload a valid Android .apk or Windows (.exe, .msi, .msix, .appx, .zip) file.',
        });
      }

      const extMatch = getPackageExtension(decodedName) || path.extname(decodedName).toLowerCase();
      const allowedExts = new Set<string>(SUPPORTED_PACKAGE_EXTENSIONS);
      const fallbackExt =
        inspection.packageType === 'EXE'
          ? '.exe'
          : inspection.packageType === 'MSI'
          ? '.msi'
          : inspection.packageType === 'MSIX'
          ? '.msix'
          : inspection.packageType === 'APPX'
          ? '.appx'
          : inspection.packageType === 'ZIP'
          ? '.zip'
          : '.apk';
      const resolvedExt = allowedExts.has(extMatch) ? extMatch : fallbackExt;

      const cleanBase = path
        .basename(decodedName, extMatch)
        .replace(/[^a-zA-Z0-9._-]/g, '_');
      const originalFileName = `${cleanBase || 'app'}${resolvedExt}`;
      const storedFileName = `${Date.now()}-${originalFileName}`;

      const uploadsDir = path.resolve(process.cwd(), 'public/apks/uploads');
      if (!fs.existsSync(uploadsDir)) {
        fs.mkdirSync(uploadsDir, { recursive: true });
      }

      const targetPath = path.join(uploadsDir, storedFileName);
      fs.writeFileSync(targetPath, buf);

      const bytes = buf.length;
      const size = `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
      const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
      const updatedAt = new Date().toISOString().split('T')[0];

      return res.status(201).json({
        success: true,
        fileName: originalFileName,
        localApkPath: `/apks/uploads/${storedFileName}`,
        directDownloadUrl: `/apks/uploads/${storedFileName}`,
        size,
        bytes,
        sha256,
        platformKind: inspection.platformKind,
        packageType: inspection.packageType,
        hasManifest: inspection.hasManifest,
        hasWindowsManifest: inspection.hasWindowsManifest,
        isPeExecutable: inspection.isPeExecutable,
        isMsiInstaller: inspection.isMsiInstaller,
        hasClassesDex: inspection.hasClassesDex,
        hasResources: inspection.hasResources,
        architectures: inspection.architectures,
        entryCount: inspection.totalEntries,
        updatedAt,
      });
    } catch (err: any) {
      console.error('[upload-package] Unexpected error:', err);
      return res.status(500).json({
        success: false,
        message: 'Failed to store uploaded package.',
      });
    }
  }
);

// 3c. List developer submissions & receipts (masks PII & full payment references unless admin key is authorized)
app.get('/api/publish/submissions', (req: Request, res: Response) => {
  const allSubmissions = AppDatabase.getAllSubmissions();
  const adminAuthorized = isAdminAuthorized(req);
  return res.json({
    success: true,
    submissions: adminAuthorized
      ? allSubmissions
      : allSubmissions.map(sanitizeSubmissionForPublic),
  });
});

// 3d. Finalize App Publishing (enforces Zod schema + verified HMAC payment token + replay check + server-side APK/URL verification)
app.post('/api/publish/submit', publishRateLimiter, async (req: Request, res: Response) => {
  try {
    const parsedBody = parseWithSchema(publishSubmitBodySchema, req.body);
    if (!parsedBody.success) {
      return res.status(400).json({
        success: false,
        message: parsedBody.message,
      });
    }

    const {
      appTitle,
      packageId,
      apkDownloadUrl,
      localApkPath,
      fileName,
      iconUrl,
      size,
      sha256,
      architectures,
      category,
      platform,
      version,
      description,
      developerName,
      ownerName,
      ownerProfile,
      developerEmail,
      paymentMethod,
      verificationToken,
      tier = 'Standard',
      paymentDetails = { cryptoTxHash: '' },
    } = parsedBody.data;

    const cleanTitle = appTitle;
    const cleanEmail = developerEmail;
    const cleanLocalPath = String(localApkPath || '').trim();
    const cleanUrl = String(apkDownloadUrl || '').trim();
    const txHash = String(paymentDetails?.cryptoTxHash || '').trim();

    if (!cleanLocalPath && !cleanUrl) {
      return res.status(400).json({
        success: false,
        message: 'Upload your app package (.apk, .exe, .msi, .msix, .appx, or .zip) in Step 3 or provide a valid direct download URL.',
      });
    }

    if (AppDatabase.isPaymentProofUsed(txHash)) {
      return res.status(409).json({
        success: false,
        message: 'This transaction hash / order ID has already been redeemed.',
      });
    }

    const tokenCheck = verifyPaymentVerificationToken(
      String(verificationToken || ''),
      txHash,
      String(paymentMethod || '')
    );
    if (!tokenCheck.valid || !tokenCheck.payload) {
      logSecurityEvent('publish_submit_invalid_token', { reason: tokenCheck.message });
      return res.status(403).json({
        success: false,
        message:
          tokenCheck.message ||
          'Payment must be verified on BNB Smart Chain (Step 2) before publishing to the store.',
      });
    }

    const { feeUsd: activeFeeUsd, exactUsd: activeFeeExactUsd } = getPublishingFeeLabels(
      AppDatabase.getSiteMeta()
    );
    const paidUsd = Number(tokenCheck.payload.amountPaidUsd || 0);
    if (paidUsd + 0.0001 < activeFeeUsd) {
      const shortfall = Math.max(0.01, activeFeeUsd - paidUsd).toFixed(2);
      return res.status(403).json({
        success: false,
        message: `Verified payment ($${paidUsd.toFixed(2)} USD) is $${shortfall} USD short of the current ${activeFeeExactUsd} publishing fee.`,
      });
    }

    let authoritativeSize = size ? String(size).trim() : undefined;
    let authoritativeSha256 = sha256 ? String(sha256).trim() : undefined;
    let authoritativeAbis = Array.isArray(architectures) ? architectures.map(String) : undefined;
    let verifiedLocalPath: string | undefined;
    let verifiedExternalUrl = cleanUrl;

    if (cleanLocalPath) {
      if (!cleanLocalPath.startsWith('/apks/uploads/')) {
        return res.status(400).json({
          success: false,
          message: 'Invalid uploaded package storage path.',
        });
      }
      const uploadsRoot = path.resolve(process.cwd(), 'public/apks/uploads');
      const relUpload = path.basename(cleanLocalPath);
      const diskPath = path.resolve(uploadsRoot, relUpload);
      if (
        !diskPath.startsWith(uploadsRoot + path.sep) ||
        !fs.existsSync(diskPath) ||
        !fs.statSync(diskPath).isFile()
      ) {
        return res.status(400).json({
          success: false,
          message: 'Uploaded package file could not be located on server storage. Please upload again.',
        });
      }
      const diskBuf = fs.readFileSync(diskPath);
      const inspection = inspectPackageBinary(
        diskBuf,
        String(fileName || relUpload),
        String(platform || '')
      );
      if (!inspection.isValid) {
        return res.status(400).json({
          success: false,
          message: inspection.reason || 'Stored application package failed server integrity inspection.',
        });
      }
      authoritativeSize = `${(diskBuf.length / (1024 * 1024)).toFixed(2)} MB`;
      authoritativeSha256 = crypto.createHash('sha256').update(diskBuf).digest('hex');
      if (inspection.architectures.length > 0) {
        authoritativeAbis = inspection.architectures;
      }
      verifiedLocalPath = `/apks/uploads/${relUpload}`;
    } else {
      const urlCheck = await verifyExternalApkUrl(cleanUrl);
      if (!urlCheck.valid || !urlCheck.reachable) {
        return res.status(400).json({
          success: false,
          message: urlCheck.message,
        });
      }
      verifiedExternalUrl = urlCheck.finalUrl || cleanUrl;
      if (!authoritativeSize && urlCheck.size) {
        authoritativeSize = urlCheck.size;
      }
    }

    const cleanCategory = String(category || '').trim().slice(0, 60);
    if (!cleanCategory) {
      return res.status(400).json({
        success: false,
        message: 'Application category is required.',
      });
    }

    const resolvedPlatform = platform ? String(platform).trim() : 'Smart TV & Android Mobile';
    const publishedApp = AppDatabase.publishApp({
      appTitle: cleanTitle,
      fileName: fileName ? String(fileName).trim() : undefined,
      packageId: packageId ? String(packageId).trim() : undefined,
      category: cleanCategory,
      platform: resolvedPlatform,
      version: version ? String(version).trim() : '1.0.0',
      description:
        description
          ? String(description).trim()
          : `${cleanTitle} (${resolvedPlatform}) application package.`,
      developerName: developerName ? String(developerName).trim() : cleanTitle,
      ownerName: ownerName
        ? String(ownerName).trim()
        : developerName
        ? String(developerName).trim()
        : cleanTitle,
      ownerProfile: ownerProfile && typeof ownerProfile === 'object' ? ownerProfile : undefined,
      developerEmail: cleanEmail,
      iconUrl: iconUrl ? String(iconUrl).trim() : undefined,
      apkDownloadUrl: verifiedLocalPath ? verifiedLocalPath : verifiedExternalUrl,
      localApkPath: verifiedLocalPath,
      size: authoritativeSize,
      sha256: authoritativeSha256,
      architectures: authoritativeAbis,
    });

    const submission = AppDatabase.createSubmission(
      {
        appTitle: publishedApp.title,
        packageId: publishedApp.packageId,
        apkDownloadUrl: publishedApp.directDownloadUrl,
        size: publishedApp.size,
        sha256: publishedApp.sha256,
        publishedAppId: publishedApp.id,
        category: publishedApp.category,
        platform: publishedApp.platform,
        version: publishedApp.version,
        description: publishedApp.description,
        developerName: publishedApp.developer,
        developerEmail: publishedApp.developerEmail,
        targetAdminEmail: 'mr216873@gmail.com',
        tier: tier as any,
        amountPaidUsd:
          Number(tokenCheck.payload.amountPaidUsd) || getPublishingFeeUsd(AppDatabase.getSiteMeta()),
        paymentMethod: String(paymentMethod),
        paymentDetails: {
          cryptoTxHash: txHash,
          cryptoNetwork: `BNB Smart Chain (BEP20 · Block #${tokenCheck.payload.blockNumber || 'Verified'})`,
        },
      },
      'Live'
    );

    const mailtoUrl = `mailto:mr216873@gmail.com?subject=${encodeURIComponent(
      `[App Published] ${submission.appTitle} (${submission.transactionId})`
    )}&body=${encodeURIComponent(
      `Dear MRS App Store Owner (mr216873@gmail.com),\n\nA new application has been verified on-chain, uploaded, and published via MRS App Store.\n\nInvoice Number: ${submission.invoiceNumber}\nTransaction ID: ${submission.transactionId}\nFee Verified: $${submission.amountPaidUsd.toFixed(2)} USD\nPayment Method: ${submission.paymentMethod}\nNetwork: ${submission.paymentDetails.cryptoNetwork || ''}\nTxHash: ${txHash}\nExplorer: ${tokenCheck.payload.explorerUrl || ''}\n\nApp Name: ${publishedApp.title}\nPlatform: ${publishedApp.platform}\nPackage File: ${publishedApp.fileName}\nPackage ID: ${publishedApp.packageId}\nVersion: ${publishedApp.version}\nSize: ${publishedApp.size}\nSHA-256: ${publishedApp.sha256}\nDownload URL: ${publishedApp.directDownloadUrl}\nOwner: ${publishedApp.ownerName} (${publishedApp.developerEmail})\nSubmitted At: ${submission.submittedAt}`
    )}`;

    logSecurityEvent('app_published', {
      appId: publishedApp.id,
      submissionId: submission.id,
      amountPaidUsd: submission.amountPaidUsd,
    });

    return res.status(201).json({
      success: true,
      message: `${publishedApp.title} verified, uploaded, and published live!`,
      submission,
      app: publishedApp,
      explorerUrl: tokenCheck.payload.explorerUrl,
      mailtoUrl,
    });
  } catch (err: any) {
    console.error('[publish-submit] Unexpected error:', err);
    return res.status(500).json({
      success: false,
      message: 'Failed to process publication. Please try again.',
    });
  }
});

// 4. Backend site metadata, real store owner profile, categories & policies
app.get('/api/meta', (_req: Request, res: Response) => {
  const meta = AppDatabase.getSiteMeta();
  res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
  res.json({
    success: true,
    meta
  });
});

app.get('/api/categories', (_req: Request, res: Response) => {
  const categories = AppDatabase.getCategoriesWithCounts();
  res.setHeader('Cache-Control', 'public, max-age=15, stale-while-revalidate=60');
  res.json({
    success: true,
    categories,
  });
});

app.get('/api/sponsors', (req: Request, res: Response) => {
  const groupingOptions: SponsorGroupingOptions =
    res.locals.deviceGroupingOptions || getRequestSponsorGroupingOptions(req);
  const allSponsors = AppDatabase.getSponsors();
  const grouped = groupSponsorsForSpotlight(allSponsors, groupingOptions);
  const category = typeof req.query.category === 'string' ? req.query.category : undefined;
  const excludeIds =
    typeof req.query.excludeIds === 'string'
      ? req.query.excludeIds
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean)
      : undefined;

  const contextual = pickContextualSponsor(grouped.filtered, {
    ...groupingOptions,
    category,
    excludeIds,
  });

  const resolvedMobile =
    parseSecChUaMobile(groupingOptions.headerMobile) ??
    parseSecChUaMobile(groupingOptions.chMobile) ??
    grouped.resolvedDevice === 'Android';

  res.setHeader('Cache-Control', 'public, max-age=30, stale-while-revalidate=60');
  res.setHeader(
    'Vary',
    `${DEVICE_PLATFORM_HEADER}, ${DEVICE_MOBILE_HEADER}, Sec-CH-UA-Platform, Sec-CH-UA-Mobile, User-Agent`
  );
  res.setHeader(DEVICE_PLATFORM_HEADER, grouped.resolvedDevice);
  res.setHeader(DEVICE_MOBILE_HEADER, resolvedMobile ? '?1' : '?0');
  res.json({
    success: true,
    activeTab: grouped.activeTab,
    resolvedDevice: grouped.resolvedDevice,
    isMobile: resolvedMobile,
    total: grouped.filtered.length,
    sponsors: grouped.filtered,
    featured: grouped.featured,
    list: grouped.list,
    detail: grouped.detail,
    primaryFeatured: grouped.primaryFeatured,
    contextual,
  });
});

app.post('/api/sponsors/:id/click', writeRateLimiter, (req: Request, res: Response) => {
  const clicks = AppDatabase.incrementSponsorClick(req.params.id);
  return res.json({
    success: true,
    clicks,
  });
});

app.get('/api/owner', async (req: Request, res: Response) => {
  const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
  const profile = forceRefresh
    ? await AppDatabase.refreshOwnerProfile()
    : AppDatabase.getOwnerProfile();
  res.setHeader('Cache-Control', forceRefresh ? 'no-store' : 'public, max-age=60, stale-while-revalidate=300');
  res.json({
    success: true,
    owner: profile,
  });
});

// 4b. Real Ratings & Reviews API (list, submit, mark helpful)
app.get('/api/reviews/:appId', (req: Request, res: Response) => {
  const result = AppDatabase.getReviewsByApp(req.params.appId);
  res.json({
    success: true,
    ...result
  });
});

app.post('/api/reviews/:appId', writeRateLimiter, (req: Request, res: Response) => {
  const parsedReview = parseWithSchema(createReviewBodySchema, req.body);
  if (!parsedReview.success) {
    return res.status(400).json({
      success: false,
      message: parsedReview.message,
    });
  }
  const { author, title, rating, comment, device } = parsedReview.data;
  const appItem = AppDatabase.getAppById(req.params.appId);
  const defaultReviewDevice = getDefaultReviewDeviceLabel(
    res.locals.resolvedDevice,
    appItem || undefined
  );
  const result = AppDatabase.addReview(req.params.appId, {
    author,
    title: title || 'App Review',
    rating,
    comment,
    device: device || defaultReviewDevice
  });
  return res.status(201).json({
    success: true,
    ...result
  });
});

app.post('/api/reviews/:appId/:reviewId/helpful', writeRateLimiter, (req: Request, res: Response) => {
  const result = AppDatabase.markReviewHelpful(req.params.appId, req.params.reviewId);
  return res.json({
    success: true,
    ...result
  });
});

// 5. Backend Health & Integrity Diagnostics Endpoint
app.get('/api/health', async (req: Request, res: Response) => {
  const dbHealth = AppDatabase.getHealthReport();
  const includeRpc = req.query.checkRpc === '1' || req.query.checkRpc === 'true';
  const rpc = includeRpc ? await checkBscRpcHealth() : undefined;

  res.status(dbHealth.ok ? 200 : 503).json({
    success: dbHealth.ok,
    timestamp: new Date().toISOString(),
    ...dbHealth,
    ...(rpc ? { bscRpc: rpc } : {}),
  });
});

// Structured JSON error middleware for API requests (logs details server-side, returns generic errors)
app.use('/api', (err: any, _req: Request, res: Response, _next: NextFunction) => {
  const isSyntaxErr = err instanceof SyntaxError;
  const status = isSyntaxErr ? 400 : err?.status || err?.statusCode || 500;
  if (status >= 500) {
    console.error('[API Error]', err);
  }
  const message = isSyntaxErr
    ? 'Invalid JSON request body.'
    : status < 500 && err?.message
    ? err.message
    : 'Internal backend error.';
  return res.status(status).json({
    success: false,
    message,
  });
});

app.use('/api', (_req: Request, res: Response) => {
  return res.status(404).json({
    success: false,
    message: 'API endpoint not found.',
  });
});

// Dynamic SEO endpoints (robots.txt & sitemap.xml)
app.get('/robots.txt', (req: Request, res: Response) => {
  const origin = resolveRequestOrigin(req);
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=3600');
  return res.send(buildRobotsTxt(origin));
});

app.get('/sitemap.xml', (req: Request, res: Response) => {
  const origin = resolveRequestOrigin(req);
  const xml = buildSitemapXml(origin, AppDatabase.getAllApps());
  res.setHeader('Content-Type', 'application/xml; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=300');
  return res.send(xml);
});

function buildSeoHtmlForRequest(rawHtml: string, req: Request): string {
  const apps = AppDatabase.getAllApps();
  const appIdQuery = typeof req.query.app === 'string' ? req.query.app.trim() : '';
  const selectedApp = appIdQuery
    ? apps.find((item) => item.id.toLowerCase() === appIdQuery.toLowerCase()) || null
    : null;
  const category = typeof req.query.category === 'string' ? req.query.category.trim() : undefined;
  const platform = typeof req.query.platform === 'string' ? req.query.platform.trim() : undefined;

  return injectSeoIntoHtml(rawHtml, {
    origin: resolveRequestOrigin(req),
    apps,
    selectedApp,
    category,
    platform,
  });
}

// Start dev or production server
async function startServer() {
  if (!isProduction) {
    if (!serverConfig.disableHmr) {
      process.env.DISABLE_HMR = 'true';
    }
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
      },
      appType: 'spa',
    });

    app.get(['/', '/index.html'], async (req: Request, res: Response, next: NextFunction) => {
      const accept = String(req.headers.accept || '');
      if (accept && !accept.includes('text/html') && !accept.includes('*/*')) {
        return next();
      }
      try {
        const indexPath = path.resolve(process.cwd(), 'index.html');
        const template = fs.readFileSync(indexPath, 'utf-8');
        const seoTemplate = buildSeoHtmlForRequest(template, req);
        const transformed = await vite.transformIndexHtml(req.originalUrl, seoTemplate);
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        return res.status(200).send(transformed);
      } catch (err) {
        return next(err);
      }
    });

    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    const distIndex = path.join(distPath, 'index.html');
    app.use(
      express.static(distPath, {
        index: false,
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-cache');
          } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
          }
        },
      })
    );
    app.get('*', (req, res) => {
      if (!fs.existsSync(distIndex)) {
        return res.status(503).send('Production bundle not found. Run npm run build first.');
      }
      const rawHtml = fs.readFileSync(distIndex, 'utf-8');
      const renderedHtml = buildSeoHtmlForRequest(rawHtml, req);
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache');
      return res.status(200).send(renderedHtml);
    });
  }

  const server = app.listen(PORT, HOST, () => {
    console.log(
      `[MRS App Store] Server listening on http://${HOST}:${PORT} (mode: ${isProduction ? 'production' : 'development'})`
    );
  });

  server.on('error', (err) => {
    console.error('Server listen error:', err);
    process.exit(1);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
