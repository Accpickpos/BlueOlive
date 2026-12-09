/**
 * Print / email / CSV export for tabular reports.
 *
 * A page describes its report once as a ReportDocument (title, filters,
 * summary figures, columns, rows, totals); the same document is rendered to
 * a printable HTML page (print + email) and to CSV, so all three outputs
 * always contain the same data.
 */
import { api } from './api';
import { getShopForPrint, getTenantForPrint, openPrintWindow } from './printUtils';
import { toLocalISODate } from '@/lib/localDate';

export type CellValue = string | number | null | undefined;

export interface ReportColumn {
  label: string;
  align?: 'left' | 'right' | 'center';
}

export interface ReportDocument {
  title: string;
  /** Applied filters, e.g. [['Year', '2026'], ['Search', 'tyre']] */
  filters?: [string, string][];
  /** Headline figures shown above the table. */
  summary?: [string, string][];
  columns: ReportColumn[];
  rows: CellValue[][];
  /** Optional totals row, same length as columns. */
  totals?: CellValue[];
  /** Base name for the CSV file (no extension). */
  fileName: string;
  /** Optional note printed under the table. */
  note?: string;
}

export const esc = (v: unknown) =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

export const safeLogo = (url: string | null | undefined) =>
  url && /^(https?:\/\/|\/|data:image\/(png|jpe?g|gif|webp);base64,)/i.test(url) ? url : null;

const generatedAt = () =>
  new Date().toLocaleString('en-ZA', { dateStyle: 'medium', timeStyle: 'short' });

export async function buildReportHTML(doc: ReportDocument): Promise<string> {
  const [shop, tenant] = await Promise.all([getShopForPrint(), getTenantForPrint()]);
  const company = tenant?.company_name || shop?.name || '';
  const branch = shop?.name && shop.name !== company ? shop.name : '';
  const address = shop?.address || tenant?.company_address || '';
  const contact = [shop?.phone || tenant?.phone, shop?.email || tenant?.email].filter(Boolean).join(' · ');
  const logo = safeLogo(shop?.logo);

  const align = (c?: ReportColumn) => (c?.align ? ` style="text-align:${c.align}"` : '');
  const head = doc.columns.map((c) => `<th${align(c)}>${esc(c.label)}</th>`).join('');
  const body = doc.rows.length
    ? doc.rows
        .map((r) => `<tr>${r.map((v, i) => `<td${align(doc.columns[i])}>${esc(v)}</td>`).join('')}</tr>`)
        .join('')
    : `<tr><td colspan="${doc.columns.length}" style="text-align:center;color:#666">No data</td></tr>`;
  const foot = doc.totals
    ? `<tfoot><tr>${doc.totals.map((v, i) => `<td${align(doc.columns[i])}>${esc(v)}</td>`).join('')}</tr></tfoot>`
    : '';
  const kv = (pairs?: [string, string][]) =>
    (pairs || []).map(([k, v]) => `<div class="kv"><span>${esc(k)}</span><strong>${esc(v)}</strong></div>`).join('');

  return `<!doctype html>
<html><head><meta charset="utf-8"><title>${esc(doc.title)}</title>
<style>
  * { box-sizing: border-box; }
  body { font-family: Arial, Helvetica, sans-serif; color: #111; margin: 24px; font-size: 12px; }
  .header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #111; padding-bottom: 10px; margin-bottom: 14px; }
  .company { font-size: 16px; font-weight: bold; }
  .muted { color: #555; }
  h1 { font-size: 18px; margin: 0 0 4px; text-align: right; }
  .meta { text-align: right; color: #555; }
  .filters, .summary { display: flex; flex-wrap: wrap; gap: 6px 18px; margin-bottom: 12px; }
  .kv span { color: #555; margin-right: 4px; }
  .summary .kv { border: 1px solid #ddd; padding: 6px 10px; border-radius: 4px; }
  table { width: 100%; border-collapse: collapse; }
  th, td { border-bottom: 1px solid #ddd; padding: 5px 6px; text-align: left; vertical-align: top; }
  th { background: #f2f2f2; font-weight: bold; border-bottom: 2px solid #999; }
  tbody tr:nth-child(even) td { background: #fafafa; }
  tfoot td { font-weight: bold; border-top: 2px solid #999; background: #f2f2f2; }
  .note { margin-top: 10px; color: #555; }
  .footer { margin-top: 18px; color: #777; font-size: 10px; text-align: center; }
  img.logo { max-height: 50px; max-width: 160px; margin-bottom: 6px; }
  @media print { body { margin: 10mm; } thead { display: table-header-group; } tr { page-break-inside: avoid; } }
</style></head>
<body>
  <div class="header">
    <div>
      ${logo ? `<img class="logo" src="${esc(logo)}" alt="">` : ''}
      <div class="company">${esc(company)}</div>
      ${branch ? `<div>${esc(branch)}</div>` : ''}
      ${address ? `<div class="muted">${esc(address)}</div>` : ''}
      ${contact ? `<div class="muted">${esc(contact)}</div>` : ''}
      ${tenant?.vat_number ? `<div class="muted">VAT No: ${esc(tenant.vat_number)}</div>` : ''}
    </div>
    <div>
      <h1>${esc(doc.title)}</h1>
      <div class="meta">Generated ${esc(generatedAt())}</div>
      <div class="meta">${doc.rows.length} row${doc.rows.length === 1 ? '' : 's'}</div>
    </div>
  </div>
  ${doc.filters?.length ? `<div class="filters">${kv(doc.filters)}</div>` : ''}
  ${doc.summary?.length ? `<div class="summary">${kv(doc.summary)}</div>` : ''}
  <table><thead><tr>${head}</tr></thead><tbody>${body}</tbody>${foot}</table>
  ${doc.note ? `<div class="note">${esc(doc.note)}</div>` : ''}
  <div class="footer">${esc(doc.title)} · ${esc(company)}</div>
</body></html>`;
}

