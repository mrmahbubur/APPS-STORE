import type { Request } from 'express';
import { serverConfig } from './config.ts';
import {
  buildStorePageSeo,
  buildStoreStructuredData,
} from '../shared/seo.ts';
import type { AppItem } from '../shared/types.ts';

function escapeHtmlAttr(value: string): string {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeXml(value: string): string {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function serializeJsonLdSafely(data: Record<string, unknown>): string {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026');
}

export function resolveRequestOrigin(req: Request): string {
  const rawForwardedProto = req.headers['x-forwarded-proto'];
  const protoHeader = Array.isArray(rawForwardedProto)
    ? rawForwardedProto[0]
    : rawForwardedProto;
  const proto =
    typeof protoHeader === 'string' && protoHeader.trim()
      ? protoHeader.split(',')[0].trim()
      : req.protocol || 'https';

  const rawForwardedHost = req.headers['x-forwarded-host'];
  const hostHeader = Array.isArray(rawForwardedHost)
    ? rawForwardedHost[0]
    : rawForwardedHost || req.headers.host;
  const cleanHost =
    typeof hostHeader === 'string' ? hostHeader.split(',')[0].trim() : '';

  if (cleanHost) {
    return `${proto}://${cleanHost}`;
  }
  if (serverConfig.appUrlOrigin) {
    return serverConfig.appUrlOrigin;
  }
  return `http://127.0.0.1:${serverConfig.port}`;
}

export function buildRobotsTxt(origin: string): string {
  const cleanOrigin = origin.replace(/\/+$/, '');
  return [
    'User-agent: *',
    'Allow: /',
    'Disallow: /api/',
    'Disallow: /apks/uploads/',
    'Disallow: /assets/uploads/',
    '',
    `Sitemap: ${cleanOrigin}/sitemap.xml`,
    '',
  ].join('\n');
}

export function buildSitemapXml(origin: string, apps: AppItem[]): string {
  const cleanOrigin = origin.replace(/\/+$/, '');
  const validDates = apps
    .map((app) => String(app.updatedAt || '').trim())
    .filter((d) => /^\d{4}-\d{2}-\d{2}/.test(d))
    .sort()
    .reverse();
  const rootLastMod = validDates[0] || new Date().toISOString().split('T')[0];

  const entries: Array<{ loc: string; lastmod?: string; changefreq: string; priority: string }> = [
    {
      loc: `${cleanOrigin}/`,
      lastmod: rootLastMod,
      changefreq: 'daily',
      priority: '1.0',
    },
    ...apps.map((app) => ({
      loc: `${cleanOrigin}/?app=${encodeURIComponent(app.id)}`,
      lastmod: /^\d{4}-\d{2}-\d{2}/.test(String(app.updatedAt || ''))
        ? String(app.updatedAt).slice(0, 10)
        : rootLastMod,
      changefreq: 'weekly',
      priority: app.featured ? '0.9' : '0.8',
    })),
  ];

  const urlBlocks = entries
    .map(
      (entry) => `  <url>
    <loc>${escapeXml(entry.loc)}</loc>
    ${entry.lastmod ? `<lastmod>${escapeXml(entry.lastmod)}</lastmod>` : ''}
    <changefreq>${entry.changefreq}</changefreq>
    <priority>${entry.priority}</priority>
  </url>`
    )
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urlBlocks}
</urlset>
`;
}

export function injectSeoIntoHtml(
  rawHtml: string,
  options: {
    origin: string;
    apps: AppItem[];
    selectedApp: AppItem | null;
    category?: string;
    platform?: string;
  }
): string {
  const seo = buildStorePageSeo({
    origin: options.origin,
    basePath: '/',
    apps: options.apps,
    selectedApp: options.selectedApp,
    category: options.category,
    platform: options.platform,
  });

  const structuredData = buildStoreStructuredData({
    origin: options.origin,
    basePath: '/',
    apps: options.apps,
    selectedApp: options.selectedApp,
  });

  let html = rawHtml;
  const safeTitle = escapeHtmlAttr(seo.title);
  const safeDesc = escapeHtmlAttr(seo.description);
  const safeUrl = escapeHtmlAttr(seo.canonicalUrl);
  const safeImage = escapeHtmlAttr(seo.imageUrl);
  const safeRobots = escapeHtmlAttr(seo.robots);

  html = html.replace(/<title>[\s\S]*?<\/title>/i, `<title>${safeTitle}</title>`);
  html = html.replace(
    /<meta\s+name="description"\s+content="[^"]*"\s*\/?>/i,
    `<meta name="description" content="${safeDesc}" />`
  );
  html = html.replace(
    /<meta\s+name="robots"\s+content="[^"]*"\s*\/?>/i,
    `<meta name="robots" content="${safeRobots}" />`
  );
  html = html.replace(
    /<link\s+rel="canonical"\s+href="[^"]*"\s*\/?>/i,
    `<link rel="canonical" href="${safeUrl}" />`
  );
  html = html.replace(
    /<meta\s+property="og:type"\s+content="[^"]*"\s*\/?>/i,
    `<meta property="og:type" content="${escapeHtmlAttr(seo.ogType)}" />`
  );
  html = html.replace(
    /<meta\s+property="og:title"\s+content="[^"]*"\s*\/?>/i,
    `<meta property="og:title" content="${safeTitle}" />`
  );
  html = html.replace(
    /<meta\s+property="og:description"\s+content="[^"]*"\s*\/?>/i,
    `<meta property="og:description" content="${safeDesc}" />`
  );
  html = html.replace(
    /<meta\s+property="og:url"\s+content="[^"]*"\s*\/?>/i,
    `<meta property="og:url" content="${safeUrl}" />`
  );
  html = html.replace(
    /<meta\s+property="og:image"\s+content="[^"]*"\s*\/?>/i,
    `<meta property="og:image" content="${safeImage}" />`
  );
  html = html.replace(
    /<meta\s+name="twitter:title"\s+content="[^"]*"\s*\/?>/i,
    `<meta name="twitter:title" content="${safeTitle}" />`
  );
  html = html.replace(
    /<meta\s+name="twitter:description"\s+content="[^"]*"\s*\/?>/i,
    `<meta name="twitter:description" content="${safeDesc}" />`
  );
  html = html.replace(
    /<meta\s+name="twitter:image"\s+content="[^"]*"\s*\/?>/i,
    `<meta name="twitter:image" content="${safeImage}" />`
  );
  html = html.replace(
    /<script\s+id="mrs-ld-json"\s+type="application\/ld\+json">[\s\S]*?<\/script>/i,
    `<script id="mrs-ld-json" type="application/ld+json">${serializeJsonLdSafely(structuredData)}</script>`
  );

  return html;
}
