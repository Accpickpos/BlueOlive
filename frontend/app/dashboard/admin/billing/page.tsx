// app/dashboard/admin/billing/page.tsx
"use client";

import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CreditCard, Loader, CheckCircle2, AlertTriangle, XCircle, RefreshCw } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  cancelSubscription,
  changeSubscriptionPlan,
  getBillingSummary,
  startCheckout,
  type BillingSummary,
} from "@/lib/api";
import type { MaybeAxiosError } from "@/lib/types/errors";

type Notice = { kind: "success" | "info" | "error"; text: string } | null;

const STATUS_STYLES: Record<BillingSummary["subscription"]["status"], { label: string; className: string }> = {
  TRIAL: { label: "Free trial", className: "bg-blue-100 text-blue-800" },
  ACTIVE: { label: "Active", className: "bg-green-100 text-green-800" },
  PAST_DUE: { label: "Payment overdue", className: "bg-amber-100 text-amber-800" },
  CANCELLED: { label: "Cancelled", className: "bg-gray-200 text-gray-800" },
  EXPIRED: { label: "Expired", className: "bg-red-100 text-red-800" },
  SUSPENDED: { label: "Suspended", className: "bg-red-100 text-red-800" },
};

const PAYMENT_STATUS_STYLES: Record<string, string> = {
  SUCCEEDED: "text-green-700",
  PENDING: "text-gray-500",
  PROCESSING: "text-gray-500",
  FAILED: "text-red-700",
  REFUNDED: "text-amber-700",
  VOIDED: "text-gray-500",
};

const PERIOD_LABELS: Record<number, string> = { 30: "month", 90: "quarter", 180: "6 months", 365: "year" };

function formatMoney(amount: string, currency: string) {
  const value = Number(amount);
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency: currency || "ZAR" }).format(value);
  } catch {
    return `${currency} ${value.toFixed(2)}`;
  }
}

