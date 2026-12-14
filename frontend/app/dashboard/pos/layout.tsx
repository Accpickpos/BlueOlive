'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { OfflineStatusBar } from '@/components/pos/OfflineStatusBar';

const POS_ROOT = '/dashboard/pos';

export default function POSLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const isRoot = pathname === POS_ROOT || pathname === `${POS_ROOT}/`;

  return (
    <>
      <OfflineStatusBar />
      {!isRoot && (
        <div className="mb-3">
          <Link
            href={POS_ROOT}
            className="inline-flex items-center gap-2 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-100 hover:text-slate-900"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to POS
          </Link>
        </div>
      )}
      {children}
    </>
  );
}
