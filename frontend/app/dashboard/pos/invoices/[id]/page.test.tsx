import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import InvoiceDetail from './page';

const mockUseAuth = vi.fn();
const mockGetInvoice = vi.fn();
const mockPush = vi.fn();

vi.mock('@/lib/useAuth', () => ({
  useAuth: () => mockUseAuth(),
}));

vi.mock('@/lib/posApi', () => ({
  usePOSAPI: () => ({ getInvoice: mockGetInvoice }),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
  useParams: () => ({ id: '1' }),
}));

vi.mock('@/lib/printUtils', () => ({
  printInvoice: vi.fn(),
  emailInvoice: vi.fn(),
  printDeliveryNote: vi.fn(),
  emailDeliveryNote: vi.fn(),
}));

const authenticatedUser = {
  id: 1,
  username: 'cashier',
  email: 'cashier@example.com',
  role: 'CASHIER',
  is_superuser: false,
  is_admin: false,
  tenant_id: 1,
  tenant: { id: 1, slug: 'demo', name: 'Demo Tenant' },
};

describe('InvoiceDetail', () => {
  beforeEach(() => {
    mockUseAuth.mockReset();
    mockGetInvoice.mockReset();
    mockPush.mockReset();
    mockUseAuth.mockReturnValue({ user: authenticatedUser, isLoading: false });
  });

  it('renders the loaded invoice', async () => {
    mockGetInvoice.mockResolvedValue({
      id: 1,
      invoice_number: 'INV-0001',
      status: 'POSTED',
      total_amount: 1000,
      lines: [],
    });

    render(<InvoiceDetail />);

    expect(await screen.findByText('Invoice INV-0001')).toBeInTheDocument();
    expect(mockGetInvoice).toHaveBeenCalledWith('1');
  });

  it('renders line items from the API `lines` field with string decimals', async () => {
    // DRF returns the invoice lines as `lines` and decimals as strings.
    mockGetInvoice.mockResolvedValue({
      id: 1,
      invoice_number: 'INV-0002',
      status: 'POSTED',
      total_amount: '115.00',
      vat_amount: '15.00',
      lines: [
        { id: 10, stock_code: 'WIDGET1', description: 'Blue widget', quantity: '2.00', unit_price: '50.0000', discount_percentage: '0.00', cost_price: '30.0000' },
      ],
    });

    render(<InvoiceDetail />);

    expect(await screen.findByText('Blue widget')).toBeInTheDocument();
    expect(screen.getByText('WIDGET1')).toBeInTheDocument();
    expect(screen.getAllByText('R50.00').length).toBeGreaterThan(0);
    expect(screen.getByText('R15.00')).toBeInTheDocument();
  });

  it('shows the error state instead of crashing when the fetch fails', async () => {
    mockGetInvoice.mockRejectedValue(new Error('Invoice not found on server'));

    render(<InvoiceDetail />);

    expect(await screen.findByText('Invoice not found on server')).toBeInTheDocument();
  });
});
