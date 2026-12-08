import type { AppItem, StorePlatformFilter } from './types.ts';

export const SEO_SITE_NAME = 'MRS App Store';
export const SEO_DEFAULT_TITLE = 'MRS App Store – Android APK, Smart TV & Windows Downloads';
export const SEO_DEFAULT_DESCRIPTION =
  'Download verified Android APKs, Smart TV apps, and Windows installers with SHA-256 checksums, real reviews, and direct hosting on MRS App Store by M R S.';
export const SEO_DEFAULT_IMAGE_PATH = '/assets/site-logo.jpg';
export const SEO_ORGANIZATION_LOGO_PATH = '/assets/site-logo-icon.jpg';

export interface ResolvedPageSeo {
  title: string;
  description: string;
  canonicalUrl: string;
  imageUrl: string;
  ogType: 'website' | 'product';
  robots: string;
}

export interface BuildSeoInput {
  origin: string;
  basePath?: string;
  apps?: AppItem[];
  selectedApp?: AppItem | null;
  category?: string;
  platform?: StorePlatformFilter | string;
}

function normalizeOrigin(origin: string): string {
  return String(origin || '').trim().replace(/\/+$/, '');
}

function normalizeBasePath(basePath?: string): string {
  const clean = String(basePath || '/').trim();
  if (!clean || clean === '/') return '/';
  const withLeading = clean.startsWith('/') ? clean : `/${clean}`;
  return withLeading.endsWith('/') ? withLeading : `${withLeading}/`;
}

