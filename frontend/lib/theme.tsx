'use client';

/**
 * Light / dark theme.
 *
 * The effective preference is the user's own choice on this device if they
 * made one, otherwise the tenant's default (Tenant.default_theme, set on the
 * Branding page). "system" follows the device's prefers-color-scheme.
 *
 * State lives in localStorage and matchMedia, read through
 * useSyncExternalStore; the <html> class is updated whenever that store
 * changes (including from another tab). THEME_INIT_SCRIPT applies the same
 * rule in <head> before first paint so the page never flashes the wrong theme.
 */
import { createContext, useCallback, useContext, useMemo, useSyncExternalStore, type ReactNode } from 'react';

export type ThemePreference = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';

const USER_KEY = 'bo-theme';
const TENANT_DEFAULT_KEY = 'bo-theme-default';
const PREFERENCES: readonly ThemePreference[] = ['light', 'dark', 'system'];
const DARK_QUERY = '(prefers-color-scheme: dark)';

export const THEME_INIT_SCRIPT = `(function(){try{
var v=['light','dark','system'];
var p=localStorage.getItem('${USER_KEY}');
if(v.indexOf(p)<0)p=localStorage.getItem('${TENANT_DEFAULT_KEY}');
if(v.indexOf(p)<0)p='light';
var d=p==='dark'||(p==='system'&&window.matchMedia('${DARK_QUERY}').matches);
var e=document.documentElement;e.classList.toggle('dark',d);e.style.colorScheme=d?'dark':'light';
}catch(_){}})();`;

// ---------------------------------------------------------------------------
// External store
// ---------------------------------------------------------------------------

function readPreference(key: string): ThemePreference | null {
  try {
    const value = localStorage.getItem(key);
    return PREFERENCES.includes(value as ThemePreference) ? (value as ThemePreference) : null;
  } catch {
    return null;
  }
}

function writePreference(key: string, value: ThemePreference | null) {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    /* storage unavailable (private mode): the class below still applies */
  }
}

function resolve(preference: ThemePreference, systemDark: boolean): ResolvedTheme {
  return preference === 'dark' || (preference === 'system' && systemDark) ? 'dark' : 'light';
}

// Snapshot is a string so useSyncExternalStore can compare it by value.
function getSnapshot(): string {
  const user = readPreference(USER_KEY) ?? '';
  const tenant = readPreference(TENANT_DEFAULT_KEY) ?? 'light';
  const systemDark = window.matchMedia(DARK_QUERY).matches ? '1' : '0';
  return `${user}|${tenant}|${systemDark}`;
}

const SERVER_SNAPSHOT = '|light|0';
const getServerSnapshot = () => SERVER_SNAPSHOT;

function parseSnapshot(snapshot: string) {
  const [user, tenant, systemDark] = snapshot.split('|');
  const userPreference = (user || null) as ThemePreference | null;
  const tenantDefault = tenant as ThemePreference;
  const preference = userPreference ?? tenantDefault;
  return { userPreference, tenantDefault, preference, resolvedTheme: resolve(preference, systemDark === '1') };
}

function syncDocument() {
  const { resolvedTheme } = parseSnapshot(getSnapshot());
  const root = document.documentElement;
  root.classList.toggle('dark', resolvedTheme === 'dark');
  root.style.colorScheme = resolvedTheme;
}

const listeners = new Set<() => void>();

function emitChange() {
  syncDocument();
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const media = window.matchMedia(DARK_QUERY);
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key === USER_KEY || e.key === TENANT_DEFAULT_KEY) emitChange();
  };
  media.addEventListener('change', emitChange);
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    media.removeEventListener('change', emitChange);
    window.removeEventListener('storage', onStorage);
  };
}

// ---------------------------------------------------------------------------
// React API
// ---------------------------------------------------------------------------

interface ThemeContextValue {
  /** What the user picked on this device, or null if following the tenant default. */
  userPreference: ThemePreference | null;
  /** The preference in force: the user's choice, else the tenant default. */
  preference: ThemePreference;
  resolvedTheme: ResolvedTheme;
  tenantDefault: ThemePreference;
  /** Pass null to go back to the tenant default. */
  setUserPreference: (preference: ThemePreference | null) => void;
  setTenantDefault: (preference: ThemePreference) => void;
}

const ThemeContext = createContext<ThemeContextValue | undefined>(undefined);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  const setUserPreference = useCallback((next: ThemePreference | null) => {
    writePreference(USER_KEY, next);
    emitChange();
  }, []);

  const setTenantDefault = useCallback((next: ThemePreference) => {
    writePreference(TENANT_DEFAULT_KEY, next);
    emitChange();
  }, []);

  const value = useMemo(
    () => ({ ...parseSnapshot(snapshot), setUserPreference, setTenantDefault }),
    [snapshot, setUserPreference, setTenantDefault]
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  const context = useContext(ThemeContext);
  if (!context) throw new Error('useTheme must be used within ThemeProvider');
  return context;
}
