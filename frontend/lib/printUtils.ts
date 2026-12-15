/**
 * Print Utilities
 * Functions to generate printable documents with shop branding
 */

import { getCurrentShopId } from './shopContext';
import { api } from './api';
import type { MaybeAxiosError } from '@/lib/types/errors';
import type { JsonObject } from '@/lib/types/json';

/**
 * The documents printed/emailed here (invoices, cash sales, laybyes, etc.)
 * come from many different API response shapes that aren't modeled as TS
 * interfaces anywhere - this is a loose "arbitrary JSON object" type for
 * that data.
 */
type PrintableDoc = JsonObject;

interface ShopPrintInfo {
  name: string;
  address: string;
  phone: string;
  email: string;
  logo: string | null;
}

interface TenantPrintInfo {
  company_name: string;
  company_address: string;
  vat_number: string;
  registration_number: string;
  phone: string;
  email: string;
}

/**
 * Format currency value
 */
function formatCurrency(value: number): string {
  return `R ${(value || 0).toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * Escape a value for safe interpolation into an HTML string.
 * Used because generated HTML here is sunk via document.write(), where
 * unescaped `<script>` tags in user-controllable data would execute.
 */
function escapeHtml(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Validate that a logo URL is safe to use as an <img src> in
 * document.write()'d HTML. Only allow http(s) URLs or data:image/ URIs;
 * anything else (e.g. javascript:) is rejected.
 */
function isSafeImageUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  return /^https?:\/\//i.test(value) || /^data:image\//i.test(value);
}

/**
 * Get shop details including logo for printing
 */
export async function getShopForPrint(): Promise<ShopPrintInfo | null> {
  const shopId = getCurrentShopId();
  if (!shopId) return null;

  try {
    const response = await api.get(`/api/shops/${shopId}/`);
    const shop = response.data;
    return {
      name: shop.name || '',
      address: shop.address || '',
      phone: shop.phone || '',
      email: shop.email || '',
      logo: shop.logo || null,
    };
  } catch (error) {
    console.error('Failed to fetch shop for print:', error);
    return null;
  }
}

/**
 * Get tenant details for printing (company info)
 */
export async function getTenantForPrint(): Promise<TenantPrintInfo | null> {
  try {
    const response = await api.get('/api/tenants/current_tenant/');
    const tenant = response.data;
    if (!tenant || tenant.tenant) return null;
    
    return {
      company_name: tenant.company_name || '',
      company_address: tenant.company_address || '',
      vat_number: tenant.vat_number || '',
      registration_number: tenant.registration_number || '',
      phone: tenant.phone || '',
      email: tenant.email || '',
    };
  } catch (error) {
    console.error('Failed to fetch tenant for print:', error);
    return null;
  }
}

/**
 * Shared "COPY" watermark — manual §1 "6. Transaction Query" requires a
 * reprint to visibly show the word COPY, distinguishing it from the
 * original. Applied whenever a document is printed/emailed via the
 * Transaction Query search rather than at the time it was first created.
 */
const COPY_WATERMARK_CSS = `
    .copy-watermark {
      position: fixed;
      top: 45%;
      left: 50%;
      transform: translate(-50%, -50%) rotate(-30deg);
      font-size: 110px;
      font-weight: bold;
      letter-spacing: 10px;
      color: rgba(200, 0, 0, 0.28);
      z-index: 1000;
      pointer-events: none;
      white-space: nowrap;
    }
`;
function watermarkHtml(isCopy?: boolean): string {
  return isCopy ? '<div class="copy-watermark">COPY</div>' : '';
}

/**
 * Generate print-friendly HTML for an invoice
 */
export function generateInvoicePrintHTML(invoice: PrintableDoc, shop: ShopPrintInfo | null, tenant: TenantPrintInfo | null, isCopy?: boolean): string {
  // The API returns invoice lines as `lines`; `line_items` kept as a fallback.
  const lineItems = ((invoice.lines || invoice.line_items) as PrintableDoc[] | undefined) || [];
  const debtor = (invoice.debtor && typeof invoice.debtor === 'object' ? invoice.debtor : undefined) as PrintableDoc | undefined;
  const subtotal = lineItems.reduce((sum: number, item) => {
    const itemTotal = Number(item.quantity || 0) * Number(item.unit_price || item.selling_price || 0);
    const discount = itemTotal * (Number(item.discount_percentage || 0) / 100);
    return sum + itemTotal - discount;
  }, 0);
  const tax = Number(invoice.vat_amount ?? invoice.tax_amount ?? 0);
  const total = Number(invoice.total_amount) || subtotal + tax;

  // Use shop logo if available, otherwise use tenant company info
  const companyName = shop?.name || tenant?.company_name || 'Company Name';
  const companyAddress = shop?.address || tenant?.company_address || '';
  const companyPhone = shop?.phone || tenant?.phone || '';
  const companyEmail = shop?.email || tenant?.email || '';
  const vatNumber = tenant?.vat_number || '';
  const regNumber = tenant?.registration_number || '';

  const logoUrl = isSafeImageUrl(shop?.logo) ? shop.logo : null;

  const itemsHtml = lineItems.map((item) => {
    const itemTotal = Number(item.quantity || 0) * Number(item.unit_price || item.selling_price || 0);
    const discountedTotal = itemTotal * (1 - Number(item.discount_percentage || 0) / 100);
    return `
        <tr>
          <td>${item.stock_code ? `<strong>${escapeHtml(item.stock_code)}</strong> ` : ''}${escapeHtml(item.description || 'Item')}</td>
          <td class="text-center">${escapeHtml(formatQty(item.quantity || 0))}</td>
          <td class="text-right">${formatCurrency(Number(item.unit_price || item.selling_price || 0))}</td>
          <td class="text-right">${escapeHtml(item.discount_percentage || 0)}%</td>
          <td class="text-right">${formatCurrency(discountedTotal)}</td>
        </tr>
    `;
  }).join('');

  return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <title>Invoice ${escapeHtml(invoice.invoice_number)}</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { font-family: Arial, sans-serif; font-size: 12px; line-height: 1.4; color: #333; }
    .invoice-container { max-width: 800px; margin: 0 auto; padding: 20px; }
    .header { display: flex; justify-content: space-between; margin-bottom: 30px; }
    .company-info { flex: 1; }
    .company-name { font-size: 24px; font-weight: bold; color: #1a1a1a; margin-bottom: 5px; }
    .company-details { font-size: 12px; color: #666; }
    .logo-container { width: 150px; height: 80px; display: flex; align-items: center; justify-content: flex-end; }
    .logo-container img { max-width: 100%; max-height: 100%; object-fit: contain; }
    .document-title { font-size: 28px; font-weight: bold; color: #333; text-align: right; margin-bottom: 5px; }
    .invoice-number { font-size: 14px; color: #666; text-align: right; }
    .details-section { display: flex; justify-content: space-between; margin-bottom: 30px; }
    .bill-to { flex: 1; }
    .invoice-details { text-align: right; }
    .label { font-weight: bold; color: #666; }
    .value { margin-bottom: 3px; }
    table { width: 100%; border-collapse: collapse; margin-bottom: 20px; }
    th { background: #f5f5f5; padding: 10px; text-align: left; border-bottom: 2px solid #ddd; font-weight: bold; }
    td { padding: 10px; border-bottom: 1px solid #eee; }
    .text-right { text-align: right; }
    .text-center { text-align: center; }
    .totals { margin-left: auto; width: 300px; }
    .total-row { display: flex; justify-content: space-between; padding: 8px 0; border-bottom: 1px solid #eee; }
    .total-row.grand-total { font-size: 18px; font-weight: bold; border-top: 2px solid #333; border-bottom: none; }
    .footer { margin-top: 40px; text-align: center; font-size: 11px; color: #999; }
    .vat-info { margin-top: 20px; font-size: 11px; color: #666; }
    @media print {
      body { -webkit-print-color-adjust: exact; }
      .invoice-container { padding: 0; }
    }
${COPY_WATERMARK_CSS}
  </style>
</head>
<body>
  ${watermarkHtml(isCopy)}
  <div class="invoice-container">
    <div class="header">
      <div class="company-info">
        ${logoUrl ? `
          <div class="logo-container" style="margin-bottom: 10px;">
            <img src="${escapeHtml(logoUrl)}" alt="${escapeHtml(companyName)}" />
          </div>
        ` : ''}
        <div class="company-name">${escapeHtml(companyName)}</div>
        ${companyAddress ? `<div class="company-details">${escapeHtml(companyAddress).replace(/\n/g, '<br>')}</div>` : ''}
        ${companyPhone ? `<div class="company-details">Tel: ${escapeHtml(companyPhone)}</div>` : ''}
        ${companyEmail ? `<div class="company-details">Email: ${escapeHtml(companyEmail)}</div>` : ''}
        ${vatNumber ? `<div class="company-details">VAT Number: ${escapeHtml(vatNumber)}</div>` : ''}
        ${regNumber ? `<div class="company-details">Registration: ${escapeHtml(regNumber)}</div>` : ''}
      </div>
      <div>
        <div class="document-title">INVOICE</div>
        <div class="invoice-number">${escapeHtml(invoice.invoice_number || '')}</div>
      </div>
    </div>

    <div class="details-section">
      <div class="bill-to">
        <div class="label">Bill To:</div>
        <div style="font-weight: bold;">${escapeHtml(invoice.debtor_name || debtor?.name || 'Customer Name')}</div>
        ${debtor?.address ? `<div>${escapeHtml(debtor.address)}</div>` : ''}
        ${debtor?.phone ? `<div>Tel: ${escapeHtml(debtor.phone)}</div>` : ''}
        ${debtor?.vat_number ? `<div>VAT: ${escapeHtml(debtor.vat_number)}</div>` : ''}
      </div>
      <div class="invoice-details">
        <div class="value"><span class="label">Date:</span> ${escapeHtml(invoice.invoice_date || '')}</div>
        ${invoice.due_date ? `<div class="value"><span class="label">Due Date:</span> ${escapeHtml(invoice.due_date)}</div>` : ''}
        <div class="value"><span class="label">Status:</span> ${escapeHtml(invoice.status_display || invoice.status || 'Draft')}</div>
        ${invoice.debtor_account_number ? `<div class="value"><span class="label">Account:</span> ${escapeHtml(invoice.debtor_account_number)}</div>` : ''}
        ${invoice.order_number ? `<div class="value"><span class="label">Order No:</span> ${escapeHtml(invoice.order_number)}</div>` : ''}
        ${(invoice.customer_reference || invoice.customer_ref) ? `<div class="value"><span class="label">Ref:</span> ${escapeHtml(invoice.customer_reference || invoice.customer_ref)}</div>` : ''}
      </div>
    </div>

    <table>
      <thead>
        <tr>
          <th>Description</th>
          <th class="text-center">Qty</th>
          <th class="text-right">Unit Price</th>
          <th class="text-right">Discount</th>
          <th class="text-right">Amount</th>
        </tr>
      </thead>
      <tbody>
        ${itemsHtml}
      </tbody>
    </table>

    <div class="totals">
      <div class="total-row">
        <span>Subtotal</span>
        <span>${formatCurrency(subtotal)}</span>
      </div>
      <div class="total-row">
        <span>VAT</span>
        <span>${formatCurrency(tax)}</span>
      </div>
      <div class="total-row grand-total">
        <span>Total</span>
        <span>${formatCurrency(total)}</span>
      </div>
    </div>

    ${invoice.notes ? `
      <div style="margin-top: 30px;">
        <div class="label">Notes:</div>
        <div>${escapeHtml(invoice.notes)}</div>
      </div>
    ` : ''}

    <div class="footer">
      <p>Thank you for your business!</p>
      <p>${escapeHtml(companyName)}</p>
    </div>
  </div>
</body>
</html>
  `;
}

