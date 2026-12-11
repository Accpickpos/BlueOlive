/**
 * Stock Control Types
 * TypeScript interfaces for stock control API responses
 */

// ============================================================================
// Stock Items
// ============================================================================

export interface StockItem {
  stock_code: string;
  description: string;
  department: number | string;
  department_detail?: {
    id: number;
    name: string;
    department_number?: number;
  };
  supplier?: number | string;
  supplier_detail?: {
    id: number;
    name: string;
  };
  supplier_code?: string;
  tax_code: number | string;
  /** Admin tax code number (TaxCode.code) for document lines; null when none is set. */
  tax_code_number?: number | null;
  tax_code_detail?: {
    id: number;
    code: string;
    rate?: number;
  };
  barcode?: string;
  bin_number?: string;
  reorder_quantity: number;
  quantity_on_hand: number;
  quantity_on_order: number;
  quantity_allocated: number;
  quantity_counted?: number;
  available_quantity?: number;
  sales_mtd_quantity?: number;
  cost_price: number;
  average_cost: number;
  selling_price_1: number;
  selling_price_2: number;
  selling_price_3: number;
  markup_1: number;
  markup_2: number;
  markup_3: number;
  maximum_discount_percent?: number;
  default_selling_quantity?: number;
  allow_negative_quantities: boolean;
  kvi_flag: boolean;
  is_active: boolean;
  last_supplier?: number;
  last_supplier_detail?: {
    id: number;
    name: string;
  };
  created_at?: string;
  updated_at?: string;
}

export interface StockItemFilters {
  search?: string;
  department?: number;
  supplier?: number;
  is_active?: boolean;
  tax_code?: number;
  kvi_flag?: boolean;
  code_from?: string;
  code_to?: string;
  page?: number;
  page_size?: number;
  ordering?: string;
}

export interface LowStockSummary {
  total_items: number;
  out_of_stock_count: number;
  low_stock_count: number;
  reorder_value: number;
}

export interface PaginatedLowStockItems extends PaginatedStockItems {
  /** Figures for the whole (unfiltered) reorder list. */
  summary?: LowStockSummary;
}

export interface PaginatedStockItems {
  count: number;
  next?: string;
  previous?: string;
  results: StockItem[];
}

// ============================================================================
// Special Deals
// ============================================================================

