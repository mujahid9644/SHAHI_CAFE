export type MenuItem = {
  id: number;
  name: string;
  category: string;
  description: string;
  price: number;
  image: string;
  available: number;
  featured: number;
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

export type Order = {
  id: string;
  tableNumber: string;
  customerName: string;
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
  revenue: number;
  orders: number;
  pending: number;
  expenses: number;
  activeTables: number;
  profit: number;
  sales: { day: string; revenue: number }[];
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
};

export type FinanceReport = {
  revenue: { daily: number; weekly: number; monthly: number };
  expenses: { daily: number; weekly: number; monthly: number };
  profit: { daily: number; weekly: number; monthly: number };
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