export async function printReport(doc: ReportDocument): Promise<void> {
  openPrintWindow(await buildReportHTML(doc));
}

export function downloadReportCSV(doc: ReportDocument): void {
  const cell = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [
    doc.columns.map((c) => cell(c.label)).join(','),
    ...doc.rows.map((r) => r.map(cell).join(',')),
    ...(doc.totals ? [doc.totals.map(cell).join(',')] : []),
  ];
  // BOM so Excel opens UTF-8 (e.g. "é", "R") correctly.
  const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${doc.fileName}-${toLocalISODate()}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.URL.revokeObjectURL(url);
}

export async function emailReport(
  doc: ReportDocument,
  recipientEmail: string,
  message?: string
): Promise<{ success: boolean; message: string }> {
  try {
    const html = await buildReportHTML(doc);
    const withNote = message?.trim()
      ? html.replace('<body>', `<body><p style="white-space:pre-wrap">${esc(message.trim())}</p>`)
      : html;
    const res = await api.post('/api/settings/email-document/', {
      document_type: 'report',
      document_id: 0,
      document_number: doc.title,
      recipient_email: recipientEmail,
      html_content: withNote,
      subject: doc.title,
    });
    return { success: true, message: res.data?.message || `Report sent to ${recipientEmail}` };
  } catch (err: unknown) {
    const e = err as { response?: { data?: { error?: string; detail?: string } }; message?: string };
    return {
      success: false,
      message: e?.response?.data?.error || e?.response?.data?.detail || e?.message || 'Failed to send email',
    };
  }
}

/** Formatting helpers for report cells. */
export const fmtMoney = (v: unknown) =>
  `R ${(Number(v) || 0).toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const fmtNum = (v: unknown, digits = 2) => (Number(v) || 0).toFixed(digits);
export const fmtPct = (v: unknown) => `${(Number(v) || 0).toFixed(1)}%`;
