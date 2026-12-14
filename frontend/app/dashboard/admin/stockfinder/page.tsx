// app/dashboard/admin/stockfinder/page.tsx
"use client";
import { useCallback, useEffect, useState } from "react";
import { Check, Copy, KeyRound, Link2, Loader, Plug, RefreshCw, Settings, Unplug, X } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { api } from "@/lib/api";
import type { MaybeAxiosError } from "@/lib/types/errors";

interface StockFinderConfig {
  id: number;
  name: string;
  fitment_center_code: string;
  is_active: boolean;
  enable_custom_pricing: boolean;
  custom_price_field_1: string;
  custom_price_field_2: string;
  custom_price_field_3: string;
  sales_order_action: "none" | "job_card" | "invoice";
  purchase_order_action: "none" | "purchase_order";
  debtor_account: string;
  supplier_number: string;
  connection_key_prefix: string;
  connection_key_created_at: string | null;
  last_inbound_at: string | null;
  is_connected: boolean;
}

interface ConnectionInfo {
  base_url: string;
  price_fields: string[];
}

const PRICE_LABELS: Record<string, string> = {
  cost_price: "Cost price",
  average_cost: "Average cost",
  selling_price_1: "Selling price 1",
  selling_price_2: "Selling price 2",
  selling_price_3: "Selling price 3",
};

function errorText(err: unknown, fallback: string) {
  const data = (err as MaybeAxiosError).response?.data as Record<string, unknown> | undefined;
  if (!data) return fallback;
  if (typeof data.detail === "string") return data.detail;
  if (typeof data.error === "string") return data.error;
  return Object.entries(data)
    .map(([field, msg]) => `${field}: ${Array.isArray(msg) ? msg.join(" ") : String(msg)}`)
    .join(" · ");
}

function CopyField({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard blocked - the value is still selectable */
    }
  };
  return (
    <div>
      <p className="text-sm font-medium text-gray-700 mb-1">{label}</p>
      <div className="flex gap-2">
        <code className="flex-1 min-w-0 px-3 py-2 bg-gray-50 border rounded-lg text-sm break-all select-all">
          {value}
        </code>
        <button
          type="button"
          onClick={copy}
          className="flex items-center gap-1 px-3 py-2 text-sm border rounded-lg hover:bg-gray-50 shrink-0"
          aria-label={`Copy ${label}`}
        >
          {copied ? <Check className="h-4 w-4 text-green-600" /> : <Copy className="h-4 w-4" />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
    </div>
  );
}

