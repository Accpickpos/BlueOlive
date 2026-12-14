'use client';
import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import { apiRequest, getApiErrorMessage } from './api';
import { setTenant, setShops, getTenant } from './shopContext';
import type { MaybeAxiosError } from '@/lib/types/errors';

export interface Shop {
  id: number;
  name: string;
  schema_name: string;
  is_head_office: boolean;
  is_current: boolean;
  enabled_addons: string[];
  enable_stock_consolidation: boolean;
  // Branding: the logo is fetched from /api/v1/tenants/shops/<id>/logo/?v=<logo_version>
  has_logo?: boolean;
  logo_version?: string | null;
}

export interface User {
  id: number;
  username: string;
  email: string;
  role: string;
  is_superuser: boolean;
  is_admin: boolean;
  tenant_id: number | null;
}

interface AuthContextType {
  user: User | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  isAdmin: boolean;
  isAccountant: boolean;
  setUser: (user: User | null) => void;
  refetch: () => Promise<void>;
  // Shop-related properties
  currentShop: Shop | null;
  accessibleShops: Shop[];
  switchShop: (shopId: number) => Promise<void>;
  refetchShops: () => Promise<void>;
  // Subscribe to shop changes - useful for auto-refreshing data
  onShopChange: (callback: (shop: Shop) => void) => () => void;
  // Tenant-level optional addons (cash_book/general_ledger/gas/stockfinder) -
  // same list on every shop (Tenant.enabled_addons is tenant-wide, not per-shop)
  hasAddon: (addon: string) => boolean;
  // Tenant-wide toggle for Stock Consolidation (inter-branch transfers) -
  // same value on every shop (Tenant.enable_stock_consolidation)
  stockConsolidationEnabled: boolean;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [hasAttemptedInitialFetch, setHasAttemptedInitialFetch] = useState(false);
  const [currentShop, setCurrentShop] = useState<Shop | null>(null);
  const [accessibleShops, setAccessibleShops] = useState<Shop[]>([]);
  
  // Shop change callbacks for auto-refresh
  const [shopChangeCallbacks, setShopChangeCallbacks] = useState<Set<(shop: Shop) => void>>(new Set());
  
  // Register callback for shop changes
  const onShopChange = useCallback((callback: (shop: Shop) => void) => {
    setShopChangeCallbacks(prev => {
      const newSet = new Set(prev);
      newSet.add(callback);
      return newSet;
    });
    // Return unsubscribe function
    return () => {
      setShopChangeCallbacks(prev => {
        const newSet = new Set(prev);
        newSet.delete(callback);
        return newSet;
      });
    };
  }, []);
  
  // Notify all subscribers when shop changes
  const notifyShopChange = useCallback((shop: Shop) => {
    shopChangeCallbacks.forEach(callback => {
      try {
        callback(shop);
      } catch (e) {
        console.error('Error in shop change callback:', e);
      }
    });
  }, [shopChangeCallbacks]);

  const refetchShops = useCallback(async () => {
    try {
      const response = await apiRequest('/api/v1/tenants/my-shops/');
      const shops = response.data as Shop[];
      setAccessibleShops(shops || []);
      
      // Store shops in localStorage for API calls
      if (shops && shops.length > 0) {
        // Convert AuthContext Shop to shopContext Shop format
        const shopsForStorage = shops.map(shop => ({
          id: shop.id,
          name: shop.name,
          slug: shop.schema_name,
          tenant_id: 0, // Will be set from tenant
          is_active: true,
        }));
        setShops(shopsForStorage);
        
        // Also store tenant from first shop's schema_name if not already set
        const existingTenant = getTenant();
        if (!existingTenant && shops[0].schema_name) {
          setTenant(shops[0].schema_name);
        }
      }
      
        // Find current shop - also save to localStorage for X-Shop-ID header
        const current = shops?.find((s: Shop) => s.is_current);
        if (current) {
          setCurrentShop(current);
          if (typeof window !== 'undefined') {
            localStorage.setItem('currentShopId', String(current.id));
          }
        } else if (shops && shops.length > 0) {
          setCurrentShop(shops[0]);
          if (typeof window !== 'undefined') {
            localStorage.setItem('currentShopId', String(shops[0].id));
          }
        } else {
          setCurrentShop(null);
        }
    } catch (error: unknown) {
      // Don't crash if shops endpoint fails - user might not have shop access yet
      // Log a readable reason: Error objects (network failures, timeouts)
      // serialise to "{}" in the dev overlay, which hides the cause.
      const err = error as MaybeAxiosError;
      const status = err?.response?.status;
      console.error(
        `Could not fetch accessible shops: ${status ? `HTTP ${status}` : 'no response from server'} - ${getApiErrorMessage(error, 'unknown error')}`
      );
      setAccessibleShops([]);
      setCurrentShop(null);
    }
  }, []);

