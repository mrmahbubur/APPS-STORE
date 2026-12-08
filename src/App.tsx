import React, { useState, useEffect, useMemo } from 'react';
import { Header } from './components/Header';
import { HeroFeatured } from './components/HeroFeatured';
import { AppCard } from './components/AppCard';
import { AppDetailModal } from './components/AppDetailModal';
import { PublishAppModal } from './components/PublishAppModal';
import { LegalPoliciesModal } from './components/LegalPoliciesModal';
import { Footer } from './components/Footer';
import { MobileBottomNav } from './components/MobileBottomNav';
import { SponsoredSpotlight } from './components/SponsoredSpotlight';
import { SponsorIcon } from './components/SponsorIcon';
import {
  trackAppDownload,
  trackAppView,
  trackSponsorClick,
} from './utils/analytics';
import { syncDocumentSeo } from './utils/seo';
import type {
  AppItem,
  CatalogSortOption,
  LegalPolicyTab,
  SiteMeta,
  SponsorAdLink,
  StorePlatformFilter,
} from './types';
import {
  APP_STORE_CATEGORIES,
  DEFAULT_APPS,
  DEFAULT_SPONSOR_LINKS,
  MRS_GRAVATAR_OWNER_PROFILE,
  getPublishingFeeLabels,
  countAppsByPlatform,
  filterCatalogApps,
  getDefaultPlatformForFilter,
  getDefaultSiteMeta,
  normalizeAssetPath,
  getAppLocalPackageUrl,
  matchesPlatformFilter,
  getLocalPublishedApps,
  mergeCatalogApps,
  resolveDeviceContext,
  detectClientDevicePlatform,
  apiFetch,
  groupSponsorsForSpotlight,
  pickContextualSponsor,
} from './data/catalog';
import {
  Search,
  Tv,
  Monitor,
  Smartphone,
  Download,
  AlertCircle,
  UploadCloud,
  ArrowRight,
  ShieldCheck,
  LayoutGrid,
  ListOrdered,
  UserCheck,
  ExternalLink,
} from 'lucide-react';

const CATEGORIES = ['All', ...APP_STORE_CATEGORIES];

