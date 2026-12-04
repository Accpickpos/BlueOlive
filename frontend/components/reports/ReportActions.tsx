'use client';

import { useState } from 'react';
import { Download, Loader, Mail, Printer } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { downloadReportCSV, emailReport, printReport, type ReportDocument } from '@/lib/reportExport';

interface ReportActionsProps {
  /**
   * Builds the full report (all rows matching the current filters, not just
   * the page on screen). May fetch.
   */
  getReport: () => ReportDocument | Promise<ReportDocument>;
  disabled?: boolean;
  className?: string;
}

type Busy = null | 'print' | 'csv' | 'email';

const EMAIL_RE = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;

/** Print / Email / Export CSV buttons shared by every report page. */
export function ReportActions({ getReport, disabled = false, className = '' }: ReportActionsProps) {
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<string | null>(null);
  const [emailOpen, setEmailOpen] = useState(false);
  const [recipient, setRecipient] = useState('');
  const [message, setMessage] = useState('');
  const [emailResult, setEmailResult] = useState<{ ok: boolean; text: string } | null>(null);

  const run = async (kind: Exclude<Busy, null>, fn: (doc: ReportDocument) => Promise<void> | void) => {
    setBusy(kind);
    setError(null);
    try {
      await fn(await getReport());
    } catch {
      setError(kind === 'print' ? 'Could not prepare the report for printing.' : 'Export failed. Please try again.');
    } finally {
      setBusy(null);
    }
  };

  const sendEmail = async () => {
    const to = recipient.trim();
    if (!EMAIL_RE.test(to)) {
      setEmailResult({ ok: false, text: 'Enter a valid email address.' });
      return;
    }
    setBusy('email');
    setEmailResult(null);
    try {
      const res = await emailReport(await getReport(), to, message);
      setEmailResult({ ok: res.success, text: res.message });
      if (res.success) setMessage('');
    } catch {
      setEmailResult({ ok: false, text: 'Could not prepare the report.' });
    } finally {
      setBusy(null);
    }
  };

  const icon = (kind: Busy, Icon: typeof Printer) =>
    busy === kind ? <Loader className="w-4 h-4 mr-2 animate-spin" /> : <Icon className="w-4 h-4 mr-2" />;

  return (
    <div className={`print:hidden ${className}`}>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={() => run('print', printReport)} disabled={disabled || busy !== null}>
          {icon('print', Printer)}
          Print
        </Button>
        <Button
          variant="outline"
          onClick={() => {
            setEmailResult(null);
            setEmailOpen(true);
          }}
          disabled={disabled || busy !== null}
        >
          <Mail className="w-4 h-4 mr-2" />
          Email
        </Button>
        <Button variant="outline" onClick={() => run('csv', downloadReportCSV)} disabled={disabled || busy !== null}>
          {icon('csv', Download)}
          Export CSV
        </Button>
      </div>
      {error && <p className="text-sm text-red-600 mt-2">{error}</p>}

      <Dialog open={emailOpen} onOpenChange={(o) => busy !== 'email' && setEmailOpen(o)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Email report</DialogTitle>
            <DialogDescription>The report is sent as it appears when printed, with the current filters.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <label className="text-sm font-medium text-gray-700 mb-1 block">Recipient email</label>
              <Input
                type="email"
                value={recipient}
                onChange={(e) => setRecipient(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && sendEmail()}
                placeholder="name@example.com"
                autoFocus
              />
            </div>
            <div>
              <label className="text-sm font-medium text-gray-700 mb-1 block">Message (optional)</label>
              <textarea
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                rows={3}
                className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            {emailResult && (
              <p className={`text-sm ${emailResult.ok ? 'text-green-700' : 'text-red-600'}`}>{emailResult.text}</p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEmailOpen(false)} disabled={busy === 'email'}>
              Close
            </Button>
            <Button onClick={sendEmail} disabled={busy === 'email'}>
              {icon('email', Mail)}
              Send
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default ReportActions;
