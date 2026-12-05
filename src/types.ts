export type MenuItem = {
  id: number;
  name: string;
  category: string;
  description: string;
  price: number;
  image: string;
  available: number;
  featured: number;
  unitCost?: number | null;
  discountType?: "percent" | "fixed" | null;
  discountValue?: number;
  discountStartsAt?: string | null;
  discountEndsAt?: string | null;
  finalPrice?: number;
  hasDiscount?: boolean;
  discountLabel?: string;
  discountPercent?: number;
  savedAmount?: number;
};

export type MenuCategory = {
  id: number;
  name: string;
  sortOrder: number;
  itemCount: number;
  availableCount: number;
};

export type CafeTable = {
  id: number;
  table_number: string;
  active: number;
};

export type OrderItem = {
  name: string;
  quantity: number;
};

export type OrderMessage = {
  id: string | number;
  sender: "customer" | "admin";
  content: string;
  createdAt: string;
  orderId?: string;
  tableNumber?: string;
  conversationId?: string;
};

export type OrderStatusEvent = {
  status: string;
  changedBy: "system" | "admin";
  changedAt: string;
};

export type OrderThread = {
  messages: OrderMessage[];
  messageTopic: string;
  statusHistory: OrderStatusEvent[];
};

export type TableMessageSession = {
  tableNumber: string;
  conversationId: string;
  replyTopic: string;
};

export type TableMessageChannels = {
  orderTopic: string;
  tableTopic: string;
};

export type Order = {
  id: string;
  tableNumber: string;
  orderType: "dine_in" | "online";
  customerName: string;
  customerPhone: string;
  deliveryAddress: string;
  deliveryArea: string;
  deliveryLatitude: number | null;
  deliveryLongitude: number | null;
  hasUnreadMessages: boolean;
  instructions: string;
  subtotal: number;
  discount: number;
  couponCode: string;
  total: number;
  status: string;
  createdAt: string;
  items: OrderItem[];
};

export type Coupon = {
  code: string;
  discountPercent: number;
  active: number;
  expiresAt: string | null;
};

export type DashboardData = {
  confirmedOrderValue: number;
  orders: number;
  pending: number;
  expenses: number;
  activeTables: number;
  salesLessExpenses: number;
  sales: { day: string; confirmedOrderValue: number }[];
  recentOrders: Order[];
  popular: { name: string; quantity: number }[];
  statuses: string[];
};

export type Expense = {
  id: number;
  title: string;
  amount: number;
  category: string;
  date: string;
  description: string;
  recordedBy: string | null;
};

export type FinanceReport = {
  startDate: string;
  endDate: string;
  previousStartDate: string;
  previousEndDate: string;
  trackingStartedAt: string;
  current: FinanceSummary;
  previous: FinanceSummary;
  trend: FinanceTrendPoint[];
  previousTrend: FinanceTrendPoint[];
  paymentMethods: { method: string; amount: number }[] | null;
  categoryRevenue: { category: string; amount: number }[];
  topItems: { name: string; quantity: number; amount: number }[];
  statusBreakdown: { status: string; count: number }[];
  orderTypes: { orderType: "dine_in" | "online"; count: number }[];
  peakHours: { hour: number; count: number }[];
  couponUsage: { code: string; count: number; discount: number }[];
  tableSales: { tableNumber: string; amount: number; count: number }[];
  reviewRatings: { rating: number; count: number }[];
  costCoverage: { complete: boolean; missingItems: number };
};

export type FinanceSummary = {
  grossSales: number;
  discounts: number;
  refunds: number | null;
  netRevenue: number | null;
  cogs: number | null;
  expenses: number;
  operatingExpenses: number;
  grossProfit: number | null;
  netProfit: number | null;
  totalOrders: number;
  averageOrderValue: number | null;
  profitMargin: number | null;
};

export type FinanceTrendPoint = {
  day: string;
  grossSales: number;
  netRevenue: number | null;
  expenses: number;
  operatingExpenses: number;
  cogs: number | null;
  grossProfit: number | null;
  netProfit: number | null;
  profitMargin: number | null;
};

export type FinanceOrder = {
  id: string;
  tableNumber: string;
  orderType: "dine_in" | "online";
  createdAt: string;
  total: number;
  status: string;
  paidBalance: number;
  customerName?: string;
  customerPhone?: string;
  subtotal?: number;
  discount?: number;
  couponCode?: string;
};

export type PaymentTransaction = {
  id: string;
  orderId: string;
  transactionType: "payment" | "refund" | "void";
  paymentMethod: string;
  amount: number;
  reference: string;
  referenceTransactionId: string | null;
  recordedBy: string;
  createdAt: string;
};

export type SiteHours = Record<string, { open: string; close: string }>;

export type SiteSettings = {
  address: string;
  phone: string;
  email: string;
  latitude: string;
  longitude: string;
  mapEmbedUrl: string;
  directionsUrl: string;
  hours: SiteHours;
  social: { instagram: string; facebook: string; tiktok: string };
  story: {
    intro: string;
    beginning: string;
    philosophy: string;
    coffee: string;
    food: string;
    whyChoose: string;
  };
  galleryImages: string[];
  reviewsRequirePurchase: boolean;
};

export type MenuReviewSummary = MenuItem & {
  averageRating: number;
  reviewCount: number;
  demoReviewCount: number;
  latestReviewAt: string | null;
};

export type CustomerReview = {
  id: number;
  menuItemId: number | null;
  itemName: string;
  customerName: string;
  rating: number;
  content: string;
  photoUrl: string;
  verified: boolean;
  isDemo: boolean;
  approved: boolean;
  createdAt: string;
};

export type ReviewSummary = {
  averageRating: number;
  totalReviews: number;
  demoReviewCount: number;
  distribution: Record<number, number>;
};
