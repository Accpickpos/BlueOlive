'use client';

import ExpenseInvoiceForm from './ExpenseInvoiceForm';

interface ExpenseReturnFormProps {
  onComplete: () => void;
}

/**
 * Returns - Expense Categories: a supplier credit note against expense
 * categories. Same flow as Invoice Capture - Expense (supplier → confirm
 * account → header → category / cost / tax lines), saved as a credit note
 * that credits the supplier and reverses the expense ledger.
 */
export default function ExpenseReturnForm({ onComplete }: ExpenseReturnFormProps) {
  return <ExpenseInvoiceForm mode="return" onComplete={onComplete} />;
}