  const hasAddon = useCallback((addon: string) => {
    return (currentShop?.enabled_addons ?? accessibleShops[0]?.enabled_addons ?? []).includes(addon);
  }, [currentShop, accessibleShops]);

  const stockConsolidationEnabled =
    currentShop?.enable_stock_consolidation ?? accessibleShops[0]?.enable_stock_consolidation ?? true;

  const switchShop = useCallback(async (shopId: number) => {
    try {
      const response = await apiRequest('/api/v1/tenants/switch-shop/', {
        method: 'POST',
        data: { shop_id: shopId },
      });
      
      // Refresh shops after switching
      await refetchShops();
      
      return response.data;
    } catch (error) {
      console.error('Failed to switch shop:', error);
      throw error;
    }
  }, [refetchShops]);

  // Effect to notify subscribers when currentShop changes (e.g., after shop switch)
  useEffect(() => {
    if (currentShop && hasAttemptedInitialFetch) {
      notifyShopChange(currentShop);
    }
  }, [currentShop, hasAttemptedInitialFetch, notifyShopChange]);

  const refetch = useCallback(async (isInitialLoad: boolean = false) => {
    try {
      setIsLoading(true);
      // Cookies are sent automatically with withCredentials: true
      // No need to check localStorage
      const response = await apiRequest('/api/v1/users/auth/profile/', {
        skipRateLimitRetry: isInitialLoad, // Don't retry on initial load, just accept the failure
      });
      setUser(response.data);
      
      // Also fetch shops on profile fetch
      await refetchShops();
    } catch (error: unknown) {
      // 401 is expected when user hasn't logged in - don't log as error
      if ((error as MaybeAxiosError)?.response?.status === 401) {
        setUser(null);
        setCurrentShop(null);
        setAccessibleShops([]);
      } else if ((error as MaybeAxiosError)?.response?.status === 429) {
        // Rate limited
        if (isInitialLoad) {
          // On initial load, just accept it as "not logged in" to avoid blocking login
          console.debug('Profile endpoint rate limited on initial load - skipping retry');
        } else {
          // On explicit refetch (e.g., after login), log the issue
          console.warn('Rate limited on auth profile fetch - likely due to stale tokens');
        }
        setUser(null);
      } else if ((error as MaybeAxiosError)?.message === 'Network Error' || !(error as MaybeAxiosError)?.response) {
        // Network error - backend might not be running
        console.warn('Network error connecting to API. Backend may not be running at:', process.env.NEXT_PUBLIC_API_BASE || 'http://localhost:8000');
        setUser(null);
      } else {
        console.error('Failed to fetch user profile:', error);
        setUser(null);
      }
    } finally {
      setIsLoading(false);
    }
  }, [refetchShops]);

  useEffect(() => {
    // Only fetch user once on initial mount
    if (!hasAttemptedInitialFetch) {
      setHasAttemptedInitialFetch(true);
      // Mark as initial load so we don't retry on 429
      refetch(true);
    }
  }, [hasAttemptedInitialFetch, refetch]);

  const value: AuthContextType = {
    user,
    isLoading,
    isAuthenticated: user !== null,
    isAdmin: user?.is_admin || false,
    isAccountant: user?.role === 'ACCOUNTANT',
    setUser,
    refetch,
    currentShop,
    accessibleShops,
    switchShop,
    refetchShops,
    onShopChange,
    hasAddon,
    stockConsolidationEnabled,
  };

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
}

/**
 * Hook to use authentication context
 * Must be used within AuthProvider
 */
export function useAuthContext() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuthContext must be used within AuthProvider');
  }
  return context;
}
