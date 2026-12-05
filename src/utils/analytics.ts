import type { AppItem, SponsorAdLink } from '../types.ts';

export const GA_MEASUREMENT_ID = 'G-Y3EBLXT6VR';

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
  }
}

export function trackAnalyticsEvent(
  eventName: string,
  params?: Record<string, string | number | boolean | undefined>
) {
  if (typeof window === 'undefined' || typeof window.gtag !== 'function') {
    return;
  }
  try {
    window.gtag('event', eventName, {
      send_to: GA_MEASUREMENT_ID,
      ...params,
    });
  } catch {
    // Ignore analytics errors if blocked by client extensions
  }
}

export function trackAppView(app: AppItem) {
  if (typeof window === 'undefined' || typeof window.gtag !== 'function') {
    return;
  }
  try {
    window.gtag('event', 'page_view', {
      send_to: GA_MEASUREMENT_ID,
      page_title: `${app.title} — MRS App Store`,
      page_location: window.location.href,
      page_path: `/?app=${encodeURIComponent(app.id)}`,
    });
    window.gtag('event', 'view_item', {
      send_to: GA_MEASUREMENT_ID,
      app_id: app.id,
      app_name: app.title,
      category: app.category,
      platform: app.platform,
    });
  } catch {
    // Ignore analytics errors if blocked by client extensions
  }
}

export function trackAppDownload(app: AppItem) {
  trackAnalyticsEvent('app_download', {
    app_id: app.id,
    app_name: app.title,
    file_name: app.fileName,
    category: app.category,
    platform: app.platform,
    version: app.version,
  });
}

export function trackSponsorClick(sponsor: SponsorAdLink, platform?: string) {
  trackAnalyticsEvent('sponsor_click', {
    sponsor_id: sponsor.id,
    sponsor_name: sponsor.title,
    platform: platform || 'All',
  });
}
