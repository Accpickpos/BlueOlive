'use client';

import OwnerRoute from '@/components/OwnerRoute';
import { ReactNode } from 'react';

export default function BillingLayout({ children }: { children: ReactNode }) {
  return <OwnerRoute>{children}</OwnerRoute>;
}
