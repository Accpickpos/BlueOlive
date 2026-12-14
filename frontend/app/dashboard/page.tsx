"use client";
import { useEffect, useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import ProtectedRoute from "@/components/ProtectedRoute";
import {
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  LineChart,
  Line,
} from "recharts";
import { api } from "@/lib/api";
import type { MaybeAxiosError } from '@/lib/types/errors';

interface Invoice {
  id: number;
  invoice_number?: string;
  debtor_name?: string;
  total_amount?: number | string;
  status?: string;
  invoice_date?: string;
}

interface CashSale {
  id: number;
  sale_date?: string;
  total_amount?: number | string;
  transaction_date?: string;
}

interface DashboardData {
  invoices: Invoice[];
  cashSales: CashSale[];
  revenueData: Array<{ month: string; revenue: number }>;
  totalRevenue: number;
  pendingInvoices: number;
  expenseData: Array<{ category: string; value: number }>;
  totalExpenses: number;
}

interface ExpenseMonthSummary {
  total: number | string;
  categories: Array<{ category: string; value: number | string }>;
}

const REFRESH_INTERVAL_MS = 60_000;

const COLORS = ["#3b82f6", "#10b981", "#f59e0b", "#ef4444"];

// Helper to safely parse numeric values that may come back as strings from DRF
const toNumber = (value: number | string | undefined | null): number => {
  const parsed = Number(value);
  return isNaN(parsed) ? 0 : parsed;
};

function DashboardContent() {
  const [data, setData] = useState<DashboardData>({
    invoices: [],
    cashSales: [],
    revenueData: [],
    totalRevenue: 0,
    pendingInvoices: 0,
    expenseData: [],
    totalExpenses: 0,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchDashboardData = async (silent = false) => {
    try {
      if (!silent) setLoading(true);

      let invoices: Invoice[] = [];
      let cashSales: CashSale[] = [];
      let expenseData: DashboardData["expenseData"] = [];
      let totalExpenses = 0;

      // Fetch this month's expenses (cash book + creditor expense postings)
      try {
        const expenseResponse = await api.get<ExpenseMonthSummary>(
          "/api/cash-book/expense-categories/month-summary/"
        );
        totalExpenses = toNumber(expenseResponse.data.total);
        expenseData = (expenseResponse.data.categories || []).map((c) => ({
          category: c.category,
          value: toNumber(c.value),
        }));
      } catch (expenseError: unknown) {
        console.warn("Failed to fetch expense summary:", (expenseError as MaybeAxiosError).response?.status);
      }

      // Test API connectivity
      try {
        await api.get("/api/shops/");
      } catch (testError: unknown) {
        console.warn("API test endpoint failed:", (testError as MaybeAxiosError).response?.status, (testError as MaybeAxiosError).message);
      }

      // Fetch invoices
      try {
        const invoicesResponse = await api.get("/api/debtors/invoices/", {
          params: { limit: 100 },
        });
        const invoicesData =
          invoicesResponse.data.results || invoicesResponse.data || [];
        invoices = Array.isArray(invoicesData) ? invoicesData : [];
      } catch (invoiceError: unknown) {
        console.warn("Failed to fetch invoices:", (invoiceError as MaybeAxiosError).response?.status);
        try {
          const debtorsResponse = await api.get("/api/debtors/", {
            params: { limit: 100 },
          });
          const debtorsData =
            debtorsResponse.data.results || debtorsResponse.data || [];
          invoices = Array.isArray(debtorsData) ? debtorsData : [];
        } catch (altError: unknown) {
          console.warn("Fallback debtors endpoint failed:", (altError as MaybeAxiosError).response?.status);
        }
      }

      // Fetch cash sales
      try {
        const cashSalesResponse = await api.get("/api/pos/cash-sales/", {
          params: { limit: 100 },
        });
        const cashSalesData =
          cashSalesResponse.data.results || cashSalesResponse.data || [];
        cashSales = Array.isArray(cashSalesData) ? cashSalesData : [];
      } catch (cashError: unknown) {
        console.warn("Failed to fetch cash sales:", (cashError as MaybeAxiosError).response?.status);
        try {
          const posResponse = await api.get("/api/pos/", {
            params: { limit: 100 },
          });
          const posData = posResponse.data.results || posResponse.data || [];
          cashSales = Array.isArray(posData) ? posData : [];
        } catch (altError: unknown) {
          console.warn("Fallback POS endpoint failed:", (altError as MaybeAxiosError).response?.status);
        }
      }

      // ✅ FIX: Use toNumber() to ensure string decimals from DRF are parsed correctly
      const totalRevenue = cashSales.reduce((sum: number, sale: CashSale) => {
        return sum + toNumber(sale.total_amount);
      }, 0);

      const pendingInvoices = invoices.filter(
        (invoice: Invoice) => invoice.status?.toLowerCase() === "pending"
      ).length;

      // Group cash sales by month for revenue trend
      const revenueByMonth: { [key: string]: number } = {};
      cashSales.forEach((sale: CashSale) => {
        const date = new Date(sale.sale_date || sale.transaction_date || "");
        if (!isNaN(date.getTime())) {
          const month = date.toLocaleDateString("en-US", { month: "short" });
          // ✅ FIX: Use toNumber() here too
          revenueByMonth[month] =
            (revenueByMonth[month] || 0) + toNumber(sale.total_amount);
        }
      });

      const revenueData = Object.entries(revenueByMonth)
        .map(([month, revenue]) => ({ month, revenue }))
        .slice(-6);

      setError(null);
      setData({
        invoices: invoices.slice(0, 10),
        cashSales,
        revenueData: revenueData.length > 0 ? revenueData : [],
        totalRevenue,
        pendingInvoices,
        expenseData,
        totalExpenses,
      });
    } catch (err: unknown) {
      console.error("Error fetching dashboard data:", err);
      setError(
        "Failed to load dashboard data. Check browser console for API endpoint details."
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    // Initial load: `loading` already starts true, so no spinner toggle needed.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- silent load only sets state after awaits
    fetchDashboardData(true);
    // Keep the figures live: refresh quietly in the background.
    const timer = setInterval(() => fetchDashboardData(true), REFRESH_INTERVAL_MS);
    return () => clearInterval(timer);
  }, []);

  if (loading) {
    return (
      <div className="grid grid-cols-3 gap-6">
        {[1, 2, 3].map((i) => (
          <Card key={i}>
            <CardContent className="p-6">
              <div className="animate-pulse">
                <div className="h-6 bg-gray-300 rounded w-3/4 mb-2"></div>
                <div className="h-8 bg-gray-200 rounded w-1/2"></div>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>
    );
  }

  if (error) {
    return (
      <Card>
        <CardContent className="p-6">
          <div className="text-center text-red-600">
            <p>{error}</p>
            <button
              onClick={() => fetchDashboardData()}
              className="mt-4 px-4 py-2 bg-blue-500 text-white rounded hover:bg-blue-600"
            >
              Retry
            </button>
          </div>
        </CardContent>
      </Card>
    );
  }

  const totalExpenses = data.totalExpenses;
  // A pie can only show positive slices (a month where returns exceed
  // invoices for a category nets negative).
  const expenseData = data.expenseData.filter((e) => e.value > 0);

  return (
    <div className="grid grid-cols-3 gap-6">
      {/* KPI Cards */}
      <Card>
        <CardContent className="p-6">
          <h2 className="text-lg font-semibold">Total Revenue</h2>
          <p className="text-2xl mt-2">
            R{data.totalRevenue.toLocaleString("en-ZA", { maximumFractionDigits: 2 })}
          </p>
          <p className="text-sm text-gray-500 mt-1">{data.cashSales.length} sales</p>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-6">
          <h2 className="text-lg font-semibold">Outstanding Invoices</h2>
          <p className="text-2xl mt-2">{data.pendingInvoices}</p>
          <p className="text-sm text-gray-500 mt-1">of {data.invoices.length} total</p>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-6">
          <h2 className="text-lg font-semibold">Expenses This Month</h2>
          <p className="text-2xl mt-2">
            R{totalExpenses.toLocaleString("en-ZA", { maximumFractionDigits: 2 })}
          </p>
          <p className="text-sm text-gray-500 mt-1">
            {data.expenseData.length} {data.expenseData.length === 1 ? "category" : "categories"} (excl. VAT)
          </p>
        </CardContent>
      </Card>

      {/* Revenue Chart */}
      <Card className="col-span-2">
        <CardContent className="p-6">
          <h2 className="text-lg font-semibold mb-4">Revenue Trend</h2>
          {data.revenueData.length > 0 ? (
            <ResponsiveContainer width="100%" height={250}>
              <LineChart data={data.revenueData}>
                <XAxis dataKey="month" />
                <YAxis />
                <Tooltip
                  formatter={(value: number | undefined) =>
                    value !== undefined
                      ? `R${value.toLocaleString("en-ZA", { maximumFractionDigits: 2 })}`
                      : "N/A"
                  }
                />
                <Line
                  type="monotone"
                  dataKey="revenue"
                  stroke="#3b82f6"
                  strokeWidth={2}
                />
              </LineChart>
            </ResponsiveContainer>
          ) : (
            <div className="h-64 flex items-center justify-center text-gray-500">
              No data to display
            </div>
          )}
        </CardContent>
      </Card>

      {/* Expenses Breakdown */}
      <Card>
        <CardContent className="p-6">
          <h2 className="text-lg font-semibold mb-4">Expense Breakdown</h2>
          {expenseData.length > 0 ? (
            <ResponsiveContainer width="100%" height={250}>
              <PieChart>
                <Pie
                  data={expenseData}
                  dataKey="value"
                  nameKey="category"
                  outerRadius={80}
                  label
                >
                  {expenseData.map((entry, index) => (
                    <Cell key={`cell-${index}`} fill={COLORS[index % COLORS.length]} />
                  ))}
                </Pie>
                <Tooltip
                  formatter={(value: number | undefined) =>
                    value !== undefined
                      ? `R${value.toLocaleString("en-ZA", { maximumFractionDigits: 2 })}`
                      : "N/A"
                  }
                />
              </PieChart>
            </ResponsiveContainer>
          ) : (
            <div className="h-64 flex items-center justify-center text-gray-500">
              No data to display
            </div>
          )}
        </CardContent>
      </Card>

      {/* Invoice Table */}
      <Card className="col-span-3">
        <CardContent className="p-6">
          <h2 className="text-lg font-semibold mb-4">Recent Invoices</h2>
          {data.invoices.length > 0 ? (
            <table className="w-full border-collapse">
              <thead>
                <tr className="bg-gray-100 text-left">
                  <th className="p-3 border-b">Invoice #</th>
                  <th className="p-3 border-b">Client</th>
                  <th className="p-3 border-b">Amount</th>
                  <th className="p-3 border-b">Date</th>
                  <th className="p-3 border-b">Status</th>
                </tr>
              </thead>
              <tbody>
                {data.invoices.map((invoice) => (
                  <tr key={invoice.id} className="hover:bg-gray-50">
                    <td className="p-3 border-b">
                      {invoice.invoice_number || `INV-${invoice.id}`}
                    </td>
                    <td className="p-3 border-b">{invoice.debtor_name || "N/A"}</td>
                    <td className="p-3 border-b">
                      {/* ✅ FIX: toNumber() ensures string decimals display correctly */}
                      R{toNumber(invoice.total_amount).toLocaleString("en-ZA", {
                        maximumFractionDigits: 2,
                      })}
                    </td>
                    <td className="p-3 border-b">
                      {invoice.invoice_date
                        ? new Date(invoice.invoice_date).toLocaleDateString("en-ZA")
                        : "N/A"}
                    </td>
                    <td className="p-3 border-b">
                      <span
                        className={`px-2 py-1 rounded text-sm font-medium capitalize ${
                          invoice.status?.toLowerCase() === "paid"
                            ? "bg-green-100 text-green-700"
                            : invoice.status?.toLowerCase() === "pending"
                            ? "bg-yellow-100 text-yellow-700"
                            : "bg-red-100 text-red-700"
                        }`}
                      >
                        {invoice.status || "Unknown"}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="py-8 text-center text-gray-500">No data to display</div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export default function Page() {
  return (
    <ProtectedRoute>
      <DashboardContent />
    </ProtectedRoute>
  );
}