export interface SpecialDeal {
  id: number;
  stock_item: string | number;
  stock_item_detail?: StockItem;
  special_cost_price?: number;
  special_selling_price_1?: number;
  special_selling_price_2?: number;
  special_selling_price_3?: number;
  special_markup_1?: number;
  special_markup_2?: number;
  special_markup_3?: number;
  start_date: string;
  end_date: string;
  is_active: boolean;
  is_valid_today?: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface SpecialDealCreateData {
  stock_item: string;
  special_cost_price?: number;
  special_selling_price_1?: number;
  special_selling_price_2?: number;
  special_selling_price_3?: number;
  special_markup_1?: number;
  special_markup_2?: number;
  special_markup_3?: number;
  start_date: string;
  end_date: string;
  is_active?: boolean;
}

export interface PaginatedSpecialDeals {
  count: number;
  next?: string;
  previous?: string;
  results: SpecialDeal[];
}

// ============================================================================
// Future Pricing
// ============================================================================

export interface FuturePricing {
  id: number;
  stock_item: string;
  stock_item_detail?: StockItem;
  future_cost_price?: number;
  future_selling_price_1?: number;
  future_selling_price_2?: number;
  future_selling_price_3?: number;
  future_markup_1?: number;
  future_markup_2?: number;
  future_markup_3?: number;
  effective_date: string;
  is_applied: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface PaginatedFuturePricing {
  count: number;
  next?: string;
  previous?: string;
  results: FuturePricing[];
}

// ============================================================================
// Shrink Wraps
// ============================================================================

export interface ShrinkWrap {
  id: number;
  shrink_pack_code: string;
  shrink_pack_code_detail?: StockItem;
  bulk_pack_code: string;
  bulk_pack_code_detail?: StockItem;
  invoice_bulk_value?: number;
  created_at?: string;
  updated_at?: string;
}

export interface PaginatedShrinkWraps {
  count: number;
  next?: string;
  previous?: string;
  results: ShrinkWrap[];
}

// ============================================================================
// Pack Bundles
// ============================================================================

export interface PackBundleIngredient {
  id: number;
  pack_bundle: string;
  ingredient_stock: string;
  ingredient_stock_detail?: StockItem;
  /** Quantity of the ingredient per pack (serializer field `quantity`). */
  quantity: number;
  cost_at_creation?: number;
  /** quantity x cost, computed by the serializer. */
  ingredient_value?: number;
  created_at?: string;
  updated_at?: string;
}

export interface PackBundle {
  stock_item: string;
  stock_item_detail?: StockItem;
  ingredients?: PackBundleIngredient[];
  created_at?: string;
  updated_at?: string;
}

export interface PaginatedPackBundles {
  count: number;
  next?: string;
  previous?: string;
  results: PackBundle[];
}

// ============================================================================
// Stock Transactions
// ============================================================================

// Matches StockTransactionSerializer/StockTransaction on the backend
// (apps/stock_control/models.py, serializers.py) - the fields and
// transaction_type choices this previously listed (quantity/quantity_before/
// quantity_after, 'IN'|'OUT'|'ADJ'|...) don't match any real backend value;
// the actual model splits QTY into quantity_in/quantity_out and uses the
// long-form type codes below.
export interface StockTransaction {
  id: number;
  stock_item: string;
  stock_item_detail?: StockItem;
  transaction_type:
    | 'INCOMING'
    | 'RETURN'
    | 'SALE'
    | 'SALE_RETURN'
    | 'ADJUSTMENT'
    | 'STOCK_TAKE'
    | 'MANUFACTURE'
    | 'BUNDLE_USE'
    | 'BULK_ISSUE'
    | 'LAYBYE_IN'
    | 'LAYBYE_OUT'
    | 'JOB_IN'
    | 'JOB_OUT'
    | 'RFC_IN'
    | 'RFC_OUT';
  transaction_date: string;
  transaction_time?: string | null;
  transaction_number?: number | null;
  quantity_in?: number;
  quantity_out?: number;
  quantity_balance?: number;
  discount?: number;
  unit_cost?: number;
  unit_price?: number;
  value?: number;
  department?: number | null;
  tax_code?: number | null;
  debtor?: number | null;
  debtor_name?: string | null;
  debtor_number?: number | null;
  supplier?: number | null;
  supplier_name?: string | null;
  station_number?: string | null;
  comments?: string;
  created_by?: string;
  created_at?: string;
  updated_at?: string;
}

// ── Enquiry aggregation shapes ─────────────────────────────────────────────

/** Every SALE aggregate carries quantity, value, cost and gross profit. */
export interface SalesAggregate {
  total_quantity: number;
  total_value: number;
  total_cost: number;
  gross_profit: number;
  gross_profit_pct: number;
}

export interface ContributionUnitsRow extends SalesAggregate {
  id: number | null;
  name: string;
  pct_of_quantity: number;
  pct_of_value: number;
  pct_of_profit: number;
}

export interface ContributionUnitsResponse {
  mode: 'department_units' | 'supplier_units';
  rows: ContributionUnitsRow[];
  totals: SalesAggregate;
}

export interface DepartmentHoldingRow {
  id: number | null;
  name: string;
  value_sold: number;
  pct_of_sold: number;
  value_on_hand: number;
  pct_of_on_hand: number;
}

export interface DepartmentHoldingResponse {
  mode: 'department_holding';
  valuation: 'C' | 'S';
  include_negative: boolean;
  rows: DepartmentHoldingRow[];
  totals: { value_sold: number; value_on_hand: number };
}

export interface MonthlySalesRow extends SalesAggregate {
  month: number;
  pct_of_total_sales: number;
}

export interface MonthlySalesSeries {
  months: MonthlySalesRow[];
  ytd: SalesAggregate & { pct_of_total_sales: number };
}

/** Sales + purchase statistics: one month (or the year total) for a department. */
export interface SalesPurchaseStatRow {
  sales_quantity: number | string;
  sales_value: number | string;
  pct_of_total_sales: number;
  purchase_quantity: number | string;
  purchase_value: number | string;
  /** Stock on hand on the 1st of the month (January's for the year total). */
  opening_quantity: number | string;
  /** Stock value at cost on the 1st of the month (January's for the year total). */
  opening_stock: number | string;
  sales_pct_opening_stock: number;
}

export interface SalesPurchaseStatSeries {
  months: (SalesPurchaseStatRow & { month: number })[];
  totals: SalesPurchaseStatRow;
}

export interface SalesPurchaseStatDepartment extends SalesPurchaseStatSeries {
  department_id: number | null;
  number: number | null;
  name: string;
}

export interface SalesPurchaseStatisticsResponse {
  year: number;
  departments: SalesPurchaseStatDepartment[];
  all_departments: SalesPurchaseStatSeries;
}

/** Salesman = the logged-in user who processed the sale. */
export interface SalesmanSummary extends SalesAggregate {
  salesman: string | null;
  name: string;
  pct_of_total_sales: number;
  /** Net sales value Jan..Dec (12 entries). */
  monthly_values?: (number | string)[];
}

/** One salesman column in the Salesman Performance item breakdown. */
export interface SalesmanItemsColumn {
  /** Key into `by_salesman`: the username, or "" for Unassigned. */
  key: string;
  salesman: string | null;
  name: string;
  total_quantity: number | string;
  total_value: number | string;
  pct_of_total_sales: number;
}

export interface SalesmanItemsRow extends SalesAggregate {
  stock_item_id: string;
  description: string;
  pct_of_total_sales: number;
  by_salesman: Record<string, { quantity: number | string; value: number | string }>;
}

export interface SalesmanItemsResponse {
  year: number;
  month: number | null;
  salesman: string | null;
  salesman_name: string | null;
  salesmen: SalesmanItemsColumn[];
  rows: SalesmanItemsRow[];
  totals: SalesAggregate;
}

export interface AreaAnalysisRow extends SalesAggregate {
  area: number | null;
  area_name: string;
  salesman: string | null;
  salesman_name: string;
  pct_of_total_sales: number;
}

export interface AreaAnalysisResponse {
  year: number;
  rows: AreaAnalysisRow[];
  areas: { area: number; name: string }[];
}

export interface SalesmanAnalysisResponse extends Partial<MonthlySalesSeries> {
  year: number;
  salesman: string | null;
  salesman_name?: string;
  salesmen: SalesmanSummary[];
}

export interface SalesTrendsMonth extends MonthlySalesRow {
  previous_quantity: number;
  previous_value: number;
  /** null when the previous year had no sales that month. */
  value_change_pct: number | null;
}

export interface SalesTrendsResponse {
  year: number;
  stock_item: string | null;
  description: string | null;
  quantity_on_hand: number | null;
  months: SalesTrendsMonth[];
  ytd: SalesAggregate & { pct_of_total_sales: number };
  previous_ytd: SalesAggregate & { pct_of_total_sales: number };
}

export interface SalesmanOption {
  username: string;
  name: string;
  is_me: boolean;
}

export interface PurchaseHistoryRow extends StockTransaction {
  tax_rate: number;
  value_excl: number;
  tax_value: number;
  value_incl: number;
}

export interface PurchaseHistoryTotals {
  transaction_count: number;
  quantity: number;
  value_excl: number;
  tax_value: number;
  value_incl: number;
}

export interface PurchaseHistoryResponse {
  count?: number;
  next?: string | null;
  previous?: string | null;
  results?: PurchaseHistoryRow[];
  totals: PurchaseHistoryTotals;
}

export interface BulkSalesRow extends SalesAggregate {
  group_id: number | null;
  group_name: string;
  stock_item_id: string;
  stock_item__description: string;
}

export interface StockMovementRow {
  id: number;
  transaction_date: string;
  transaction_time: string | null;
  transaction_type: StockTransaction['transaction_type'];
  details: string;
  transaction_number: number | null;
  quantity_in: number;
  quantity_out: number;
  balance: number;
  unit_cost: number;
  unit_price: number;
}

export interface StockMovementsResponse {
  stock_code: string;
  description: string;
  date_from: string;
  date_to: string;
  balance_bfwd: number;
  total_in: number;
  total_out: number;
  balance_cfwd: number;
  truncated: boolean;
  rows: StockMovementRow[];
}

export interface BulkSalesResponse {
  group_by: 'supplier' | 'department';
  rows: BulkSalesRow[];
  totals: SalesAggregate;
}

export interface StockTransactionFilters {
  stock_item?: string;
  /** Partial stock code / description / barcode match. */
  item_search?: string;
  transaction_type?: string;
  department?: number;
  debtor?: number;
  supplier?: number;
  date_from?: string;
  date_to?: string;
  search?: string;
  page?: number;
  page_size?: number;
  ordering?: string;
}

export interface PaginatedStockTransactions {
  count: number;
  next?: string;
  previous?: string;
  results: StockTransaction[];
}

// ============================================================================
// Stock Movement Ledger (Read-only)
// ============================================================================

export interface StockMovementLedger {
  id: number;
  stock_item: string;
  stock_item_detail?: StockItem;
  movement_type: string;
  movement_date: string;
  quantity: number;
  unit_cost?: number;
  total_cost?: number;
  reference?: string;
  notes?: string;
  created_at?: string;
}

export interface PaginatedMovementLedger {
  count: number;
  next?: string;
  previous?: string;
  results: StockMovementLedger[];
}

// ============================================================================
// Stock Takes
// ============================================================================

export interface StockTakeItem {
  id: number;
  stock_take: number;
  stock_item: string;
  stock_item_detail?: StockItem;
  quantity_on_hand: number;
  quantity_counted: number;
  variance_quantity?: number;
  variance_value?: number;
  cost_price_at_count?: number;
  is_counted?: boolean;
  count_date?: string;
  created_at?: string;
  updated_at?: string;
}

export interface StockTake {
  id: number;
  stock_take_date: string;
  status: 'IN_PROGRESS' | 'COMPLETED' | 'UPDATED';
  description?: string;
  reset_negatives_to_zero?: boolean;
  set_uncounted_to_zero?: boolean;
  is_after_trading?: boolean;
  trading_start_date?: string;
  item_count?: number;
  items?: StockTakeItem[];
  completed_at?: string;
  created_by?: string;
  created_at?: string;
  updated_at?: string;
}

export interface StockTakeFilters {
  status?: string;
  stock_take_date?: string;
  page?: number;
  page_size?: number;
}

export interface PaginatedStockTakes {
  count: number;
  next?: string;
  previous?: string;
  results: StockTake[];
}

// ============================================================================
// Contract Pricing
// ============================================================================

export interface ContractPricing {
  id: number;
  debtor: number | string;
  stock_item?: string | null;
  department?: number | null;
  supplier?: number | null;
  pricing_method: 'ACTUAL' | 'COST_MARKUP';
  contract_price?: number | null;
  markup_percent?: number | null;
  discount_percent?: number;
  last_selling_price?: number;
  last_updated_date?: string | null;
  valid_from?: string | null;
  valid_until?: string | null;
  is_fixed_pricing?: boolean;
  is_active: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface PaginatedContractPricing {
  count: number;
  next?: string;
  previous?: string;
  results: ContractPricing[];
}

// ============================================================================
// Lookup Keys (OneTouch)
// ============================================================================

export interface OneTouchLookupKey {
  id: number;
  key_character: string;
  stock_item: string;
  created_at?: string;
  updated_at?: string;
}

export interface PaginatedLookupKeys {
  count: number;
  next?: string;
  previous?: string;
  results: OneTouchLookupKey[];
}

// ============================================================================
// Monthly Statistics
// ============================================================================

export interface StockMonthlyStatistic {
  id: number;
  stock_item: string;
  stock_item_detail?: StockItem;
  year: number;
  month: number;
  quantity_sold: number;
  total_sales: number;
  total_cost: number;
  gross_profit: number;
  average_quantity_on_hand?: number;
  created_at?: string;
  updated_at?: string;
}

export interface PaginatedMonthlyStats {
  count: number;
  next?: string;
  previous?: string;
  results: StockMonthlyStatistic[];
}

// ============================================================================
// Branches
// ============================================================================

export interface Branch {
  branch_code: string;
  branch_name: string;
  branch_type: 'RETAIL' | 'WAREHOUSE' | 'HQ';
  is_active: boolean;
  is_default?: boolean;
  address?: string;
  contact_phone?: string;
  created_at?: string;
  updated_at?: string;
}

export interface BranchStock {
  id: number;
  branch: string;
  branch_detail?: Branch;
  stock_item: string;
  stock_item_detail?: StockItem;
  quantity_on_hand: number;
  quantity_on_order: number;
  quantity_allocated: number;
  reorder_quantity: number;
  available_quantity?: number;
  last_stock_count_date?: string;
  created_at?: string;
  updated_at?: string;
}

export interface ConsolidatedStockBranchLine {
  branch_code: string;
  branch_name: string;
  quantity: number;
}

export interface ConsolidatedStockItem {
  stock_code: string;
  description: string;
  branches: ConsolidatedStockBranchLine[];
  total_quantity: number;
}

export interface PaginatedBranches {
  count: number;
  next?: string;
  previous?: string;
  results: Branch[];
}

export interface PaginatedBranchStock {
  count: number;
  next?: string;
  previous?: string;
  results: BranchStock[];
}

// ============================================================================
// Group Orders
// ============================================================================

export interface GroupOrderItem {
  id: number;
  group_order: number;
  stock_item: string;
  stock_item_detail?: StockItem;
  quantity_ordered: number;
  quantity_received?: number;
  unit_price?: number;
  total_price?: number;
}

export interface GroupOrder {
  id: number;
  group_order_number: string;
  order_date: string;
  status: 'PENDING' | 'APPROVED' | 'RECEIVED' | 'CANCELLED';
  branch?: number;
  branch_detail?: Branch;
  items?: GroupOrderItem[];
  total_amount?: number;
  notes?: string;
  created_by?: string;
  created_at?: string;
  updated_at?: string;
}

export interface PaginatedGroupOrders {
  count: number;
  next?: string;
  previous?: string;
  results: GroupOrder[];
}

// ============================================================================
// Branch Transfers (IBT)
// ============================================================================

export interface BranchTransferItem {
  id: number;
  transfer: number;
  stock_item: string;
  stock_item_detail?: StockItem;
  quantity_requested: number;
  quantity_dispatched?: number;
  quantity_received?: number;
  variance?: number;
}

export interface BranchTransfer {
  id: number;
  transfer_number: string;
  from_branch: string;
  from_branch_detail?: Branch;
  to_branch: string;
  to_branch_detail?: Branch;
  status: 'DRAFT' | 'PENDING' | 'APPROVED' | 'DISPATCHED' | 'IN_TRANSIT' | 'RECEIVED' | 'COMPLETED' | 'CANCELLED';
  transfer_type?: 'STANDARD' | 'URGENT' | 'RETURN';
  items?: BranchTransferItem[];
  requested_date?: string;
  approved_date?: string;
  dispatched_date?: string;
  received_date?: string;
  notes?: string;
  created_at?: string;
  updated_at?: string;
}

export interface BranchTransferInvoice {
  id: number;
  invoice_number: string;
  branch_transfer: number;
  branch_transfer_detail?: BranchTransfer;
  issue_date: string;
  status: 'DRAFT' | 'ISSUED' | 'PAID';
  total_amount?: number;
  notes?: string;
  created_at?: string;
  updated_at?: string;
}

export interface PaginatedBranchTransfers {
  count: number;
  next?: string;
  previous?: string;
  results: BranchTransfer[];
}

export interface PaginatedBranchTransferInvoices {
  count: number;
  next?: string;
  previous?: string;
  results: BranchTransferInvoice[];
}

// ============================================================================
// Stock Pricing Response
// ============================================================================

export interface StockItemPricing {
  stock_code: string;
  cost_price: number;
  average_cost: number;
  selling_price_1: number;
  selling_price_2: number;
  selling_price_3: number;
  markup_1: number;
  markup_2: number;
  markup_3: number;
  gross_profit_pct_1?: number;
  gross_profit_pct_2?: number;
  gross_profit_pct_3?: number;
  active_special_deal?: SpecialDeal | null;
  future_prices: FuturePricing[];
}

// ============================================================================
// Stock Adjustment
// ============================================================================

export interface StockAdjustment {
  // Matches StockItemViewSet.adjust_stock's body shape: signed quantity
  // (positive = stock in, negative = stock out), not adjustment_quantity
  // (no such field on the backend).
  quantity: number;
  comments?: string;
}

// ============================================================================
// Low Stock / Reorder
// ============================================================================

export interface LowStockItem extends StockItem {
  reorder_quantity: number;
  quantity_on_hand: number;
}
