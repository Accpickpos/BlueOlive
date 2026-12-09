import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import LaybyeListingPage from './page';

const mockUseAuth = vi.fn();
const mockListLaybyes = vi.fn();
let mockSearch = new URLSearchParams();

vi.mock('@/lib/useAuth', () => ({
  useAuth: () => mockUseAuth(),
}));

vi.mock('@/lib/posApi', () => ({
  usePOSAPI: () => ({ listLaybyes: mockListLaybyes }),
}));

vi.mock('next/navigation', () => ({
  useSearchParams: () => mockSearch,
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

const laybye = {
  id: 1,
  laybye_number: 'LAY-0001',
  customer_name: 'Jane Doe',
  total_amount: '500.00',
  amount_paid: '150.00',
  balance_due: '350.00',
  status: 'ACTIVE',
  status_display: 'Active',
};

describe('LaybyeListingPage', () => {
  beforeEach(() => {
    mockUseAuth.mockReset();
    mockListLaybyes.mockReset();
    mockSearch = new URLSearchParams();
  });

  it('renders laybyes returned by the API with the real amount paid', async () => {
    mockUseAuth.mockReturnValue({ user: authenticatedUser, isLoading: false });
    mockListLaybyes.mockResolvedValue({ count: 1, results: [laybye] });

    render(<LaybyeListingPage />);

    expect(await screen.findByText('LAY-0001')).toBeInTheDocument();
    expect(screen.getByText('Jane Doe')).toBeInTheDocument();
    expect(screen.getAllByText('R150.00').length).toBeGreaterThan(0);
    expect(mockListLaybyes).toHaveBeenCalledTimes(1);
  });

  it('only lists active laybyes and shows the action button in payment mode', async () => {
    mockSearch = new URLSearchParams('action=payment');
    mockUseAuth.mockReturnValue({ user: authenticatedUser, isLoading: false });
    mockListLaybyes.mockResolvedValue({ count: 1, results: [laybye] });

    render(<LaybyeListingPage />);

    expect(await screen.findByRole('button', { name: 'Receive payment' })).toBeInTheDocument();
    expect(mockListLaybyes).toHaveBeenCalledWith(expect.objectContaining({ status: 'ACTIVE' }));
  });

  it('shows the empty state when the API call fails instead of crashing', async () => {
    mockUseAuth.mockReturnValue({ user: authenticatedUser, isLoading: false });
    mockListLaybyes.mockRejectedValue(new Error('network error'));

    render(<LaybyeListingPage />);

    await waitFor(() => {
      expect(screen.getByText('No laybyes found')).toBeInTheDocument();
    });
  });

  it('does not call the API while auth is still loading', () => {
    mockUseAuth.mockReturnValue({ user: null, isLoading: true });

    render(<LaybyeListingPage />);

    expect(mockListLaybyes).not.toHaveBeenCalled();
  });
});
