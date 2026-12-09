'use client';

import { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useAuth } from '@/lib/useAuth';
import { usePOSAPI, type LaybyeModifyData } from '@/lib/posApi';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Loader2, Save } from 'lucide-react';
import type { MaybeAxiosError } from '@/lib/types/errors';

type FormState = Required<Omit<LaybyeModifyData, 'debtor_account_number'>>;

const FIELDS: { key: keyof FormState; label: string; max?: number; type?: string }[] = [
  { key: 'customer_name', label: 'Customer name', max: 40 },
  { key: 'telephone', label: 'Telephone', max: 15 },
  { key: 'address_line1', label: 'Address line 1', max: 25 },
  { key: 'address_line2', label: 'Address line 2', max: 25 },
  { key: 'address_line3', label: 'Address line 3', max: 25 },
  { key: 'expiry_date', label: 'Expiry date', type: 'date' },
  { key: 'comment1', label: 'Comment 1', max: 30 },
  { key: 'comment2', label: 'Comment 2', max: 30 },
];

export default function ModifyLaybyePage() {
  const { user, isLoading: authLoading } = useAuth();
  const posAPI = usePOSAPI(user?.tenant?.slug);
  const router = useRouter();
  const params = useParams();
  const laybyeId = params?.id as string;

  const [form, setForm] = useState<FormState | null>(null);
  const [meta, setMeta] = useState<{ number: string; status: string; statusDisplay: string; laybyeDate: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (authLoading || !user) return;
    (async () => {
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const lb: any = await posAPI.getLaybye(laybyeId);
        setMeta({ number: lb.laybye_number, status: lb.status, statusDisplay: lb.status_display ?? lb.status, laybyeDate: lb.laybye_date });
        setForm({
          customer_name: lb.customer_name ?? '',
          telephone: lb.telephone ?? '',
          address_line1: lb.address_line1 ?? '',
          address_line2: lb.address_line2 ?? '',
          address_line3: lb.address_line3 ?? '',
          expiry_date: lb.expiry_date ?? '',
          comment1: lb.comment1 ?? '',
          comment2: lb.comment2 ?? '',
        });
      } catch (err) {
        setError((err as MaybeAxiosError).message || 'Failed to load laybye');
      } finally {
        setLoading(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, authLoading, laybyeId]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form) return;
    if (!form.customer_name.trim()) {
      setError('Customer name is required');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await posAPI.modifyLaybye(laybyeId, form);
      router.push(`/dashboard/pos/laybyes/${laybyeId}`);
    } catch (err) {
      setError((err as MaybeAxiosError).message || 'Failed to save changes');
      setSaving(false);
    }
  };

  if (authLoading || loading) {
    return <div className="flex justify-center p-12"><Loader2 className="h-8 w-8 animate-spin text-blue-600" /></div>;
  }

  const editable = meta?.status === 'ACTIVE';

  return (
    <div className="max-w-3xl space-y-6">
      <div>
        <h1 className="text-3xl font-bold">Modify Laybye {meta?.number}</h1>
        <p className="text-slate-600 mt-1">
          Change customer details, expiry date or comments. Items and amounts can&apos;t be changed here — cancel the
          laybye and start a new one for that.
        </p>
      </div>

      {meta && !editable && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          This laybye is {meta.statusDisplay.toLowerCase()} and can no longer be modified.
        </div>
      )}
      {error && <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}

      {form && (
        <Card>
          <CardHeader><CardTitle>Laybye details</CardTitle></CardHeader>
          <CardContent>
            <form onSubmit={save} className="space-y-6">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                {FIELDS.map((f) => (
                  <div key={f.key} className="space-y-1.5">
                    <Label htmlFor={f.key}>{f.label}</Label>
                    <Input
                      id={f.key}
                      type={f.type ?? 'text'}
                      maxLength={f.max}
                      min={f.type === 'date' ? meta?.laybyeDate : undefined}
                      value={form[f.key]}
                      disabled={!editable}
                      onChange={(e) => setForm({ ...form, [f.key]: e.target.value })}
                    />
                  </div>
                ))}
              </div>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={() => router.push(`/dashboard/pos/laybyes/${laybyeId}`)}>
                  Back
                </Button>
                <Button type="submit" disabled={!editable || saving}>
                  {saving ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Save className="h-4 w-4 mr-2" />}
                  Save changes
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
