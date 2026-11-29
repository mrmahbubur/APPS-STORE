import { z } from 'zod';

const EMAIL_SCHEMA = z
  .string()
  .trim()
  .email('A valid owner contact email address is required.')
  .max(160, 'Contact email address is too long.');

export const verifyPaymentBodySchema = z.object({
  paymentMethod: z.enum(['USDT (BEP-20)', 'Binance Pay'], {
    error: 'Select either USDT (BEP-20) or Binance Pay.',
  }),
  txHash: z
    .string({ error: 'Enter your transaction hash or Binance Pay Order ID to verify payment.' })
    .trim()
    .min(1, 'Enter your transaction hash or Binance Pay Order ID to verify payment.')
    .max(128, 'Transaction hash or order ID is too long.'),
  appDetails: z
    .object({
      appTitle: z.string().trim().max(100).optional(),
      packageId: z.string().trim().max(120).optional(),
      category: z.string().trim().max(60).optional(),
      platform: z.string().trim().max(60).optional(),
      version: z.string().trim().max(32).optional(),
      description: z.string().trim().max(4000).optional(),
      developerName: z.string().trim().max(100).optional(),
      ownerName: z.string().trim().max(100).optional(),
      developerEmail: z.string().trim().max(160).optional(),
    })
    .optional(),
});

export const publishSubmitBodySchema = z.object({
  appTitle: z
    .string({ error: 'Application name is required.' })
    .trim()
    .min(1, 'Application name is required.')
    .max(100, 'Application name must be 100 characters or fewer.'),
  packageId: z.string().trim().max(120).optional(),
  apkDownloadUrl: z.string().trim().max(1000).optional(),
  localApkPath: z.string().trim().max(500).optional(),
  fileName: z.string().trim().max(255).optional(),
  iconUrl: z
    .string()
    .trim()
    .max(1000)
    .refine(
      (val) => !val || val.startsWith('/') || /^https?:\/\//i.test(val),
      'App icon URL must be a valid relative path or HTTP(S) URL.'
    )
    .optional(),
  size: z.string().trim().max(40).optional(),
  sha256: z.string().trim().max(128).optional(),
  architectures: z.array(z.string().trim().max(40)).max(16).optional(),
  category: z
    .string({ error: 'Application category is required.' })
    .trim()
    .min(1, 'Application category is required.')
    .max(60),
  platform: z.string().trim().max(60).optional(),
  version: z.string().trim().max(32).optional(),
  description: z.string().trim().max(4000).optional(),
  developerName: z.string().trim().max(100).optional(),
  ownerName: z.string().trim().max(100).optional(),
  ownerProfile: z
    .object({
      displayName: z.string().trim().max(100),
      username: z.string().trim().max(100).optional().default(''),
      profileUrl: z.string().trim().max(300).optional().default(''),
      avatarUrl: z.string().trim().max(500).optional().default(''),
      email: z.string().trim().max(160).optional().default(''),
    })
    .optional(),
  developerEmail: EMAIL_SCHEMA,
  paymentMethod: z.enum(['USDT (BEP-20)', 'Binance Pay']),
  verificationToken: z.string().trim().min(10, 'Payment verification token is required.').max(2048),
  tier: z.string().trim().max(30).optional().default('Standard'),
  paymentDetails: z
    .object({
      cryptoTxHash: z.string().trim().min(1).max(128),
      cryptoNetwork: z.string().trim().max(100).optional(),
    })
    .optional(),
});

export const createReviewBodySchema = z.object({
  author: z
    .string({ error: 'Author name, star rating, and review comment are required.' })
    .trim()
    .min(1, 'Author name, star rating, and review comment are required.')
    .max(60, 'Author name must be 60 characters or fewer.'),
  title: z.string().trim().max(100).optional().default('App Review'),
  rating: z.coerce
    .number({ error: 'Star rating must be a number between 1 and 5.' })
    .min(1)
    .max(5),
  comment: z
    .string({ error: 'Author name, star rating, and review comment are required.' })
    .trim()
    .min(1, 'Author name, star rating, and review comment are required.')
    .max(1200, 'Review comment must be 1200 characters or fewer.'),
  device: z.string().trim().max(60).optional(),
});

export function parseWithSchema<T>(
  schema: z.ZodType<T>,
  payload: unknown
): { success: true; data: T } | { success: false; message: string } {
  const result = schema.safeParse(payload);
  if (result.success) {
    return { success: true, data: result.data };
  }
  const firstIssue = result.error.issues[0];
  return {
    success: false,
    message: firstIssue?.message || 'Invalid request input.',
  };
}