export function resolveAbsoluteAssetUrl(origin: string, assetPath?: string): string {
  const cleanOrigin = normalizeOrigin(origin);
  const raw = String(assetPath || '').trim() || SEO_DEFAULT_IMAGE_PATH;
  if (/^https?:\/\//i.test(raw)) return raw;
  const cleanRel = raw.replace(/^\.\//, '/');
  const normalizedPath = cleanRel.startsWith('/') ? cleanRel : `/${cleanRel}`;
  return cleanOrigin ? `${cleanOrigin}${normalizedPath}` : `.${normalizedPath}`;
}

function clampMetaText(text: string, maxLen: number): string {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  const sliced = clean.slice(0, maxLen - 1);
  const lastSpace = sliced.lastIndexOf(' ');
  return `${(lastSpace > maxLen * 0.6 ? sliced.slice(0, lastSpace) : sliced).trim()}…`;
}

export function buildStorePageSeo(input: BuildSeoInput): ResolvedPageSeo {
  const cleanOrigin = normalizeOrigin(input.origin);
  const basePath = normalizeBasePath(input.basePath);
  const rootUrl = cleanOrigin ? `${cleanOrigin}${basePath}` : './';

  if (input.selectedApp) {
    const app = input.selectedApp;
    const versionSuffix = app.version ? ` v${app.version}` : '';
    const title = clampMetaText(`${app.title}${versionSuffix} – ${SEO_SITE_NAME}`, 65);
    const summarySource =
      app.tagline ||
      app.description ||
      `Direct ${app.platform} package (${app.size}) hosted on ${SEO_SITE_NAME}.`;
    const description = clampMetaText(
      `Download ${app.title} (${app.platform}, ${app.size}) with verified SHA-256 checksum on ${SEO_SITE_NAME}. ${summarySource}`,
      160
    );
    const canonicalUrl = cleanOrigin
      ? `${cleanOrigin}${basePath}?app=${encodeURIComponent(app.id)}`
      : `./?app=${encodeURIComponent(app.id)}`;
    const imageUrl = resolveAbsoluteAssetUrl(
      cleanOrigin,
      app.icon || app.banner || SEO_DEFAULT_IMAGE_PATH
    );

    return {
      title,
      description,
      canonicalUrl,
      imageUrl,
      ogType: 'website',
      robots: 'index, follow, max-image-preview:large',
    };
  }

  const hasPlatform = input.platform && input.platform !== 'All';
  const hasCategory = input.category && input.category !== 'All';

  let title = SEO_DEFAULT_TITLE;
  let description = SEO_DEFAULT_DESCRIPTION;

  if (hasPlatform && hasCategory) {
    title = clampMetaText(`${input.platform} ${input.category} Apps – ${SEO_SITE_NAME}`, 60);
    description = clampMetaText(
      `Browse verified ${input.platform} downloads in ${input.category} with SHA-256 integrity checks and real user reviews on ${SEO_SITE_NAME}.`,
      160
    );
  } else if (hasPlatform) {
    title = clampMetaText(`${input.platform} Apps & Packages – ${SEO_SITE_NAME}`, 60);
    description = clampMetaText(
      `Explore direct ${input.platform} downloads with verified SHA-256 checksums, release history, and user reviews on ${SEO_SITE_NAME}.`,
      160
    );
  } else if (hasCategory) {
    title = clampMetaText(`${input.category} Apps – ${SEO_SITE_NAME}`, 60);
    description = clampMetaText(
      `Download verified Android, Smart TV, and Windows packages in ${input.category} directly from ${SEO_SITE_NAME}.`,
      160
    );
  }

  return {
    title,
    description,
    canonicalUrl: rootUrl,
    imageUrl: resolveAbsoluteAssetUrl(cleanOrigin, SEO_DEFAULT_IMAGE_PATH),
    ogType: 'website',
    robots: 'index, follow, max-image-preview:large',
  };
}

function resolveSchemaOs(app: AppItem): string {
  const plat = `${app.platform || ''} ${app.fileName || ''}`.toLowerCase();
  const targets: string[] = [];
  if (plat.includes('android') || plat.includes('.apk')) targets.push('Android');
  if (plat.includes('tv')) targets.push('Android TV');
  if (
    plat.includes('windows') ||
    plat.includes('.exe') ||
    plat.includes('.msi') ||
    plat.includes('.msix') ||
    plat.includes('.appx')
  ) {
    targets.push('Windows');
  }
  return targets.length > 0 ? targets.join(', ') : app.platform || 'Android, Windows';
}

function buildSoftwareAppSchema(
  app: AppItem,
  origin: string,
  basePath: string
): Record<string, unknown> {
  const cleanOrigin = normalizeOrigin(origin);
  const appUrl = cleanOrigin
    ? `${cleanOrigin}${basePath}?app=${encodeURIComponent(app.id)}`
    : `./?app=${encodeURIComponent(app.id)}`;
  const downloadUrl = cleanOrigin
    ? `${cleanOrigin}/api/download/${encodeURIComponent(app.id)}`
    : `./api/download/${encodeURIComponent(app.id)}`;

  const schema: Record<string, unknown> = {
    '@type': 'SoftwareApplication',
    '@id': `${appUrl}#software`,
    name: app.title,
    description: app.tagline || app.description,
    url: appUrl,
    downloadUrl,
    operatingSystem: resolveSchemaOs(app),
    applicationCategory: app.category || 'UtilitiesApplication',
    softwareVersion: app.version || '1.0.0',
    fileSize: app.size,
    dateModified: app.updatedAt,
    image: resolveAbsoluteAssetUrl(cleanOrigin, app.icon || SEO_DEFAULT_IMAGE_PATH),
    author: {
      '@type': 'Organization',
      name: app.ownerName || app.developer || 'M R S',
    },
    offers: {
      '@type': 'Offer',
      price: '0',
      priceCurrency: 'USD',
      availability: 'https://schema.org/InStock',
    },
  };

  if (app.reviewsCount > 0 && app.rating > 0) {
    schema.aggregateRating = {
      '@type': 'AggregateRating',
      ratingValue: Number(app.rating.toFixed(1)),
      reviewCount: app.reviewsCount,
      bestRating: 5,
      worstRating: 1,
    };
  }

  return schema;
}

export function buildStoreStructuredData(input: BuildSeoInput): Record<string, unknown> {
  const cleanOrigin = normalizeOrigin(input.origin);
  const basePath = normalizeBasePath(input.basePath);
  const rootUrl = cleanOrigin ? `${cleanOrigin}${basePath}` : './';
  const orgId = `${rootUrl}#organization`;
  const websiteId = `${rootUrl}#website`;

  const graph: Record<string, unknown>[] = [
    {
      '@type': 'Organization',
      '@id': orgId,
      name: 'M R S',
      url: rootUrl,
      logo: {
        '@type': 'ImageObject',
        url: resolveAbsoluteAssetUrl(cleanOrigin, SEO_ORGANIZATION_LOGO_PATH),
      },
      contactPoint: {
        '@type': 'ContactPoint',
        email: 'mr216873@gmail.com',
        contactType: 'customer support',
      },
    },
    {
      '@type': 'WebSite',
      '@id': websiteId,
      name: SEO_SITE_NAME,
      url: rootUrl,
      description: SEO_DEFAULT_DESCRIPTION,
      publisher: { '@id': orgId },
      potentialAction: {
        '@type': 'SearchAction',
        target: `${rootUrl}?search={search_term_string}`,
        'query-input': 'required name=search_term_string',
      },
    },
  ];

  if (input.selectedApp) {
    graph.push(buildSoftwareAppSchema(input.selectedApp, cleanOrigin, basePath));
  } else {
    const apps = (input.apps || []).slice(0, 20);
    if (apps.length > 0) {
      graph.push({
        '@type': 'ItemList',
        name: `${SEO_SITE_NAME} Verified Packages`,
        numberOfItems: apps.length,
        itemListElement: apps.map((app, idx) => ({
          '@type': 'ListItem',
          position: idx + 1,
          item: buildSoftwareAppSchema(app, cleanOrigin, basePath),
        })),
      });
    } else {
      graph.push({
        '@type': 'WebApplication',
        name: SEO_SITE_NAME,
        url: rootUrl,
        applicationCategory: 'UtilitiesApplication',
        operatingSystem: 'Android, Android TV, Windows',
        description: SEO_DEFAULT_DESCRIPTION,
        offers: {
          '@type': 'Offer',
          price: '0',
          priceCurrency: 'USD',
        },
      });
    }
  }

  return {
    '@context': 'https://schema.org',
    '@graph': graph,
  };
}
