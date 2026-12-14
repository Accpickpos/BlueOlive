'use client';

/**
 * Tenant branding shown after sign-in: the current shop's name and logo in
 * place of "BlueOlive", the tenant's default theme, and which sidebar entries
 * the tenant has hidden. Before sign-in everything falls back to BlueOlive.
 *
 * Logo: the current shop's own, else the head office's, else none (the UI
 * then shows the shop's initials).
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api } from './api';
import { useAuthContext, type Shop } from './AuthContext';
import { useTheme, type ThemePreference } from './theme';

export const PLATFORM_NAME = 'BlueOlive';

export interface TenantBranding {
  company_name: string;
  default_theme: ThemePreference;
  hidden_nav_items: string[];
}

interface BrandingContextValue {
  /** Name to show in place of "BlueOlive": the current shop's name. */
  brandName: string;
  companyName: string | null;
  /** Object URL of the logo image, or null when there is none. */
  logoUrl: string | null;
  initials: string;
  hiddenNavItems: string[];
  /** Branding endpoint data was loaded (false before sign-in). */
  isLoaded: boolean;
  /** Re-read tenant branding and the shop list (e.g. after a logo upload). */
  refresh: () => Promise<void>;
}

const BrandingContext = createContext<BrandingContextValue | undefined>(undefined);

export function logoEndpoint(shop: Pick<Shop, 'id' | 'logo_version'>) {
  return `/api/v1/tenants/shops/${shop.id}/logo/?v=${shop.logo_version ?? ''}`;
}

export function getInitials(name: string) {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return 'BO';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

/** Fetch a logo as an object URL (the endpoint needs auth, so no plain <img src>). */
export async function fetchLogoObjectUrl(shop: Pick<Shop, 'id' | 'logo_version'>): Promise<string> {
  const response = await api.get(logoEndpoint(shop), { responseType: 'blob' });
  return URL.createObjectURL(response.data as Blob);
}

/**
 * Object URL for a shop's logo, or null. Refetches only when the logo version
 * changes, and revokes URLs it no longer needs.
 */
export function useLogoObjectUrl(shop: Pick<Shop, 'id' | 'has_logo' | 'logo_version'> | null) {
  const key = shop?.has_logo ? `${shop.id}:${shop.logo_version ?? ''}` : null;
  const [loaded, setLoaded] = useState<{ key: string; url: string | null } | null>(null);

  useEffect(() => {
    if (!shop || !key) return;
    let cancelled = false;
    let created: string | null = null;
    fetchLogoObjectUrl(shop)
      .then((objectUrl) => {
        if (cancelled) return URL.revokeObjectURL(objectUrl);
        created = objectUrl;
        setLoaded({ key, url: objectUrl });
      })
      .catch(() => {
        if (!cancelled) setLoaded({ key, url: null });
      });
    return () => {
      cancelled = true;
      if (created) URL.revokeObjectURL(created);
    };
    // key captures everything about `shop` this effect reads
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return key && loaded?.key === key ? loaded.url : null;
}

async function fetchBranding(): Promise<TenantBranding | null> {
  try {
    const response = await api.get<TenantBranding>('/api/v1/tenants/branding/');
    return response.data;
  } catch {
    // Branding is cosmetic: on failure keep the BlueOlive defaults.
    return null;
  }
}

export function BrandingProvider({ children }: { children: ReactNode }) {
  const { user, currentShop, accessibleShops, refetchShops } = useAuthContext();
  const { setTenantDefault } = useTheme();
  const [fetched, setFetched] = useState<TenantBranding | null>(null);
  // Ignore data from a previous session once signed out.
  const branding = user ? fetched : null;

  const applyBranding = useCallback(
    (data: TenantBranding | null) => {
      setFetched(data);
      if (data) setTenantDefault(data.default_theme);
    },
    [setTenantDefault]
  );

  const userId = user?.id;
  useEffect(() => {
    if (userId === undefined) return;
    let cancelled = false;
    fetchBranding().then((data) => {
      if (!cancelled) applyBranding(data);
    });
    return () => {
      cancelled = true;
    };
  }, [userId, applyBranding]);

  const logoShop = useMemo(() => {
    if (!user) return null;
    if (currentShop?.has_logo) return currentShop;
    return accessibleShops.find((s) => s.is_head_office && s.has_logo) ?? null;
  }, [user, currentShop, accessibleShops]);

  const logoUrl = useLogoObjectUrl(logoShop);

  const brandName = (user && (currentShop?.name || branding?.company_name)) || PLATFORM_NAME;

  useDocumentBranding(user ? brandName : null, logoUrl);

  const refresh = useCallback(async () => {
    const [data] = await Promise.all([fetchBranding(), refetchShops()]);
    applyBranding(data);
  }, [applyBranding, refetchShops]);

  const value = useMemo<BrandingContextValue>(
    () => ({
      brandName,
      companyName: branding?.company_name ?? null,
      logoUrl,
      initials: getInitials(brandName),
      hiddenNavItems: branding?.hidden_nav_items ?? [],
      isLoaded: branding !== null,
      refresh,
    }),
    [brandName, branding, logoUrl, refresh]
  );

  return <BrandingContext.Provider value={value}>{children}</BrandingContext.Provider>;
}

/**
 * Put the brand name in the browser tab title and the logo in the favicon.
 * Route layouts set their own titles ("Cash Book"), so the brand is appended
 * whenever Next.js rewrites <title>.
 */
function useDocumentBranding(brandName: string | null, logoUrl: string | null) {
  const originalFavicon = useRef<string | null>(null);

  useEffect(() => {
    if (!brandName) return;
    // rawTitle is what Next.js last set; lastSet is what we turned it into.
    let rawTitle = document.title;
    let lastSet: string | null = null;
    const apply = () => {
      if (document.title !== lastSet) rawTitle = document.title;
      const raw = rawTitle.trim();
      const next = !raw || raw.startsWith(PLATFORM_NAME) ? brandName : `${raw} | ${brandName}`;
      lastSet = next;
      if (document.title !== next) document.title = next;
    };
    apply();
    const observer = new MutationObserver(apply);
    observer.observe(document.head, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      document.title = rawTitle;
    };
  }, [brandName]);

  useEffect(() => {
    let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (!logoUrl) {
      if (link && originalFavicon.current !== null) link.href = originalFavicon.current;
      return;
    }
    if (!link) {
      link = document.createElement('link');
      link.rel = 'icon';
      document.head.appendChild(link);
    }
    if (originalFavicon.current === null) originalFavicon.current = link.href;
    link.href = logoUrl;
  }, [logoUrl]);
}

export function useBranding() {
  const context = useContext(BrandingContext);
  if (!context) throw new Error('useBranding must be used within BrandingProvider');
  return context;
}
