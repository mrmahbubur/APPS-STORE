import {
  buildStorePageSeo,
  buildStoreStructuredData,
} from '../../shared/seo.ts';
import type { AppItem, StorePlatformFilter } from '../types.ts';

function setMetaTag(attrName: 'name' | 'property', attrValue: string, content: string) {
  let el = document.head.querySelector<HTMLMetaElement>(
    `meta[${attrName}="${attrValue}"]`
  );
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attrName, attrValue);
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

function setCanonicalLink(href: string) {
  let el = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (!el) {
    el = document.createElement('link');
    el.setAttribute('rel', 'canonical');
    document.head.appendChild(el);
  }
  el.setAttribute('href', href);
}

function setStructuredData(jsonLd: Record<string, unknown>) {
  let scriptEl = document.getElementById('mrs-ld-json') as HTMLScriptElement | null;
  if (!scriptEl) {
    scriptEl = document.createElement('script');
    scriptEl.id = 'mrs-ld-json';
    scriptEl.type = 'application/ld+json';
    document.head.appendChild(scriptEl);
  }
  scriptEl.textContent = JSON.stringify(jsonLd);
}

export function syncDocumentSeo(options: {
  apps: AppItem[];
  selectedApp: AppItem | null;
  category?: string;
  platform?: StorePlatformFilter | string;
}) {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  const origin = window.location.origin;
  const basePath = window.location.pathname || '/';
  const seo = buildStorePageSeo({
    origin,
    basePath,
    apps: options.apps,
    selectedApp: options.selectedApp,
    category: options.category,
    platform: options.platform,
  });

  document.title = seo.title;
  setMetaTag('name', 'description', seo.description);
  setMetaTag('name', 'robots', seo.robots);
  setCanonicalLink(seo.canonicalUrl);

  setMetaTag('property', 'og:type', seo.ogType);
  setMetaTag('property', 'og:title', seo.title);
  setMetaTag('property', 'og:description', seo.description);
  setMetaTag('property', 'og:url', seo.canonicalUrl);
  setMetaTag('property', 'og:image', seo.imageUrl);

  setMetaTag('name', 'twitter:card', 'summary_large_image');
  setMetaTag('name', 'twitter:title', seo.title);
  setMetaTag('name', 'twitter:description', seo.description);
  setMetaTag('name', 'twitter:image', seo.imageUrl);

  const structuredData = buildStoreStructuredData({
    origin,
    basePath,
    apps: options.apps,
    selectedApp: options.selectedApp,
  });
  setStructuredData(structuredData);
}
