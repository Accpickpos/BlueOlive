"use client";

import { useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { ArrowLeft, ImageUp, Loader, Lock, Monitor, Moon, Palette, Sun, Trash2 } from "lucide-react";
import { api } from "@/lib/api";
import { useAuthContext, type Shop } from "@/lib/AuthContext";
import { getInitials, useBranding, useLogoObjectUrl } from "@/lib/branding";
import { useTheme, type ThemePreference } from "@/lib/theme";
import { LOCKED_NAV_PATHS, isNavPathHidden, menuConfig, navPath, type NavItem } from "@/lib/navigation";

const MAX_LOGO_MB = 2;
const ACCEPTED_LOGO_TYPES = "image/png,image/jpeg,image/webp,image/gif";

const THEME_OPTIONS: { value: ThemePreference; label: string; icon: typeof Sun }[] = [
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
  { value: "system", label: "Device setting", icon: Monitor },
];

function errorMessage(err: unknown, fallback: string): string {
  const data = (err as { response?: { data?: Record<string, unknown> } })?.response?.data;
  if (data) {
    for (const key of ["logo", "detail", "default_theme", "hidden_nav_items", "error"]) {
      const value = data[key];
      if (typeof value === "string") return value;
      if (Array.isArray(value) && typeof value[0] === "string") return value[0];
    }
  }
  return fallback;
}

function Section({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  return (
    <section className="bg-white rounded-xl border border-gray-200 shadow-sm">
      <div className="px-6 py-4 border-b border-gray-200">
        <h2 className="text-lg font-semibold text-gray-900">{title}</h2>
        <p className="text-sm text-gray-500 mt-0.5">{description}</p>
      </div>
      <div className="p-6">{children}</div>
    </section>
  );
}

function Status({ message }: { message: { kind: "ok" | "error"; text: string } | null }) {
  if (!message) return null;
  return (
    <p role="status" className={`text-sm ${message.kind === "ok" ? "text-green-700" : "text-red-700"}`}>
      {message.text}
    </p>
  );
}

// ---------------------------------------------------------------------------
// Logos
// ---------------------------------------------------------------------------

function ShopLogoCard({ shop, canEdit, onChanged }: { shop: Shop; canEdit: boolean; onChanged: () => Promise<void> }) {
  const preview = useLogoObjectUrl(shop);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const upload = async (file: File) => {
    setMessage(null);
    if (file.size > MAX_LOGO_MB * 1024 * 1024) {
      setMessage({ kind: "error", text: `Logo must be ${MAX_LOGO_MB} MB or smaller.` });
      return;
    }
    const form = new FormData();
    form.append("logo", file);
    setBusy(true);
    try {
      await api.post(`/api/v1/tenants/shops/${shop.id}/logo/`, form);
      await onChanged();
      setMessage({ kind: "ok", text: "Logo updated." });
    } catch (err) {
      setMessage({ kind: "error", text: errorMessage(err, "Could not upload the logo.") });
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  const remove = async () => {
    if (!window.confirm(`Remove the logo for ${shop.name}?`)) return;
    setMessage(null);
    setBusy(true);
    try {
      await api.delete(`/api/v1/tenants/shops/${shop.id}/logo/`);
      await onChanged();
      setMessage({ kind: "ok", text: "Logo removed." });
    } catch (err) {
      setMessage({ kind: "error", text: errorMessage(err, "Could not remove the logo.") });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex items-start gap-4 p-4 rounded-lg border border-gray-200">
      {preview ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={preview} alt={`${shop.name} logo`} className="w-16 h-16 rounded-lg object-contain bg-gray-50 border border-gray-200" />
      ) : (
        <div className="w-16 h-16 rounded-lg bg-gradient-to-br from-blue-500 to-blue-700 flex items-center justify-center text-white text-xl font-bold">
          {getInitials(shop.name)}
        </div>
      )}
      <div className="flex-1 min-w-0 space-y-2">
        <div>
          <p className="font-medium text-gray-900 truncate">{shop.name}</p>
          <p className="text-xs text-gray-500">
            {shop.is_head_office ? "Head office · used by shops without their own logo" : "Branch"}
          </p>
        </div>
        {canEdit && (
          <div className="flex flex-wrap gap-2">
            <input
              ref={inputRef}
              type="file"
              accept={ACCEPTED_LOGO_TYPES}
              className="hidden"
              onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])}
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => inputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm rounded-md bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {busy ? <Loader className="h-4 w-4 animate-spin" /> : <ImageUp className="h-4 w-4" />}
              {shop.has_logo ? "Replace logo" : "Upload logo"}
            </button>
            {shop.has_logo && (
              <button
                type="button"
                disabled={busy}
                onClick={remove}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50 disabled:opacity-50"
              >
                <Trash2 className="h-4 w-4" />
                Remove
              </button>
            )}
          </div>
        )}
        <Status message={message} />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Navigation
// ---------------------------------------------------------------------------

function NavToggleTree({
  items,
  hidden,
  onToggle,
  disabled,
  depth = 0,
}: {
  items: NavItem[];
  hidden: string[];
  onToggle: (path: string) => void;
  disabled: boolean;
  depth?: number;
}) {
  return (
    <ul className={depth === 0 ? "space-y-1" : "ml-6 mt-1 space-y-1 border-l border-gray-200 pl-3"}>
      {items.map((item) => {
        const path = navPath(item);
        const locked = LOCKED_NAV_PATHS.has(path);
        const ownHidden = hidden.includes(path);
        const parentHidden = !ownHidden && isNavPathHidden(path, hidden);
        // Only two levels: deeper entries (e.g. Debtors > Maintenance) follow their group.
        const children = item.type !== "link" && depth < 1 ? item.children : null;
        return (
          <li key={path}>
            <label className={`flex items-center gap-2 py-1 text-sm ${parentHidden ? "text-gray-400" : "text-gray-700"}`}>
              <input
                type="checkbox"
                className="h-4 w-4 rounded border-gray-300"
                checked={!ownHidden && !parentHidden}
                disabled={disabled || locked || parentHidden}
                onChange={() => onToggle(path)}
              />
              <item.icon className="h-4 w-4 text-gray-400" />
              <span>{item.name}</span>
              {locked && <Lock className="h-3 w-3 text-gray-400" aria-label="Always shown" />}
              {item.addon && <span className="text-xs text-gray-400">(add-on)</span>}
            </label>
            {children && (
              <NavToggleTree items={children} hidden={hidden} onToggle={onToggle} disabled={disabled} depth={depth + 1} />
            )}
          </li>
        );
      })}
    </ul>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export default function BrandingSettingsPage() {
  const { user, accessibleShops } = useAuthContext();
  const { hiddenNavItems, isLoaded, refresh } = useBranding();
  const { tenantDefault, setTenantDefault, userPreference, setUserPreference } = useTheme();
  const canEdit = user?.role === "ADMIN";

  const [themeMessage, setThemeMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [savingTheme, setSavingTheme] = useState(false);

  // null = no unsaved edits; show what is saved.
  const [draft, setDraft] = useState<string[] | null>(null);
  const hidden = draft ?? hiddenNavItems;
  const [navMessage, setNavMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [savingNav, setSavingNav] = useState(false);

  const navDirty = [...hidden].sort().join() !== [...hiddenNavItems].sort().join();

  const saveTenantTheme = async (value: ThemePreference) => {
    setThemeMessage(null);
    setSavingTheme(true);
    try {
      await api.patch("/api/v1/tenants/branding/", { default_theme: value });
      setTenantDefault(value);
      setThemeMessage({ kind: "ok", text: "Default theme saved." });
    } catch (err) {
      setThemeMessage({ kind: "error", text: errorMessage(err, "Could not save the default theme.") });
    } finally {
      setSavingTheme(false);
    }
  };

  const toggleNav = (path: string) =>
    setDraft(hidden.includes(path) ? hidden.filter((p) => p !== path) : [...hidden, path]);

  const saveNav = async () => {
    setNavMessage(null);
    setSavingNav(true);
    try {
      await api.patch("/api/v1/tenants/branding/", { hidden_nav_items: hidden });
      await refresh();
      setDraft(null);
      setNavMessage({ kind: "ok", text: "Navigation saved." });
    } catch (err) {
      setNavMessage({ kind: "error", text: errorMessage(err, "Could not save navigation.") });
    } finally {
      setSavingNav(false);
    }
  };

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <div>
        <Link href="/dashboard/admin/settings" className="inline-flex items-center gap-1 text-sm text-gray-500 hover:text-gray-700">
          <ArrowLeft className="h-4 w-4" /> Settings
        </Link>
        <h1 className="mt-2 text-2xl font-bold text-gray-900 flex items-center gap-2">
          <Palette className="h-6 w-6 text-blue-600" /> Branding
        </h1>
        <p className="text-sm text-gray-500 mt-1">
          How the system looks to your staff once they sign in. Each shop appears under its own name and logo.
        </p>
      </div>

      {!canEdit && (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          Only administrators can change branding. You can still choose the theme for this device.
        </p>
      )}

      <Section
        title="Shop logos"
        description="PNG, JPEG, WebP or GIF up to 2 MB. Square images work best; they are resized to 512 px. To change a shop's name, edit the shop in Settings."
      >
        {accessibleShops.length === 0 ? (
          <p className="text-sm text-gray-500">No shops found.</p>
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {accessibleShops.map((shop) => (
              <ShopLogoCard key={shop.id} shop={shop} canEdit={canEdit} onChanged={refresh} />
            ))}
          </div>
        )}
      </Section>

      <Section title="Theme" description="Light or dark appearance.">
        <div className="space-y-6">
          <fieldset>
            <legend className="text-sm font-medium text-gray-900">Default for your organisation</legend>
            <p className="text-xs text-gray-500 mb-2">Used on every device until someone picks their own.</p>
            <div className="flex flex-wrap gap-2">
              {THEME_OPTIONS.map(({ value, label, icon: Icon }) => (
                <button
                  key={value}
                  type="button"
                  disabled={!canEdit || savingTheme}
                  aria-pressed={tenantDefault === value}
                  onClick={() => saveTenantTheme(value)}
                  className={`inline-flex items-center gap-2 px-3 py-2 text-sm rounded-md border disabled:opacity-60 ${
                    tenantDefault === value
                      ? "border-blue-500 bg-blue-50 text-blue-700 font-medium"
                      : "border-gray-300 text-gray-700 hover:bg-gray-50"
                  }`}
                >
                  <Icon className="h-4 w-4" /> {label}
                </button>
              ))}
            </div>
            <div className="mt-2">
              <Status message={themeMessage} />
            </div>
          </fieldset>

          <fieldset>
            <legend className="text-sm font-medium text-gray-900">This device</legend>
            <p className="text-xs text-gray-500 mb-2">Only affects this browser. Also available from the toolbar.</p>
            <div className="flex flex-wrap gap-2">
              {[{ value: null, label: "Organisation default", icon: Palette }, ...THEME_OPTIONS].map(({ value, label, icon: Icon }) => (
                <button
                  key={label}
                  type="button"
                  aria-pressed={userPreference === value}
                  onClick={() => setUserPreference(value as ThemePreference | null)}
                  className={`inline-flex items-center gap-2 px-3 py-2 text-sm rounded-md border ${
                    userPreference === value
                      ? "border-blue-500 bg-blue-50 text-blue-700 font-medium"
                      : "border-gray-300 text-gray-700 hover:bg-gray-50"
                  }`}
                >
                  <Icon className="h-4 w-4" /> {label}
                </button>
              ))}
            </div>
          </fieldset>
        </div>
      </Section>

      <Section
        title="Navigation"
        description="Hide sidebar entries your organisation does not use. This tidies the menu; it does not change who can open a page."
      >
        <NavToggleTree items={menuConfig} hidden={hidden} onToggle={toggleNav} disabled={!canEdit || !isLoaded} />
        {canEdit && (
          <div className="mt-4 flex items-center gap-3">
            <button
              type="button"
              onClick={saveNav}
              disabled={!navDirty || savingNav}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm rounded-md bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {savingNav && <Loader className="h-4 w-4 animate-spin" />}
              Save navigation
            </button>
            {navDirty && (
              <button type="button" onClick={() => setDraft(null)} className="text-sm text-gray-600 hover:text-gray-900">
                Discard changes
              </button>
            )}
            <Status message={navMessage} />
          </div>
        )}
      </Section>
    </div>
  );
}
