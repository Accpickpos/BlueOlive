/**
 * Sidebar navigation tree, shared by the sidebar and the Branding settings
 * page (which lets a tenant hide entries - see Tenant.hidden_nav_items).
 */
import {
  Home,
  FileText,
  DollarSign,
  BarChart,
  Settings,
  CreditCard,
  ShoppingCart,
  Layers,
  ClipboardList,
  Search,
  Users,
  Receipt,
  UserCog,
  Briefcase,
  ArrowDownLeft,
  Wrench,
  Banknote,
  Lock,
  MessageSquare,
  Package,
  ArrowRight,
  Upload,
  Key,
  Repeat,
  BookOpen,
  Palette,
  type LucideIcon,
} from "lucide-react";


export interface NavLink {
  type: "link";
  name: string;
  href: string;
  icon: LucideIcon;
  addon?: string;
  feature?: "stock_consolidation";
}

export interface NavGroup {
  type: "dropdown" | "nested";
  name: string;
  base: string;
  icon: LucideIcon;
  addon?: string;
  children: NavItem[];
}

export type NavItem = NavLink | NavGroup;

export const navPath = (item: NavItem) => (item.type === "link" ? item.href : item.base);

/**
 * Entries a tenant may not hide, so an admin can never lose the way back to
 * the dashboard or to the page that un-hides things.
 */
export const LOCKED_NAV_PATHS = new Set([
  "/dashboard",
  "/dashboard/admin",
  "/dashboard/admin/settings",
  "/dashboard/admin/settings/branding",
]);

/** True when `path` or one of its ancestors in the tree is hidden. */
export function isNavPathHidden(path: string, hidden: readonly string[]): boolean {
  if (LOCKED_NAV_PATHS.has(path)) return false;
  return hidden.some(
    (h) => !LOCKED_NAV_PATHS.has(h) && (path === h || path.startsWith(h + "/"))
  );
}

