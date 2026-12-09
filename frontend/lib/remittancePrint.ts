/** Printable remittance advices: one supplier per page. */
import { getShopForPrint, getTenantForPrint, openPrintWindow } from './printUtils';
import { esc, fmtMoney, safeLogo } from './reportExport';

type Amount = string | number;

export interface RemittanceLine {
  date: string;
  type_label: string;
  transaction_number: string;
  reference: string;
  additional_reference: string;
  charges: Amount;
  credits: Amount;
  balance: Amount;
}

export interface RemittanceSection {
  label: string;
  opening_balance: Amount;
  lines: RemittanceLine[];
  total_charges: Amount;
  total_credits: Amount;
  closing_balance: Amount;
}

export interface RemittanceAdvice {
  supplier: {
    id: number;
    account_number: string;
    name: string;
    our_account_number: string;
    address: string[];
  };
  sections: RemittanceSection[];
  /** Only present when the advice runs up to the current balance. */
  ageing: Record<string, Amount> | null;
}

export interface RemittanceData {
  type: 'current' | 'historical' | 'monthly';
  remittance_date: string;
  include_additional_reference: boolean;
  count: number;
  advices: RemittanceAdvice[];
}

export const AGEING_LABELS: [string, string][] = [
  ['current', 'Current'],
  ['30_days', '30 Days'],
  ['60_days', '60 Days'],
  ['90_days', '90 Days'],
  ['120_days', '120 Days'],
  ['150_days', '150 Days'],
  ['180_days', '180+ Days'],
  ['total', 'Total Owing'],
];

export const fmtDate = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-ZA');
/** Blank rather than "R 0.00" in the charges and credits columns. */
export const moneyOrBlank = (v: Amount) => (Number(v) ? fmtMoney(v) : '');

function sectionHTML(section: RemittanceSection, additional: boolean): string {
  const span = additional ? 5 : 4;
  const row = (label: string, charges: string, credits: string, balance: Amount) =>
    `<tr class="total"><td colspan="${span}">${label}</td><td class="r">${charges}</td><td class="r">${credits}</td><td class="r">${fmtMoney(balance)}</td></tr>`;
  const lines = section.lines
    .map(
      (l) => `<tr>
        <td>${esc(fmtDate(l.date))}</td><td>${esc(l.type_label)}</td><td>${esc(l.transaction_number)}</td><td>${esc(l.reference)}</td>
        ${additional ? `<td>${esc(l.additional_reference)}</td>` : ''}
        <td class="r">${moneyOrBlank(l.charges)}</td><td class="r">${moneyOrBlank(l.credits)}</td><td class="r">${fmtMoney(l.balance)}</td>
      </tr>`
    )
    .join('');
  return `<h2>${esc(section.label)}</h2>
  <table>
    <thead><tr><th>Date</th><th>Type</th><th>Number</th><th>Reference</th>${additional ? '<th>Additional Reference</th>' : ''}
      <th class="r">Charges</th><th class="r">Payments / Credits</th><th class="r">Balance</th></tr></thead>
    <tbody>
      ${row('Opening balance', '', '', section.opening_balance)}
      ${lines}
      ${row('Closing balance', moneyOrBlank(section.total_charges), moneyOrBlank(section.total_credits), section.closing_balance)}
    </tbody>
  </table>`;
}

export async function printRemittances(data: RemittanceData): Promise<void> {
  const [shop, tenant] = await Promise.all([getShopForPrint(), getTenantForPrint()]);
  const logo = safeLogo(shop?.logo);
  const company = tenant?.company_name || shop?.name || '';
  const contact = [shop?.phone || tenant?.phone, shop?.email || tenant?.email].filter(Boolean).join(' · ');
  const from = `${logo ? `<img class="logo" src="${esc(logo)}" alt="">` : ''}
    <div class="name">${esc(company)}</div>
    <div>${esc(shop?.address || tenant?.company_address || '')}</div>
    <div>${esc(contact)}</div>
    ${tenant?.vat_number ? `<div>VAT No: ${esc(tenant.vat_number)}</div>` : ''}`;

  const pages = data.advices
    .map(({ supplier, sections, ageing }) => {
      const ageingHTML = ageing
        ? `<table class="ageing"><thead><tr>${AGEING_LABELS.map(([, label]) => `<th class="r">${label}</th>`).join('')}</tr></thead>
           <tbody><tr>${AGEING_LABELS.map(([key]) => `<td class="r">${fmtMoney(ageing[key])}</td>`).join('')}</tr></tbody></table>`
        : '';
      return `<section class="page">
        <div class="header">
          <div>${from}</div>
          <div class="r"><h1>Remittance Advice</h1><div>Date: ${esc(fmtDate(data.remittance_date))}</div></div>
        </div>
        <div class="header to">
          <div><div class="name">${esc(supplier.name)}</div>${supplier.address.map((a) => `<div>${esc(a)}</div>`).join('')}</div>
          <div class="r"><div>Supplier account: ${esc(supplier.account_number)}</div>
            ${supplier.our_account_number ? `<div>Our account with you: ${esc(supplier.our_account_number)}</div>` : ''}</div>
        </div>
        ${sections.map((s) => sectionHTML(s, data.include_additional_reference)).join('')}
        ${ageingHTML}
      </section>`;
    })
    .join('');

  openPrintWindow(`<!doctype html>
<html><head><meta charset="utf-8"><title>Remittance Advice</title>
<style>
  * { box-sizing: border-box; }
  body { font-family: Arial, Helvetica, sans-serif; color: #111; margin: 24px; font-size: 11px; }
  .page + .page { break-before: page; }
  .header { display: flex; justify-content: space-between; border-bottom: 2px solid #111; padding-bottom: 10px; margin-bottom: 12px; }
  .to { border-bottom: 0; }
  .name { font-size: 14px; font-weight: bold; }
  h1 { font-size: 18px; margin: 0 0 4px; }
  h2 { font-size: 12px; margin: 14px 0 4px; }
  table { width: 100%; border-collapse: collapse; }
  th, td { border-bottom: 1px solid #ddd; padding: 4px 5px; text-align: left; vertical-align: top; }
  th { background: #f2f2f2; border-bottom: 2px solid #999; }
  .r { text-align: right; }
  .total td { font-weight: bold; }
  .ageing { margin-top: 18px; }
  img.logo { max-height: 50px; max-width: 160px; margin-bottom: 6px; }
  @media print { body { margin: 10mm; } thead { display: table-header-group; } tr { break-inside: avoid; } }
</style></head><body>${pages}</body></html>`);
}
