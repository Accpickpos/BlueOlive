/**
 * YYYY-MM-DD for the user's local calendar day.
 *
 * Don't use date.toISOString().split('T')[0] for document dates: that is the
 * UTC day, so in South Africa (UTC+2) anything captured between 00:00 and
 * 02:00 is dated yesterday and drops out of today's totals.
 */
export function toLocalISODate(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}