// ================== MENU CONFIG ==================
export const menuConfig: NavItem[] = [
  { type: "link", name: "Dashboard", href: "/dashboard", icon: Home },

  {
    type: "dropdown",
    name: "Admin",
    base: "/dashboard/admin",
    icon: Briefcase,
    children: [
      {
        type: "nested",
        name: "Debtors",
        base: "/dashboard/admin/debtors",
        icon: Users,
        children: [
          { type: "link", name: "Maintenance", href: "/dashboard/admin/debtors/maintenance", icon: FileText },
          { type: "link", name: "Transactions", href: "/dashboard/admin/debtors/transactions", icon: DollarSign },
          { type: "link", name: "Enquiries", href: "/dashboard/admin/debtors/enquiries", icon: Search },
          { type: "link", name: "Reports", href: "/dashboard/admin/debtors/reports", icon: BarChart },
        ],
      },
      {
        type: "nested",
        name: "Creditors",
        base: "/dashboard/admin/creditors",
        icon: CreditCard,
        children: [
          { type: "link", name: "Maintenance", href: "/dashboard/admin/creditors/maintenance", icon: FileText },
          { type: "link", name: "Transactions", href: "/dashboard/admin/creditors/transactions", icon: DollarSign },
          { type: "link", name: "Enquiries", href: "/dashboard/admin/creditors/enquiries", icon: Search },
          { type: "link", name: "Reports", href: "/dashboard/admin/creditors/reports", icon: BarChart },
        ],
      },
      {
        type: "nested",
        name: "Stock Control",
        base: "/dashboard/admin/stock-control",
        icon: Layers,
        children: [
          { type: "link", name: "Maintenance", href: "/dashboard/admin/stock-control/maintenance", icon: FileText },
          { type: "link", name: "Transactions", href: "/dashboard/admin/stock-control/transactions", icon: DollarSign },
          { type: "link", name: "Enquiries", href: "/dashboard/admin/stock-control/enquiries", icon: Search },
          { type: "link", name: "Reports", href: "/dashboard/admin/stock-control/reports", icon: BarChart },
        ],
      },
      {
        type: "nested",
        name: "Cash Book",
        base: "/dashboard/admin/cash-book",
        icon: Receipt,
        children: [
          { type: "link", name: "Maintenance", href: "/dashboard/admin/cash-book/maintenance", icon: FileText },
          { type: "link", name: "Transactions", href: "/dashboard/admin/cash-book/transactions", icon: DollarSign },
          { type: "link", name: "Enquiries", href: "/dashboard/admin/cash-book/enquiries", icon: Search },
          { type: "link", name: "Reports", href: "/dashboard/admin/cash-book/reports", icon: BarChart },
        ],
      },
      {
        type: "nested",
        name: "General Ledger",
        base: "/dashboard/admin/general-ledger",
        icon: BookOpen,
        addon: "general_ledger",
        children: [
          { type: "link", name: "Maintenance", href: "/dashboard/admin/general-ledger/maintenance", icon: FileText },
          { type: "link", name: "Transactions", href: "/dashboard/admin/general-ledger/transactions", icon: DollarSign },
          { type: "link", name: "Enquiries", href: "/dashboard/admin/general-ledger/enquiries", icon: Search },
          { type: "link", name: "Reports", href: "/dashboard/admin/general-ledger/reports", icon: BarChart },
        ],
      },
      {
        type: "nested",
        name: "Purchase Orders",
        base: "/dashboard/admin/purchase-orders",
        icon: Receipt,
        children: [
          { type: "link", name: "Maintenance", href: "/dashboard/admin/purchase-orders/maintenance", icon: FileText },
          { type: "link", name: "Transactions", href: "/dashboard/admin/purchase-orders/transactions", icon: DollarSign },
          { type: "link", name: "Enquiries", href: "/dashboard/admin/purchase-orders/enquiries", icon: Search },
          { type: "link", name: "Reports", href: "/dashboard/admin/purchase-orders/reports", icon: BarChart },
        ],
      },
      { type: "link", name: "Settings", href: "/dashboard/admin/settings", icon: UserCog },
      { type: "link", name: "Branding", href: "/dashboard/admin/settings/branding", icon: Palette },
      { type: "link", name: "Stockfinder Orders", href: "/dashboard/admin/stockfinder/orders", icon: Package, addon: "stockfinder" },
      { type: "link", name: "Billing", href: "/dashboard/admin/billing", icon: CreditCard },
      { type: "link", name: "API Keys", href: "/dashboard/admin/api-keys", icon: Key },
      { type: "link", name: "Import Data", href: "/dashboard/admin/import", icon: Upload },
      { type: "link", name: "Inter-Branch Transfers", href: "/dashboard/admin/ibt", icon: ArrowRight },
      { type: "link", name: "Inter-Branch Items", href: "/dashboard/admin/ibi", icon: Package },
      { type: "link", name: "Stock Consolidation", href: "/dashboard/admin/stock-consolidation", icon: Layers, feature: "stock_consolidation" },
    ],
  },

  {
    type: "dropdown",
    name: "POS",
    base: "/dashboard/pos",
    icon: ShoppingCart,
    children: [
      { type: "link", name: "Invoices", href: "/dashboard/pos/invoices", icon: FileText },
      { type: "link", name: "Receipts", href: "/dashboard/pos/receipts", icon: Receipt },
      { type: "link", name: "Cash Sales", href: "/dashboard/pos/cash-sales", icon: ShoppingCart },
      { type: "link", name: "Cash Return", href: "/dashboard/pos/cash-return", icon: ArrowDownLeft },
      { type: "link", name: "Credit Note", href: "/dashboard/pos/credit-note", icon: CreditCard },
      { type: "link", name: "Cash Control", href: "/dashboard/pos/cash-control", icon: Lock },
      { type: "link", name: "Payout", href: "/dashboard/pos/payout", icon: DollarSign },
      { type: "link", name: "Job Costing", href: "/dashboard/pos/job-costing", icon: Layers },
      { type: "link", name: "Quotes", href: "/dashboard/pos/quotes", icon: ClipboardList },
      { type: "link", name: "Laybyes", href: "/dashboard/pos/laybyes", icon: Banknote },
      { type: "link", name: "Repair Controls", href: "/dashboard/pos/repair-controls", icon: Wrench },
      { type: "link", name: "Cheque Cashing", href: "/dashboard/pos/cheque-cashing", icon: CreditCard },
      { type: "link", name: "Transaction Query", href: "/dashboard/pos/transaction-query", icon: Search },
      { type: "link", name: "Reports", href: "/dashboard/pos/reports", icon: BarChart },
      { type: "link", name: "Settings", href: "/dashboard/pos/settings", icon: Settings },
    ],
  },

  { type: "link", name: "Gas", href: "/dashboard/gas", icon: Repeat, addon: "gas" },

  { type: "link", name: "Messaging", href: "/dashboard/messaging", icon: MessageSquare },
  { type: "link", name: "Expenses", href: "/dashboard/expenses", icon: DollarSign },
  { type: "link", name: "Reports", href: "/dashboard/reports", icon: BarChart },
];