export default function StockfinderSettingsPage() {
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [config, setConfig] = useState<StockFinderConfig | null>(null);
  const [form, setForm] = useState<Partial<StockFinderConfig>>({});
  const [info, setInfo] = useState<ConnectionInfo | null>(null);
  const [newKey, setNewKey] = useState<string | null>(null);

  // `loading` starts true; later refreshes ("Check status") update in place.
  const load = useCallback(async () => {
    try {
      const [configs, connection] = await Promise.all([
        api.get("/api/v1/stockfinder/configs/"),
        api.get("/api/v1/stockfinder/configs/connection-info/"),
      ]);
      const list: StockFinderConfig[] = configs.data.results || configs.data;
      const current = list.find((c) => c.is_active) || list[0] || null;
      setConfig(current);
      setForm(current || {});
      setInfo(connection.data);
    } catch (err) {
      setError(errorText(err, "Could not load Stockfinder settings."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- load only sets state after awaits
    load();
  }, [load]);

  const ensureConfig = async (): Promise<StockFinderConfig> => {
    if (config) return config;
    const created = await api.post("/api/v1/stockfinder/configs/", { name: "Stockfinder" });
    setConfig(created.data);
    setForm(created.data);
    return created.data;
  };

  const generateKey = async () => {
    if (config?.connection_key_prefix &&
        !confirm("Stockfinder will stop working until you give it the new key. Continue?")) return;
    setBusy(true);
    setError(null);
    try {
      const target = await ensureConfig();
      const res = await api.post(`/api/v1/stockfinder/configs/${target.id}/generate-key/`);
      setNewKey(res.data.connection_key);
      setConfig(res.data.config);
      setForm((f) => ({ ...res.data.config, ...f, connection_key_prefix: res.data.config.connection_key_prefix }));
    } catch (err) {
      setError(errorText(err, "Could not generate a connection key."));
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    if (!config || !confirm("Disconnect Stockfinder? It will no longer be able to read stock or send orders.")) return;
    setBusy(true);
    try {
      const res = await api.post(`/api/v1/stockfinder/configs/${config.id}/revoke-key/`);
      setConfig(res.data);
      setNewKey(null);
      setNotice("Stockfinder disconnected.");
    } catch (err) {
      setError(errorText(err, "Could not disconnect."));
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const target = await ensureConfig();
      const payload = {
        fitment_center_code: form.fitment_center_code || "",
        sales_order_action: form.sales_order_action || "job_card",
        purchase_order_action: form.purchase_order_action || "purchase_order",
        debtor_account: form.debtor_account || "",
        supplier_number: form.supplier_number || "",
        enable_custom_pricing: Boolean(form.enable_custom_pricing),
        custom_price_field_1: form.custom_price_field_1 || "",
        custom_price_field_2: form.custom_price_field_2 || "",
        custom_price_field_3: form.custom_price_field_3 || "",
      };
      const res = await api.patch(`/api/v1/stockfinder/configs/${target.id}/`, payload);
      setConfig(res.data);
      setForm(res.data);
      setNotice("Settings saved.");
    } catch (err) {
      setError(errorText(err, "Could not save settings."));
    } finally {
      setBusy(false);
    }
  };

  const selectedPrices = [form.custom_price_field_1, form.custom_price_field_2, form.custom_price_field_3]
    .filter(Boolean) as string[];

  const togglePrice = (field: string) => {
    const next = selectedPrices.includes(field)
      ? selectedPrices.filter((f) => f !== field)
      : [...selectedPrices, field].slice(0, 3);
    setForm({
      ...form,
      enable_custom_pricing: next.length > 0,
      custom_price_field_1: next[0] || "",
      custom_price_field_2: next[1] || "",
      custom_price_field_3: next[2] || "",
    });
  };

  const status = !config?.connection_key_prefix
    ? { label: "Not connected", tone: "bg-gray-100 text-gray-700" }
    : config.last_inbound_at
      ? { label: "Connected", tone: "bg-green-100 text-green-800" }
      : { label: "Waiting for Stockfinder", tone: "bg-amber-100 text-amber-800" };

  if (loading) {
    return (
      <div className="flex justify-center py-16">
        <Loader className="h-8 w-8 animate-spin text-blue-600" />
      </div>
    );
  }

  return (
    <div className="container mx-auto p-4 sm:p-6 max-w-4xl">
      <div className="mb-6">
        <h1 className="text-3xl font-bold text-gray-900 flex items-center gap-2">
          <Settings className="h-8 w-8" />
          Stockfinder
        </h1>
        <p className="text-gray-600 mt-1">
          Let Stockfinder see this shop&apos;s stock and send its orders straight into job cards, invoices and
          purchase orders.
        </p>
      </div>

      {error && (
        <div className="mb-4 p-4 bg-red-50 border border-red-200 rounded-lg flex items-start gap-2">
          <X className="h-5 w-5 text-red-500 shrink-0" />
          <span className="text-red-700">{error}</span>
          <button onClick={() => setError(null)} className="ml-auto text-red-500" aria-label="Dismiss">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
      {notice && (
        <div className="mb-4 p-4 bg-green-50 border border-green-200 rounded-lg flex items-center gap-2">
          <Check className="h-5 w-5 text-green-500" />
          <span className="text-green-700">{notice}</span>
          <button onClick={() => setNotice(null)} className="ml-auto text-green-500" aria-label="Dismiss">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Step 1: connect */}
      <Card className="mb-6">
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-3">
            <span className="flex items-center gap-2">
              <Plug className="h-5 w-5" /> 1. Connect
            </span>
            <span className={`px-2 py-0.5 text-xs rounded-full ${status.tone}`}>{status.label}</span>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {newKey ? (
            <div className="space-y-4">
              <p className="text-sm text-gray-700">
                Give these two values to Stockfinder (or paste them into your Stockfinder account).
                <strong> The key is shown only once</strong>: copy it now.
              </p>
              {info && <CopyField label="API address" value={info.base_url} />}
              <CopyField label="Connection key" value={newKey} />
              <button
                onClick={() => setNewKey(null)}
                className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700"
              >
                I&apos;ve copied it
              </button>
            </div>
          ) : config?.connection_key_prefix ? (
            <div className="space-y-3">
              {info && <CopyField label="API address" value={info.base_url} />}
              <p className="text-sm text-gray-600">
                Key <code className="bg-gray-100 px-1">{config.connection_key_prefix}…</code> issued{" "}
                {config.connection_key_created_at && new Date(config.connection_key_created_at).toLocaleString()}.{" "}
                {config.last_inbound_at
                  ? `Stockfinder last connected ${new Date(config.last_inbound_at).toLocaleString()}.`
                  : "Stockfinder hasn't connected yet."}
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  onClick={load}
                  disabled={busy}
                  className="flex items-center gap-1 px-3 py-1.5 text-sm border rounded-lg hover:bg-gray-50"
                >
                  <RefreshCw className="h-3 w-3" /> Check status
                </button>
                <button
                  onClick={generateKey}
                  disabled={busy}
                  className="flex items-center gap-1 px-3 py-1.5 text-sm border rounded-lg hover:bg-gray-50"
                >
                  <KeyRound className="h-3 w-3" /> New key
                </button>
                <button
                  onClick={disconnect}
                  disabled={busy}
                  className="flex items-center gap-1 px-3 py-1.5 text-sm text-red-600 border border-red-200 rounded-lg hover:bg-red-50"
                >
                  <Unplug className="h-3 w-3" /> Disconnect
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <p className="text-sm text-gray-700">
                Generate a connection key, then give it and the API address to Stockfinder. That&apos;s the
                whole setup: no passwords or URLs to type in.
              </p>
              <button
                onClick={generateKey}
                disabled={busy}
                className="flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:bg-gray-400"
              >
                {busy ? <Loader className="h-4 w-4 animate-spin" /> : <Link2 className="h-4 w-4" />}
                Generate connection key
              </button>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Step 2: what happens to orders */}
      <Card className="mb-6">
        <CardHeader>
          <CardTitle>2. When Stockfinder sends an order</CardTitle>
        </CardHeader>
        <CardContent className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label htmlFor="sf-sales-action" className="block text-sm font-medium text-gray-700 mb-1">
              Customer orders (fitments)
            </label>
            <select
              id="sf-sales-action"
              value={form.sales_order_action || "job_card"}
              onChange={(e) =>
                setForm({ ...form, sales_order_action: e.target.value as StockFinderConfig["sales_order_action"] })
              }
              className="w-full px-3 py-2 border rounded-lg"
            >
              <option value="job_card">Create a job card</option>
              <option value="invoice">Create a job card and invoice it</option>
              <option value="none">Just list it (I&apos;ll create documents myself)</option>
            </select>
          </div>
          <div>
            <label htmlFor="sf-debtor" className="block text-sm font-medium text-gray-700 mb-1">
              Invoice to debtor account no.
            </label>
            <input
              id="sf-debtor"
              inputMode="numeric"
              value={form.debtor_account || ""}
              onChange={(e) => setForm({ ...form, debtor_account: e.target.value })}
              className="w-full px-3 py-2 border rounded-lg"
              placeholder="e.g. 5001"
            />
            <p className="text-xs text-gray-500 mt-1">Needed only when orders are invoiced.</p>
          </div>
          <div>
            <label htmlFor="sf-po-action" className="block text-sm font-medium text-gray-700 mb-1">
              Stock bought on Stockfinder
            </label>
            <select
              id="sf-po-action"
              value={form.purchase_order_action || "purchase_order"}
              onChange={(e) =>
                setForm({
                  ...form,
                  purchase_order_action: e.target.value as StockFinderConfig["purchase_order_action"],
                })
              }
              className="w-full px-3 py-2 border rounded-lg"
            >
              <option value="purchase_order">Create a purchase order</option>
              <option value="none">Just list it (I&apos;ll create the PO myself)</option>
            </select>
          </div>
          <div>
            <label htmlFor="sf-supplier" className="block text-sm font-medium text-gray-700 mb-1">
              Supplier number for those purchases
            </label>
            <input
              id="sf-supplier"
              value={form.supplier_number || ""}
              onChange={(e) => setForm({ ...form, supplier_number: e.target.value })}
              className="w-full px-3 py-2 border rounded-lg"
              placeholder="e.g. 900"
            />
          </div>
          <div>
            <label htmlFor="sf-fitment" className="block text-sm font-medium text-gray-700 mb-1">
              Fitment centre code (optional)
            </label>
            <input
              id="sf-fitment"
              value={form.fitment_center_code || ""}
              onChange={(e) => setForm({ ...form, fitment_center_code: e.target.value })}
              className="w-full px-3 py-2 border rounded-lg"
              placeholder="As used in Stockfinder, e.g. JHB001"
            />
          </div>
        </CardContent>
      </Card>

      {/* Step 3: prices */}
      <Card className="mb-6">
        <CardHeader>
          <CardTitle>3. Prices Stockfinder can see</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm text-gray-600">
            Stockfinder always gets stock code, description, quantity on hand and available, cost price and
            retail price (selling price 1). Pick up to three extra prices to show as well.
          </p>
          <div className="flex flex-wrap gap-4">
            {(info?.price_fields || [])
              .filter((f) => f !== "cost_price" && f !== "selling_price_1")
              .map((field) => (
                <label key={field} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="h-4 w-4"
                    checked={selectedPrices.includes(field)}
                    disabled={!selectedPrices.includes(field) && selectedPrices.length >= 3}
                    onChange={() => togglePrice(field)}
                  />
                  {PRICE_LABELS[field] || field}
                </label>
              ))}
          </div>
        </CardContent>
      </Card>

      <button
        onClick={save}
        disabled={busy}
        className="flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:bg-gray-400"
      >
        {busy ? <Loader className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
        Save settings
      </button>
    </div>
  );
}
