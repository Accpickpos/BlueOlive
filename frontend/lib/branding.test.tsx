import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isNavPathHidden, menuConfig, navPath } from './navigation';
import { THEME_INIT_SCRIPT, ThemeProvider, useTheme } from './theme';
import { getInitials } from './branding';

describe('isNavPathHidden', () => {
  it('hides an entry and everything under it', () => {
    const hidden = ['/dashboard/admin/debtors'];
    expect(isNavPathHidden('/dashboard/admin/debtors', hidden)).toBe(true);
    expect(isNavPathHidden('/dashboard/admin/debtors/reports', hidden)).toBe(true);
    expect(isNavPathHidden('/dashboard/admin/debtors-other', hidden)).toBe(false);
    expect(isNavPathHidden('/dashboard/admin/creditors', hidden)).toBe(false);
  });

  it('never hides locked entries, even via a hidden ancestor', () => {
    const hidden = ['/dashboard', '/dashboard/admin', '/dashboard/admin/settings'];
    expect(isNavPathHidden('/dashboard', hidden)).toBe(false);
    expect(isNavPathHidden('/dashboard/admin/settings/branding', hidden)).toBe(false);
    // Locked entries in the list are ignored entirely, not treated as ancestors.
    expect(isNavPathHidden('/dashboard/pos', hidden)).toBe(false);
  });

  it('gives every menu entry a path the backend accepts', () => {
    const pattern = /^\/dashboard(\/[a-z0-9-]+)*$/; // NAV_PATH_RE in tenancy/branding.py
    const walk = (items: typeof menuConfig): string[] =>
      items.flatMap((i) => [navPath(i), ...(i.type === 'link' ? [] : walk(i.children))]);
    for (const path of walk(menuConfig)) expect(path).toMatch(pattern);
  });
});

describe('getInitials', () => {
  it('uses the first letters of the first two words', () => {
    expect(getInitials('Main Street Hardware')).toBe('MS');
    expect(getInitials('acme')).toBe('AC');
    expect(getInitials('  ')).toBe('BO');
  });
});

function mockSystemDark(dark: boolean) {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: dark && query.includes('dark'),
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
}

function Probe() {
  const { preference, resolvedTheme, setUserPreference, setTenantDefault } = useTheme();
  return (
    <div>
      <span data-testid="state">{`${preference}/${resolvedTheme}`}</span>
      <button onClick={() => setUserPreference('dark')}>dark</button>
      <button onClick={() => setUserPreference(null)}>reset</button>
      <button onClick={() => setTenantDefault('system')}>tenant-system</button>
    </div>
  );
}

describe('theme', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.className = '';
    mockSystemDark(false);
  });

  it('init script follows user choice, then tenant default, then light', () => {
    const run = () => new Function(THEME_INIT_SCRIPT)();
    run();
    expect(document.documentElement.classList.contains('dark')).toBe(false);

    localStorage.setItem('bo-theme-default', 'dark');
    run();
    expect(document.documentElement.classList.contains('dark')).toBe(true);

    localStorage.setItem('bo-theme', 'light');
    run();
    expect(document.documentElement.classList.contains('dark')).toBe(false);
  });

  it('user choice overrides the tenant default and updates <html>', () => {
    mockSystemDark(true);
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>
    );
    expect(screen.getByTestId('state').textContent).toBe('light/light');

    act(() => screen.getByText('tenant-system').click());
    expect(screen.getByTestId('state').textContent).toBe('system/dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);

    act(() => screen.getByText('dark').click());
    expect(localStorage.getItem('bo-theme')).toBe('dark');

    act(() => screen.getByText('reset').click());
    expect(localStorage.getItem('bo-theme')).toBeNull();
    expect(screen.getByTestId('state').textContent).toBe('system/dark');
  });
});