export default function App() {
  const [apps, setApps] = useState<AppItem[]>([]);
  const [siteMeta, setSiteMeta] = useState<SiteMeta | null>(null);
  const resolvedSiteMeta = siteMeta ?? getDefaultSiteMeta();
  const { shortUsd: shortFeeUsdLabel, exactUsd: exactFeeUsdLabel } =
    getPublishingFeeLabels(resolvedSiteMeta);
  const [sponsors, setSponsors] = useState<SponsorAdLink[]>(DEFAULT_SPONSOR_LINKS);
  const [hasBackend, setHasBackend] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Filters & Search
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('All');
  const [selectedPlatform, setSelectedPlatform] = useState<StorePlatformFilter>('All');
  const [sortBy, setSortBy] = useState<CatalogSortOption>('popular');
  const [viewMode, setViewMode] = useState<'cards' | 'charts'>('cards');
  const [showcaseImgError, setShowcaseImgError] = useState(false);

  // Modals
  const [selectedApp, setSelectedApp] = useState<AppItem | null>(null);
  const [isPublishModalOpen, setIsPublishModalOpen] = useState(false);
  const [publishInitialCategory, setPublishInitialCategory] = useState<string | undefined>(undefined);
  const [publishInitialPlatform, setPublishInitialPlatform] = useState<string | undefined>(undefined);
  const [isLegalModalOpen, setIsLegalModalOpen] = useState(false);
  const [legalTab, setLegalTab] = useState<LegalPolicyTab>('privacy');
  const [ownerAvatarError, setOwnerAvatarError] = useState(false);

  // Mobile navigation
  const [mobileTab, setMobileTab] = useState<'discover' | 'categories' | 'publish' | 'legal'>('discover');

  // Toast
  const [activeDownloadNotification, setActiveDownloadNotification] = useState<string | null>(null);

  const fetchData = async () => {
    try {
      setLoading(true);
      setError(null);

      const [appsRes, metaRes, sponsorsRes] = await Promise.all([
        apiFetch('./api/apps').catch(() => null),
        apiFetch('./api/meta').catch(() => null),
        apiFetch('./api/sponsors').catch(() => null),
      ]);

      const localPublished = getLocalPublishedApps();
      const appsContentType = appsRes?.headers.get('content-type') || '';
      if (appsRes && appsRes.ok && appsContentType.includes('application/json')) {
        const appsData = await appsRes.json();
        setApps(mergeCatalogApps(appsData.apps || [], localPublished));
        setHasBackend(true);

        const metaContentType = metaRes?.headers.get('content-type') || '';
        if (metaRes && metaRes.ok && metaContentType.includes('application/json')) {
          const metaData = await metaRes.json();
          setSiteMeta(metaData.meta || getDefaultSiteMeta());
        } else {
          setSiteMeta(getDefaultSiteMeta());
        }

        const sponsorsContentType = sponsorsRes?.headers.get('content-type') || '';
        if (sponsorsRes && sponsorsRes.ok && sponsorsContentType.includes('application/json')) {
          const sponsorsData = await sponsorsRes.json();
          if (Array.isArray(sponsorsData.sponsors) && sponsorsData.sponsors.length > 0) {
            setSponsors(sponsorsData.sponsors);
          }
        }
      } else {
        setHasBackend(false);
        setApps(mergeCatalogApps(DEFAULT_APPS, localPublished));
        setSiteMeta(getDefaultSiteMeta());
        setSponsors(DEFAULT_SPONSOR_LINKS);
      }
    } catch (err) {
      console.warn('Falling back to static catalog:', err);
      setHasBackend(false);
      setApps(mergeCatalogApps(DEFAULT_APPS, getLocalPublishedApps()));
      setSiteMeta(getDefaultSiteMeta());
      setSponsors(DEFAULT_SPONSOR_LINKS);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchData();
  }, []);

  useEffect(() => {
    const anyModalOpen = Boolean(selectedApp || isPublishModalOpen || isLegalModalOpen);
    document.body.style.overflow = anyModalOpen ? 'hidden' : '';
    return () => {
      document.body.style.overflow = '';
    };
  }, [selectedApp, isPublishModalOpen, isLegalModalOpen]);

  // Sync sharing link from query parameter (?app=id)
  useEffect(() => {
    if (apps.length > 0) {
      const params = new URLSearchParams(window.location.search);
      const appQuery = params.get('app');
      if (appQuery) {
        const found = apps.find((a) => a.id.toLowerCase() === appQuery.toLowerCase());
        if (found) setSelectedApp(found);
      }
    }
  }, [apps]);

  // Keep document title, OpenGraph/Twitter tags, canonical link, and Schema.org JSON-LD synchronized
  useEffect(() => {
    syncDocumentSeo({
      apps,
      selectedApp,
      category: selectedCategory,
      platform: selectedPlatform,
    });
  }, [apps, selectedApp, selectedCategory, selectedPlatform]);

  const handleSelectApp = (app: AppItem) => {
    setSelectedApp(app);
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('app', app.id);
      window.history.replaceState({}, '', url.toString());
    } catch {}
    trackAppView(app);
  };

  const handleCloseDetail = () => {
    setSelectedApp(null);
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete('app');
      window.history.replaceState({}, '', url.toString());
    } catch {}
  };

  const handleReviewStatsUpdated = (appId: string, rating: number, reviewsCount: number) => {
    setApps((prev) =>
      prev.map((a) => (a.id === appId ? { ...a, rating, reviewsCount } : a))
    );
    setSelectedApp((prev) =>
      prev && prev.id === appId ? { ...prev, rating, reviewsCount } : prev
    );
  };

  const filteredApps = useMemo(() => {
    return filterCatalogApps(apps, {
      category: selectedCategory,
      platform: selectedPlatform,
      search: searchQuery,
      sortBy,
    });
  }, [apps, selectedCategory, selectedPlatform, searchQuery, sortBy]);

  const browserDevice = useMemo(() => detectClientDevicePlatform(), []);

  const featuredApp = useMemo(() => {
    return apps.find((a) => a.featured) || apps[0];
  }, [apps]);

  const effectiveDeviceContext = useMemo(
    () =>
      resolveDeviceContext({
        platform: selectedPlatform,
        preferredDevice: featuredApp?.platform,
        fallbackDevice: browserDevice,
      }),
    [selectedPlatform, featuredApp, browserDevice]
  );

  const todaySpotlight = useMemo(
    () =>
      groupSponsorsForSpotlight(sponsors, {
        platform: selectedPlatform,
        preferredDevice: effectiveDeviceContext,
      }).primaryFeatured,
    [sponsors, selectedPlatform, effectiveDeviceContext]
  );

  const categories = useMemo(() => {
    const dynamicCats = apps.map((a) => (a.category || '').trim()).filter(Boolean);
    const metaCats = siteMeta?.categories || [];
    const uniqueAll = Array.from(new Set([...APP_STORE_CATEGORIES, ...metaCats, ...dynamicCats]));
    return ['All', ...uniqueAll];
  }, [apps, siteMeta]);

  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = { All: apps.length };
    for (const app of apps) {
      const cat = (app.category || '').trim();
      if (cat) counts[cat] = (counts[cat] || 0) + 1;
    }
    return counts;
  }, [apps]);

  const platformCounts = useMemo(() => countAppsByPlatform(apps), [apps]);

  const openPublishWithContext = (cat?: string, plat?: StorePlatformFilter | string) => {
    setPublishInitialCategory(cat && cat !== 'All' ? cat : undefined);
    setPublishInitialPlatform(getDefaultPlatformForFilter(plat));
    setIsPublishModalOpen(true);
  };

  const handleDirectDownload = (app: AppItem) => {
    setApps((prev) =>
      prev.map((item) =>
        item.id === app.id ? { ...item, downloads: item.downloads + 1 } : item
      )
    );

    trackAppDownload(app);

    setActiveDownloadNotification(`Downloading ${app.fileName} directly from MRS App Store...`);
    setTimeout(() => setActiveDownloadNotification(null), 4000);

    const staticUrl = getAppLocalPackageUrl(app);

    const link = document.createElement('a');
    link.href = hasBackend ? `./api/download/${app.id}` : staticUrl;
    link.setAttribute('download', app.fileName);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handleSponsorClick = (sponsor: SponsorAdLink) => {
    setSponsors((prev) =>
      prev.map((item) =>
        item.id === sponsor.id ? { ...item, clicks: (item.clicks || 0) + 1 } : item
      )
    );
    trackSponsorClick(sponsor, selectedPlatform);
    if (hasBackend) {
      apiFetch(
        `./api/sponsors/${encodeURIComponent(sponsor.id)}/click`,
        { method: 'POST', keepalive: true },
        selectedPlatform !== 'All' ? selectedPlatform : undefined
      ).catch(() => {});
    }
  };

  const handleOpenLegal = (tab: 'privacy' | 'terms' | 'developer' | 'dmca' = 'privacy') => {
    setLegalTab(tab);
    setIsLegalModalOpen(true);
  };

  const handleMobileNav = (tab: 'discover' | 'categories' | 'publish' | 'legal') => {
    setMobileTab(tab);
    if (tab === 'discover') {
      setSelectedCategory('All');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else if (tab === 'categories') {
      const el = document.getElementById('catalog-section');
      if (el) el.scrollIntoView({ behavior: 'smooth' });
    } else if (tab === 'publish') {
      openPublishWithContext(selectedCategory, selectedPlatform);
    } else if (tab === 'legal') {
      handleOpenLegal('developer');
    }
  };

  return (
    <div className="min-h-screen bg-black text-zinc-100 flex flex-col font-sans selection:bg-blue-600 selection:text-white pb-20 md:pb-0">
      <Header
        onOpenPublish={() => openPublishWithContext(selectedCategory, selectedPlatform)}
        onOpenLegal={handleOpenLegal}
        onSelectCategory={(cat) => {
          setSelectedCategory(cat);
          setViewMode('cards');
        }}
        onSelectPlatform={(plat) => {
          setSelectedPlatform(plat);
          setViewMode('cards');
        }}
        onOpenCharts={() => {
          setSelectedCategory('All');
          setSelectedPlatform('All');
          setViewMode('charts');
        }}
        activeCategory={selectedCategory}
        activePlatform={selectedPlatform}
      />

      {activeDownloadNotification && (
        <div className="fixed top-20 left-3 right-3 sm:left-auto sm:right-8 z-50 pointer-events-none">
          <div className="p-3.5 sm:p-4 rounded-2xl bg-zinc-900 text-white shadow-2xl flex items-center gap-3 border border-white/15 text-xs font-semibold max-w-md sm:ml-auto">
            <Download className="w-4 h-4 text-blue-400 shrink-0" />
            <span className="truncate">{activeDownloadNotification}</span>
          </div>
        </div>
      )}

      <main className="flex-1 max-w-[1360px] w-full mx-auto px-4 sm:px-6 lg:px-8 pt-2 sm:pt-4">
        {!(featuredApp && !searchQuery && selectedCategory === 'All' && selectedPlatform === 'All') && (
          <h1 className="sr-only">
            MRS App Store – Android APK, Smart TV &amp; Windows Downloads
          </h1>
        )}
        {featuredApp && !searchQuery && selectedCategory === 'All' && selectedPlatform === 'All' && (
          <>
            <HeroFeatured
              app={featuredApp}
              onSelectApp={handleSelectApp}
              onDirectDownload={handleDirectDownload}
              hasBackend={hasBackend}
            />
            {todaySpotlight && (
              <div className="mb-4 rounded-[20px] bg-[#1c1c1e] border border-white/[0.08] px-4 sm:px-5 py-3 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-[22.5%] bg-[#2c2c2e] ring-1 ring-white/10 flex items-center justify-center text-[#0a84ff] shrink-0">
                    <SponsorIcon
                      sponsor={todaySpotlight}
                      devicePlatform={effectiveDeviceContext}
                      className="w-4 h-4"
                    />
                  </div>
                  <div className="min-w-0">
                    <p className="text-[11px] font-medium text-zinc-400 truncate">
                      <span className="text-[#0a84ff]">Sponsored</span>
                      <span aria-hidden="true"> · </span>
                      <span>{todaySpotlight.category}</span>
                      <span aria-hidden="true"> · </span>
                      <span>External Partner</span>
                    </p>
                    <p className="text-xs sm:text-sm font-bold text-white truncate">
                      {todaySpotlight.title}
                    </p>
                  </div>
                </div>
                <a
                  href={todaySpotlight.url}
                  target="_blank"
                  rel="noopener noreferrer sponsored"
                  onClick={() => handleSponsorClick(todaySpotlight)}
                  className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full bg-[#2c2c2e] hover:bg-[#3a3a3c] text-[#0a84ff] hover:text-white text-xs font-bold transition-colors whitespace-nowrap shrink-0 min-h-[38px]"
                >
                  <span>{todaySpotlight.ctaLabel || 'Open'}</span>
                  <ExternalLink className="w-3 h-3 shrink-0" />
                </a>
              </div>
            )}
          </>
        )}

        {/* Apple App Store Catalog Section */}
        <section id="catalog-section" className="mt-6 sm:mt-8 space-y-5 sm:space-y-6">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
            <div>
              <h2 className="text-2xl sm:text-3xl font-black text-white tracking-tight">
                {selectedPlatform !== 'All'
                  ? selectedCategory !== 'All'
                    ? `${selectedPlatform} · ${selectedCategory}`
                    : `${selectedPlatform} Apps`
                  : selectedCategory === 'All'
                  ? 'Android, Smart TV & Windows'
                  : selectedCategory}
              </h2>
              <p className="text-xs text-zinc-400 mt-1">
                Direct APK &amp; Windows (.exe / .msi / .msix / .appx / .zip) releases with SHA-256 checksums, real user reviews, and verified owner profiles.
              </p>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 w-full md:w-auto">
              <div className="relative flex-1 md:w-72">
                <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-500" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search App Store..."
                  className="w-full bg-[#1c1c1e] border border-white/[0.08] rounded-xl pl-10 pr-14 py-2.5 text-xs text-white placeholder:text-zinc-500 focus:outline-none focus:border-[#0a84ff] transition-colors min-h-[42px]"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="absolute right-3.5 top-1/2 -translate-y-1/2 text-xs text-[#0a84ff] hover:text-white min-h-[32px] px-1 font-medium"
                  >
                    Clear
                  </button>
                )}
              </div>

              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as any)}
                aria-label="Sort apps"
                className="w-full sm:w-auto bg-[#1c1c1e] border border-white/[0.08] rounded-xl px-3.5 py-2.5 text-xs text-zinc-200 focus:outline-none focus:border-[#0a84ff] min-h-[42px]"
              >
                <option value="popular">Top Charts</option>
                <option value="rating">Top Rated</option>
                <option value="newest">Latest</option>
              </select>
            </div>
          </div>

          {/* Platform Filter Bar (All · Android · Smart TV · Windows) */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div
              className="inline-flex items-center gap-1 p-1 bg-[#1c1c1e] border border-white/[0.08] rounded-xl overflow-x-auto no-scrollbar max-w-full"
              role="group"
              aria-label="Filter by platform"
            >
              {(
                [
                  { id: 'All', label: 'All Platforms', icon: LayoutGrid },
                  { id: 'Android', label: 'Android', icon: Smartphone },
                  { id: 'Smart TV', label: 'Smart TV', icon: Tv },
                  { id: 'Windows', label: 'Windows', icon: Monitor },
                ] as const
              ).map(({ id, label, icon: Icon }) => {
                const count = platformCounts[id];
                const isActive = selectedPlatform === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setSelectedPlatform(id)}
                    className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-all whitespace-nowrap shrink-0 min-h-[34px] tabular-nums ${
                      isActive
                        ? 'bg-[#0071e3] text-white shadow-sm'
                        : 'text-zinc-400 hover:text-white'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5 shrink-0" />
                    <span>{label}</span>
                    <span className={isActive ? 'text-blue-100' : 'text-zinc-500'}>
                      · {count}
                    </span>
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => openPublishWithContext(selectedCategory, selectedPlatform)}
              className="hidden sm:inline-flex items-center gap-1.5 text-xs font-semibold text-[#0a84ff] hover:underline underline-offset-4 whitespace-nowrap shrink-0"
            >
              <UploadCloud className="w-3.5 h-3.5" />
              <span>Publish Your App ({shortFeeUsdLabel}) ›</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-white/[0.08]">
            <div className="flex items-center gap-2 overflow-x-auto no-scrollbar max-w-full min-w-0">
              <div className="inline-flex items-center gap-1 p-1 bg-[#1c1c1e] border border-white/[0.08] rounded-xl shrink-0">
                {categories.map((cat) => {
                  const count = categoryCounts[cat] || 0;
                  return (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setSelectedCategory(cat)}
                      className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-all whitespace-nowrap shrink-0 min-h-[34px] tabular-nums ${
                        selectedCategory === cat
                          ? 'bg-white text-black shadow-sm'
                          : 'text-zinc-400 hover:text-white'
                      }`}
                    >
                      <span>{cat}</span>
                      {count > 0 && (
                        <span className={selectedCategory === cat ? 'text-zinc-600' : 'text-zinc-500'}>
                          · {count}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              <div
                className="inline-flex items-center gap-1 p-1 bg-[#1c1c1e] border border-white/[0.08] rounded-xl shrink-0"
                role="group"
                aria-label="Catalog layout"
              >
                <button
                  type="button"
                  onClick={() => setViewMode('cards')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg transition-all whitespace-nowrap min-h-[34px] ${
                    viewMode === 'cards' ? 'bg-white text-black shadow-sm' : 'text-zinc-400 hover:text-white'
                  }`}
                >
                  <LayoutGrid className="w-3.5 h-3.5" />
                  <span>Featured</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('charts')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg transition-all whitespace-nowrap min-h-[34px] ${
                    viewMode === 'charts' ? 'bg-white text-black shadow-sm' : 'text-zinc-400 hover:text-white'
                  }`}
                >
                  <ListOrdered className="w-3.5 h-3.5" />
                  <span>Top Charts</span>
                </button>
              </div>
            </div>
          </div>

          {loading ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6 py-8">
              {[1, 2, 3].map((n) => (
                <div key={n} className="h-56 rounded-[1.75rem] bg-zinc-900/50 border border-white/[0.08] animate-pulse p-6" />
              ))}
            </div>
          ) : error ? (
            <div className="p-8 rounded-[2rem] bg-red-950/30 border border-red-900/50 text-center space-y-3">
              <AlertCircle className="w-8 h-8 text-red-400 mx-auto" />
              <p className="text-sm font-semibold text-red-300">{error}</p>
              <button
                type="button"
                onClick={fetchData}
                className="px-5 py-2.5 bg-red-800 text-white rounded-full text-xs font-bold hover:bg-red-700 transition-colors"
              >
                Retry Connection
              </button>
            </div>
          ) : filteredApps.length === 0 ? (
            <div className="p-8 sm:p-12 text-center rounded-[24px] bg-[#1c1c1e] border border-white/[0.08] space-y-4">
              {selectedPlatform === 'Windows' ? (
                <Monitor className="w-8 h-8 text-[#0a84ff] mx-auto" />
              ) : (
                <Tv className="w-8 h-8 text-[#0a84ff] mx-auto" />
              )}
              <div className="space-y-1.5">
                <h3 className="text-base sm:text-lg font-bold text-white">
                  {selectedPlatform !== 'All' && !searchQuery
                    ? selectedCategory !== 'All'
                      ? `No ${selectedPlatform} apps in ${selectedCategory} yet`
                      : `No ${selectedPlatform} apps published yet`
                    : selectedCategory !== 'All' && !searchQuery
                    ? `No apps published in ${selectedCategory} yet`
                    : 'No applications match your search'}
                </h3>
                <p className="text-xs text-zinc-400 max-w-md mx-auto leading-relaxed">
                  {selectedPlatform === 'Windows' && !searchQuery
                    ? `Every listing in MRS App Store is a verified package submission. Publish the first Windows (.exe, .msi, .msix, .appx, .zip) app${
                        selectedCategory !== 'All' ? ` in ${selectedCategory}` : ''
                      } directly with on-chain BEP-20 verification.`
                    : (selectedCategory !== 'All' || selectedPlatform !== 'All') && !searchQuery
                    ? `Every listing in MRS App Store is a verified package submission. Publish the first ${
                        selectedPlatform !== 'All' ? `${selectedPlatform} ` : ''
                      }${selectedCategory !== 'All' ? `${selectedCategory} ` : ''}app directly with on-chain BEP-20 verification.`
                    : 'Reset your filters to browse all verified applications across the store.'}
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
                {(selectedCategory !== 'All' || selectedPlatform !== 'All') && !searchQuery && (
                  <button
                    type="button"
                    onClick={() => openPublishWithContext(selectedCategory, selectedPlatform)}
                    className="inline-flex items-center gap-2 px-5 py-2.5 bg-[#0071e3] hover:bg-[#0a84ff] text-white rounded-full text-xs font-bold transition-colors min-h-[42px]"
                  >
                    <UploadCloud className="w-3.5 h-3.5" />
                    <span>
                      Publish First {selectedPlatform !== 'All' ? `${selectedPlatform} ` : ''}
                      {selectedCategory !== 'All' ? `${selectedCategory} ` : ''}App ({shortFeeUsdLabel})
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setSelectedCategory('All');
                    setSelectedPlatform('All');
                  }}
                  className="px-5 py-2.5 bg-white text-black rounded-full text-xs font-bold hover:bg-zinc-200 transition-colors min-h-[42px]"
                >
                  View All Apps
                </button>
              </div>
            </div>
          ) : viewMode === 'charts' ? (
            <div className="bg-[#1c1c1e] border border-white/[0.08] rounded-[22px] divide-y divide-white/[0.08] overflow-hidden">
              {filteredApps.map((app, idx) => (
                <AppCard
                  key={app.id}
                  app={app}
                  variant="row"
                  rank={idx + 1}
                  onSelectApp={handleSelectApp}
                  onDirectDownload={handleDirectDownload}
                />
              ))}
            </div>
          ) : (
            <div
              className={`grid gap-5 ${
                filteredApps.length === 1
                  ? 'grid-cols-1 max-w-3xl'
                  : filteredApps.length === 2 || filteredApps.length === 4
                  ? 'grid-cols-1 md:grid-cols-2'
                  : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3'
              }`}
            >
              {filteredApps.map((app, idx) => (
                <AppCard
                  key={app.id}
                  app={app}
                  variant="card"
                  rank={sortBy === 'popular' ? idx + 1 : undefined}
                  onSelectApp={handleSelectApp}
                  onDirectDownload={handleDirectDownload}
                />
              ))}
            </div>
          )}

          {/* Contextual In-Catalog Sponsored Partner Placement */}
          {(() => {
            const contextual = pickContextualSponsor(sponsors, {
              platform: selectedPlatform === 'All' ? undefined : selectedPlatform,
              preferredDevice: effectiveDeviceContext,
              fallbackDevice: browserDevice,
              category: selectedCategory === 'All' ? undefined : selectedCategory,
              excludeIds:
                featuredApp && !searchQuery && selectedCategory === 'All' && selectedPlatform === 'All' && todaySpotlight
                  ? [todaySpotlight.id]
                  : [],
            });
            if (!contextual) return null;
            return (
              <div className="rounded-[20px] bg-[#1c1c1e] border border-white/[0.08] px-4 sm:px-5 py-3.5 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3.5 min-w-0">
                  <div className="w-10 h-10 rounded-[22.5%] bg-[#2c2c2e] ring-1 ring-white/10 flex items-center justify-center text-[#0a84ff] shrink-0">
                    <SponsorIcon
                      sponsor={contextual}
                      devicePlatform={effectiveDeviceContext}
                      className="w-4 h-4"
                    />
                  </div>
                  <div className="min-w-0 space-y-0.5">
                    <div className="text-[11px] font-medium text-zinc-400 truncate">
                      <span className="text-[#0a84ff]">Sponsored</span>
                      <span aria-hidden="true"> · </span>
                      <span>{contextual.platformHint}</span>
                      <span aria-hidden="true"> · </span>
                      <span>{contextual.category}</span>
                    </div>
                    <p className="text-xs sm:text-sm font-bold text-white truncate">
                      {contextual.title}
                    </p>
                    <p className="text-xs text-zinc-400 truncate">
                      {contextual.subtitle}
                    </p>
                  </div>
                </div>
                <a
                  href={contextual.url}
                  target="_blank"
                  rel="noopener noreferrer sponsored"
                  onClick={() => handleSponsorClick(contextual)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#0071e3] hover:bg-[#0a84ff] text-white text-xs font-bold transition-colors whitespace-nowrap shrink-0 min-h-[40px]"
                >
                  <span>{contextual.ctaLabel || 'Visit'}</span>
                  <ExternalLink className="w-3 h-3 shrink-0" />
                </a>
              </div>
            );
          })()}
        </section>

        <SponsoredSpotlight
          sponsors={sponsors}
          activePlatform={selectedPlatform}
          deviceContext={effectiveDeviceContext}
          onSponsorClick={handleSponsorClick}
        />

        {/* Apple Store Editorial Spotlight: Real Verified Store Owner & Developer Publishing */}
        {(() => {
          const storeOwner = siteMeta?.ownerProfile || MRS_GRAVATAR_OWNER_PROFILE;
          return (
            <section className="mt-12">
              <div className="overflow-hidden rounded-[24px] bg-[#1c1c1e] border border-white/[0.08] grid grid-cols-1 lg:grid-cols-12 items-stretch">
                <div className="lg:col-span-5 relative min-h-[220px] lg:min-h-[300px] bg-black flex items-center justify-center">
                  {!showcaseImgError ? (
                    <img
                      src={normalizeAssetPath('./assets/apple_tv_showcase.jpg')}
                      alt="Smart TV streaming hardware and remote"
                      onError={() => setShowcaseImgError(true)}
                      className="w-full h-full object-cover"
                      referrerPolicy="no-referrer"
                    />
                  ) : (
                    <div className="w-full h-full flex flex-col items-center justify-center gap-2 bg-gradient-to-br from-zinc-900 to-black text-[#0a84ff] p-6">
                      <Tv className="w-12 h-12" />
                      <span className="text-xs font-semibold text-zinc-400">Smart TV &amp; Android SDK</span>
                    </div>
                  )}
                </div>
                <div className="lg:col-span-7 p-6 sm:p-8 lg:p-10 flex flex-col justify-center gap-5">
                  <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-zinc-400">
                    <span className="text-[#0a84ff]">Official Store Owner &amp; Developer Program</span>
                    <span aria-hidden="true">·</span>
                    <span>All {categories.length - 1} App Categories Open</span>
                  </div>

                  {/* Store Owner Identity (Name & Avatar Only) */}
                  <div className="flex items-center gap-3.5 pb-4 border-b border-white/[0.08]">
                    {storeOwner.avatarUrl && !ownerAvatarError ? (
                      <img
                        src={storeOwner.avatarUrl}
                        alt={storeOwner.displayName}
                        onError={() => setOwnerAvatarError(true)}
                        className="w-14 h-14 rounded-[22.5%] object-cover ring-1 ring-white/20 shrink-0"
                        referrerPolicy="no-referrer"
                      />
                    ) : (
                      <div className="w-14 h-14 rounded-[22.5%] bg-[#2c2c2e] ring-1 ring-white/20 flex items-center justify-center text-[#0a84ff] shrink-0">
                        <UserCheck className="w-6 h-6" />
                      </div>
                    )}
                    <div className="min-w-0">
                      <span className="text-[11px] font-semibold text-zinc-400 block">Store Owner</span>
                      <h2 className="text-xl sm:text-2xl font-black text-white tracking-tight truncate">
                        {storeOwner.displayName}
                      </h2>
                    </div>
                  </div>

                  <div className="space-y-3">
                    <h3 className="text-lg sm:text-xl font-bold text-white tracking-tight text-balance">
                      Publish your Android, Smart TV &amp; Windows app across any category
                    </h3>
                    <p className="text-xs sm:text-sm text-zinc-300 leading-relaxed max-w-2xl">
                      Direct marketplace operated by {storeOwner.displayName}. Verify your one-time{' '}
                      {exactFeeUsdLabel} publishing fee on BNB Smart Chain (BEP-20), inspect your package manifest and SHA-256 signature (.apk, .exe, .msi, .msix, .appx, .zip), and publish live with direct downloads.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-3 pt-1">
                    <button
                      type="button"
                      onClick={() => openPublishWithContext(selectedCategory, selectedPlatform)}
                      className="inline-flex items-center gap-2 px-6 py-2.5 rounded-full bg-[#0071e3] hover:bg-[#0a84ff] text-white text-xs font-bold transition-colors min-h-[42px] whitespace-nowrap"
                    >
                      <span>Start App Submission ({shortFeeUsdLabel})</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                    <span className="inline-flex items-center gap-1.5 text-xs text-zinc-400">
                      <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
                      <span>Instant On-Chain BEP-20 Verification</span>
                    </span>
                  </div>
                </div>
              </div>
            </section>
          );
        })()}
      </main>

      <Footer
        siteMeta={resolvedSiteMeta}
        onOpenLegal={handleOpenLegal}
        onOpenPublish={() => openPublishWithContext(selectedCategory, selectedPlatform)}
      />

      <MobileBottomNav
        activeTab={mobileTab}
        onSelectTab={handleMobileNav}
      />

      <AppDetailModal
        app={selectedApp}
        onClose={handleCloseDetail}
        onDirectDownload={handleDirectDownload}
        hasBackend={hasBackend}
        onReviewStatsUpdated={handleReviewStatsUpdated}
        onOpenLegal={handleOpenLegal}
        sponsors={sponsors}
        onSponsorClick={handleSponsorClick}
      />

      <PublishAppModal
        isOpen={isPublishModalOpen}
        onClose={() => setIsPublishModalOpen(false)}
        hasBackend={hasBackend}
        siteMeta={resolvedSiteMeta}
        initialCategory={publishInitialCategory}
        initialPlatform={publishInitialPlatform}
        availableCategories={categories.filter((c) => c !== 'All')}
        onAppPublished={(newApp) => {
          const normalized: AppItem = {
            ...newApp,
            icon: normalizeAssetPath(newApp.icon),
            banner: normalizeAssetPath(newApp.banner),
            screenshots: (newApp.screenshots || []).map(normalizeAssetPath),
          };
          setApps((prev) => [normalized, ...prev.filter((a) => a.id !== normalized.id)]);
          if (normalized.category && selectedCategory !== 'All') {
            setSelectedCategory(normalized.category);
          }
          if (selectedPlatform !== 'All' && !matchesPlatformFilter(normalized, selectedPlatform)) {
            setSelectedPlatform('All');
          }
        }}
        onSelectApp={handleSelectApp}
      />

      <LegalPoliciesModal
        isOpen={isLegalModalOpen}
        onClose={() => setIsLegalModalOpen(false)}
        siteMeta={resolvedSiteMeta}
        initialTab={legalTab}
      />
    </div>
  );
}