/**
 * Generate print-friendly HTML for a receipt
 */
export function generateReceiptPrintHTML(receipt: PrintableDoc, shop: ShopPrintInfo | null, tenant: TenantPrintInfo | null, isCopy?: boolean): string {
  const companyName = shop?.name || tenant?.company_name || 'Company Name';
  const companyAddress = shop?.address || tenant?.company_address || '';
  const companyPhone = shop?.phone || tenant?.phone || '';
  const companyEmail = shop?.email || tenant?.email || '';
  const vatNumber = tenant?.vat_number || '';
  const logoUrl = isSafeImageUrl(shop?.logo) ? shop.logo : null;

  return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <title>Receipt ${escapeHtml(receipt.receipt_number || receipt.id)}</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { font-family: Arial, sans-serif; font-size: 12px; line-height: 1.4; color: #333; padding: 20px; }
    .receipt-container { max-width: 400px; margin: 0 auto; }
    .header { text-align: center; margin-bottom: 20px; }
    .logo-container { margin-bottom: 10px; }
    .logo-container img { max-width: 120px; max-height: 60px; }
    .company-name { font-size: 18px; font-weight: bold; }
    .company-details { font-size: 11px; color: #666; }
    .document-title { font-size: 20px; font-weight: bold; margin: 15px 0; }
    .receipt-number { font-size: 12px; color: #666; }
    .details { margin-bottom: 20px; }
    .detail-row { display: flex; justify-content: space-between; margin-bottom: 5px; }
    .total { font-size: 18px; font-weight: bold; text-align: right; margin-top: 15px; border-top: 1px solid #333; padding-top: 10px; }
    .footer { text-align: center; margin-top: 30px; font-size: 11px; color: #999; }
    @media print { body { padding: 0; } }
${COPY_WATERMARK_CSS}
  </style>
</head>
<body>
  ${watermarkHtml(isCopy)}
  <div class="receipt-container">
    <div class="header">
      ${logoUrl ? `<div class="logo-container"><img src="${escapeHtml(logoUrl)}" alt="${escapeHtml(companyName)}" /></div>` : ''}
      <div class="company-name">${escapeHtml(companyName)}</div>
      ${companyAddress ? `<div class="company-details">${escapeHtml(companyAddress).replace(/\n/g, '<br>')}</div>` : ''}
      ${companyPhone ? `<div class="company-details">Tel: ${escapeHtml(companyPhone)}</div>` : ''}
      ${companyEmail ? `<div class="company-details">Email: ${escapeHtml(companyEmail)}</div>` : ''}
      ${vatNumber ? `<div class="company-details">VAT: ${escapeHtml(vatNumber)}</div>` : ''}
    </div>

    <div class="document-title">RECEIPT</div>
    <div class="receipt-number">${escapeHtml(receipt.receipt_number || `Receipt #${receipt.id}`)}</div>

    <div class="details">
      <div class="detail-row"><span>Date:</span><span>${escapeHtml(receipt.receipt_date || new Date().toLocaleDateString())}</span></div>
      ${receipt.debtor_name ? `<div class="detail-row"><span>Customer:</span><span>${escapeHtml(receipt.debtor_name)}</span></div>` : ''}
      <div class="detail-row"><span>Amount:</span><span>${formatCurrency(Number(receipt.amount || 0))}</span></div>
    </div>

    <div class="total">Total: ${formatCurrency(Number(receipt.amount || 0))}</div>

    <div class="footer">
      <p>Thank you!</p>
      <p>${escapeHtml(companyName)}</p>
    </div>
  </div>
</body>
</html>
  `;
}

/**
 * A single line item on a generic document (cash sale, credit note, job
 * card, etc). Mirrors the shared field naming used by InvoiceLine,
 * CashSaleLine, CreditNoteLine, JobCardLine, QuotationLine and LaybyeLine.
 */
interface GenericDocumentLine {
  description: string;
  quantity?: number | string;
  unit_price?: number;
  discount_percentage?: number;
  line_total: number;
}

/**
 * Config for generateGenericDocumentHTML — one shared template covering
 * every POS document type that doesn't already have a bespoke generator
 * (Invoice and Receipt-on-Account keep their own above). Documents without
 * line items (Payout, Repair, Receipt) just omit `lines` and rely on
 * `detailRows` + `total`.
 */
export interface GenericDocumentConfig {
  title: string; // e.g. "CASH SALE", "CREDIT NOTE", "JOB CARD"
  number: string;
  date: string;
  customerName?: string;
  customerExtra?: string[]; // address lines, phone, account number, etc.
  detailRows?: { label: string; value: string }[]; // status, reference, tender type, etc.
  lines?: GenericDocumentLine[];
  subtotal?: number;
  vat?: number;
  total: number;
  notes?: string;
  isCopy?: boolean; // true when reprinted via Transaction Query, per manual §1 "6. Transaction Query"
}

/**
 * Generate print-friendly HTML for any document type via GenericDocumentConfig.
 * Visual structure mirrors generateInvoicePrintHTML so all printed documents
 * look consistent, without duplicating that template per document type.
 */
export function generateGenericDocumentHTML(
  config: GenericDocumentConfig,
  shop: ShopPrintInfo | null,
  tenant: TenantPrintInfo | null
): string {
  const companyName = shop?.name || tenant?.company_name || 'Company Name';
  const companyAddress = shop?.address || tenant?.company_address || '';
  const companyPhone = shop?.phone || tenant?.phone || '';
  const companyEmail = shop?.email || tenant?.email || '';
  const vatNumber = tenant?.vat_number || '';
  const regNumber = tenant?.registration_number || '';
  const logoUrl = isSafeImageUrl(shop?.logo) ? shop.logo : null;

  const lines = config.lines || [];
  const hasLines = lines.length > 0;

  const itemsHtml = lines.map((line) => {
    const qty = line.quantity ?? '';
    const unitPrice = line.unit_price ?? 0;
    const discount = line.discount_percentage ?? 0;
    return `
        <tr>
          <td>${escapeHtml(line.description || 'Item')}</td>
          <td class="text-center">${escapeHtml(qty)}</td>
          <td class="text-right">${formatCurrency(unitPrice)}</td>
          <td class="text-right">${escapeHtml(discount)}%</td>
          <td class="text-right">${formatCurrency(line.line_total)}</td>
        </tr>
    `;
  }).join('');

  return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <title>${escapeHtml(config.title)} ${escapeHtml(config.number)}</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { font-family: Arial, sans-serif; font-size: 12px; line-height: 1.4; color: #333; }
    .doc-container { max-width: 800px; margin: 0 auto; padding: 20px; }
    .header { display: flex; justify-content: space-between; margin-bottom: 30px; }
    .company-info { flex: 1; }
    .company-name { font-size: 24px; font-weight: bold; color: #1a1a1a; margin-bottom: 5px; }
    .company-details { font-size: 12px; color: #666; }
    .logo-container { width: 150px; height: 80px; display: flex; align-items: center; justify-content: flex-end; }
    .logo-container img { max-width: 100%; max-height: 100%; object-fit: contain; }
    .document-title { font-size: 28px; font-weight: bold; color: #333; text-align: right; margin-bottom: 5px; }
    .doc-number { font-size: 14px; color: #666; text-align: right; }
    .details-section { display: flex; justify-content: space-between; margin-bottom: 30px; }
    .bill-to { flex: 1; }
    .doc-details { text-align: right; }
    .label { font-weight: bold; color: #666; }
    .value { margin-bottom: 3px; }
    table { width: 100%; border-collapse: collapse; margin-bottom: 20px; }
    th { background: #f5f5f5; padding: 10px; text-align: left; border-bottom: 2px solid #ddd; font-weight: bold; }
    td { padding: 10px; border-bottom: 1px solid #eee; }
    .text-right { text-align: right; }
    .text-center { text-align: center; }
    .totals { margin-left: auto; width: 300px; }
    .total-row { display: flex; justify-content: space-between; padding: 8px 0; border-bottom: 1px solid #eee; }
    .total-row.grand-total { font-size: 18px; font-weight: bold; border-top: 2px solid #333; border-bottom: none; }
    .footer { margin-top: 40px; text-align: center; font-size: 11px; color: #999; }
    @media print {
      body { -webkit-print-color-adjust: exact; }
      .doc-container { padding: 0; }
    }
${COPY_WATERMARK_CSS}
  </style>
</head>
<body>
  ${watermarkHtml(config.isCopy)}
  <div class="doc-container">
    <div class="header">
      <div class="company-info">
        ${logoUrl ? `
          <div class="logo-container" style="margin-bottom: 10px;">
            <img src="${escapeHtml(logoUrl)}" alt="${escapeHtml(companyName)}" />
          </div>
        ` : ''}
        <div class="company-name">${escapeHtml(companyName)}</div>
        ${companyAddress ? `<div class="company-details">${escapeHtml(companyAddress).replace(/\n/g, '<br>')}</div>` : ''}
        ${companyPhone ? `<div class="company-details">Tel: ${escapeHtml(companyPhone)}</div>` : ''}
        ${companyEmail ? `<div class="company-details">Email: ${escapeHtml(companyEmail)}</div>` : ''}
        ${vatNumber ? `<div class="company-details">VAT Number: ${escapeHtml(vatNumber)}</div>` : ''}
        ${regNumber ? `<div class="company-details">Registration: ${escapeHtml(regNumber)}</div>` : ''}
      </div>
      <div>
        <div class="document-title">${escapeHtml(config.title)}</div>
        <div class="doc-number">${escapeHtml(config.number)}</div>
      </div>
    </div>

    <div class="details-section">
      <div class="bill-to">
        ${config.customerName ? `
          <div class="label">Customer:</div>
          <div style="font-weight: bold;">${escapeHtml(config.customerName)}</div>
          ${(config.customerExtra || []).map((line) => `<div>${escapeHtml(line)}</div>`).join('')}
        ` : ''}
      </div>
      <div class="doc-details">
        <div class="value"><span class="label">Date:</span> ${escapeHtml(config.date)}</div>
        ${(config.detailRows || []).map((row) => `
          <div class="value"><span class="label">${escapeHtml(row.label)}:</span> ${escapeHtml(row.value)}</div>
        `).join('')}
      </div>
    </div>

    ${hasLines ? `
      <table>
        <thead>
          <tr>
            <th>Description</th>
            <th class="text-center">Qty</th>
            <th class="text-right">Unit Price</th>
            <th class="text-right">Discount</th>
            <th class="text-right">Amount</th>
          </tr>
        </thead>
        <tbody>
          ${itemsHtml}
        </tbody>
      </table>

      <div class="totals">
        ${config.subtotal !== undefined ? `
          <div class="total-row">
            <span>Subtotal</span>
            <span>${formatCurrency(config.subtotal)}</span>
          </div>
        ` : ''}
        ${config.vat !== undefined ? `
          <div class="total-row">
            <span>VAT</span>
            <span>${formatCurrency(config.vat)}</span>
          </div>
        ` : ''}
        <div class="total-row grand-total">
          <span>Total</span>
          <span>${formatCurrency(config.total)}</span>
        </div>
      </div>
    ` : `
      <div class="totals">
        <div class="total-row grand-total">
          <span>Total</span>
          <span>${formatCurrency(config.total)}</span>
        </div>
      </div>
    `}

    ${config.notes ? `
      <div style="margin-top: 30px;">
        <div class="label">Notes:</div>
        <div>${escapeHtml(config.notes)}</div>
      </div>
    ` : ''}

    <div class="footer">
      <p>${escapeHtml(companyName)}</p>
    </div>
  </div>
</body>
</html>
  `;
}

/**
 * Open print window with content
 */
export function openPrintWindow(html: string): void {
  const printWindow = window.open('', '_blank', 'width=800,height=600');
  if (printWindow) {
    printWindow.document.write(html);
    printWindow.document.close();
    printWindow.onload = () => {
      printWindow.print();
    };
  }
}

/**
 * Print an invoice with shop branding
 */
export async function printInvoice(invoice: PrintableDoc, isReprint: boolean = false): Promise<void> {
  const [shop, tenant] = await Promise.all([
    getShopForPrint(),
    getTenantForPrint(),
  ]);

  const html = generateInvoicePrintHTML(invoice, shop, tenant, isReprint);
  openPrintWindow(html);
}

/**
 * Print a receipt with shop branding
 */
export async function printReceipt(receipt: PrintableDoc, isReprint: boolean = false): Promise<void> {
  const [shop, tenant] = await Promise.all([
    getShopForPrint(),
    getTenantForPrint(),
  ]);

  const html = generateReceiptPrintHTML(receipt, shop, tenant, isReprint);
  openPrintWindow(html);
}

/**
 * Email an invoice with shop branding
 * @param invoice - The invoice data
 * @param recipientEmail - Email address to send to
 * @param isReprint - Marks the attached document as a COPY (manual §1 "6. Transaction Query")
 * @returns Promise with success/error status
 */
export async function emailInvoice(invoice: PrintableDoc, recipientEmail: string, isReprint: boolean = false): Promise<{ success: boolean; message: string }> {
  try {
    const [shop, tenant] = await Promise.all([
      getShopForPrint(),
      getTenantForPrint(),
    ]);

    const html = generateInvoicePrintHTML(invoice, shop, tenant, isReprint);

    // Send to backend API for email processing
    const _response = await api.post('/api/settings/email-document/', {
      document_type: 'invoice',
      document_id: invoice.id,
      document_number: invoice.invoice_number,
      recipient_email: recipientEmail,
      html_content: html,
      subject: `Invoice ${invoice.invoice_number} from ${shop?.name || tenant?.company_name || 'Company'}`,
    });

    return { success: true, message: 'Invoice sent successfully!' };
  } catch (error: unknown) {
    console.error('Failed to email invoice:', error);
    return {
      success: false,
      message: (error as MaybeAxiosError).response?.data?.detail || (error as MaybeAxiosError).message || 'Failed to send invoice email'
    };
  }
}

/**
 * Email a receipt with shop branding
 * @param receipt - The receipt data
 * @param recipientEmail - Email address to send to
 * @param isReprint - Marks the attached document as a COPY (manual §1 "6. Transaction Query")
 * @returns Promise with success/error status
 */
export async function emailReceipt(receipt: PrintableDoc, recipientEmail: string, isReprint: boolean = false): Promise<{ success: boolean; message: string }> {
  try {
    const [shop, tenant] = await Promise.all([
      getShopForPrint(),
      getTenantForPrint(),
    ]);

    const html = generateReceiptPrintHTML(receipt, shop, tenant, isReprint);

    const _response = await api.post('/api/settings/email-document/', {
      document_type: 'receipt',
      document_id: receipt.id,
      document_number: receipt.receipt_number || `Receipt-${receipt.id}`,
      recipient_email: recipientEmail,
      html_content: html,
      subject: `Receipt ${receipt.receipt_number || receipt.id} from ${shop?.name || tenant?.company_name || 'Company'}`,
    });

    return { success: true, message: 'Receipt sent successfully!' };
  } catch (error: unknown) {
    console.error('Failed to email receipt:', error);
    return {
      success: false,
      message: (error as MaybeAxiosError).response?.data?.detail || (error as MaybeAxiosError).message || 'Failed to send receipt email'
    };
  }
}

// ============================================================
// GENERIC DOCUMENT PRINT/EMAIL — cash sales, credit notes, laybyes,
// quotations, job cards, repairs and payouts, none of which had a print
// or email path before. Each type below is a normalizer (raw API object
// -> GenericDocumentConfig) plus print/email wrappers built on the same
// generateGenericDocumentHTML template and /api/settings/email-document/
// endpoint the invoice/receipt paths already use.
// ============================================================

async function printGenericDocument(config: GenericDocumentConfig): Promise<void> {
  const [shop, tenant] = await Promise.all([getShopForPrint(), getTenantForPrint()]);
  const html = generateGenericDocumentHTML(config, shop, tenant);
  openPrintWindow(html);
}

async function emailGenericDocument(
  documentType: string,
  documentId: string | number,
  config: GenericDocumentConfig,
  recipientEmail: string
): Promise<{ success: boolean; message: string }> {
  try {
    const [shop, tenant] = await Promise.all([getShopForPrint(), getTenantForPrint()]);
    const html = generateGenericDocumentHTML(config, shop, tenant);

    await api.post('/api/settings/email-document/', {
      document_type: documentType,
      document_id: documentId,
      document_number: config.number,
      recipient_email: recipientEmail,
      html_content: html,
      subject: `${config.title} ${config.number} from ${shop?.name || tenant?.company_name || 'Company'}`,
    });

    return { success: true, message: `${config.title} sent successfully!` };
  } catch (error: unknown) {
    console.error(`Failed to email ${documentType}:`, error);
    return {
      success: false,
      message: (error as MaybeAxiosError).response?.data?.detail || (error as MaybeAxiosError).message || `Failed to send ${config.title.toLowerCase()} email`,
    };
  }
}

function lineItemsFrom(lines: PrintableDoc[] | undefined): GenericDocumentLine[] {
  return (lines || []).map((l) => ({
    description: String(l.description || l.stock_code || 'Item'),
    quantity: l.quantity as number | string | undefined,
    unit_price: Number(l.unit_price || 0),
    discount_percentage: Number(l.discount_percentage || 0),
    line_total: Number(l.line_total || 0),
  }));
}

// ============================================================
// DELIVERY NOTE (proof of delivery) — items and quantities only, no
// prices or totals, with a signature block for the customer to sign on
// receipt. Built from an invoice or a cash sale.
// ============================================================

interface DeliveryNoteData {
  number: string;
  sourceLabel: string; // e.g. "Invoice No" / "Cash Sale No"
  sourceNumber: string;
  date: string;
  customerName: string;
  accountNumber?: string;
  deliveryName?: string;
  deliveryLines: string[];
  deliveryPhone?: string;
  orderNumber?: string;
  customerReference?: string;
  lines: { stock_code: string; description: string; quantity: string }[];
}

function formatQty(value: unknown): string {
  const n = Number(value);
  if (value === null || value === undefined || value === '' || !Number.isFinite(n)) return String(value ?? '');
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

function deliveryNoteFromInvoice(invoice: PrintableDoc): DeliveryNoteData {
  const debtor = invoice.debtor as PrintableDoc | undefined;
  const lines = ((invoice.lines || invoice.line_items) as PrintableDoc[] | undefined) || [];
  const invNo = String(invoice.invoice_number || invoice.id || '');
  return {
    number: `DN-${invNo}`,
    sourceLabel: 'Invoice No',
    sourceNumber: invNo,
    date: String(invoice.invoice_date || ''),
    customerName: String(invoice.debtor_name || (debtor && typeof debtor === 'object' ? debtor.name : '') || ''),
    accountNumber: invoice.debtor_account_number ? String(invoice.debtor_account_number) : undefined,
    deliveryName: invoice.delivery_name ? String(invoice.delivery_name) : undefined,
    deliveryLines: [invoice.delivery_address_line1, invoice.delivery_address_line2].filter(Boolean).map(String),
    deliveryPhone: invoice.delivery_telephone ? String(invoice.delivery_telephone) : undefined,
    orderNumber: invoice.order_number ? String(invoice.order_number) : undefined,
    customerReference: invoice.customer_reference ? String(invoice.customer_reference) : undefined,
    lines: lines.map((l) => ({
      stock_code: String(l.stock_code || l.item_code || ''),
      description: String(l.description || 'Item'),
      quantity: formatQty(l.quantity),
    })),
  };
}

function deliveryNoteFromCashSale(sale: PrintableDoc): DeliveryNoteData {
  const lines = (sale.lines as PrintableDoc[] | undefined) || [];
  const saleNo = String(sale.sale_number || `CS-${sale.id}`);
  return {
    number: `DN-${saleNo}`,
    sourceLabel: 'Cash Sale No',
    sourceNumber: saleNo,
    date: String(sale.sale_date || ''),
    customerName: String(sale.customer_name || 'Cash Customer'),
    deliveryLines: sale.delivery_address ? [String(sale.delivery_address)] : [],
    deliveryPhone: sale.telephone ? String(sale.telephone) : undefined,
    orderNumber: sale.order_number ? String(sale.order_number) : undefined,
    lines: lines.map((l) => ({
      stock_code: String(l.stock_code || ''),
      description: String(l.description || 'Item'),
      quantity: formatQty(l.quantity),
    })),
  };
}

export function generateDeliveryNoteHTML(note: DeliveryNoteData, shop: ShopPrintInfo | null, tenant: TenantPrintInfo | null): string {
  const companyName = shop?.name || tenant?.company_name || 'Company Name';
  const companyAddress = shop?.address || tenant?.company_address || '';
  const companyPhone = shop?.phone || tenant?.phone || '';
  const companyEmail = shop?.email || tenant?.email || '';
  const logoUrl = isSafeImageUrl(shop?.logo) ? shop.logo : null;

  const totalQty = note.lines.reduce((sum, l) => sum + (Number(l.quantity) || 0), 0);

  const rowsHtml = note.lines.length
    ? note.lines.map((l, i) => `
        <tr>
          <td class="text-center">${i + 1}</td>
          <td>${escapeHtml(l.stock_code)}</td>
          <td>${escapeHtml(l.description)}</td>
          <td class="text-center qty">${escapeHtml(l.quantity)}</td>
          <td class="tick"></td>
        </tr>`).join('')
    : '<tr><td colspan="5" class="text-center" style="color:#999;">No items</td></tr>';

  const deliverTo = note.deliveryName || note.customerName;

  return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <title>Delivery Note ${escapeHtml(note.number)}</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { font-family: Arial, sans-serif; font-size: 12px; line-height: 1.4; color: #333; }
    .container { max-width: 800px; margin: 0 auto; padding: 20px; }
    .header { display: flex; justify-content: space-between; margin-bottom: 24px; }
    .company-name { font-size: 22px; font-weight: bold; color: #1a1a1a; margin-bottom: 4px; }
    .company-details { font-size: 12px; color: #666; }
    .logo-container { width: 150px; height: 70px; margin-bottom: 8px; }
    .logo-container img { max-width: 100%; max-height: 100%; object-fit: contain; }
    .document-title { font-size: 26px; font-weight: bold; text-align: right; }
    .doc-number { font-size: 14px; color: #666; text-align: right; }
    .details { display: flex; justify-content: space-between; gap: 24px; margin-bottom: 24px; }
    .box { flex: 1; border: 1px solid #ddd; padding: 10px; }
    .label { font-weight: bold; color: #666; }
    table { width: 100%; border-collapse: collapse; margin-bottom: 8px; }
    th { background: #f5f5f5; padding: 8px; text-align: left; border: 1px solid #ccc; }
    td { padding: 8px; border: 1px solid #ddd; }
    .text-center { text-align: center; }
    .qty { font-weight: bold; font-size: 13px; }
    .tick { width: 90px; }
    .summary { text-align: right; margin-bottom: 30px; font-weight: bold; }
    .pod { border: 2px solid #333; padding: 14px; page-break-inside: avoid; }
    .pod h3 { font-size: 14px; margin-bottom: 6px; }
    .pod p { font-size: 11px; color: #555; margin-bottom: 18px; }
    .sig-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 26px 30px; }
    .sig-line { border-bottom: 1px solid #333; height: 28px; }
    .sig-label { font-size: 11px; color: #666; margin-top: 3px; }
    .footer { margin-top: 24px; text-align: center; font-size: 11px; color: #999; }
    @media print {
      body { -webkit-print-color-adjust: exact; }
      .container { padding: 0; }
    }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <div>
        ${logoUrl ? `<div class="logo-container"><img src="${escapeHtml(logoUrl)}" alt="${escapeHtml(companyName)}" /></div>` : ''}
        <div class="company-name">${escapeHtml(companyName)}</div>
        ${companyAddress ? `<div class="company-details">${escapeHtml(companyAddress).replace(/\n/g, '<br>')}</div>` : ''}
        ${companyPhone ? `<div class="company-details">Tel: ${escapeHtml(companyPhone)}</div>` : ''}
        ${companyEmail ? `<div class="company-details">Email: ${escapeHtml(companyEmail)}</div>` : ''}
      </div>
      <div>
        <div class="document-title">DELIVERY NOTE</div>
        <div class="doc-number">${escapeHtml(note.number)}</div>
      </div>
    </div>

    <div class="details">
      <div class="box">
        <div class="label">Deliver To:</div>
        <div style="font-weight: bold;">${escapeHtml(deliverTo)}</div>
        ${note.deliveryName && note.customerName && note.deliveryName !== note.customerName ? `<div>Customer: ${escapeHtml(note.customerName)}</div>` : ''}
        ${note.deliveryLines.map((l) => `<div>${escapeHtml(l)}</div>`).join('')}
        ${note.deliveryPhone ? `<div>Tel: ${escapeHtml(note.deliveryPhone)}</div>` : ''}
        ${note.accountNumber ? `<div>Account: ${escapeHtml(note.accountNumber)}</div>` : ''}
      </div>
      <div class="box">
        <div><span class="label">Date:</span> ${escapeHtml(note.date)}</div>
        <div><span class="label">${escapeHtml(note.sourceLabel)}:</span> ${escapeHtml(note.sourceNumber)}</div>
        ${note.orderNumber ? `<div><span class="label">Order No:</span> ${escapeHtml(note.orderNumber)}</div>` : ''}
        ${note.customerReference ? `<div><span class="label">Customer Ref:</span> ${escapeHtml(note.customerReference)}</div>` : ''}
      </div>
    </div>

    <table>
      <thead>
        <tr>
          <th class="text-center" style="width:40px;">#</th>
          <th style="width:120px;">Stock Code</th>
          <th>Description</th>
          <th class="text-center" style="width:80px;">Qty</th>
          <th class="text-center tick">Qty Received</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>
    <div class="summary">Total items: ${note.lines.length} &nbsp;|&nbsp; Total quantity: ${escapeHtml(formatQty(totalQty))}</div>

    <div class="pod">
      <h3>PROOF OF DELIVERY</h3>
      <p>I confirm that the goods listed above were received in good order and condition, unless noted below.</p>
      <div class="sig-grid">
        <div><div class="sig-line"></div><div class="sig-label">Received by (print name)</div></div>
        <div><div class="sig-line"></div><div class="sig-label">Signature</div></div>
        <div><div class="sig-line"></div><div class="sig-label">ID / Employee No.</div></div>
        <div><div class="sig-line"></div><div class="sig-label">Date &amp; Time received</div></div>
        <div><div class="sig-line"></div><div class="sig-label">Delivered by (driver)</div></div>
        <div><div class="sig-line"></div><div class="sig-label">Vehicle Reg.</div></div>
      </div>
      <div style="margin-top: 22px;">
        <div class="sig-label" style="margin-bottom: 4px;">Remarks / shortages / damages:</div>
        <div class="sig-line"></div>
        <div class="sig-line"></div>
      </div>
    </div>

    <div class="footer">
      <p>${escapeHtml(companyName)} &mdash; ${escapeHtml(note.sourceLabel)} ${escapeHtml(note.sourceNumber)}</p>
    </div>
  </div>
</body>
</html>
  `;
}

/**
 * Print a price-free delivery note / proof of delivery for an invoice or cash sale.
 */
export async function printDeliveryNote(doc: PrintableDoc, source: 'invoice' | 'cash_sale'): Promise<void> {
  const [shop, tenant] = await Promise.all([getShopForPrint(), getTenantForPrint()]);
  const note = source === 'invoice' ? deliveryNoteFromInvoice(doc) : deliveryNoteFromCashSale(doc);
  openPrintWindow(generateDeliveryNoteHTML(note, shop, tenant));
}

/**
 * Email a delivery note (no prices) for an invoice or cash sale.
 */
export async function emailDeliveryNote(
  doc: PrintableDoc,
  source: 'invoice' | 'cash_sale',
  recipientEmail: string
): Promise<{ success: boolean; message: string }> {
  try {
    const [shop, tenant] = await Promise.all([getShopForPrint(), getTenantForPrint()]);
    const note = source === 'invoice' ? deliveryNoteFromInvoice(doc) : deliveryNoteFromCashSale(doc);
    const html = generateDeliveryNoteHTML(note, shop, tenant);

    await api.post('/api/settings/email-document/', {
      document_type: 'delivery_note',
      document_id: doc.id,
      document_number: note.number,
      recipient_email: recipientEmail,
      html_content: html,
      subject: `Delivery Note ${note.number} from ${shop?.name || tenant?.company_name || 'Company'}`,
    });

    return { success: true, message: 'Delivery note sent successfully!' };
  } catch (error: unknown) {
    console.error('Failed to email delivery note:', error);
    return {
      success: false,
      message: (error as MaybeAxiosError).response?.data?.error || (error as MaybeAxiosError).response?.data?.detail || (error as MaybeAxiosError).message || 'Failed to send delivery note email',
    };
  }
}

// ----- Cash Sale -----

function cashSaleConfig(cashSale: PrintableDoc): GenericDocumentConfig {
  return {
    title: 'CASH SALE',
    number: String(cashSale.sale_number || `CS-${cashSale.id}`),
    date: String(cashSale.sale_date || ''),
    customerName: cashSale.customer_name ? String(cashSale.customer_name) : undefined,
    customerExtra: [cashSale.delivery_address, cashSale.telephone ? `Tel: ${cashSale.telephone}` : ''].filter(Boolean).map(String),
    lines: lineItemsFrom(cashSale.lines as PrintableDoc[] | undefined),
    subtotal: Number(cashSale.subtotal || 0),
    vat: Number(cashSale.vat_amount || 0),
    total: Number(cashSale.total_amount || 0),
  };
}

export async function printCashSale(cashSale: PrintableDoc, isReprint: boolean = false): Promise<void> {
  return printGenericDocument({ ...cashSaleConfig(cashSale), isCopy: isReprint });
}

export async function emailCashSale(cashSale: PrintableDoc, recipientEmail: string, isReprint: boolean = false) {
  return emailGenericDocument('cash_sale', cashSale.id as string | number, { ...cashSaleConfig(cashSale), isCopy: isReprint }, recipientEmail);
}

// ----- Credit Note -----

function creditNoteConfig(creditNote: PrintableDoc): GenericDocumentConfig {
  return {
    title: 'CREDIT NOTE',
    number: String(creditNote.credit_number || `CN-${creditNote.id}`),
    date: String(creditNote.credit_date || ''),
    customerName: creditNote.customer_name ? String(creditNote.customer_name) : undefined,
    detailRows: [
      ...(creditNote.debtor_account ? [{ label: 'Account', value: String(creditNote.debtor_account) }] : []),
      ...(creditNote.refund_type_display || creditNote.refund_type
        ? [{ label: 'Refund Method', value: String(creditNote.refund_type_display || creditNote.refund_type) }]
        : []),
    ],
    lines: lineItemsFrom(creditNote.lines as PrintableDoc[] | undefined),
    subtotal: Number(creditNote.subtotal || 0),
    vat: Number(creditNote.vat_amount || 0),
    total: Number(creditNote.total_amount || 0),
    notes: creditNote.reason ? String(creditNote.reason) : undefined,
  };
}

export async function printCreditNote(creditNote: PrintableDoc, isReprint: boolean = false): Promise<void> {
  return printGenericDocument({ ...creditNoteConfig(creditNote), isCopy: isReprint });
}

export async function emailCreditNote(creditNote: PrintableDoc, recipientEmail: string, isReprint: boolean = false) {
  return emailGenericDocument('credit_note', creditNote.id as string | number, { ...creditNoteConfig(creditNote), isCopy: isReprint }, recipientEmail);
}

// ----- Laybye -----

function laybyeConfig(laybye: PrintableDoc): GenericDocumentConfig {
  const laybyeLines = (laybye.lines as PrintableDoc[] | undefined) || [];
  return {
    title: 'LAYBYE',
    number: String(laybye.laybye_number || `LAY-${laybye.id}`),
    date: String(laybye.laybye_date || ''),
    customerName: laybye.customer_name ? String(laybye.customer_name) : undefined,
    customerExtra: [laybye.telephone ? `Tel: ${laybye.telephone}` : ''].filter(Boolean).map(String),
    detailRows: [
      { label: 'Status', value: String(laybye.status_display || laybye.status || '') },
      { label: 'Expiry Date', value: String(laybye.expiry_date || '') },
      { label: 'Deposit', value: formatCurrency(Number(laybye.deposit_amount || 0)) },
      { label: 'Paid', value: formatCurrency(Number(laybye.amount_paid || 0)) },
      { label: 'Balance Due', value: formatCurrency(Number(laybye.balance_due || 0)) },
    ],
    lines: lineItemsFrom(laybyeLines.filter((l) => l.transaction_type === 'SP')),
    total: Number(laybye.total_amount || 0),
  };
}

export async function printLaybye(laybye: PrintableDoc, isReprint: boolean = false): Promise<void> {
  return printGenericDocument({ ...laybyeConfig(laybye), isCopy: isReprint });
}

export async function emailLaybye(laybye: PrintableDoc, recipientEmail: string, isReprint: boolean = false) {
  return emailGenericDocument('laybye', laybye.id as string | number, { ...laybyeConfig(laybye), isCopy: isReprint }, recipientEmail);
}

// ----- Quotation -----

function quotationConfig(quotation: PrintableDoc): GenericDocumentConfig {
  return {
    title: 'QUOTATION',
    number: String(quotation.quotation_number || `QT-${quotation.id}`),
    date: String(quotation.quotation_date || ''),
    customerName: (quotation.debtor_account_name || quotation.customer_name) ? String(quotation.debtor_account_name || quotation.customer_name) : undefined,
    customerExtra: [
      quotation.address_line1, quotation.address_line2, quotation.address_line3,
      quotation.telephone ? `Tel: ${quotation.telephone}` : '',
    ].filter(Boolean).map(String),
    detailRows: [{ label: 'Expiry Date', value: String(quotation.expiry_date || '') }],
    lines: lineItemsFrom(quotation.lines as PrintableDoc[] | undefined),
    subtotal: Number(quotation.subtotal || 0),
    vat: Number(quotation.vat_amount || 0),
    total: Number(quotation.total_amount || 0),
  };
}

export async function printQuotation(quotation: PrintableDoc, isReprint: boolean = false): Promise<void> {
  return printGenericDocument({ ...quotationConfig(quotation), isCopy: isReprint });
}

export async function emailQuotation(quotation: PrintableDoc, recipientEmail: string, isReprint: boolean = false) {
  return emailGenericDocument('quotation', quotation.id as string | number, { ...quotationConfig(quotation), isCopy: isReprint }, recipientEmail);
}

// ----- Job Card -----

function jobCardConfig(jobCard: PrintableDoc): GenericDocumentConfig {
  return {
    title: 'JOB CARD',
    number: String(jobCard.job_number || `JB-${jobCard.id}`),
    date: String(jobCard.job_date || ''),
    customerName: jobCard.customer_name ? String(jobCard.customer_name) : undefined,
    customerExtra: [
      jobCard.address, jobCard.telephone ? `Tel: ${jobCard.telephone}` : '',
      jobCard.registration_number ? `Reg: ${jobCard.registration_number}` : '',
    ].filter(Boolean).map(String),
    detailRows: [{ label: 'Status', value: String(jobCard.status_display || jobCard.status || '') }],
    lines: lineItemsFrom(jobCard.lines as PrintableDoc[] | undefined),
    subtotal: Number(jobCard.subtotal || 0),
    vat: Number(jobCard.vat_amount || 0),
    total: Number(jobCard.total_amount || 0),
    notes: jobCard.job_description ? String(jobCard.job_description) : undefined,
  };
}

export async function printJobCard(jobCard: PrintableDoc, isReprint: boolean = false): Promise<void> {
  return printGenericDocument({ ...jobCardConfig(jobCard), isCopy: isReprint });
}

export async function emailJobCard(jobCard: PrintableDoc, recipientEmail: string, isReprint: boolean = false) {
  return emailGenericDocument('job_card', jobCard.id as string | number, { ...jobCardConfig(jobCard), isCopy: isReprint }, recipientEmail);
}

// ----- Repair -----

function repairConfig(repair: PrintableDoc): GenericDocumentConfig {
  return {
    title: 'REPAIR VOUCHER',
    number: String(repair.repair_number || `REP-${repair.id}`),
    date: String(repair.date_received || repair.created_at || ''),
    customerName: repair.customer_name ? String(repair.customer_name) : undefined,
    customerExtra: [
      repair.address_line1, repair.address_line2,
      repair.telephone ? `Tel: ${repair.telephone}` : '',
    ].filter(Boolean).map(String),
    detailRows: [
      { label: 'Status', value: String(repair.status_display || repair.status || '') },
      ...(repair.date_required ? [{ label: 'Date Required', value: String(repair.date_required) }] : []),
    ],
    total: Number(repair.selling_price ?? repair.quoted_value ?? repair.repair_cost ?? 0),
    notes: repair.repair_details ? String(repair.repair_details) : undefined,
  };
}

export async function printRepair(repair: PrintableDoc, isReprint: boolean = false): Promise<void> {
  return printGenericDocument({ ...repairConfig(repair), isCopy: isReprint });
}

export async function emailRepair(repair: PrintableDoc, recipientEmail: string, isReprint: boolean = false) {
  return emailGenericDocument('repair', repair.id as string | number, { ...repairConfig(repair), isCopy: isReprint }, recipientEmail);
}

// ----- Payout -----

function payoutConfig(payout: PrintableDoc): GenericDocumentConfig {
  return {
    title: 'PAYOUT VOUCHER',
    number: `PO-${payout.id}`,
    date: String(payout.payout_date || ''),
    customerName: payout.payee ? String(payout.payee) : undefined,
    detailRows: payout.reference ? [{ label: 'Reference', value: String(payout.reference) }] : [],
    total: Number(payout.amount || 0),
    notes: payout.description ? String(payout.description) : undefined,
  };
}

export async function printPayout(payout: PrintableDoc, isReprint: boolean = false): Promise<void> {
  return printGenericDocument({ ...payoutConfig(payout), isCopy: isReprint });
}

export async function emailPayout(payout: PrintableDoc, recipientEmail: string, isReprint: boolean = false) {
  return emailGenericDocument('payout', payout.id as string | number, { ...payoutConfig(payout), isCopy: isReprint }, recipientEmail);
}