function formatDate(value: string | null) {
  if (!value) return "—";
  return new Date(value).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

function daysUntil(value: string) {
  const end = new Date(value + "T23:59:59");
  return Math.ceil((end.getTime() - Date.now()) / 86_400_000);
}

export default function BillingPage() {
  // Read once from the URL: ?payment=success|cancelled is added by the
  // gateway's return/cancel redirect, ?blocked=1 by the API client when a
  // lapsed subscription blocked a request.
  const [returnOutcome] = useState<string | null>(() =>
    typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("payment")
  );
  const [wasBlocked] = useState(
    () => typeof window !== "undefined" && new URLSearchParams(window.location.search).get("blocked") === "1"
  );
  const [returnedAt] = useState(() => Date.now());
  const [busy, setBusy] = useState<null | "pay" | "cancel" | number>(null);
  const [actionNotice, setActionNotice] = useState<Notice>(null);
  const [noticeDismissed, setNoticeDismissed] = useState(false);
  const [confirming, setConfirming] = useState<null | "cancel" | number>(null);

  useEffect(() => {
    // Drop the query string so a refresh doesn't repeat the message.
    if (returnOutcome || wasBlocked) window.history.replaceState(null, "", window.location.pathname);
  }, [returnOutcome, wasBlocked]);

  const isConfirmed = (data: BillingSummary | undefined) =>
    !!data?.payments.some(
      (p) => p.status === "SUCCEEDED" && p.paid_at && new Date(p.paid_at).getTime() > returnedAt - 15 * 60_000
    );

  const queryClient = useQueryClient();
  const { data: billing, isLoading, error, refetch } = useQuery({
    queryKey: ["billing-summary"],
    queryFn: getBillingSummary,
    retry: false,
    // After returning from the gateway, its confirmation reaches our server
    // separately (usually within seconds): poll for it instead of trusting
    // the redirect. Stop once confirmed or after ~30s.
    refetchInterval: (query) =>
      returnOutcome === "success" && !isConfirmed(query.state.data) && query.state.dataUpdateCount < 10
        ? 3000
        : false,
  });
  const pollsDone = queryClient.getQueryState(["billing-summary"])?.dataUpdateCount ?? 0;

  let notice: Notice = null;
  if (actionNotice) {
    notice = actionNotice;
  } else if (returnOutcome === "cancelled") {
    notice = { kind: "info", text: "Payment cancelled. You have not been charged." };
  } else if (returnOutcome === "success") {
    notice = isConfirmed(billing)
      ? { kind: "success", text: "Payment confirmed. Thank you, your subscription is active." }
      : pollsDone >= 10
        ? {
            kind: "info",
            text: "Your payment is still being confirmed by the provider. It will show here once confirmed; you don't need to pay again.",
          }
        : { kind: "info", text: "Payment received. Confirming it with the payment provider…" };
  } else if (wasBlocked) {
    notice = {
      kind: "error",
      text: "Your subscription has lapsed, so BlueOlive is paused. Pay below to restore access straight away. Your data is safe.",
    };
  }
  if (noticeDismissed) notice = null;

  const errorText = (err: unknown, fallback: string) => (err as MaybeAxiosError).response?.data?.error || fallback;

  const handlePay = async () => {
    setBusy("pay");
    setActionNotice(null);
    setNoticeDismissed(false);
    try {
      const { payment_url } = await startCheckout();
      window.location.assign(payment_url);
    } catch (err: unknown) {
      setActionNotice({ kind: "error", text: errorText(err, "Could not start the payment. Please try again.") });
      setBusy(null);
    }
  };

  const handleCancel = async () => {
    setBusy("cancel");
    setConfirming(null);
    setNoticeDismissed(false);
    try {
      const { access_until } = await cancelSubscription();
      setActionNotice({
        kind: "success",
        text: `Cancelled. You won't be charged again, and you keep access until ${formatDate(access_until)}.`,
      });
      await refetch();
    } catch (err: unknown) {
      setActionNotice({ kind: "error", text: errorText(err, "Could not cancel. Please try again.") });
    } finally {
      setBusy(null);
    }
  };

  const handleChangePlan = async (planId: number, recurring: boolean) => {
    setBusy(planId);
    setConfirming(null);
    setNoticeDismissed(false);
    try {
      const { plan: newPlan } = await changeSubscriptionPlan(planId);
      setActionNotice({
        kind: "success",
        text: recurring
          ? `You're now on the ${newPlan.name} plan. The new price is charged from your next renewal.`
          : `You're now on the ${newPlan.name} plan.`,
      });
      await refetch();
    } catch (err: unknown) {
      setActionNotice({ kind: "error", text: errorText(err, "Could not change plan. Please try again.") });
    } finally {
      setBusy(null);
    }
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-24 text-gray-500">
        <Loader className="h-6 w-6 animate-spin mr-2" /> Loading billing…
      </div>
    );
  }

  if (error || !billing) {
    const e = error as MaybeAxiosError | null;
    const loadError =
      e?.response?.status === 403
        ? wasBlocked
          ? "Your organisation's BlueOlive subscription has lapsed. Ask your account administrator to renew it on this page."
          : "Only the account administrator can manage billing."
        : e?.response?.data?.error || "Could not load your billing details.";
    return (
      <div className="container mx-auto p-6">
        <PageHeader />
        <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-red-800">{loadError}</div>
      </div>
    );
  }

  const { subscription, plan, payments } = billing;
  const status = STATUS_STYLES[subscription.status];
  const endDate = subscription.status === "TRIAL" && subscription.trial_end_date ? subscription.trial_end_date : subscription.end_date;
  const remaining = daysUntil(endDate);
  const period = PERIOD_LABELS[plan.billing_period_days] ?? `${plan.billing_period_days} days`;
  const gatewayName = billing.gateway === "payfast" ? "PayFast" : "Stripe";
  const paidByRecurring = subscription.has_recurring_billing && subscription.status === "ACTIVE";
  const cancelPending = !subscription.auto_renew && ["TRIAL", "ACTIVE", "PAST_DUE"].includes(subscription.status);
  const canCancel = subscription.auto_renew && ["TRIAL", "ACTIVE", "PAST_DUE"].includes(subscription.status);
  const payLabel = cancelPending
    ? "Resubscribe"
    : subscription.status === "ACTIVE"
      ? "Pay next period now"
      : subscription.status === "TRIAL"
        ? "Subscribe now"
        : "Pay now";

  return (
    <div className="container mx-auto p-6 max-w-4xl">
      <PageHeader />

      {notice && <NoticeBanner notice={notice} onClose={() => setNoticeDismissed(true)} />}

      <Card className="mb-6">
        <CardHeader>
          <CardTitle className="flex items-center justify-between gap-4 flex-wrap">
            <span>{plan.name} plan</span>
            <span className={`text-sm font-medium px-3 py-1 rounded-full ${status.className}`}>{status.label}</span>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid gap-4 sm:grid-cols-3 mb-6">
            <Stat label="Price" value={plan.is_trial ? "Free" : `${formatMoney(plan.price, plan.currency)} / ${period}`} />
            <Stat
              label={subscription.status === "TRIAL" ? "Trial ends" : cancelPending ? "Access until" : "Paid until"}
              value={formatDate(endDate)}
              hint={remaining >= 0 ? `${remaining} day${remaining === 1 ? "" : "s"} left` : `${-remaining} days ago`}
              hintClassName={remaining <= 7 ? "text-amber-700" : undefined}
            />
            <Stat
              label="Renewal"
              value={paidByRecurring ? "Automatic" : cancelPending ? "Cancelled" : "Manual"}
              hint={paidByRecurring ? `Charged via ${gatewayName}` : cancelPending ? "You won't be charged again" : undefined}
            />
          </div>

          <StatusMessage summary={billing} remaining={remaining} cancelPending={cancelPending} />

          {plan.is_trial ? (
            <p className="text-sm text-gray-600">Choose a plan below to subscribe.</p>
          ) : paidByRecurring ? (
            <p className="text-sm text-gray-600">
              Your card is charged automatically each {period}. Nothing to do here.
            </p>
          ) : billing.can_pay ? (
            <div className="flex items-center gap-3 flex-wrap">
              <button
                onClick={handlePay}
                disabled={busy !== null}
                className="flex items-center gap-2 px-5 py-2.5 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-60"
              >
                {busy === "pay" ? <Loader className="h-4 w-4 animate-spin" /> : <CreditCard className="h-4 w-4" />}
                {busy === "pay" ? "Redirecting to payment…" : `${payLabel} · ${formatMoney(plan.price, plan.currency)}`}
              </button>
              <span className="text-xs text-gray-500">
                Secure payment via {gatewayName}. Renews automatically each {period}; cancel any time.
              </span>
            </div>
          ) : (
            <p className="text-sm text-gray-600">
              Online payment isn&apos;t available yet. Please contact support to pay for your subscription.
            </p>
          )}

          {canCancel && (
            <div className="mt-6 pt-4 border-t">
              {confirming === "cancel" ? (
                <div className="flex items-center gap-3 flex-wrap text-sm">
                  <span className="text-gray-700">
                    {subscription.has_recurring_billing ? "Stop automatic payments? " : "Cancel your subscription? "}
                    You keep access until {formatDate(endDate)}.
                  </span>
                  <button
                    onClick={handleCancel}
                    disabled={busy !== null}
                    className="px-3 py-1.5 rounded-lg bg-red-600 text-white hover:bg-red-700 disabled:opacity-60"
                  >
                    {busy === "cancel" ? "Cancelling…" : "Yes, cancel"}
                  </button>
                  <button onClick={() => setConfirming(null)} className="px-3 py-1.5 rounded-lg border hover:bg-gray-50">
                    Keep subscription
                  </button>
                </div>
              ) : (
                <button onClick={() => setConfirming("cancel")} className="text-sm text-gray-500 hover:text-red-700 underline">
                  Cancel subscription
                </button>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {billing.available_plans.length > 0 && subscription.status !== "SUSPENDED" && (
        <Card className="mb-6">
          <CardHeader>
            <CardTitle>{plan.is_trial ? "Choose a plan" : "Change plan"}</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid gap-4 sm:grid-cols-2">
              {billing.available_plans.map((p) => {
                const current = p.id === plan.id;
                const pPeriod = PERIOD_LABELS[p.billing_period_days] ?? `${p.billing_period_days} days`;
                return (
                  <div key={p.id} className={`rounded-lg border p-4 flex flex-col ${current ? "border-blue-500 ring-1 ring-blue-500" : ""}`}>
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="font-semibold">{p.name}</span>
                      <span className="tabular-nums">
                        {formatMoney(p.price, p.currency)}
                        <span className="text-xs text-gray-500"> / {pPeriod}</span>
                      </span>
                    </div>
                    {p.description && <p className="text-sm text-gray-600 mt-1">{p.description}</p>}
                    <p className="text-xs text-gray-500 mt-1">
                      Up to {p.max_shops} shop{p.max_shops === 1 ? "" : "s"} · {p.max_users} users
                    </p>
                    <div className="mt-auto pt-3">
                      {current ? (
                        <span className="text-sm font-medium text-blue-700">Your current plan</span>
                      ) : confirming === p.id ? (
                        <div className="flex items-center gap-2 flex-wrap text-sm">
                          <span className="text-gray-700">
                            {subscription.has_recurring_billing
                              ? `Switch? ${formatMoney(p.price, p.currency)} is charged from your next renewal.`
                              : `Switch to ${p.name}?`}
                          </span>
                          <button
                            onClick={() => handleChangePlan(p.id, subscription.has_recurring_billing)}
                            disabled={busy !== null}
                            className="px-3 py-1.5 rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-60"
                          >
                            {busy === p.id ? "Switching…" : "Confirm"}
                          </button>
                          <button onClick={() => setConfirming(null)} className="px-3 py-1.5 rounded-lg border hover:bg-gray-50">
                            Back
                          </button>
                        </div>
                      ) : (
                        <button
                          onClick={() => setConfirming(p.id)}
                          disabled={busy !== null}
                          className="text-sm px-3 py-1.5 rounded-lg border hover:bg-gray-50 disabled:opacity-60"
                        >
                          {plan.is_trial ? "Choose this plan" : "Switch to this plan"}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center justify-between">
            <span>Payment history</span>
            <button onClick={() => refetch()} className="text-gray-500 hover:text-gray-800" title="Refresh" aria-label="Refresh payment history">
              <RefreshCw className="h-4 w-4" />
            </button>
          </CardTitle>
        </CardHeader>
        <CardContent>
          {payments.length === 0 ? (
            <p className="text-sm text-gray-500">No payments yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-gray-500 border-b">
                    <th className="py-2 pr-4 font-medium">Date</th>
                    <th className="py-2 pr-4 font-medium">Amount</th>
                    <th className="py-2 pr-4 font-medium">Method</th>
                    <th className="py-2 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {payments.map((p) => (
                    <tr key={p.id} className="border-b last:border-0">
                      <td className="py-2 pr-4">{formatDate(p.paid_at || p.created_at)}</td>
                      <td className="py-2 pr-4 tabular-nums">{formatMoney(p.amount, p.currency)}</td>
                      <td className="py-2 pr-4">{p.payment_method === "PAYFAST" ? "PayFast" : p.payment_method === "STRIPE" ? "Card (Stripe)" : p.payment_method}</td>
                      <td className={`py-2 font-medium ${PAYMENT_STATUS_STYLES[p.status] ?? ""}`}>
                        {p.status === "PENDING" ? "Not completed" : p.status.charAt(0) + p.status.slice(1).toLowerCase()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function PageHeader() {
  return (
    <div className="mb-6">
      <h1 className="text-2xl font-bold flex items-center gap-2">
        <CreditCard className="h-8 w-8" />
        Billing
      </h1>
      <p className="text-gray-600 mt-1">Your BlueOlive subscription and payments</p>
    </div>
  );
}

function Stat({ label, value, hint, hintClassName }: { label: string; value: string; hint?: string; hintClassName?: string }) {
  return (
    <div className="rounded-lg border p-4">
      <div className="text-xs uppercase tracking-wide text-gray-500">{label}</div>
      <div className="text-lg font-semibold mt-1">{value}</div>
      {hint && <div className={`text-xs mt-1 ${hintClassName ?? "text-gray-500"}`}>{hint}</div>}
    </div>
  );
}

function StatusMessage({
  summary,
  remaining,
  cancelPending,
}: {
  summary: BillingSummary;
  remaining: number;
  cancelPending: boolean;
}) {
  const { status } = summary.subscription;
  let text: string | null = null;
  if (cancelPending) {
    return (
      <div className="mb-4 flex items-start gap-2 rounded-lg border border-gray-200 bg-gray-50 p-3 text-sm text-gray-800">
        <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
        You cancelled this subscription. It ends after {Math.max(remaining, 0)} more day{remaining === 1 ? "" : "s"}; resubscribe
        any time to keep access.
      </div>
    );
  }
  if (status === "PAST_DUE") text = "Your last payment didn't go through. Please pay to keep using BlueOlive without interruption.";
  else if (status === "EXPIRED") text = "Your subscription has expired. Pay now to restore access.";
  else if (status === "SUSPENDED") text = "Your account is suspended. Please contact support.";
  else if (status === "CANCELLED") text = "Your subscription is cancelled. Pay now to reactivate it.";
  else if (status === "TRIAL" && remaining <= 7) text = `Your free trial ends in ${Math.max(remaining, 0)} day${remaining === 1 ? "" : "s"}. Subscribe to keep your data and access.`;
  if (!text) return null;
  return (
    <div className="mb-4 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
      <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
      {text}
    </div>
  );
}

function NoticeBanner({ notice, onClose }: { notice: NonNullable<Notice>; onClose: () => void }) {
  const styles = {
    success: { box: "border-green-200 bg-green-50 text-green-900", Icon: CheckCircle2 },
    info: { box: "border-blue-200 bg-blue-50 text-blue-900", Icon: Loader },
    error: { box: "border-red-200 bg-red-50 text-red-900", Icon: XCircle },
  }[notice.kind];
  const confirming = notice.kind === "info" && notice.text.includes("Confirming");
  const Icon = notice.kind === "info" && !confirming ? AlertTriangle : styles.Icon;
  return (
    <div className={`mb-6 flex items-start gap-2 rounded-lg border p-3 text-sm ${styles.box}`} role="status">
      <Icon className={`h-4 w-4 mt-0.5 shrink-0 ${confirming ? "animate-spin" : ""}`} />
      <span className="flex-1">{notice.text}</span>
      <button onClick={onClose} className="opacity-60 hover:opacity-100" aria-label="Dismiss">
        ×
      </button>
    </div>
  );
}
