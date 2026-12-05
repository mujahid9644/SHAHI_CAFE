import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownRight, ArrowRight, BadgePercent, Banknote, Bell, Check, ChevronDown,
  ChevronLeft, ChevronRight, CircleCheck, Clock3, Coffee, CreditCard, Database, Download, FileText, Flame, LayoutDashboard,
  LocateFixed, LogOut, MapPin, Menu, MessageCircle, Minus, Phone, Plus, Printer, Search, Send, Settings2, ShoppingBag, ShoppingCart, Tag,
  Sparkles, Star, Table2, Trash2, TrendingUp, UtensilsCrossed, X,
} from "lucide-react";
import { createPortal } from "react-dom";
import QRCode from "qrcode";
import { Link, NavLink, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { ADMIN_SESSION_EXPIRED_EVENT, api, json } from "./api";
import { handleImageError, imageUrl } from "./image-assets";
import { subscribeToBroadcast } from "./realtime";
import type { CafeTable, Coupon, CustomerReview, DashboardData, Expense, FinanceOrder, FinanceReport, FinanceTrendPoint, MenuCategory, MenuItem, Order, OrderMessage, OrderStatusEvent, OrderThread, PaymentTransaction, SiteSettings, TableMessageChannels, TableMessageSession } from "./types";
import { ReviewsPage, StoryPage, VisitPage } from "./pages";
import { ReviewManagement, WebsiteSettingsManagement } from "./admin-pages";
import { updateSeoMetadata } from "./seo";
import { DataExportCenter } from "./DataExportCenter";
import { DiscountBadge, PriceTag } from "./PriceTag";
import { BillsManagement } from "./FinanceBillSystem";
import { OwnerAdmin } from "./OwnerAdmin";

const money = (amount: number) => `৳${Number(amount || 0).toLocaleString("en-BD")}`;
const parseOrderMessage = (payload: unknown): OrderMessage | null => {
  if (!payload || typeof payload !== "object") return null;
  const message = payload as Record<string, unknown>;
  if ((typeof message.id !== "string" && typeof message.id !== "number")
    || (message.sender !== "customer" && message.sender !== "admin")
    || typeof message.content !== "string"
    || typeof message.createdAt !== "string") return null;
  return {
    id: message.id,
    sender: message.sender,
    content: message.content,
    createdAt: message.createdAt,
    orderId: typeof message.orderId === "string" ? message.orderId : undefined,
    tableNumber: typeof message.tableNumber === "string" ? message.tableNumber : undefined,
    conversationId: typeof message.conversationId === "string" ? message.conversationId : undefined,
  };
};
// Page-memory only; a full reload intentionally clears order conversations.
const transientOrderMessages = new Map<string, OrderMessage[]>();
const getTransientOrderMessages = (orderId: string) => transientOrderMessages.get(orderId) || [];
const appendTransientOrderMessage = (orderId: string, message: OrderMessage) => {
  const current = getTransientOrderMessages(orderId);
  if (current.some((item) => item.id === message.id)) return current;
  const next = [...current, message].slice(-100);
  transientOrderMessages.set(orderId, next);
  return next;
};
const orderStatuses = ["New Order", "Confirmed", "Preparing", "Ready to Serve", "Completed", "Cancelled"];
const heroImage = imageUrl("photo-1495474472287-4d71bcdd2085");
const isValidTableNumber = (value: string) => /^\d{1,2}$/.test(value) && Number(value) >= 1 && Number(value) <= 99;
const normalizeBangladeshPhone = (value: string) => {
  if (!/^\+?[0-9\s().-]+$/.test(value.trim())) return "";
  const digits = value.replace(/\D/g, "");
  const localNumber = digits.startsWith("880") ? `0${digits.slice(3)}` : digits;
  return /^01[3-9]\d{8}$/.test(localNumber) ? localNumber : "";
};
const formatOrderTimestamp = (value: string) => {
  const timestamp = /(?:Z|[+-]\d{2}:\d{2})$/i.test(value) ? value : `${value.replace(" ", "T")}Z`;
  return new Date(timestamp).toLocaleString("en-BD", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
};
const todayInDhaka = () => {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const part = (type: string) => parts.find((value) => value.type === type)!.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
};
const shiftIsoDate = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
type FinanceDatePreset = "today" | "yesterday" | "last7" | "last30" | "thisMonth" | "lastMonth" | "thisYear" | "custom";
const financeDateRange = (preset: FinanceDatePreset, customStart: string, customEnd: string) => {
  const today = todayInDhaka();
  if (preset === "today") return { startDate: today, endDate: today };
  if (preset === "yesterday") {
    const yesterday = shiftIsoDate(today, -1);
    return { startDate: yesterday, endDate: yesterday };
  }
  if (preset === "last7") return { startDate: shiftIsoDate(today, -6), endDate: today };
  if (preset === "last30") return { startDate: shiftIsoDate(today, -29), endDate: today };
  if (preset === "thisMonth") return { startDate: `${today.slice(0, 7)}-01`, endDate: today };
  if (preset === "thisYear") return { startDate: `${today.slice(0, 4)}-01-01`, endDate: today };
  if (preset === "lastMonth") {
    const [year, month] = today.split("-").map(Number);
    return {
      startDate: new Date(Date.UTC(year, month - 2, 1)).toISOString().slice(0, 10),
      endDate: new Date(Date.UTC(year, month - 1, 0)).toISOString().slice(0, 10),
    };
  }
  return { startDate: customStart, endDate: customEnd };
};
const formatFinanceDate = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-BD", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
type CartLine = { item: MenuItem; quantity: number; note?: string };
type ToastMessage = { text: string; tone?: "success" | "error" };
type ActiveOrderAccess = { id: string; token: string };
type CustomerOrderStatus = {
  status: string;
  tableNumber: string;
  orderType: "dine_in" | "online";
  messageTopic?: string;
  statusHistory: OrderStatusEvent[];
  items?: Array<{ name: string; quantity: number; originalPrice: number; chargedPrice: number; discountLabel: string; unitCost: number | null }>;
};
type OrderMethod = "dine_in" | "online";
type DeliveryCoordinates = { latitude: number; longitude: number } | null;
const activeOrderStorageKey = "shahi-cafe-active-order";
const displayOrderNumber = (id: string) => `#${id.slice(-6).toUpperCase()}`;
const isTerminalOrderStatus = (status?: string) => status === "Completed" || status === "Cancelled";
const orderTimestampValue = (value: string) => {
  const timestamp = /(?:Z|[+-]\d{2}:\d{2})$/i.test(value) ? value : `${value.replace(" ", "T")}Z`;
  return Date.parse(timestamp) || 0;
};
const readActiveOrderAccess = (): ActiveOrderAccess | null => {
  try {
    const raw = window.localStorage.getItem(activeOrderStorageKey);
    if (!raw) return null;
    const value = JSON.parse(raw);
    if (!/^SC-[A-F0-9]{32}$/.test(value?.id)
      || typeof value.token !== "string"
      || (value.token !== "" && !/^[A-F0-9]{64}$/i.test(value.token))) {
      window.localStorage.removeItem(activeOrderStorageKey);
      return null;
    }
    return { id: value.id, token: value.token };
  } catch {
    return null;
  }
};
const orderAuthHeaders = (token: string): HeadersInit => token ? { Authorization: `Bearer ${token}` } : {};

export default function App() {
  const [loading, setLoading] = useState(true);
  const location = useLocation();
  const routerNavigate = useNavigate();
  const path = location.pathname;
  const [menu, setMenu] = useState<MenuItem[]>([]);
  const [menuCategories, setMenuCategories] = useState<MenuCategory[]>([]);
  const [tables, setTables] = useState<CafeTable[]>([]);
  const [siteSettings, setSiteSettings] = useState<SiteSettings | null>(null);
  const [latestReviews, setLatestReviews] = useState<CustomerReview[]>([]);
  const [toasts, setToasts] = useState<Array<ToastMessage & { id: number }>>([]);
  const [adminEmail, setAdminEmail] = useState<string | null>(null);
  const adminSessionExpiredRef = useRef(false);
  const toastSequenceRef = useRef(0);

  const notify = useCallback((text: string, tone: ToastMessage["tone"] = "success") => {
    const id = ++toastSequenceRef.current;
    setToasts((current) => [...current.slice(-3), { id, text, tone }]);
  }, []);

  useEffect(() => {
    const handleExpiredSession = () => {
      if (adminSessionExpiredRef.current) return;
      adminSessionExpiredRef.current = true;
      setAdminEmail(null);
      notify("Your admin session expired. Please sign in again.", "error");
    };
    window.addEventListener(ADMIN_SESSION_EXPIRED_EVENT, handleExpiredSession);
    return () => window.removeEventListener(ADMIN_SESSION_EXPIRED_EVENT, handleExpiredSession);
  }, [notify]);

  const loadPublicData = useCallback((signal?: AbortSignal) => {
    const requestOptions = signal ? { signal } : undefined;
    return Promise.all([
      api<MenuItem[]>("/api/menu", requestOptions).then((items) => {
        if (!signal?.aborted) setMenu(items);
      }),
      api<MenuCategory[]>("/api/menu/categories", requestOptions).then((categories) => {
        if (!signal?.aborted) setMenuCategories(categories);
      }),
      api<CafeTable[]>("/api/tables", requestOptions).then((cafeTables) => {
        if (!signal?.aborted) setTables(cafeTables);
      }),
      api<{ authenticated: boolean; email: string | null }>("/api/admin/session", requestOptions).then((session) => {
        if (!signal?.aborted) setAdminEmail(session.authenticated ? session.email : null);
      }),
      api<SiteSettings>("/api/site-settings", requestOptions).then((settings) => {
        if (!signal?.aborted) setSiteSettings(settings);
      }),
      api<CustomerReview[]>("/api/reviews/latest", requestOptions).then((reviews) => {
        if (!signal?.aborted) setLatestReviews(reviews);
      }),
    ]).then(() => undefined);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    let timedOut = false;
    let minimumLoaderTimer: number | undefined;
    const startedAt = Date.now();
    const loadTimeout = window.setTimeout(() => {
      if (!active) return;
      timedOut = true;
      controller.abort();
      setLoading(false);
      notify("Some cafe information took too long to load. Please refresh if it remains unavailable.", "error");
    }, 8000);

    void loadPublicData(controller.signal)
      .catch((error: Error) => {
        if (active && !timedOut) notify(error.message, "error");
      })
      .finally(() => {
        window.clearTimeout(loadTimeout);
        if (!active || timedOut) return;
        minimumLoaderTimer = window.setTimeout(() => {
          if (active) setLoading(false);
        }, Math.max(0, 500 - (Date.now() - startedAt)));
      });
    return () => {
      active = false;
      controller.abort();
      window.clearTimeout(loadTimeout);
      if (minimumLoaderTimer !== undefined) window.clearTimeout(minimumLoaderTimer);
    };
  }, [loadPublicData, notify]);

  useEffect(() => {
    if (path === "/admin" && adminEmail) return;
    updateSeoMetadata(path, menu, siteSettings, import.meta.env.VITE_SITE_URL || window.location.origin);
  }, [path, menu, siteSettings, adminEmail]);

  const navigate = useCallback((next: string) => {
    routerNavigate(next);
    const behavior = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
    window.scrollTo({ top: 0, behavior });
  }, [routerNavigate]);

  const refreshMenu = useCallback(async () => {
    const items = await api<MenuItem[]>("/api/menu");
    setMenu(items);
    return items;
  }, []);
  const refreshMenuCategories = useCallback(async () => {
    const categories = await api<MenuCategory[]>("/api/menu/categories");
    setMenuCategories(categories);
    return categories;
  }, []);
  const refreshReviews = useCallback(async () => {
    setLatestReviews(await api<CustomerReview[]>("/api/reviews/latest"));
  }, []);
  const customerSite = <CustomerSite
    path={path}
    menu={menu}
    menuCategories={menuCategories}
    tables={tables}
    settings={siteSettings}
    latestReviews={latestReviews}
    notify={notify}
    onMenuChanged={refreshMenu}
    onReviewsChanged={refreshReviews}
  />;

  if (loading) {
    return <div className="loader-screen"><img src="/logo.png" alt="Shahi Cafe" /><span className="loader-steam" /><span className="loader-caption">BREWING SOMETHING SPECIAL</span></div>;
  }

  return (
    <>
      <Routes>
        <Route path="/admin" element={adminEmail
          ? <AdminDashboard email={adminEmail} menuCategories={menuCategories} refreshMenuCategories={refreshMenuCategories} notify={notify} onLogout={() => { setAdminEmail(null); void loadPublicData().catch((error: Error) => notify(error.message, "error")); navigate("/"); }} />
          : <AdminLogin notify={notify} onLogin={(email) => { adminSessionExpiredRef.current = false; setAdminEmail(email); }} onHome={() => navigate("/")} />} />
        <Route path="/owner-admin" element={<OwnerAdmin notify={notify} onHome={() => navigate("/")} />} />
        <Route path="/" element={customerSite} />
        <Route path="/menu" element={customerSite} />
        <Route path="/story" element={customerSite} />
        <Route path="/reviews" element={customerSite} />
        <Route path="/visit" element={customerSite} />
        <Route path="*" element={customerSite} />
      </Routes>
      {toasts.length > 0 && <div className="toast-stack" aria-label="Notifications">{toasts.map((toast) => <Toast key={toast.id} text={toast.text} tone={toast.tone || "success"} onClose={() => setToasts((current) => current.filter((entry) => entry.id !== toast.id))} />)}</div>}
    </>
  );
}

function Toast({ text, tone, onClose }: { text: string; tone: string; onClose: () => void }) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    const timer = window.setTimeout(() => onCloseRef.current(), 3600);
    return () => window.clearTimeout(timer);
  }, []);
  return <div className={`toast toast-${tone}`} role="status" aria-live="polite" aria-atomic="true"><CircleCheck size={18} />{text}<button onClick={onClose} aria-label="Dismiss notification"><X size={15} /></button></div>;
}

function CustomerSite({ path, menu, menuCategories, tables, settings, latestReviews, notify, onMenuChanged, onReviewsChanged }: {
  path: string; menu: MenuItem[]; menuCategories: MenuCategory[]; tables: CafeTable[]; settings: SiteSettings | null; latestReviews: CustomerReview[];
  notify: (message: string, tone?: "success" | "error") => void;
  onMenuChanged: () => Promise<MenuItem[]>; onReviewsChanged: () => Promise<void>;
}) {
  const location = useLocation();
  const params = new URLSearchParams(window.location.search);
  const queryQrNumber = params.get("table");
  const qrNumber = queryQrNumber ?? window.sessionStorage.getItem("shahi-cafe-qr-table");
  const queryHasTable = params.has("table");
  const tableFromQr = qrNumber && /^\d{2}$/.test(qrNumber) ? tables.find((table) => table.table_number === qrNumber && table.active) : undefined;
  const [tableNumber, setTableNumber] = useState(tableFromQr?.table_number || "");
  const [orderMethod, setOrderMethod] = useState<OrderMethod>("dine_in");
  const [cart, setCart] = useState<Record<number, CartLine>>({});
  const [cartOpen, setCartOpen] = useState(false);
  const [mobileNav, setMobileNav] = useState(false);
  const mobileNavRef = useRef<HTMLElement | null>(null);
  const mobileMenuToggleRef = useRef<HTMLButtonElement | null>(null);
  const [search, setSearch] = useState("");
  const [activeCategory, setActiveCategory] = useState("All");
  const [selectedItem, setSelectedItem] = useState<MenuItem | null>(null);
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [deliveryAddress, setDeliveryAddress] = useState("");
  const [deliveryArea, setDeliveryArea] = useState("");
  const [deliveryCoordinates, setDeliveryCoordinates] = useState<DeliveryCoordinates>(null);
  const [locationLoading, setLocationLoading] = useState(false);
  const [locationError, setLocationError] = useState("");
  const [deliveryError, setDeliveryError] = useState("");
  const [instructions, setInstructions] = useState("");
  const [couponInput, setCouponInput] = useState("");
  const [appliedCoupon, setAppliedCoupon] = useState<{ code: string; discountPercent: number } | null>(null);
  const [applyingCoupon, setApplyingCoupon] = useState(false);
  const [placing, setPlacing] = useState(false);
  const [activeOrderAccess, setActiveOrderAccess] = useState<ActiveOrderAccess | null>(readActiveOrderAccess);
  const [orderPanelOpen, setOrderPanelOpen] = useState(false);
  const [orderUnread, setOrderUnread] = useState(false);
  const [terminalOrderSeen, setTerminalOrderSeen] = useState(false);
  const [orderLastSeenAt, setOrderLastSeenAt] = useState(() => Date.now());
  const [statusOrder, setStatusOrder] = useState<CustomerOrderStatus | null>(null);
  const [statusTableNumber, setStatusTableNumber] = useState("");
  const [statusError, setStatusError] = useState("");
  const [orderPlacementError, setOrderPlacementError] = useState("");
  const [tableError, setTableError] = useState("");
  const tableSelectRef = useRef<HTMLSelectElement | null>(null);
  const deliveryPhoneRef = useRef<HTMLInputElement | null>(null);
  const deliveryAddressRef = useRef<HTMLTextAreaElement | null>(null);

  const persistOrderAccess = (access: ActiveOrderAccess) => {
    setActiveOrderAccess(access);
    try {
      window.localStorage.setItem(activeOrderStorageKey, JSON.stringify(access));
    } catch {
      notify("Your order is active, but this browser could not save it for quick access.", "error");
    }
  };
  const removePersistedOrderAccess = () => {
    try {
      window.localStorage.removeItem(activeOrderStorageKey);
    } catch {
      notify("This browser could not clear the saved order shortcut.", "error");
    }
  };
  const markOrderSeen = () => {
    setOrderUnread(false);
    setOrderLastSeenAt(Date.now());
  };
  const openOrderPanel = () => {
    markOrderSeen();
    setOrderPanelOpen(true);
    if (isTerminalOrderStatus(statusOrder?.status)) {
      removePersistedOrderAccess();
      setTerminalOrderSeen(true);
    }
  };
  const closeOrderPanel = () => {
    setOrderPanelOpen(false);
    if (isTerminalOrderStatus(statusOrder?.status)) {
      removePersistedOrderAccess();
      setActiveOrderAccess(null);
      setStatusOrder(null);
      setStatusTableNumber("");
      setTerminalOrderSeen(false);
    } else {
      markOrderSeen();
    }
  };

  useEffect(() => {
    if (queryHasTable) {
      if (tableFromQr) window.sessionStorage.setItem("shahi-cafe-qr-table", tableFromQr.table_number);
      else window.sessionStorage.removeItem("shahi-cafe-qr-table");
    } else if (tableFromQr) {
      window.sessionStorage.setItem("shahi-cafe-qr-table", tableFromQr.table_number);
    }
  }, [queryHasTable, qrNumber, tableFromQr?.table_number]);

  useEffect(() => {
    const target = location.hash.slice(1) || (location.pathname === "/menu" ? "menu" : "");
    const behavior = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
    if (target) {
      window.setTimeout(() => document.getElementById(target)?.scrollIntoView({ behavior }), 40);
    } else {
      window.scrollTo({ top: 0, behavior });
    }
    setMobileNav(false);
  }, [location.pathname, location.hash]);
  useEffect(() => {
    const header = document.querySelector<HTMLElement>(".site-header");
    if (!header) return;
    const updateShadow = () => header.classList.toggle("site-header-scrolled", window.scrollY > 4);
    updateShadow();
    window.addEventListener("scroll", updateShadow, { passive: true });
    return () => {
      window.removeEventListener("scroll", updateShadow);
      header.classList.remove("site-header-scrolled");
    };
  }, []);
  useEffect(() => {
    if (!mobileNav) return;
    const previousOverflow = document.body.style.overflow;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMobileNav(false);
    };
    const closeOnOutsidePointer = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)
        || mobileNavRef.current?.contains(target)
        || mobileMenuToggleRef.current?.contains(target)) return;
      setMobileNav(false);
    };
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", closeOnEscape);
    document.addEventListener("pointerdown", closeOnOutsidePointer, true);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", closeOnEscape);
      document.removeEventListener("pointerdown", closeOnOutsidePointer, true);
    };
  }, [mobileNav]);
  useEffect(() => {
    onReviewsChanged().catch((error: Error) => notify(error.message, "error"));
  }, [location.pathname, onReviewsChanged, notify]);

  useEffect(() => {
    if (!qrNumber) return;
    if (tableFromQr) {
      if (tableNumber && tableNumber !== tableFromQr.table_number) {
        setCart({});
        setCartOpen(false);
        setAppliedCoupon(null);
        setCouponInput("");
        setInstructions("");
        notify("Your previous table’s bag was cleared for the new QR table.", "error");
      }
      setTableNumber(tableFromQr.table_number);
      setOrderMethod("dine_in");
      setTableError("");
    } else {
      setTableNumber("");
      setCart({});
      setCartOpen(false);
      setAppliedCoupon(null);
      setCouponInput("");
      setInstructions("");
      setTableError(`Table ${qrNumber} is not available. Please choose another table.`);
    }
  }, [qrNumber, tableFromQr?.table_number, tableNumber, notify]);

  useEffect(() => {
    if (!activeOrderAccess) return;
    let active = true;
    let timer = 0;
    let inFlight = false;
    const update = async () => {
      if (!active || inFlight) return;
      if (document.visibilityState === "hidden") {
        timer = window.setTimeout(update, 6000);
        return;
      }
      inFlight = true;
      try {
        const order = await api<CustomerOrderStatus>(`/api/orders/${activeOrderAccess.id}`, {
          headers: orderAuthHeaders(activeOrderAccess.token),
        });
        if (!active) return;
        setStatusOrder(order);
        setStatusTableNumber(order.tableNumber);
        setStatusError("");
        if (isTerminalOrderStatus(order.status) && orderPanelOpen) {
          removePersistedOrderAccess();
          setTerminalOrderSeen(true);
        } else if (!orderPanelOpen) {
          const latestStatus = order.statusHistory[order.statusHistory.length - 1];
          if (latestStatus && orderTimestampValue(latestStatus.changedAt) > orderLastSeenAt) {
            setOrderUnread(true);
          }
        }
      } catch (error) {
        if (active && error instanceof Error && error.message === "Order not found.") {
          removePersistedOrderAccess();
          setActiveOrderAccess(null);
          notify("This saved order link is no longer available.", "error");
        } else if (active) {
          setStatusError(error instanceof Error ? error.message : "Could not refresh your order status.");
        }
      } finally {
        inFlight = false;
        if (active) timer = window.setTimeout(update, 6000);
      }
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        window.clearTimeout(timer);
        void update();
      }
    };
    void update();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      active = false;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [activeOrderAccess?.id, activeOrderAccess?.token, orderLastSeenAt, orderPanelOpen]);

  useEffect(() => {
    if (!activeOrderAccess || orderPanelOpen) return;
    let unsubscribe = () => {};
    let active = true;
    const setup = async () => {
      try {
        const order = await api<CustomerOrderStatus>(`/api/orders/${activeOrderAccess.id}`, {
          headers: orderAuthHeaders(activeOrderAccess.token),
        });
        if (!active || !order.messageTopic) return;
        unsubscribe = subscribeToBroadcast(order.messageTopic, "order-message", (payload) => {
          const message = parseOrderMessage(payload);
          if (!message) return;
          appendTransientOrderMessage(activeOrderAccess.id, message);
          if (message.sender === "admin") setOrderUnread(true);
        }, () => console.error("Live order messages disconnected."));
      } catch (error) {
        if (active) console.error("Could not subscribe to order messages.", error);
      }
    };
    void setup();
    return () => {
      active = false;
      unsubscribe();
    };
  }, [activeOrderAccess?.id, activeOrderAccess?.token, orderPanelOpen]);

  const filtered = useMemo(() => menu.filter((item) =>
    (activeCategory === "All" || (activeCategory === "Offers" ? item.hasDiscount : item.category.toLowerCase() === activeCategory.toLowerCase()))
    && `${item.name} ${item.description}`.toLowerCase().includes(search.toLowerCase()),
  ), [menu, activeCategory, search]);
  const customerCategories = useMemo(() => menuCategories.filter((category) => category.availableCount > 0), [menuCategories]);
  useEffect(() => {
    if (activeCategory !== "All" && activeCategory !== "Offers" && !customerCategories.some((category) => category.name === activeCategory)) {
      setActiveCategory("All");
    }
  }, [activeCategory, customerCategories]);
  const featuredCoffee = menu.filter((item) => item.category.toLowerCase() === "coffee").slice(0, 3);
  const cartItems = Object.values(cart);
  const subtotal = cartItems.reduce((sum, line) => sum + (line.item.finalPrice ?? line.item.price) * line.quantity, 0);
  const discount = appliedCoupon ? Math.round(subtotal * appliedCoupon.discountPercent / 100) : 0;
  const itemCount = cartItems.reduce((sum, line) => sum + line.quantity, 0);
  useEffect(() => {
    const now = Date.now();
    const nextBoundary = menu.flatMap((item) => [item.discountStartsAt, item.discountEndsAt])
      .map((value) => value ? Date.parse(value) : NaN)
      .filter((timestamp) => Number.isFinite(timestamp) && timestamp > now)
      .sort((a, b) => a - b)[0];
    if (!nextBoundary) return;
    const timer = window.setTimeout(() => {
      void onMenuChanged().then((latestMenu) => {
        const byId = new Map(latestMenu.map((item) => [item.id, item]));
        const cartPriceChanged = Object.values(cart).some(({ item }) => {
          const current = byId.get(item.id);
          return current && (current.finalPrice ?? current.price) !== (item.finalPrice ?? item.price);
        });
        setCart((current) => Object.fromEntries(Object.entries(current).map(([id, line]) => [
          id, { ...line, item: byId.get(line.item.id) || line.item },
        ])));
        setSelectedItem((current) => current ? byId.get(current.id) || current : null);
        if (cartPriceChanged) {
          const message = "Price updated. Review the prices in your bag, then place your order again.";
          setOrderPlacementError(message);
          notify(message, "error");
        }
      }).catch((error) => notify(error instanceof Error ? `Menu refresh failed: ${error.message}` : "Menu refresh failed.", "error"));
    }, Math.min(nextBoundary - now + 250, 2147483000));
    return () => window.clearTimeout(timer);
  }, [menu, cart, onMenuChanged, notify]);

  const updateQuantity = (item: MenuItem, amount: number, note = "") => {
    setCart((current) => {
      const next = { ...current };
      const existing = next[item.id];
      const quantity = (existing?.quantity || 0) + amount;
      if (quantity <= 0) delete next[item.id];
      else {
        const notes = [existing?.note, note.trim()].filter((value): value is string => Boolean(value));
        next[item.id] = { item, quantity, note: [...new Set(notes)].join(" · ") || undefined };
      }
      return next;
    });
  };
  const addToCart = (item: MenuItem, quantity = 1, note = "") => {
    if (orderMethod === "dine_in" && !tableNumber) {
      const message = "Please select a table before adding items to your bag.";
      setTableError(message);
      notify(message, "error");
      tableSelectRef.current?.focus();
      return;
    }
    updateQuantity(item, quantity, note);
    setSelectedItem(null);
    notify("Added to bag");
  };
  const applyCoupon = async () => {
    setApplyingCoupon(true);
    try {
      const coupon = await api<{ code: string; discountPercent: number }>("/api/coupons/validate", json("POST", { code: couponInput }));
      setAppliedCoupon(coupon);
      setCouponInput(coupon.code);
      notify(`${coupon.discountPercent}% off applied.`);
    } catch (error) {
      notify(error instanceof Error ? error.message : "Could not apply this coupon.", "error");
    } finally {
      setApplyingCoupon(false);
    }
  };
  const selectTable = (value: string) => {
    setTableNumber(value);
    setOrderMethod("dine_in");
    setTableError("");
  };
  const useCurrentLocation = () => {
    if (!navigator.geolocation) {
      setLocationError("Location sharing is not available in this browser.");
      return;
    }
    setLocationLoading(true);
    setLocationError("");
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        setDeliveryCoordinates({ latitude: coords.latitude, longitude: coords.longitude });
        setLocationLoading(false);
      },
      () => {
        setLocationError("We couldn't access your location. You can still enter your address above.");
        setLocationLoading(false);
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 },
    );
  };
  const submitOrder = async (
    items: Array<{ id: number; quantity: number }>,
    orderInstructions: string,
    couponCode: string,
    clearBag: boolean,
  ) => {
    if (orderMethod === "dine_in" && !tableNumber) {
      const message = "Choose your table before placing an order.";
      setTableError(message);
      setOrderPlacementError(message);
      return false;
    }
    if (orderMethod === "online" && deliveryAddress.trim().length < 8) {
      const message = "Enter a complete delivery address (at least 8 characters) before placing your order.";
      setDeliveryError(message);
      setOrderPlacementError(message);
      deliveryAddressRef.current?.focus();
      return false;
    }
    const normalizedPhone = normalizeBangladeshPhone(customerPhone);
    if (orderMethod === "online" && !normalizedPhone) {
      const message = "Enter a valid Bangladesh mobile number to place your delivery order.";
      setDeliveryError(message);
      setOrderPlacementError(message);
      deliveryPhoneRef.current?.focus();
      return false;
    }
    if (items.length === 0 || placing) return false;
    if (orderInstructions.length > 500) {
      const message = "Your order notes exceed the 500-character limit. Please shorten them before placing the order.";
      setOrderPlacementError(message);
      notify(message, "error");
      return false;
    }
    setOrderPlacementError("");
    setPlacing(true);
    try {
      const order = await api<{ id: string; status: string; tableNumber: string; orderType: OrderMethod; accessToken: string }>("/api/orders", json("POST", {
        orderType: orderMethod,
        tableNumber: orderMethod === "dine_in" ? tableNumber : "",
        customerName,
        customerPhone: orderMethod === "online" ? normalizedPhone : "",
        deliveryAddress: orderMethod === "online" ? deliveryAddress.trim() : "",
        deliveryArea: orderMethod === "online" ? deliveryArea.trim() : "",
        deliveryLatitude: orderMethod === "online" ? deliveryCoordinates?.latitude ?? null : null,
        deliveryLongitude: orderMethod === "online" ? deliveryCoordinates?.longitude ?? null : null,
        instructions: orderInstructions, couponCode,
        items: items.map((entry) => ({
          ...entry,
          expectedPrice: cart[entry.id]?.item.finalPrice ?? cart[entry.id]?.item.price
            ?? menu.find((menuItem) => menuItem.id === entry.id)?.finalPrice
            ?? menu.find((menuItem) => menuItem.id === entry.id)?.price,
        })),
      }));
      const now = Date.now();
      persistOrderAccess({ id: order.id, token: order.accessToken });
      setOrderLastSeenAt(now);
      setStatusTableNumber(order.tableNumber);
      setStatusOrder({ status: order.status, tableNumber: order.tableNumber, orderType: order.orderType, statusHistory: [] });
      setStatusOrder(null);
      setOrderUnread(false);
      setStatusError("");
      setTerminalOrderSeen(false);
      setOrderPanelOpen(true);
      setSelectedItem(null);
      setOrderPlacementError("");
      setDeliveryError("");
      if (clearBag) {
        setCart({});
        setInstructions("");
        setAppliedCoupon(null);
        setCouponInput("");
        setCartOpen(false);
        setCustomerName("");
        setCustomerPhone("");
        setDeliveryAddress("");
        setDeliveryArea("");
        setDeliveryCoordinates(null);
        setLocationError("");
      }
      notify(orderMethod === "online"
        ? "Delivery order placed. The cafe will confirm your details shortly."
        : "Your order is on its way to the kitchen.");
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unable to place your order.";
      if (message.includes("Price updated")) {
        setOrderPlacementError(message);
        notify(message, "error");
        try {
          const currentMenu = await onMenuChanged();
          const byId = new Map(currentMenu.map((item) => [item.id, item]));
          setSelectedItem((current) => current ? byId.get(current.id) || current : null);
          setCart((current) => Object.fromEntries(Object.entries(current).map(([id, line]) => [
            id, { ...line, item: byId.get(line.item.id) || line.item },
          ])));
        } catch (refreshError) {
          notify(refreshError instanceof Error ? `Menu refresh failed: ${refreshError.message}` : "Menu refresh failed.", "error");
        }
        return false;
      }
      setOrderPlacementError(message);
      notify(message, "error");
      try {
        await onMenuChanged();
      } catch (refreshError) {
        notify(refreshError instanceof Error ? `Menu refresh failed: ${refreshError.message}` : "Menu refresh failed.", "error");
      }
      return false;
    } finally {
      setPlacing(false);
    }
  };
  const placeOrder = async () => {
    if (cartItems.length === 0 || placing) return;
    const itemNotes = cartItems
      .filter((line) => line.note)
      .map((line) => `${line.item.name}: ${line.note}`)
      .join("\n");
    const orderInstructions = [instructions.trim(), itemNotes && `Item notes:\n${itemNotes}`]
      .filter((value): value is string => Boolean(value))
      .join("\n");
    return submitOrder(
      cartItems.map(({ item, quantity }) => ({ id: item.id, quantity })),
      orderInstructions,
      appliedCoupon?.code || "",
      true,
    );
  };
  const orderSingleItem = async (item: MenuItem, quantity: number, note: string, couponCode: string) => {
    if (orderMethod === "online") {
      updateQuantity(item, quantity, note);
      const needsCouponCheck = Boolean(couponCode && couponCode !== appliedCoupon?.code);
      if (needsCouponCheck) setAppliedCoupon(null);
      setCouponInput(couponCode || appliedCoupon?.code || "");
      setCartOpen(true);
      setSelectedItem(null);
      notify("Item added. Enter your delivery details to finish checkout.");
      if (needsCouponCheck) {
        try {
          const coupon = await api<{ code: string; discountPercent: number }>("/api/coupons/validate", json("POST", { code: couponCode }));
          setAppliedCoupon(coupon);
          setCouponInput(coupon.code);
        } catch (error) {
          notify(error instanceof Error ? error.message : "Could not apply this coupon.", "error");
        }
      }
      return true;
    }
    return submitOrder(
      [{ id: item.id, quantity }],
      note.trim() ? `${item.name}: ${note.trim()}` : "",
      couponCode,
      false,
    );
  };

  return (
    <div className="customer-app">
      <header className="site-header">
        <Link className="brand-link" to="/" onClick={() => setMobileNav(false)}><img src="/logo.png" alt="SHAHI CAFE" /></Link>
        <button className={`mobile-nav-backdrop ${mobileNav ? "is-visible" : ""}`} type="button" aria-label="Close navigation" tabIndex={mobileNav ? 0 : -1} onClick={() => setMobileNav(false)} />
        <nav ref={mobileNavRef} id="primary-navigation" className={`main-nav ${mobileNav ? "nav-open" : ""}`} aria-label="Main navigation">
          <div className="mobile-nav-top">
            <Link to="/" onClick={() => setMobileNav(false)}><img src="/logo.png" alt="SHAHI CAFE" /></Link>
            <button className="mobile-menu-close" type="button" onClick={() => setMobileNav(false)} aria-label="Close menu"><X size={19} /></button>
          </div>
          <NavLink to="/menu#menu" className={({ isActive }) => isActive ? "nav-active" : ""} onClick={() => setMobileNav(false)}>Menu</NavLink>
          <NavLink to="/story" className={({ isActive }) => isActive ? "nav-active" : ""} onClick={() => setMobileNav(false)}>Our story</NavLink>
          <NavLink to="/reviews" className={({ isActive }) => isActive ? "nav-active" : ""} onClick={() => setMobileNav(false)}>Reviews</NavLink>
          <NavLink to="/visit" className={({ isActive }) => isActive ? "nav-active" : ""} onClick={() => setMobileNav(false)}>Visit us</NavLink>
          <Link className="mobile-nav-order" to="/menu#menu" onClick={() => setMobileNav(false)}>Order Now <ArrowRight size={16} /></Link>
          <span className="mobile-nav-caption">A ROYAL TASTE · A MODERN EXPERIENCE</span>
        </nav>
        <div className="header-actions">
          {!tableFromQr && (
            <label className="table-select" aria-label="Choose order method or table">
              {orderMethod === "online" ? <MapPin size={16} /> : <Table2 size={16} />}
              <select ref={tableSelectRef} aria-label="Choose order method or table" value={orderMethod === "online" ? "online" : tableNumber} onChange={(event) => {
                if (event.target.value === "online") {
                  setOrderMethod("online");
                  setTableError("");
                  setDeliveryError("");
                } else if (itemCount > 0 && event.target.value !== tableNumber) {
                  notify("Empty your bag before changing dine-in tables.", "error");
                } else {
                  selectTable(event.target.value);
                }
              }} title={itemCount > 0 && orderMethod === "dine_in" ? "Dine-in table is locked while your bag has items" : "Choose an order method"}>
                <option value="">Dine-in · table</option>
                <option value="online">Online delivery</option>
                {tables.filter((table) => table.active).map((table) => <option key={table.id} value={table.table_number}>Table {table.table_number}</option>)}
              </select>
              <ChevronDown size={14} />
            </label>
          )}
          {tableFromQr && <div className="qr-table-pill"><span /> Ordering at Table {tableFromQr.table_number}</div>}
          {activeOrderAccess && !terminalOrderSeen && <button className={`my-order-button ${orderUnread ? "my-order-unread" : ""}`} type="button" onClick={openOrderPanel} aria-label={orderUnread ? "My Orders, new update" : "My Orders"}>
            <MessageCircle size={16} /><span>My Orders</span>{orderUnread && <i aria-hidden="true" />}
          </button>}
          <button className="bag-button" onClick={() => setCartOpen(true)} aria-label={`Open bag, ${itemCount} items`}><ShoppingBag size={18} /><span>Bag</span>{itemCount > 0 && <b>{itemCount}</b>}</button>
          <button ref={mobileMenuToggleRef} className={`mobile-menu-toggle ${mobileNav ? "is-open" : ""}`} type="button" onClick={() => setMobileNav(!mobileNav)} aria-label={mobileNav ? "Close navigation" : "Open navigation"} aria-expanded={mobileNav} aria-controls="primary-navigation">
            <span /><span /><span />
          </button>
        </div>
      </header>

      <main>
        {path === "/" || path === "/menu" ? <>
        {tableError && <div className="table-error"><Table2 size={16} />{tableError}<button onClick={() => selectTable("")}>Choose a table</button></div>}
        <section className="hero" style={{ backgroundImage: `linear-gradient(90deg,rgba(26,20,17,.83) 0%,rgba(26,20,17,.49) 49%,rgba(26,20,17,.05) 100%),url("${heroImage}")` }}>
          <div className="hero-content">
            <span className="eyebrow"><span /> THE SHAHI EXPERIENCE</span>
            <h1>A little ritual.<br />A <em>royal</em> moment.</h1>
            <p>Thoughtfully brewed coffee, beautifully made food, and the kind of welcome that makes you stay a little longer.</p>
            <div className="hero-buttons"><Link className="button button-gold" to="/menu#menu">Explore the menu <ArrowRight size={17} /></Link><Link className="hero-link" to="/story">Our story <ArrowDownRight size={16} /></Link></div>
            <div className="hero-note"><span className="hero-note-line" /> A ROYAL TASTE · A MODERN EXPERIENCE</div>
          </div>
          <div className="hero-stamp"><span>CRAFTED</span><strong>with<br />intention</strong><small>☕</small></div>
        </section>

        <section className="welcome-strip">
          <div className="welcome-detail"><span className="welcome-icon"><Coffee size={18} /></span><span>Specialty coffee<small>Carefully sourced & roasted</small></span></div>
          <span className="strip-divider" />
          <div className="welcome-detail"><span className="welcome-icon"><UtensilsCrossed size={18} /></span><span>Made fresh daily<small>Honest ingredients, always</small></span></div>
          <span className="strip-divider" />
          <div className="welcome-detail"><span className="welcome-icon"><Sparkles size={18} /></span><span>A little extra magic<small>Every visit, every cup</small></span></div>
          <span className="welcome-note">A ROYAL TASTE. A MODERN EXPERIENCE.</span>
        </section>

        <section className="section featured-section" id="featured">
          <div className="section-heading">
            <div><span className="eyebrow eyebrow-dark">THE DAILY POUR</span><h2>Made for your <em>moment.</em></h2></div>
            <Link className="text-link" to="/menu#menu">Explore all coffee <ArrowRight size={15} /></Link>
          </div>
          <div className="featured-grid">{featuredCoffee.map((item, index) => <ProductCard key={item.id} item={item} index={index} onClick={() => { setOrderPlacementError(""); setSelectedItem(item); }} onAdd={() => addToCart(item)} />)}</div>
        </section>

        <section className="menu-band" id="menu">
          <div className="section menu-section">
            <div className="menu-intro">
              <div><span className="eyebrow eyebrow-dark">A TABLE FULL OF GOOD THINGS</span><h2>Find your <em>favorite.</em></h2><p>From the first sip to the last bite, everything is made to be savored.</p></div>
              <label className="menu-search"><Search size={17} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search the menu" aria-label="Search menu" />{search && <button onClick={() => setSearch("")} aria-label="Clear search"><X size={15} /></button>}</label>
            </div>
            <div className="menu-toolbar">
              <div className="category-tabs" role="tablist"><button className={activeCategory === "All" ? "category-active" : ""} onClick={() => setActiveCategory("All")}>All</button>{customerCategories.map((category) => <button key={category.id} className={activeCategory === category.name ? "category-active" : ""} onClick={() => setActiveCategory(category.name)}>{category.name === "Coffee" ? <Coffee size={15} /> : category.name === "Food" ? <UtensilsCrossed size={15} /> : category.name === "Snacks & Desserts" ? <Sparkles size={15} /> : <Tag size={15} />}{category.name}</button>)}{menu.some((item) => item.hasDiscount) && <button className={activeCategory === "Offers" ? "category-active" : ""} onClick={() => setActiveCategory("Offers")}>Offers</button>}</div>
              <span className="menu-count">{filtered.length} delicious things</span>
            </div>
            {filtered.length ? <div className="product-grid">{filtered.map((item, index) => <ProductCard key={item.id} item={item} index={index} onClick={() => { setOrderPlacementError(""); setSelectedItem(item); }} onAdd={() => addToCart(item)} />)}</div> : <div className="empty-menu"><Search size={24} /><strong>No matches this time</strong><span>Try a different search or category.</span></div>}
          </div>
        </section>

        <section className="offer-section">
          <div className="offer-photo" style={{ backgroundImage: `url("${imageUrl("photo-1511920170033-f8396924c348")}")` }} />
          <div className="offer-copy"><span className="eyebrow">A LITTLE SOMETHING EXTRA</span><h2>Your afternoon<br />just got <em>better.</em></h2><p>Pair any signature coffee with a freshly baked treat and make your slow moments count.</p>          <span className="offer-code"><BadgePercent size={17} /> USE ROYAL10 FOR 10% OFF YOUR ORDER</span><Link className="button button-gold" to="/menu#menu">Find your pairing <ArrowRight size={17} /></Link></div>
          <span className="offer-watermark">SHAHI</span>
        </section>

        <section className="section story-section" id="story">
          <div className="story-images">
            <img className="story-main image-fade-in" src={imageUrl("photo-1442512595331-e89e73853f31")} alt="Freshly brewed coffee" loading="lazy" decoding="async" onLoad={(event) => event.currentTarget.classList.add("image-loaded")} onError={handleImageError} />
            <img className="story-small image-fade-in" src={imageUrl("photo-1493857671505-72967e2e2760")} alt="A warm cafe corner" loading="lazy" decoding="async" onLoad={(event) => event.currentTarget.classList.add("image-loaded")} onError={handleImageError} />
            <div className="story-seal"><span>GOOD<br />THINGS</span><b>SHAHI</b><strong>CAFE</strong></div>
          </div>
          <div className="story-copy"><span className="eyebrow eyebrow-dark">A PLACE TO PAUSE</span><h2>Rooted in warmth.<br />Made for <em>today.</em></h2><p>{settings?.story.intro || "Add your cafe introduction in Website Settings."}</p><p>{settings?.story.philosophy || "Add your cafe philosophy in Website Settings."}</p><Link className="text-link" to="/story">Read our story <ArrowRight size={15} /></Link></div>
        </section>

        <section className="review-section" id="reviews">
          <div className="section review-inner">
            <span className="eyebrow">KIND WORDS, WARM CUPS</span><h2>Our favorite part is <em>you.</em></h2>
            {latestReviews.length ? <div className="review-grid">{latestReviews.map((review) => <ReviewCard key={review.id} review={review} />)}</div> : <div className="no-home-reviews"><Star size={18} /><span>No approved customer reviews yet.</span><Link to="/reviews">Be the first to share yours <ArrowRight size={14} /></Link></div>}
            <Link className="text-link home-reviews-link" to="/reviews">Explore food reviews <ArrowRight size={15} /></Link>
          </div>
        </section>

        <section className="visit-section" id="visit">
          <div><span className="eyebrow eyebrow-dark">YOUR TABLE IS WAITING</span><h2>Make a little room<br />for <em>something good.</em></h2></div>
          <div className="visit-card"><div className="visit-card-icon"><MapPinIcon /></div><div><strong>{settings?.address && !settings.address.toLowerCase().includes("not set") ? settings.address : "Location details coming soon"}</strong><span>Check our address and opening hours on the Visit Us page.</span></div><Link to="/visit" aria-label="Visit us"><ArrowRight size={20} /></Link></div>
        </section>
        </> : path === "/story" && settings ? <StoryPage settings={settings} />
          : path === "/reviews" && settings ? <ReviewsPage settings={settings} notify={notify} />
            : path === "/visit" && settings ? <VisitPage settings={settings} />
              : <section className="page-unavailable"><h1>Page details are unavailable.</h1><p>Refresh the page or return to the cafe homepage.</p><Link className="button button-dark" to="/">Back to SHAHI CAFE</Link></section>}
      </main>

      <footer className="site-footer">
        <div className="footer-main">
          <div className="footer-brand"><img src="/logo.png" alt="SHAHI CAFE" loading="lazy" decoding="async" /><p>A royal taste.<br />A modern experience.</p></div>
          <div className="footer-column"><span>EXPLORE</span><Link to="/menu#menu">The menu</Link><Link to="/story">Our story</Link><Link to="/reviews">Customer reviews</Link><Link to="/visit">Visit us</Link></div>
          <div className="footer-column"><span>COME FIND US</span><p>{settings?.address && !settings.address.toLowerCase().includes("not set") ? settings.address : "Address not set yet."}</p><p><Link to="/visit">View opening hours</Link></p></div>
          <div className="footer-column footer-signoff"><span>A LITTLE NOTE</span><p>Good coffee tastes even better<br />when shared. Bring someone along.</p><Link to="/menu#menu">Order something lovely <ArrowRight size={15} /></Link></div>
        </div>
        <div className="footer-bottom"><span>© 2026 SHAHI CAFE. MADE WITH CARE.</span><span>BDT · ৳</span></div>
      </footer>

      {orderMethod === "dine_in" && tableNumber && <TableChatWidget key={tableNumber} tableNumber={tableNumber} notify={notify} />}

      {cartOpen && <CartDrawer
        cart={cartItems}
        total={subtotal}
        discount={discount}
        appliedCoupon={appliedCoupon}
        couponInput={couponInput}
        onCouponInput={setCouponInput}
        onApplyCoupon={applyCoupon}
        onRemoveCoupon={() => { setAppliedCoupon(null); setCouponInput(""); }}
        applyingCoupon={applyingCoupon}
        tables={tables.filter((table) => table.active)}
        orderMethod={orderMethod}
        onOrderMethodChange={(method) => { setOrderMethod(method); setTableError(""); setDeliveryError(""); setOrderPlacementError(""); }}
        tableNumber={tableNumber}
        onTableChange={selectTable}
        onQuantity={updateQuantity}
        onRemove={(item) => updateQuantity(item, -cart[item.id].quantity)}
        onClose={() => setCartOpen(false)}
        customerName={customerName}
        onName={setCustomerName}
        customerPhone={customerPhone}
        onPhone={(value) => { setCustomerPhone(value); setDeliveryError(""); setOrderPlacementError(""); }}
        deliveryAddress={deliveryAddress}
        onDeliveryAddress={(value) => { setDeliveryAddress(value); setDeliveryError(""); setOrderPlacementError(""); }}
        deliveryPhoneRef={deliveryPhoneRef}
        deliveryAddressRef={deliveryAddressRef}
        deliveryArea={deliveryArea}
        onDeliveryArea={setDeliveryArea}
        deliveryCoordinates={deliveryCoordinates}
        onLocate={useCurrentLocation}
        onClearLocation={() => { setDeliveryCoordinates(null); setLocationError(""); }}
        locationLoading={locationLoading}
        locationError={locationError}
        instructions={instructions}
        onInstructions={setInstructions}
        placing={placing}
        onPlace={placeOrder}
        tableLocked={Boolean(tableFromQr)}
        tableError={tableError}
        deliveryError={deliveryError}
        orderError={orderPlacementError}
      />}
      {selectedItem && <ProductModal
        key={selectedItem.id}
        item={selectedItem}
        orderMethod={orderMethod}
        tableNumber={tableNumber}
        tables={tables.filter((table) => table.active)}
        allowDelivery={!qrNumber}
        onOrderMethodChange={(method) => { setOrderMethod(method); setTableError(""); setDeliveryError(""); }}
        onTableChange={selectTable}
        onClose={() => setSelectedItem(null)}
        onAdd={(quantity, note) => addToCart(selectedItem, quantity, note)}
        onOrderNow={(quantity, note, couponCode) => orderSingleItem(selectedItem, quantity, note, couponCode)}
        placing={placing}
        orderError={orderPlacementError}
      />}
      {activeOrderAccess && orderPanelOpen && <OrderStatusModal
        orderId={activeOrderAccess.id}
        accessToken={activeOrderAccess.token}
        tableNumber={statusTableNumber}
        order={statusOrder}
        statusError={statusError}
        onClose={closeOrderPanel}
      />}
    </div>
  );
}

function ProductCard({ item, index, onClick, onAdd }: { item: MenuItem; index: number; onClick: () => void; onAdd: () => void }) {
  const [imageLoaded, setImageLoaded] = useState(false);
  return (
    <article className="product-card" style={{ animationDelay: `${Math.min(index, 6) * 55}ms` }}>
      <button className="product-card-open" onClick={onClick} aria-label={`View ${item.name} details`}>
        <span className={`product-image ${item.featured > 0 ? "product-image-featured" : ""}`}>
          {!imageLoaded && <span className="product-image-skeleton" aria-hidden="true" />}
          <img
            className="image-fade-in"
            src={imageUrl(item.image)}
            alt=""
            loading="lazy"
            decoding="async"
            onLoad={(event) => { event.currentTarget.classList.add("image-loaded"); setImageLoaded(true); }}
            onError={(event) => { setImageLoaded(true); handleImageError(event); }}
          />
          {item.featured > 0 && <span className="product-tag"><Flame size={12} /> CUSTOMER FAVORITE</span>}
          {item.hasDiscount && <DiscountBadge label={item.discountLabel || ""} endsAt={item.discountEndsAt} />}
        </span>
        <span className="product-details">
          <span className="product-copy">
            <span className="product-category">{item.category}</span>
            <span className="product-name">{item.name}</span>
            <span className="product-description">{item.description}</span>
            <PriceTag className="product-price" price={item.price} finalPrice={item.finalPrice} hasDiscount={item.hasDiscount} discountLabel={item.discountLabel} savedAmount={item.savedAmount} />
          </span>
        </span>
      </button>
      <button className="add-button" onClick={(event) => { event.stopPropagation(); onAdd(); }} aria-label={`Quick add ${item.name} to bag`}>
        <Plus size={19} />
      </button>
    </article>
  );
}

function DeliveryDetailsFields({ customerPhone, onPhone, deliveryAddress, onDeliveryAddress, deliveryPhoneRef, deliveryAddressRef, deliveryArea, onDeliveryArea, deliveryCoordinates, onLocate, onClearLocation, locationLoading, locationError, deliveryError }: {
  customerPhone: string; onPhone: (value: string) => void; deliveryAddress: string; onDeliveryAddress: (value: string) => void;
  deliveryPhoneRef: React.RefObject<HTMLInputElement | null>; deliveryAddressRef: React.RefObject<HTMLTextAreaElement | null>;
  deliveryArea: string; onDeliveryArea: (value: string) => void; deliveryCoordinates: DeliveryCoordinates;
  onLocate: () => void; onClearLocation: () => void; locationLoading: boolean; locationError: string; deliveryError: string;
}) {
  return <div className="delivery-details">
    <label className="form-label">Mobile number <span>REQUIRED</span>
      <input ref={deliveryPhoneRef} type="tel" inputMode="tel" autoComplete="tel" value={customerPhone} onChange={(event) => onPhone(event.target.value)} maxLength={30} required aria-describedby="delivery-contact-help" placeholder="01XXXXXXXXX" />
    </label>
    <label className="form-label">Delivery address <span>REQUIRED</span>
      <textarea ref={deliveryAddressRef} autoComplete="street-address" value={deliveryAddress} onChange={(event) => onDeliveryAddress(event.target.value)} maxLength={500} minLength={8} required placeholder="House, road, and a nearby landmark" rows={3} aria-describedby="delivery-address-help" />
    </label>
    <small id="delivery-contact-help" className="delivery-address-help">A valid Bangladesh mobile number is required so the cafe can confirm your delivery.</small>
    <small id="delivery-address-help" className="delivery-address-help">A written delivery address is required. Your name is optional but recommended.</small>
    <label className="form-label">Area or landmark <span>OPTIONAL</span>
      <input value={deliveryArea} onChange={(event) => onDeliveryArea(event.target.value)} maxLength={100} placeholder="Neighbourhood or nearby landmark" />
    </label>
    <div className="delivery-location">
      <button type="button" className="delivery-location-button" onClick={onLocate} disabled={locationLoading}>
        <LocateFixed size={16} /> {locationLoading ? "Finding your location…" : deliveryCoordinates ? "Update map pin" : "Use my current location"}
      </button>
      {deliveryCoordinates && <span className="delivery-location-saved" role="status"><MapPin size={14} /> Map pin added <button type="button" onClick={onClearLocation} aria-label="Remove shared map location"><X size={13} /></button></span>}
      {locationError && <small className="delivery-location-error" role="status">{locationError}</small>}
    </div>
    <small className="delivery-location-help">Your location is optional and shared with the cafe only to help fulfill this order.</small>
    {deliveryError && <div className="inline-error" role="alert">{deliveryError}</div>}
  </div>;
}

function CartDrawer({ cart, total, discount, appliedCoupon, couponInput, onCouponInput, onApplyCoupon, onRemoveCoupon, applyingCoupon, tables, orderMethod, onOrderMethodChange, tableNumber, onTableChange, onQuantity, onRemove, onClose, customerName, onName, customerPhone, onPhone, deliveryAddress, onDeliveryAddress, deliveryPhoneRef, deliveryAddressRef, deliveryArea, onDeliveryArea, deliveryCoordinates, onLocate, onClearLocation, locationLoading, locationError, instructions, onInstructions, placing, onPlace, tableLocked, tableError, deliveryError, orderError }: {
  cart: CartLine[]; total: number; discount: number; appliedCoupon: { code: string; discountPercent: number } | null; couponInput: string;
  onCouponInput: (value: string) => void; onApplyCoupon: () => void; onRemoveCoupon: () => void; applyingCoupon: boolean;
  tables: CafeTable[]; orderMethod: OrderMethod; onOrderMethodChange: (value: OrderMethod) => void;
  tableNumber: string; onTableChange: (value: string) => void; onQuantity: (item: MenuItem, amount: number) => void; onRemove: (item: MenuItem) => void; onClose: () => void;
  customerName: string; onName: (value: string) => void; customerPhone: string; onPhone: (value: string) => void;
  deliveryAddress: string; onDeliveryAddress: (value: string) => void; deliveryArea: string; onDeliveryArea: (value: string) => void;
  deliveryPhoneRef: React.RefObject<HTMLInputElement | null>; deliveryAddressRef: React.RefObject<HTMLTextAreaElement | null>;
  deliveryCoordinates: DeliveryCoordinates; onLocate: () => void; onClearLocation: () => void; locationLoading: boolean; locationError: string;
  instructions: string; onInstructions: (value: string) => void; placing: boolean; onPlace: () => void; tableLocked: boolean; tableError: string; deliveryError: string; orderError: string;
}) {
  const count = cart.reduce((sum, line) => sum + line.quantity, 0);
  const saved = cart.reduce((sum, { item, quantity }) => sum + (item.savedAmount || 0) * quantity, 0);
  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);
  return <div className="overlay" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
    <aside className="cart-drawer" role="dialog" aria-modal="true" aria-label="Your bag">
      <div className="drawer-heading"><div><span className="eyebrow eyebrow-dark">YOUR LITTLE ORDER</span><h2>Your bag <span>{count}</span></h2></div><button className="icon-button" onClick={onClose} aria-label="Close bag"><X /></button></div>
      <div className="cart-content">
        {cart.length ? <>
          <div className="cart-lines">{cart.map(({ item, quantity, note }) => <div className="cart-line" key={item.id}><img src={imageUrl(item.image)} alt="" loading="lazy" decoding="async" onError={handleImageError} /><div className="cart-line-info"><strong>{item.name}</strong><PriceTag className="cart-line-price" price={item.price} finalPrice={item.finalPrice} hasDiscount={item.hasDiscount} discountLabel={item.discountLabel} savedAmount={item.savedAmount} showSavings />{note && <small className="cart-item-note">Note: {note}</small>}<div className="quantity-control"><button onClick={() => onQuantity(item, -1)} aria-label={`Remove one ${item.name}`}><Minus size={15} /></button><span>{quantity}</span><button onClick={() => onQuantity(item, 1)} aria-label={`Add one ${item.name}`}><Plus size={15} /></button></div></div><strong className="line-total">{money((item.finalPrice ?? item.price) * quantity)}</strong><button className="cart-remove-button" onClick={() => onRemove(item)} aria-label={`Remove ${item.name} from bag`}><Trash2 size={17} /></button></div>)}</div>
          <div className="cart-form">
            {!tableLocked && <div className="order-method-picker" role="group" aria-label="Choose how to order">
              <button type="button" className={orderMethod === "dine_in" ? "order-method-active" : ""} aria-pressed={orderMethod === "dine_in"} onClick={() => onOrderMethodChange("dine_in")}><Table2 size={15} /> Dine in</button>
              <button type="button" className={orderMethod === "online" ? "order-method-active" : ""} aria-pressed={orderMethod === "online"} onClick={() => onOrderMethodChange("online")}><MapPin size={15} /> Delivery</button>
            </div>}
            <label className="form-label">Your name <span>{orderMethod === "online" ? "OPTIONAL · RECOMMENDED" : "OPTIONAL"}</span><input autoComplete="name" value={customerName} onChange={(event) => onName(event.target.value)} maxLength={100} placeholder="What should we call you?" /></label>
            {orderMethod === "online"
              ? <DeliveryDetailsFields
                customerPhone={customerPhone} onPhone={onPhone} deliveryAddress={deliveryAddress} onDeliveryAddress={onDeliveryAddress}
                deliveryPhoneRef={deliveryPhoneRef} deliveryAddressRef={deliveryAddressRef}
                deliveryArea={deliveryArea} onDeliveryArea={onDeliveryArea} deliveryCoordinates={deliveryCoordinates}
                onLocate={onLocate} onClearLocation={onClearLocation} locationLoading={locationLoading}
                locationError={locationError} deliveryError={deliveryError}
              />
              : <>
                {!tableLocked && <label className="form-label">Your table<select value={tableNumber} onChange={(event) => onTableChange(event.target.value)}><option value="">Choose your table</option>{tables.map((table) => <option key={table.id} value={table.table_number}>Table {table.table_number}</option>)}</select></label>}
                {tableLocked && <div className="cart-table-locked"><Table2 size={17} /><span>Ordering at <strong>Table {tableNumber}</strong></span><Check size={16} /></div>}
                {tableError && <div className="inline-error" role="alert">{tableError}</div>}
              </>}
            <label className="form-label">A note for the kitchen <span>OPTIONAL</span><textarea value={instructions} onChange={(event) => onInstructions(event.target.value)} maxLength={500} placeholder="Allergies, extra sauce, oat milk..." rows={3} /></label>
            <div className="coupon-box"><label htmlFor="coupon-code">A little something extra</label><div><input id="coupon-code" aria-label="Coupon code" value={couponInput} disabled={Boolean(appliedCoupon) || applyingCoupon} onChange={(event) => onCouponInput(event.target.value.toUpperCase())} placeholder="Enter a coupon code" maxLength={30} />{appliedCoupon ? <button type="button" className="coupon-remove" onClick={onRemoveCoupon}>Remove</button> : <button type="button" onClick={onApplyCoupon} disabled={applyingCoupon || !couponInput.trim()}>{applyingCoupon ? "Checking…" : "Apply"}</button>}</div>{appliedCoupon && <small>{appliedCoupon.code} · {appliedCoupon.discountPercent}% off applied</small>}</div>
          </div>
        </> : <div className="cart-empty"><span className="empty-bag-icon"><ShoppingBag size={27} /></span><h3>Your bag is taking a breather.</h3><p>Something delicious is just around the corner.</p><button className="button button-dark" onClick={onClose}>Explore the menu <ArrowRight size={16} /></button></div>}
      </div>
      {cart.length > 0 && <div className="cart-checkout"><div className="checkout-row"><span>Subtotal</span><strong>{money(total)}</strong></div>{saved > 0 && <div className="checkout-row checkout-saved"><span>You saved</span><strong>{money(saved)}</strong></div>}{discount > 0 && <div className="checkout-row checkout-discount"><span>Coupon savings</span><strong>−{money(discount)}</strong></div>}<div className="checkout-row checkout-total"><span>Total</span><strong>{money(total - discount)}</strong></div>{orderError && <p className="inline-error" role="alert">{orderError}</p>}<button className="button button-dark checkout-button" disabled={placing} onClick={onPlace}>{placing ? <span className="button-spinner" /> : <>Place my order <ArrowRight size={17} /></>}</button><p><CreditCard size={13} /> {orderMethod === "online" ? "Payment arranged when we confirm your delivery" : "Pay at the counter · No surprise fees"}</p></div>}
    </aside>
  </div>;
}

function ProductModal({ item, orderMethod, tableNumber, tables, allowDelivery, onOrderMethodChange, onTableChange, onClose, onAdd, onOrderNow, placing, orderError }: {
  item: MenuItem; orderMethod: OrderMethod; tableNumber: string; tables: CafeTable[]; allowDelivery: boolean;
  onOrderMethodChange: (value: OrderMethod) => void; onTableChange: (value: string) => void;
  onClose: () => void; onAdd: (quantity: number, note: string) => void;
  onOrderNow: (quantity: number, note: string, couponCode: string) => Promise<boolean>; placing: boolean; orderError: string;
}) {
  const [quantity, setQuantity] = useState(1);
  const [note, setNote] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [noteExpanded, setNoteExpanded] = useState(false);
  const [changingTable, setChangingTable] = useState(!tableNumber && orderMethod === "dine_in");
  const [couponInput, setCouponInput] = useState("");
  const [appliedCoupon, setAppliedCoupon] = useState<{ code: string; discountPercent: number } | null>(null);
  const [couponError, setCouponError] = useState("");
  const [applyingCoupon, setApplyingCoupon] = useState(false);
  const [couponExpanded, setCouponExpanded] = useState(false);
  const [imageLoaded, setImageLoaded] = useState(false);
  const currentPrice = item.finalPrice ?? item.price;
  const couponDiscount = appliedCoupon ? Math.round(currentPrice * quantity * appliedCoupon.discountPercent / 100) : 0;
  const total = currentPrice * quantity - couponDiscount;
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const applyCoupon = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!couponInput.trim() || applyingCoupon) return;
    setApplyingCoupon(true);
    setCouponError("");
    try {
      const coupon = await api<{ code: string; discountPercent: number }>("/api/coupons/validate", json("POST", { code: couponInput }));
      setAppliedCoupon(coupon);
      setCouponInput(coupon.code);
    } catch (error) {
      setAppliedCoupon(null);
      setCouponError(error instanceof Error ? error.message : "Could not apply this coupon.");
    } finally {
      setApplyingCoupon(false);
    }
  };
  const revealFocusedInput = (event: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    const input = event.currentTarget;
    window.setTimeout(() => {
      input.scrollIntoView({
        block: "nearest",
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
      });
    }, 180);
  };
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeButtonRef.current?.focus();
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const focusable = dialogRef.current?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      if (!focusable?.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", handleKeyDown);
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, []);
  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [confirming]);

  return (
    <div className="overlay modal-overlay product-detail-overlay" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div ref={dialogRef} className={`product-modal ${confirming ? "product-modal-confirming" : ""}`} role="dialog" aria-modal="true" aria-labelledby="product-modal-title">
        <div className="product-modal-header">
          <span className="product-modal-handle" aria-hidden="true" />
          <button ref={closeButtonRef} className="modal-close" onClick={onClose} aria-label="Close details"><X /></button>
        </div>
        <div ref={bodyRef} className="product-modal-body">
          <div className="product-modal-image-wrap">
            {!imageLoaded && <span className="product-modal-image-skeleton" aria-hidden="true" />}
            <img className="image-fade-in" src={imageUrl(item.image)} alt={item.name} loading="lazy" decoding="async" onLoad={(event) => { event.currentTarget.classList.add("image-loaded"); setImageLoaded(true); }} onError={(event) => { setImageLoaded(true); handleImageError(event); }} />
          </div>
          <div className="product-modal-copy">
            {!confirming ? <>
              <span className="eyebrow eyebrow-dark">{item.category}</span>
              <h2 id="product-modal-title">{item.name}</h2>
              <p>{item.description}</p>
              <div className="modal-price"><PriceTag price={item.price} finalPrice={item.finalPrice} hasDiscount={item.hasDiscount} discountLabel={item.discountLabel} savedAmount={item.savedAmount} /> <span>Freshly made, just for you.</span></div>
              {orderMethod === "online" && !changingTable
                ? <div className="product-table-chip"><span><MapPin size={15} /> Order method <strong>Online delivery</strong><Check size={14} /></span>{allowDelivery && <button type="button" onClick={() => setChangingTable(true)}>Change</button>}</div>
                : tableNumber && !changingTable
                  ? <div className="product-table-chip"><span><Table2 size={15} /> Ordering at <strong>Table {tableNumber}</strong><Check size={14} /></span>{allowDelivery && <button type="button" onClick={() => setChangingTable(true)}>Change</button>}</div>
                  : <label className="product-table-label">{allowDelivery ? "Choose order method or table" : "Select your table"}
                    <select aria-label={allowDelivery ? "Choose order method or table" : "Select your table"} value={orderMethod === "online" ? "online" : tableNumber} onChange={(event) => {
                      if (event.target.value === "online" && allowDelivery) {
                        onOrderMethodChange("online");
                        setChangingTable(false);
                      } else {
                        onTableChange(event.target.value);
                        setChangingTable(false);
                      }
                    }}>
                      <option value="">Choose your table before adding</option>
                      {allowDelivery && <option value="online">Online delivery</option>}
                      {tables.map((table) => <option key={table.id} value={table.table_number}>Table {table.table_number}</option>)}
                    </select>
                  </label>}
              <div className="product-modal-quantity-row">
                <div className="product-modal-quantity" aria-label="Quantity">
                  <button type="button" onClick={() => setQuantity((value) => Math.max(1, value - 1))} aria-label="Decrease quantity"><Minus size={17} /></button>
                  <output aria-live="polite">{quantity}</output>
                  <button type="button" onClick={() => setQuantity((value) => Math.min(25, value + 1))} aria-label="Increase quantity"><Plus size={17} /></button>
                </div>
                <strong className="product-modal-line-total">{money(currentPrice * quantity)}</strong>
              </div>
              <button type="button" className="product-note-toggle" aria-expanded={noteExpanded} onClick={() => setNoteExpanded((value) => !value)}>
                {noteExpanded ? <ChevronDown size={16} /> : <Plus size={16} />}
                {note ? "Edit special instructions" : "Add a note"}
                <span>OPTIONAL</span>
              </button>
              {noteExpanded && <label className="product-note-label" htmlFor="product-special-instructions">
                <span className="visually-hidden">Special instructions</span>
                <textarea id="product-special-instructions" value={note} onChange={(event) => setNote(event.target.value)} onFocus={revealFocusedInput} maxLength={300} rows={2} placeholder="Any preferences for this item?" />
              </label>}
              {orderMethod === "dine_in" && !tableNumber && <small className="product-table-hint">Please choose a table before adding this item.</small>}
            </> : <div className="product-order-confirmation">
              <span className="eyebrow eyebrow-dark">ORDER SUMMARY</span>
              <h2 id="product-modal-title">Almost yours.</h2>
              <div className="product-summary-card">
                <img src={imageUrl(item.image)} alt="" loading="lazy" decoding="async" onError={handleImageError} />
                <div><strong>{item.name} × {quantity}</strong><PriceTag price={item.price} finalPrice={item.finalPrice} hasDiscount={item.hasDiscount} discountLabel={item.discountLabel} savedAmount={item.savedAmount} /></div>
                <strong className="product-summary-price">{money(currentPrice * quantity)}</strong>
              </div>
              <div className="product-order-type"><span>Order type</span><strong>{orderMethod === "online" ? "Online delivery" : `Table ${tableNumber}`}</strong></div>
              {note.trim() && <p className="product-summary-note">Note: {note.trim()}</p>}
              <button type="button" className="product-coupon-toggle" aria-expanded={couponExpanded} onClick={() => setCouponExpanded((value) => !value)}>
                <BadgePercent size={15} /> {appliedCoupon ? `${appliedCoupon.code} applied · ${appliedCoupon.discountPercent}% off` : "Have a coupon?"}
                <ChevronDown size={15} />
              </button>
              {couponExpanded && <form className="product-coupon" onSubmit={(event) => { void applyCoupon(event); }}>
                <label className="visually-hidden" htmlFor="direct-order-coupon">Coupon code</label>
                <div className="product-coupon-entry">
                  <input id="direct-order-coupon" value={couponInput} disabled={Boolean(appliedCoupon) || applyingCoupon} onFocus={revealFocusedInput} onChange={(event) => { setCouponInput(event.target.value.toUpperCase()); setCouponError(""); }} placeholder="Enter code" maxLength={30} autoComplete="off" />
                  {appliedCoupon
                    ? <button type="button" className="product-coupon-remove" onClick={() => { setAppliedCoupon(null); setCouponInput(""); setCouponError(""); }}>Remove</button>
                    : <button type="submit" disabled={!couponInput.trim() || applyingCoupon}>{applyingCoupon ? "Checking…" : "Apply"}</button>}
                </div>
                {appliedCoupon && <small className="product-coupon-success" role="status">{appliedCoupon.code} · {appliedCoupon.discountPercent}% off · Save {money(couponDiscount)}</small>}
                {couponError && <small className="product-coupon-error" role="alert">{couponError}</small>}
              </form>}
              <div className="product-confirmation-total"><span>Total</span><strong>{money(total)}</strong></div>
              {orderError && <p className="inline-error" role="alert">{orderError}</p>}
            </div>}
          </div>
        </div>
        <div className={`product-modal-footer ${confirming ? "product-modal-footer-confirming" : ""}`}>
          {!confirming ? <div className="product-modal-footer-actions">
            <button className="button button-dark product-modal-add" disabled={orderMethod === "dine_in" && !tableNumber} onClick={() => setConfirming(true)}>
              Order Now · {money(currentPrice * quantity)} <ArrowRight size={16} />
            </button>
            <button className="button product-modal-add-secondary" disabled={orderMethod === "dine_in" && !tableNumber} onClick={() => onAdd(quantity, note)}>
              Add to Bag · {money(currentPrice * quantity)}
            </button>
          </div> : <div className="product-modal-confirm-actions">
            <button className="button button-dark product-modal-add" disabled={placing || applyingCoupon || (orderMethod === "dine_in" && !tableNumber)} onClick={() => void onOrderNow(quantity, note, appliedCoupon?.code || "")}>
              {placing ? <><span className="button-spinner" /> Placing order…</> : orderMethod === "online" ? <>Continue to delivery details · {money(total)} <ArrowRight size={16} /></> : <>Confirm order · {money(total)} <ArrowRight size={16} /></>}
            </button>
            <button type="button" className="product-modal-back" disabled={placing} onClick={() => setConfirming(false)}><ChevronLeft size={16} /> Back</button>
          </div>}
        </div>
      </div>
    </div>
  );
}

function TableChatWidget({ tableNumber, notify }: { tableNumber: string; notify: (message: string, tone?: "success" | "error") => void }) {
  const [open, setOpen] = useState(false);
  const [panelMounted, setPanelMounted] = useState(false);
  const [session, setSession] = useState<TableMessageSession | null>(null);
  const [messages, setMessages] = useState<OrderMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [unread, setUnread] = useState(false);
  const dialogRef = useRef<HTMLElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const messageInputRef = useRef<HTMLTextAreaElement | null>(null);
  const closeTimeoutRef = useRef<number | null>(null);

  const closePanel = useCallback(() => {
    setOpen(false);
    triggerRef.current?.focus();
    if (closeTimeoutRef.current !== null) window.clearTimeout(closeTimeoutRef.current);
    const delay = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 150;
    closeTimeoutRef.current = window.setTimeout(() => {
      setPanelMounted(false);
      closeTimeoutRef.current = null;
    }, delay);
  }, []);

  useEffect(() => () => {
    if (closeTimeoutRef.current !== null) window.clearTimeout(closeTimeoutRef.current);
  }, []);

  useEffect(() => {
    if (!open || session) return;
    let active = true;
    setLoading(true);
    setError("");
    api<TableMessageSession>("/api/table-messages/session", json("POST", { tableNumber }))
      .then((nextSession) => { if (active) setSession(nextSession); })
      .catch((cause) => { if (active) setError(cause instanceof Error ? cause.message : "Unable to start a table conversation."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [open, session, tableNumber]);

  useEffect(() => {
    if (!session) return;
    try {
      return subscribeToBroadcast(session.replyTopic, "table-reply", (payload) => {
        const message = parseOrderMessage(payload);
        if (!message || message.sender !== "admin"
          || message.tableNumber !== tableNumber
          || message.conversationId !== session.conversationId) return;
        setMessages((currentMessages) => currentMessages.some((current) => current.id === message.id)
          ? currentMessages
          : [...currentMessages, message].slice(-100));
        if (!open) {
          setUnread(true);
          notify("The cafe replied to your table message.");
        }
        setError("");
      }, () => setError("Live messaging disconnected. Please try again shortly."));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to connect to live messages.");
    }
  }, [session, tableNumber, open, notify]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)
        || dialogRef.current?.contains(target)
        || triggerRef.current?.contains(target)) return;
      closePanel();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closePanel();
      }
    };
    messageInputRef.current?.focus();
    document.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, closePanel]);

  useEffect(() => {
    const textarea = messageInputRef.current;
    if (!textarea) return;
    textarea.style.height = "auto";
    textarea.style.height = `${Math.min(textarea.scrollHeight, 112)}px`;
  }, [draft, open]);

  const send = async (event: React.FormEvent) => {
    event.preventDefault();
    const content = draft.trim();
    if (!session || !content || sending) return;
    setSending(true);
    setError("");
    try {
      const message = await api<OrderMessage>("/api/table-messages", json("POST", {
        tableNumber, conversationId: session.conversationId, content,
      }));
      setMessages((currentMessages) => currentMessages.some((current) => current.id === message.id)
        ? currentMessages
        : [...currentMessages, message].slice(-100));
      setDraft("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to send your message.");
    } finally {
      setSending(false);
    }
  };

  return <>
    {panelMounted && <div className="table-chat-backdrop" aria-hidden="true" />}
    <button ref={triggerRef} className={`table-chat-trigger ${unread ? "table-chat-unread" : ""}`} type="button" onClick={() => {
      if (open) closePanel();
      else {
        if (closeTimeoutRef.current !== null) window.clearTimeout(closeTimeoutRef.current);
        closeTimeoutRef.current = null;
        setPanelMounted(true);
        setOpen(true);
        setUnread(false);
      }
    }} aria-label={open ? "Close Message us panel" : unread ? `Open new message from the cafe for Table ${tableNumber}` : `Message the cafe from Table ${tableNumber}`} aria-expanded={open} aria-controls="table-chat-panel">
      <span className="table-chat-trigger-icon"><Coffee size={21} /></span><span className="table-chat-trigger-label">Message us</span>{unread && <i aria-hidden="true" />}
    </button>
    {panelMounted && <div className="table-chat-panel-layer">
      <section id="table-chat-panel" ref={dialogRef} className={`table-chat-modal ${open ? "table-chat-modal-open" : "table-chat-modal-closing"}`} role="dialog" aria-modal="false" aria-label="Message the cafe" aria-labelledby="table-chat-title" aria-hidden={!open} inert={!open}>
        <div className="table-chat-panel-heading">
          <span className="table-chat-brand-icon"><Coffee size={20} /></span>
          <div><span className="table-chat-panel-kicker">SHAHI CAFE · TABLE {tableNumber}</span><h2 id="table-chat-title">A warm welcome.</h2></div>
          <button className="table-chat-close" type="button" onClick={closePanel} aria-label="Close table messages"><X size={18} /></button>
        </div>
        <p className="table-chat-note">Need a hand? Send us a note — our cafe team is right here.</p>
        <div className="table-chat-live-line"><span /> Direct line to our team</div>
        {loading && <p className="conversation-loading" role="status">Opening your table conversation…</p>}
        <ConversationMessages messages={messages} viewer="customer" emptyMessage="No messages yet. Send us a note and our team will be with you soon." />
        <form className="order-message-form table-chat-compose" onSubmit={send}>
          <label className="visually-hidden" htmlFor="table-chat-message">Your message</label>
          <textarea ref={messageInputRef} id="table-chat-message" rows={1} value={draft} maxLength={1000} readOnly={!session || loading} onChange={(event) => setDraft(event.target.value)} placeholder="Write your message…" />
          <button type="submit" className="admin-action-button" aria-label="Send message" disabled={!session || loading || sending || !draft.trim()}>{sending ? <span className="button-spinner" /> : <Send size={17} />}</button>
        </form>
        {error && <p className="order-message-error" role="alert">{error}</p>}
        <div className="table-chat-panel-footnote"><Coffee size={13} /> Thoughtful service, just a message away.</div>
      </section>
    </div>}
  </>;
}

function OrderStatusModal({ orderId, accessToken, tableNumber, order, statusError, onClose }: {
  orderId: string; accessToken: string; tableNumber: string; order: CustomerOrderStatus | null; statusError: string; onClose: () => void;
}) {
  const [messages, setMessages] = useState<OrderMessage[]>(() => getTransientOrderMessages(orderId));
  const [messageDraft, setMessageDraft] = useState("");
  const [messageError, setMessageError] = useState("");
  const [sending, setSending] = useState(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const current = order?.status === "Cancelled" ? 0 : Math.max(0, Math.min(4, orderStatuses.indexOf(order?.status || "New Order")));
  const shownStatus = order?.status === "New Order" ? "Pending" : order?.status || "Loading order status…";
  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeButtonRef.current?.focus();
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const focusable = dialogRef.current?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      if (!focusable?.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", handleKeyDown);
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, []);
  useEffect(() => {
    if (!order?.messageTopic) return;
    try {
      return subscribeToBroadcast(order.messageTopic, "order-message", (payload) => {
        const message = parseOrderMessage(payload);
        if (!message) return;
        setMessages(appendTransientOrderMessage(orderId, message));
        setMessageError("");
      }, () => setMessageError("Live messaging disconnected. Please try again shortly."));
    } catch (error) {
      setMessageError(error instanceof Error ? error.message : "Unable to connect to live messages.");
    }
  }, [order?.messageTopic]);
  const sendMessage = async (event: React.FormEvent) => {
    event.preventDefault();
    const content = messageDraft.trim();
    if (!content || sending) return;
    setSending(true);
    setMessageError("");
    try {
      const message = await api<OrderMessage>(`/api/orders/${orderId}/messages`, {
        ...json("POST", { content }),
        headers: orderAuthHeaders(accessToken),
      });
      setMessages(appendTransientOrderMessage(orderId, message));
      setMessageDraft("");
    } catch (error) {
      setMessageError(error instanceof Error ? error.message : "Unable to send your message.");
    } finally {
      setSending(false);
    }
  };
  return <div className="overlay modal-overlay order-status-overlay" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
    <div ref={dialogRef} className="status-modal order-status-modal" role="dialog" aria-modal="true" aria-labelledby="order-status-title">
      <button ref={closeButtonRef} className="modal-close" onClick={onClose} aria-label="Close order status"><X /></button>
      <div className="order-status-heading">
        <span className="eyebrow eyebrow-dark">YOUR SHAHI CAFE ORDER</span>
        <h2 id="order-status-title">Order {displayOrderNumber(orderId)}</h2>
        <p>{order?.orderType === "online" ? "Online delivery" : tableNumber ? `Table ${tableNumber}` : "Table details loading"}</p>
      </div>
      <div className="order-status-summary">
        <span className={`order-status-badge ${isTerminalOrderStatus(order?.status) ? "order-status-terminal" : ""}`} aria-live="polite">{shownStatus}</span>
        {statusError && <p className="order-status-error" role="alert">{statusError} We’ll retry automatically.</p>}
        <div className="order-progress" role="progressbar" aria-label="Order progress" aria-valuemin={0} aria-valuemax={4} aria-valuenow={current}>
          <span style={{ width: `${(current / 4) * 100}%` }} />
        </div>
        <div className="order-progress-labels"><span>Pending</span><span>Preparing</span><span>Ready</span></div>
      </div>
      {order?.items?.length ? <section className="customer-order-items" aria-label="Order items and prices">
        <h3>Your order</h3>
        {order.items.map((item, index) => <div key={`${item.name}-${index}`}>
          <span>{item.name} × {item.quantity}{item.discountLabel && <small>{item.discountLabel}</small>}</span>
          <PriceTag price={item.originalPrice} finalPrice={item.chargedPrice} hasDiscount={item.chargedPrice < item.originalPrice} discountLabel={item.discountLabel} savedAmount={item.originalPrice - item.chargedPrice} />
        </div>)}
      </section> : null}
      <section className="order-conversation" aria-label="Messages with the cafe">
        <div className="order-conversation-heading"><h3>Message the cafe</h3><span>We’re here to help</span></div>
        <ConversationMessages messages={messages} viewer="customer" />
        <form className="order-message-form" onSubmit={sendMessage}>
          <label className="visually-hidden" htmlFor="customer-order-message">Your message</label>
          <textarea id="customer-order-message" value={messageDraft} maxLength={1000} onChange={(event) => setMessageDraft(event.target.value)} placeholder="Ask us about your order…" />
          <button type="submit" aria-label={sending ? "Sending message" : "Send message"} disabled={sending || !messageDraft.trim()}>
            {sending ? <span className="button-spinner" /> : <Send size={16} />}
          </button>
        </form>
        {messageError && <p className="order-message-error" role="alert">{messageError}</p>}
      </section>
    </div>
  </div>;
}

function OrderStatusHistory({ history }: { history: OrderStatusEvent[] }) {
  return <section className="order-status-history" aria-label="Order status history"><h3>Status updates</h3>{history.length ? <ol>{history.map((event, index) => <li key={`${event.changedAt}-${index}`}><strong>{event.status}</strong><time>{formatOrderTimestamp(event.changedAt)}</time></li>)}</ol> : <p>Earlier status timestamps are unavailable. New updates will appear here.</p>}</section>;
}

function ConversationMessages({ messages, viewer, emptyMessage = "Messages about this order will appear here." }: { messages: OrderMessage[]; viewer: "customer" | "admin"; emptyMessage?: string }) {
  if (!messages.length) return <p className="conversation-empty">{emptyMessage}</p>;
  return <div className="conversation-messages" aria-live="polite">{messages.map((message) => <article className={`conversation-message ${message.sender === viewer ? "conversation-message-own" : ""}`} key={message.id}><div><strong>{message.sender === "admin" ? "SHAHI CAFE" : viewer === "customer" ? "You" : "Guest"}</strong><time>{formatOrderTimestamp(message.createdAt)}</time></div><p>{message.content}</p></article>)}</div>;
}

function ReviewCard({ review }: { review: CustomerReview }) {
  return <article className="review-card"><div className="review-stars">{Array.from({ length: 5 }, (_, i) => <Star size={14} fill={i < review.rating ? "currentColor" : "none"} key={i} />)}</div><p>“{review.content}”</p><div className="review-author"><span>{review.customerName.split(" ").map((word) => word[0]).join("")}</span><div><strong>{review.customerName}</strong><small>{review.itemName}</small></div></div></article>;
}

function MapPinIcon() {
  return <span className="pin-shape">⌖</span>;
}

function AdminLogin({ notify, onLogin, onHome }: { notify: (message: string, tone?: "success" | "error") => void; onLogin: (email: string) => void; onHome: () => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const login = async (event: React.FormEvent) => {
    event.preventDefault();
    setSubmitting(true);
    try {
      const result = await api<{ email: string }>("/api/admin/login", json("POST", { email, password }));
      onLogin(result.email);
    } catch (error) {
      notify(error instanceof Error ? error.message : "Unable to sign in.", "error");
    } finally {
      setSubmitting(false);
    }
  };
  return <div className="admin-login-screen"><button className="login-back" onClick={onHome}><ChevronLeft size={17} /> Back to the cafe</button><form className="login-card" onSubmit={login}><img src="/logo.png" alt="SHAHI CAFE" /><span className="eyebrow eyebrow-dark">THE BACK OF HOUSE</span><h1>Welcome back.</h1><p>Sign in to take care of today.</p><label>Email address<input type="email" autoComplete="username" required value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@shahicafe.com" /></label><label>Password<input type="password" autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Your password" /></label><button className="button button-dark login-submit" disabled={submitting}>{submitting ? <span className="button-spinner" /> : <>Sign in securely <ArrowRight size={16} /></>}</button><small>Secure, staff-only access to SHAHI CAFE.</small></form><span className="login-footer">SHAHI CAFE · DHAKA</span></div>;
}

function AdminDashboard({ email, menuCategories, refreshMenuCategories, notify, onLogout }: {
  email: string; menuCategories: MenuCategory[]; refreshMenuCategories: () => Promise<MenuCategory[]>;
  notify: (message: string, tone?: "success" | "error") => void; onLogout: () => void;
}) {
  const [section, setSection] = useState("Overview");
  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [menu, setMenu] = useState<MenuItem[]>([]);
  const [tables, setTables] = useState<CafeTable[]>([]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [coupons, setCoupons] = useState<Coupon[]>([]);
  const [search, setSearch] = useState("");
  const [menuModal, setMenuModal] = useState<MenuItem | "new" | null>(null);
  const [categoryManagerOpen, setCategoryManagerOpen] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [couponModal, setCouponModal] = useState<Coupon | "new" | null>(null);
  const [expenseModal, setExpenseModal] = useState(false);
  const [busy, setBusy] = useState(true);
  const [messageChannels, setMessageChannels] = useState<TableMessageChannels | null>(null);
  const [unreadOrderMessages, setUnreadOrderMessages] = useState<Set<string>>(new Set());
  const openMessageOrder = useRef<string | null>(null);
  const lastOrder = useRef("");
  const menuItemTriggerRef = useRef<HTMLElement | null>(null);
  const mobileNavToggleRef = useRef<HTMLButtonElement | null>(null);
  const mobileNavRef = useRef<HTMLElement | null>(null);
  const closeCategoryManager = useCallback(() => setCategoryManagerOpen(false), []);

  useEffect(() => {
    document.title = `${section} · Back Office | SHAHI CAFE`;
  }, [section]);

  useEffect(() => {
    if (!mobileNavOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const focusFrame = window.requestAnimationFrame(() => mobileNavRef.current?.querySelector<HTMLButtonElement>("button")?.focus());
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setMobileNavOpen(false);
      mobileNavToggleRef.current?.focus();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      window.cancelAnimationFrame(focusFrame);
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [mobileNavOpen]);

  useEffect(() => {
    mobileNavRef.current?.querySelector<HTMLButtonElement>(".admin-nav-active")?.scrollIntoView({ block: "nearest" });
  }, [section]);

  const loadDashboard = useCallback(async (silent = false) => {
    try {
      const data = await api<DashboardData>("/api/admin/dashboard");
      if (lastOrder.current && data.recentOrders[0]?.id !== lastOrder.current && data.recentOrders[0]?.status === "New Order") {
        notify(data.recentOrders[0].orderType === "online"
          ? "New online delivery order"
          : `New order · Table ${data.recentOrders[0].tableNumber}`);
      }
      if (data.recentOrders[0]?.id) lastOrder.current = data.recentOrders[0].id;
      setDashboard(data);
    } catch (error) {
      if (!silent) notify(error instanceof Error ? error.message : "Unable to load dashboard.", "error");
    } finally {
      setBusy(false);
    }
  }, [notify]);

  const loadAdminData = useCallback(async () => {
    try {
      const [menuData, tableData, expenseData, couponData] = await Promise.all([
        api<MenuItem[]>("/api/admin/menu"), api<CafeTable[]>("/api/admin/tables"), api<Expense[]>("/api/admin/expenses"), api<Coupon[]>("/api/admin/coupons"),
      ]);
      setMenu(menuData);
      setTables(tableData);
      setExpenses(expenseData);
      setCoupons(couponData);
    } catch (error) {
      notify(error instanceof Error ? error.message : "Unable to load management data.", "error");
    }
  }, [notify]);

  useEffect(() => {
    loadDashboard();
    loadAdminData();
    const timer = window.setInterval(() => loadDashboard(true), 5000);
    return () => window.clearInterval(timer);
  }, [loadDashboard, loadAdminData]);

  useEffect(() => {
    let active = true;
    api<TableMessageChannels>("/api/admin/message-channels")
      .then((channels) => { if (active) setMessageChannels(channels); })
      .catch((error) => { if (active) notify(error instanceof Error ? error.message : "Unable to connect to live messages.", "error"); });
    return () => { active = false; };
  }, [notify]);

  useEffect(() => {
    if (!messageChannels?.orderTopic) return;
    try {
      return subscribeToBroadcast(messageChannels.orderTopic, "order-message-notification", (payload) => {
        const message = parseOrderMessage(payload);
        if (!message || typeof message.orderId !== "string" || message.sender !== "customer") return;
        appendTransientOrderMessage(message.orderId, message);
        const orderId = message.orderId;
        if (openMessageOrder.current !== orderId) {
          setUnreadOrderMessages((current) => new Set(current).add(orderId));
        }
        notify(`New customer message for ${displayOrderNumber(orderId)}.`);
      }, () => notify("Order message notifications disconnected.", "error"));
    } catch (error) {
      notify(error instanceof Error ? error.message : "Unable to connect to order message notifications.", "error");
    }
  }, [messageChannels?.orderTopic, notify]);

  const markOrderMessagesRead = (orderId: string) => {
    setUnreadOrderMessages((current) => {
      const next = new Set(current);
      next.delete(orderId);
      return next;
    });
  };
  const changeStatus = async (order: Order, status: string) => {
    try {
      await api(`/api/admin/orders/${order.id}`, json("PATCH", { status }));
      await loadDashboard(true);
      notify(`${displayOrderNumber(order.id)} moved to ${status.toLowerCase()}.`);
    } catch (error) {
      notify(error instanceof Error ? error.message : "Unable to update order.", "error");
    }
  };
  const handleLogout = async () => {
    try {
      await api("/api/admin/logout", json("POST"));
      onLogout();
    } catch (error) {
      notify(error instanceof Error ? error.message : "Unable to sign out.", "error");
    }
  };
  const switchSection = (next: string) => {
    if (next !== "Orders") openMessageOrder.current = null;
    setSection(next);
    if (mobileNavOpen) mobileNavToggleRef.current?.focus();
    setMobileNavOpen(false);
    if (["Menu", "Tables", "Finance", "Offers"].includes(next)) loadAdminData();
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  return <div className="admin-shell">
    {mobileNavOpen && <button className="admin-mobile-nav-backdrop" type="button" aria-label="Close admin navigation" onClick={() => { setMobileNavOpen(false); mobileNavToggleRef.current?.focus(); }} />}
    <aside id="admin-navigation" ref={mobileNavRef} className={`admin-sidebar ${mobileNavOpen ? "admin-sidebar-open" : ""}`} role={mobileNavOpen ? "dialog" : undefined} aria-modal={mobileNavOpen || undefined} aria-labelledby={mobileNavOpen ? "admin-navigation-title" : undefined}>
      <div className="admin-sidebar-top">
        <div className="admin-brand"><img src="/logo.png" alt="SHAHI CAFE" /><span id="admin-navigation-title">BACK OFFICE<small>CAFE MANAGEMENT</small></span></div>
        <div className="admin-workspace"><span className="online-dot" />CAFE WORKSPACE <ChevronDown size={14} /></div>
      </div>
      <div className="admin-sidebar-scroll">
        <span className="sidebar-label">WORKSPACE</span>
        <nav className="admin-nav">
          <AdminNavButton icon={<LayoutDashboard size={17} />} label="Overview" active={section === "Overview"} onClick={() => switchSection("Overview")} />
          <AdminNavButton icon={<ShoppingCart size={17} />} label="Orders" badge={dashboard?.pending || 0} active={section === "Orders"} onClick={() => switchSection("Orders")} />
          <AdminNavButton icon={<FileText size={17} />} label="Bills" active={section === "Bills"} onClick={() => switchSection("Bills")} />
          <AdminNavButton icon={<UtensilsCrossed size={17} />} label="Menu" active={section === "Menu"} onClick={() => switchSection("Menu")} />
          <AdminNavButton icon={<Table2 size={17} />} label="Tables & QR" active={section === "Tables"} onClick={() => switchSection("Tables")} />
          <AdminNavButton icon={<BadgePercent size={17} />} label="Offers" active={section === "Offers"} onClick={() => switchSection("Offers")} />
          <AdminNavButton icon={<Banknote size={17} />} label="Finance" active={section === "Finance"} onClick={() => switchSection("Finance")} />
          <AdminNavButton icon={<Database size={17} />} label="Data Exports" active={section === "Data Exports"} onClick={() => switchSection("Data Exports")} />
          <AdminNavButton icon={<Star size={17} />} label="Reviews" active={section === "Reviews"} onClick={() => switchSection("Reviews")} />
          <AdminNavButton icon={<Settings2 size={17} />} label="Website Settings" active={section === "Website Settings"} onClick={() => switchSection("Website Settings")} />
        </nav>
        <div className="sidebar-note"><span><Sparkles size={15} /></span><strong>A small reminder</strong><p>Great hospitality is in all the little things.</p></div>
      </div>
      <div className="admin-profile"><span className="profile-avatar">{email.slice(0, 1).toUpperCase()}</span><div><strong>{email.split("@")[0]}</strong><small>Administrator</small></div><button onClick={handleLogout} title="Sign out" aria-label="Sign out"><LogOut size={17} /></button></div>
    </aside>
    <main className="admin-main">
      <header className="admin-topbar"><button ref={mobileNavToggleRef} className="admin-mobile-menu-toggle" type="button" aria-label="Open admin navigation" aria-expanded={mobileNavOpen} aria-controls="admin-navigation" onClick={() => setMobileNavOpen((open) => !open)}><Menu size={19} /></button><div className="admin-crumb">SHAHI CAFE <ChevronRight size={13} /> <strong>{section}</strong></div><div className="admin-top-actions"><span className="live-status"><span /> LIVE</span><span className="admin-date">{new Date().toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })}</span><span className="admin-user-mini">{email.split("@")[0]}</span></div></header>
      <div className="admin-content">
        {section === "Overview" && <OverviewSection dashboard={dashboard} busy={busy} onOrders={() => switchSection("Orders")} onStatus={changeStatus} />}
        {section === "Orders" && <OrdersSection
          orders={(dashboard?.recentOrders || []).map((order) => ({ ...order, hasUnreadMessages: unreadOrderMessages.has(order.id) }))}
          onStatus={changeStatus}
          notify={notify}
          orderMessageTopic={messageChannels?.orderTopic || ""}
          onConversationChange={(orderId) => { openMessageOrder.current = orderId; if (orderId) markOrderMessagesRead(orderId); }}
        />}
        {section === "Menu" && <MenuManagement
          menu={menu}
          categories={menuCategories}
          search={search}
          onSearch={setSearch}
          onNew={(trigger) => { menuItemTriggerRef.current = trigger; setMenuModal("new"); }}
          onEdit={(item, trigger) => { menuItemTriggerRef.current = trigger; setMenuModal(item); }}
          onManageCategories={() => setCategoryManagerOpen(true)}
          onRefresh={loadAdminData}
          refreshCategories={refreshMenuCategories}
          notify={notify}
        />}
        {section === "Tables" && <TablesManagement tables={tables} onRefresh={loadAdminData} notify={notify} />}
        {section === "Offers" && <CouponManagement coupons={coupons} onNew={() => setCouponModal("new")} onEdit={setCouponModal} onRefresh={loadAdminData} notify={notify} />}
        {section === "Finance" && <FinanceManagement expenses={expenses} onNewExpense={() => setExpenseModal(true)} onRefresh={loadAdminData} notify={notify} />}
        {section === "Bills" && <BillsManagement notify={notify} />}
        {section === "Data Exports" && <DataExportCenter />}
        {section === "Reviews" && <ReviewManagement notify={notify} />}
        {section === "Website Settings" && <WebsiteSettingsManagement notify={notify} />}
      </div>
      <TableChatInbox topic={messageChannels?.tableTopic || ""} notify={notify} visible={section === "Orders"} />
    </main>
    {menuModal && <MenuItemModal
      item={menuModal === "new" ? null : menuModal}
      categories={menuCategories}
      refreshCategories={refreshMenuCategories}
      returnFocusRef={menuItemTriggerRef}
      onClose={() => setMenuModal(null)}
      onSaved={async () => { setMenuModal(null); await loadAdminData(); await refreshMenuCategories(); notify("Menu saved. It’s live on the customer menu."); }}
      notify={notify}
    />}
    {categoryManagerOpen && <MenuCategoryManager categories={menuCategories} refreshCategories={refreshMenuCategories} notify={notify} onClose={closeCategoryManager} />}
    {couponModal && <CouponModal coupon={couponModal === "new" ? null : couponModal} onClose={() => setCouponModal(null)} onSaved={async () => { setCouponModal(null); await loadAdminData(); notify("Offer saved."); }} notify={notify} />}
    {expenseModal && <ExpenseModal onClose={() => setExpenseModal(false)} onSaved={async () => { setExpenseModal(false); await loadAdminData(); notify("Expense recorded."); }} notify={notify} />}
  </div>;
}

function AdminNavButton({ icon, label, active, badge, onClick }: { icon: React.ReactNode; label: string; active: boolean; badge?: number; onClick: () => void }) {
  return <button className={`admin-nav-button ${active ? "admin-nav-active" : ""}`} aria-label={label} aria-current={active ? "page" : undefined} title={label} onClick={onClick}>{icon}<span>{label}</span>{Boolean(badge) && <b>{badge}</b>}</button>;
}

function OverviewSection({ dashboard, busy, onOrders, onStatus }: { dashboard: DashboardData | null; busy: boolean; onOrders: () => void; onStatus: (order: Order, status: string) => void }) {
  const greeting = new Date().getHours() < 12 ? "Good morning" : new Date().getHours() < 17 ? "Good afternoon" : "Good evening";
  const weekday = new Date().toLocaleDateString("en-BD", { weekday: "long" }).toUpperCase();
  const statCards = [
    { label: "CONFIRMED ORDER VALUE", value: money(dashboard?.confirmedOrderValue || 0), icon: <Banknote />, change: "Payment not verified", tone: "gold" },
    { label: "TODAY’S ORDERS", value: dashboard?.orders || 0, icon: <ShoppingBag />, change: "Orders received", tone: "green" },
    { label: "NEEDS YOUR EYES", value: dashboard?.pending || 0, icon: <Clock3 />, change: "Open orders", tone: "amber" },
    { label: "TODAY’S EXPENSES", value: money(dashboard?.expenses || 0), icon: <ArrowDownRight />, change: "Recorded today", tone: "amber" },
    { label: "SALES LESS EXPENSES", value: money(dashboard?.salesLessExpenses || 0), icon: <TrendingUp />, change: "Not net profit", tone: "violet" },
    { label: "ACTIVE TABLES", value: dashboard?.activeTables || 0, icon: <Table2 />, change: "Ready for guests", tone: "green" },
  ];
  return <div className="admin-page">
    <div className="admin-page-heading"><div><span className="eyebrow">{weekday} · A FRESH START</span><h1>{greeting}<span>,</span> team.</h1><p>Here’s the shape of your cafe today.</p></div><div className="admin-heading-actions"><span className="sync-chip"><span /> Updates every 5 sec</span><button className="admin-action-button" onClick={onOrders}><ShoppingCart size={15} /> View orders <ArrowRight size={15} /></button></div></div>
    <div className="stat-grid">{statCards.map((card) => <div className="stat-card" key={card.label}><div className="stat-top"><span>{card.label}</span><span className={`stat-icon stat-${card.tone}`}>{card.icon}</span></div><strong>{busy ? "—" : card.value}</strong><small>{card.change}</small></div>)}</div>
    <div className="overview-grid">
      <section className="admin-panel sales-panel"><div className="panel-heading"><div><span className="panel-kicker">THE BIG PICTURE</span><h2>Confirmed order value</h2></div><span className="period-chip">LAST 7 DAYS <ChevronDown size={13} /></span></div><SalesChart sales={dashboard?.sales || []} /><div className="chart-foot"><span><i className="legend-dot" /> Daily confirmed order value</span><strong>{money((dashboard?.sales || []).reduce((total, point) => total + point.confirmedOrderValue, 0))}<small> · this week</small></strong></div></section>
      <section className="admin-panel popular-panel"><div className="panel-heading"><div><span className="panel-kicker">THE CROWD-PLEASERS</span><h2>Most loved</h2></div><span className="popular-icon"><Flame size={16} /></span></div>{dashboard?.popular.length ? <div className="popular-list">{dashboard.popular.map((item, index) => <div className="popular-row" key={item.name}><span className={`popular-rank rank-${index + 1}`}>0{index + 1}</span><span className="popular-name">{item.name}<small>{item.quantity} ordered</small></span><span className="popular-bars"><i style={{ width: `${Math.max(14, (item.quantity / (dashboard.popular[0].quantity || 1)) * 100)}%` }} /></span></div>)}</div> : <EmptyState title="Your next best-seller is brewing" text="Popular orders will appear here." />}</section>
    </div>
    <section className="admin-panel recent-panel"><div className="panel-heading"><div><span className="panel-kicker">FRESH FROM THE FLOOR</span><h2>Recent orders</h2></div><button className="panel-link" onClick={onOrders}>All orders <ArrowRight size={14} /></button></div><OrderTable orders={(dashboard?.recentOrders || []).slice(0, 5)} onStatus={onStatus} compact /></section>
    <div className="dashboard-bottom-note"><span><Sparkles size={16} /></span><p><strong>Taking care of the little things?</strong> You’re making someone’s day, one cup at a time.</p><span className="bottom-note-stars">✳</span></div>
  </div>;
}

function SalesChart({ sales }: { sales: DashboardData["sales"] }) {
  const values = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(Date.now() - (6 - index) * 86400000).toISOString().slice(0, 10);
    return sales.find((sale) => sale.day === date)?.confirmedOrderValue || 0;
  });
  const max = Math.max(...values, 1000);
  const points = values.map((value, index) => `${32 + index * 75},${122 - (value / max) * 92}`).join(" ");
  const labels = Array.from({ length: 7 }, (_, index) => new Date(Date.now() - (6 - index) * 86400000).toLocaleDateString("en-GB", { weekday: "short" }));
  return <div className="chart-wrap"><svg viewBox="0 0 510 150" preserveAspectRatio="none" role="img" aria-label="Daily sales over the last seven days"><defs><linearGradient id="salesFill" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor="#c99b61" stopOpacity=".22" /><stop offset="100%" stopColor="#c99b61" stopOpacity="0" /></linearGradient></defs>{[30, 65, 100, 135].map((y) => <line key={y} x1="25" x2="500" y1={y} y2={y} stroke="#2b292a" strokeDasharray="3 5" />)}<polygon points={`32,136 ${points} 482,136`} fill="url(#salesFill)" /><polyline points={points} fill="none" stroke="#d7ad72" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />{values.map((value, index) => <circle key={index} cx={32 + index * 75} cy={122 - (value / max) * 92} r={index === 6 ? 4 : 2.5} fill={index === 6 ? "#d7ad72" : "#f1e4d1"} stroke="#1b191a" strokeWidth="2" />)}</svg><div className="chart-labels">{labels.map((label, index) => <span className={index === 6 ? "chart-label-today" : ""} key={label}>{label}</span>)}</div></div>;
}

function OrderTable({ orders, onStatus, onMessages, compact = false }: { orders: Order[]; onStatus: (order: Order, status: string) => void; onMessages?: (order: Order) => void; compact?: boolean }) {
  if (!orders.length) return <EmptyState title="No orders just yet" text="When an order comes in, you’ll see it right here." />;
  return <div className="table-scroll"><table className={`orders-table ${compact ? "orders-table-compact" : ""}`}>
    <thead><tr><th>ORDER</th><th>FULFILLMENT</th><th>WHAT THEY ORDERED</th><th>AMOUNT</th><th>TIME</th><th>STATUS</th></tr></thead>
    <tbody>{orders.map((order) => {
      const mapQuery = order.deliveryLatitude !== null && order.deliveryLongitude !== null
        ? `${order.deliveryLatitude},${order.deliveryLongitude}`
        : [order.deliveryAddress, order.deliveryArea].filter(Boolean).join(", ");
      const mapUrl = mapQuery ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(mapQuery)}` : "";
      return <tr key={order.id}>
        <td><strong className="order-id">{displayOrderNumber(order.id)}</strong>{order.customerName && <small className="order-customer">{order.customerName}</small>}
          {onMessages && <button type="button" className={`order-thread-button ${order.hasUnreadMessages ? "order-thread-unread" : ""}`} onClick={() => onMessages(order)} aria-label={order.hasUnreadMessages ? `New customer message for ${displayOrderNumber(order.id)}` : `Open messages for ${displayOrderNumber(order.id)}`}>
            <MessageCircle size={13} /><span aria-live={order.hasUnreadMessages ? "polite" : undefined}>{order.hasUnreadMessages ? "New message" : "Messages"}</span>
          </button>}
        </td>
        <td><span className={`table-number-badge ${order.orderType === "online" ? "online-order-badge" : ""}`}>{order.orderType === "online" ? "Online" : `T${order.tableNumber}`}</span></td>
        <td><span className="ordered-items">{order.items.map((item) => `${item.quantity}× ${item.name}`).join(", ")}</span>
          {order.orderType === "online" && <div className="order-delivery-info">
            {order.customerPhone && <a className="order-delivery-phone" href={`tel:${order.customerPhone}`}><Phone size={12} /> {order.customerPhone}</a>}
            <span><MapPin size={12} /> {order.deliveryArea && <strong>{order.deliveryArea}: </strong>}{order.deliveryAddress || "Address not provided"}</span>
            {mapUrl && <a className="order-map-link" href={mapUrl} target="_blank" rel="noopener noreferrer">Open map <ArrowRight size={11} /></a>}
          </div>}
          {order.instructions && <small className="order-instructions" title={order.instructions}>✦ {order.instructions}</small>}
        </td>
        <td><strong>{money(order.total)}</strong></td>
        <td><span className="order-time">{new Date(order.createdAt + (order.createdAt.includes("Z") ? "" : "Z")).toLocaleTimeString("en-BD", { hour: "2-digit", minute: "2-digit" })}</span></td>
        <td><select className={`status-select status-${order.status.toLowerCase().replaceAll(" ", "-")}`} value={order.status} onChange={(event) => onStatus(order, event.target.value)} aria-label={`Update status for ${displayOrderNumber(order.id)}`}>{orderStatuses.map((status) => <option value={status} key={status}>{status}</option>)}</select></td>
      </tr>;
    })}</tbody>
  </table></div>;
}

type TableConversation = { tableNumber: string; conversationId: string; messages: OrderMessage[]; unreadCount: number };
const tableConversationKey = (tableNumber: string, conversationId: string) => `${tableNumber}:${conversationId}`;

function TableChatInbox({ topic, notify, visible }: {
  topic: string;
  notify: (message: string, tone?: "success" | "error") => void;
  visible: boolean;
}) {
  const [conversations, setConversations] = useState<TableConversation[]>([]);
  const [selectedKey, setSelectedKey] = useState("");
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const selectedKeyRef = useRef("");
  selectedKeyRef.current = selectedKey;

  useEffect(() => {
    if (!topic) return;
    try {
      return subscribeToBroadcast(topic, "table-message", (payload) => {
        const message = parseOrderMessage(payload);
        if (!message || message.sender !== "customer" || !message.tableNumber || !message.conversationId) return;
        const tableNumber = message.tableNumber;
        const conversationId = message.conversationId;
        const key = tableConversationKey(tableNumber, conversationId);
        setConversations((current) => {
          const existing = current.find((conversation) => tableConversationKey(conversation.tableNumber, conversation.conversationId) === key);
          if (existing?.messages.some((currentMessage) => currentMessage.id === message.id)) return current;
          const nextConversation: TableConversation = existing
            ? { ...existing, messages: [...existing.messages, message].slice(-100), unreadCount: selectedKeyRef.current === key ? 0 : existing.unreadCount + 1 }
            : { tableNumber, conversationId, messages: [message], unreadCount: 1 };
          return existing
            ? current.map((conversation) => tableConversationKey(conversation.tableNumber, conversation.conversationId) === key ? nextConversation : conversation)
            : [nextConversation, ...current];
        });
        setSelectedKey((current) => current || key);
        notify(`New message from Table ${tableNumber}.`);
      }, () => notify("Table messages disconnected.", "error"));
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Unable to connect to table messages.", "error");
    }
  }, [topic, notify]);

  const selected = conversations.find((conversation) => tableConversationKey(conversation.tableNumber, conversation.conversationId) === selectedKey);
  const openConversation = (conversation: TableConversation) => {
    const key = tableConversationKey(conversation.tableNumber, conversation.conversationId);
    selectedKeyRef.current = key;
    setSelectedKey(key);
    setConversations((current) => current.map((item) => tableConversationKey(item.tableNumber, item.conversationId) === key ? { ...item, unreadCount: 0 } : item));
  };
  const reply = async (event: React.FormEvent) => {
    event.preventDefault();
    const content = draft.trim();
    if (!selected || !content || sending) return;
    setSending(true);
    setError("");
    try {
      const message = await api<OrderMessage>("/api/admin/table-messages/reply", json("POST", {
        tableNumber: selected.tableNumber, conversationId: selected.conversationId, content,
      }));
      setConversations((current) => current.map((conversation) => tableConversationKey(conversation.tableNumber, conversation.conversationId) === selectedKey
        ? { ...conversation, messages: [...conversation.messages, message].slice(-100) }
        : conversation));
      setDraft("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to send your reply.");
    } finally {
      setSending(false);
    }
  };

  return <section className="admin-panel table-chat-inbox" hidden={!visible} aria-labelledby="table-chat-inbox-title">
    <div className="panel-heading"><div><span className="panel-kicker">GUEST SUPPORT · LIVE ONLY</span><h2 id="table-chat-inbox-title">Table messages</h2></div><span className="sync-chip"><span /> Live</span></div>
    {!conversations.length ? <EmptyState title="No table messages yet" text="Guests can message the cafe from a selected table, even without an order." /> : <div className="table-chat-inbox-grid">
      <nav className="table-chat-conversation-list" aria-label="Table conversations">
        {conversations.map((conversation) => {
          const key = tableConversationKey(conversation.tableNumber, conversation.conversationId);
          return <button type="button" className={selectedKey === key ? "table-chat-conversation-active" : ""} key={key} onClick={() => openConversation(conversation)}>
            <span>Table {conversation.tableNumber}</span><small>{conversation.messages[conversation.messages.length - 1]?.content || "New conversation"}</small>
            {conversation.unreadCount > 0 && <b>{conversation.unreadCount}</b>}
          </button>;
        })}
      </nav>
      {selected && <div className="table-chat-inbox-thread">
        <div className="table-chat-inbox-thread-heading"><strong>Table {selected.tableNumber}</strong><small>Temporary conversation</small></div>
        <ConversationMessages messages={selected.messages} viewer="admin" />
        <form className="order-message-form" onSubmit={reply}>
          <label className="visually-hidden" htmlFor="admin-table-message">Reply to table</label>
          <textarea id="admin-table-message" value={draft} maxLength={1000} onChange={(event) => setDraft(event.target.value)} placeholder="Write a reply…" />
          <button type="submit" className="admin-action-button" disabled={sending || !draft.trim()}>{sending ? <span className="button-spinner" /> : <><Send size={14} /> Send reply</>}</button>
        </form>
        {error && <p className="order-message-error" role="alert">{error}</p>}
      </div>}
    </div>}
  </section>;
}

function OrdersSection({ orders, onStatus, notify, orderMessageTopic, onConversationChange }: {
  orders: Order[];
  onStatus: (order: Order, status: string) => void;
  notify: (message: string, tone?: "success" | "error") => void;
  orderMessageTopic: string;
  onConversationChange: (orderId: string | null) => void;
}) {
  const [filter, setFilter] = useState("All orders");
  const [conversationOrder, setConversationOrder] = useState<Order | null>(null);
  const filtered = filter === "All orders" ? orders : orders.filter((order) => order.status === filter);
  const openConversation = (order: Order) => {
    setConversationOrder(order);
    onConversationChange(order.id);
  };
  return <>
    <div className="admin-page"><div className="admin-page-heading"><div><span className="eyebrow">THE HEART OF THE CAFE</span><h1>Order <em>board.</em></h1><p>Everything that’s cooking, ready to go, or already served.</p></div><span className="live-status live-status-large"><span /> LIVE · REFRESHES EVERY 5 SEC</span></div><div className="order-filter-row">{["All orders", "New Order", "Preparing", "Ready to Serve", "Completed"].map((item) => <button className={filter === item ? "order-filter-active" : ""} key={item} onClick={() => setFilter(item)}>{item}{item === "All orders" && <span>{orders.length}</span>}</button>)}</div><section className="admin-panel full-orders-panel"><div className="panel-heading"><div><span className="panel-kicker">TODAY & RECENT</span><h2>Order queue <small>{filtered.length} orders</small></h2></div><span className="sync-chip"><span /> Live</span></div><OrderTable orders={filtered} onStatus={onStatus} onMessages={openConversation} /></section><p className="orders-footnote"><Bell size={14} /> New orders appear automatically. Select any status to update its progress.</p></div>
    {conversationOrder && <AdminOrderConversationModal order={conversationOrder} orderMessageTopic={orderMessageTopic} onClose={() => { setConversationOrder(null); onConversationChange(null); }} notify={notify} />}
  </>;
}

function AdminOrderConversationModal({ order, orderMessageTopic, onClose, notify }: { order: Order; orderMessageTopic: string; onClose: () => void; notify: (message: string, tone?: "success" | "error") => void }) {
  const [thread, setThread] = useState<OrderThread | null>(null);
  const [messageDraft, setMessageDraft] = useState("");
  const [messageError, setMessageError] = useState("");
  const [sending, setSending] = useState(false);
  useEffect(() => {
    let active = true;
    const loadThread = async () => {
      try {
        const nextThread = await api<OrderThread>(`/api/admin/orders/${order.id}/thread`);
        if (active) {
          setThread({ ...nextThread, messages: getTransientOrderMessages(order.id) });
          setMessageError("");
        }
      } catch (error) {
        if (active) setMessageError(error instanceof Error ? error.message : "Unable to load this conversation.");
      }
    };
    void loadThread();
    return () => {
      active = false;
    };
  }, [order.id]);
  useEffect(() => {
    if (!thread?.messageTopic) return;
    try {
      return subscribeToBroadcast(thread.messageTopic, "order-message", (payload) => {
        const message = parseOrderMessage(payload);
        if (!message) return;
        appendTransientOrderMessage(order.id, message);
        setThread((currentThread) => {
          if (!currentThread || currentThread.messages.some((current) => current.id === message.id)) return currentThread;
          return { ...currentThread, messages: [...currentThread.messages, message].slice(-100) };
        });
        setMessageError("");
      }, () => setMessageError("Live messaging disconnected. Please try again shortly."));
    } catch (error) {
      setMessageError(error instanceof Error ? error.message : "Unable to connect to live messages.");
    }
  }, [thread?.messageTopic]);
  useEffect(() => {
    if (!orderMessageTopic) return;
    try {
      return subscribeToBroadcast(orderMessageTopic, "order-message-notification", (payload) => {
        const message = parseOrderMessage(payload);
        if (!message || message.sender !== "customer" || message.orderId !== order.id) return;
        appendTransientOrderMessage(order.id, message);
        setThread((currentThread) => {
          if (!currentThread || currentThread.messages.some((current) => current.id === message.id)) return currentThread;
          return { ...currentThread, messages: [...currentThread.messages, message].slice(-100) };
        });
      }, () => setMessageError("Live messaging disconnected. Please try again shortly."));
    } catch (error) {
      setMessageError(error instanceof Error ? error.message : "Unable to connect to live messages.");
    }
  }, [order.id, orderMessageTopic]);
  const sendMessage = async (event: React.FormEvent) => {
    event.preventDefault();
    const content = messageDraft.trim();
    if (!content || sending) return;
    setSending(true);
    setMessageError("");
    try {
      const message = await api<OrderMessage>(`/api/admin/orders/${order.id}/messages`, json("POST", { content }));
      appendTransientOrderMessage(order.id, message);
      setThread((currentThread) => currentThread
        ? { ...currentThread, messages: [...currentThread.messages, message].slice(-100) }
        : currentThread);
      setMessageDraft("");
      notify("Reply sent.");
    } catch (error) {
      setMessageError(error instanceof Error ? error.message : "Unable to send your reply.");
    } finally {
      setSending(false);
    }
  };
  return <div className="overlay modal-overlay conversation-overlay"><section className="admin-conversation-modal" role="dialog" aria-modal="true" aria-labelledby="admin-order-thread-title"><button className="modal-close" onClick={onClose} aria-label="Close conversation"><X /></button><span className="eyebrow eyebrow-dark">ORDER SUPPORT</span><h2 id="admin-order-thread-title">Order conversation</h2><p className="admin-conversation-order">{displayOrderNumber(order.id)} · {order.orderType === "online" ? "Online delivery" : `Table ${order.tableNumber}`}{order.customerName && ` · ${order.customerName}`}</p>{thread ? <OrderStatusHistory history={thread.statusHistory} /> : <p className="conversation-loading">Loading status history…</p>}<section className="order-conversation"><h3>Messages</h3><ConversationMessages messages={thread?.messages || []} viewer="admin" /><form className="order-message-form" onSubmit={sendMessage}><label className="visually-hidden" htmlFor="admin-order-message">Your reply</label><textarea id="admin-order-message" value={messageDraft} maxLength={1000} disabled={!thread} onChange={(event) => setMessageDraft(event.target.value)} placeholder="Write a reply…" /><button className="admin-action-button" disabled={!thread || sending || !messageDraft.trim()}><Send size={14} /> {sending ? "Sending…" : "Send reply"}</button></form>{messageError && <p className="order-message-error" role="alert">{messageError}</p>}</section></section></div>;
}

function EmptyState({ title, text }: { title: string; text: string }) {
  return <div className="admin-empty"><span><Coffee size={19} /></span><strong>{title}</strong><p>{text}</p></div>;
}

function MenuManagement({ menu, categories, search, onSearch, onNew, onEdit, onManageCategories, onRefresh, refreshCategories, notify }: {
  menu: MenuItem[]; categories: MenuCategory[]; search: string; onSearch: (value: string) => void;
  onNew: (trigger: HTMLButtonElement) => void; onEdit: (item: MenuItem, trigger: HTMLButtonElement) => void;
  onManageCategories: () => void; onRefresh: () => Promise<void>; refreshCategories: () => Promise<MenuCategory[]>;
  notify: (message: string, tone?: "success" | "error") => void;
}) {
  const [categoryFilter, setCategoryFilter] = useState("All");
  useEffect(() => {
    if (categoryFilter !== "All" && !categories.some((category) => category.name === categoryFilter)) setCategoryFilter("All");
  }, [categories, categoryFilter]);
  const filtered = menu.filter((item) =>
    (categoryFilter === "All" || item.category.toLowerCase() === categoryFilter.toLowerCase())
    && item.name.toLowerCase().includes(search.toLowerCase()),
  );
  const toggleAvailability = async (item: MenuItem) => {
    try {
      await api(`/api/admin/menu/${item.id}`, json("PATCH", { ...item, featured: Boolean(item.featured), available: !item.available }));
      await onRefresh();
      await refreshCategories();
      notify(`${item.name} is now ${item.available ? "unavailable" : "available"}.`);
    } catch (error) { notify(error instanceof Error ? error.message : "Could not update item.", "error"); }
  };
  return <div className="admin-page">
    <div className="admin-page-heading">
      <div><span className="eyebrow">A MENU MADE WITH CARE</span><h1>Menu <em>studio.</em></h1><p>Keep the good things current. Changes go live on the customer menu.</p></div>
      <div className="admin-heading-actions menu-studio-actions">
        <button className="admin-secondary-button" type="button" onClick={onManageCategories}><Tag size={15} /> Manage categories</button>
        <button className="admin-action-button" type="button" onClick={(event) => onNew(event.currentTarget)}><Plus size={16} /> Add a menu item</button>
      </div>
    </div>
    <div className="management-toolbar"><label className="admin-search"><Search size={16} /><input value={search} onChange={(event) => onSearch(event.target.value)} placeholder="Find something..." /></label><span>{menu.length} items · {menu.filter((item) => item.available).length} available</span></div>
    <div className="menu-category-filters" role="group" aria-label="Filter menu items by category">
      <button type="button" className={categoryFilter === "All" ? "menu-category-filter-active" : ""} onClick={() => setCategoryFilter("All")}>All <span>{menu.length}</span></button>
      {categories.map((category) => <button type="button" key={category.id} className={categoryFilter === category.name ? "menu-category-filter-active" : ""} onClick={() => setCategoryFilter(category.name)}>{category.name} <span>{category.itemCount}</span></button>)}
    </div>
    {filtered.length ? <div className="admin-menu-grid">{filtered.map((item) => <article className={`admin-menu-card ${!item.available ? "item-unavailable" : ""}`} key={item.id}><img src={imageUrl(item.image)} alt={item.name} loading="lazy" decoding="async" onError={handleImageError} /><div className="admin-menu-info"><div className="admin-menu-meta"><span>{item.category}</span><button className={`availability-toggle ${item.available ? "is-available" : ""}`} onClick={() => toggleAvailability(item)} aria-label={`Mark ${item.name} ${item.available ? "unavailable" : "available"}`}>{item.available ? "Available" : "Paused"}</button></div><h3>{item.name}</h3><p>{item.description}</p><div className="admin-menu-card-bottom"><PriceTag price={item.price} finalPrice={item.finalPrice} hasDiscount={item.hasDiscount} discountLabel={item.discountLabel} /><div>{item.hasDiscount && <DiscountBadge className="admin-discount-badge" label={item.discountType === "percent" ? `-${item.discountValue}%` : `-৳${item.discountValue}`} />}<button onClick={(event) => onEdit(item, event.currentTarget)} aria-label={`Edit ${item.name}`}><Settings2 size={15} /></button></div></div></div></article>)}</div> : <div className="admin-empty-state"><Search size={22} /><strong>No menu items match</strong><span>Try another category or search term.</span></div>}
  </div>;
}

function MenuCategoryManager({ categories, refreshCategories, notify, onClose }: {
  categories: MenuCategory[]; refreshCategories: () => Promise<MenuCategory[]>;
  notify: (message: string, tone?: "success" | "error") => void; onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [pendingDelete, setPendingDelete] = useState<MenuCategory | null>(null);
  const [blockedDelete, setBlockedDelete] = useState<MenuCategory | null>(null);
  const dialogRef = useRef<HTMLElement | null>(null);
  const initialFocusRef = useRef<HTMLInputElement | null>(null);
  const onCloseRef = useRef(onClose);
  const pendingDeleteRef = useRef(pendingDelete);
  const blockedDeleteRef = useRef(blockedDelete);
  onCloseRef.current = onClose;
  pendingDeleteRef.current = pendingDelete;
  blockedDeleteRef.current = blockedDelete;

  useEffect(() => {
    let active = true;
    void refreshCategories()
      .catch((loadError) => { if (active) setError(loadError instanceof Error ? loadError.message : "Unable to load categories."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [refreshCategories]);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    document.body.style.overflow = "hidden";
    const focusInitial = window.requestAnimationFrame(() => initialFocusRef.current?.focus());
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        if (pendingDeleteRef.current || blockedDeleteRef.current) {
          setPendingDelete(null);
          setBlockedDelete(null);
        } else onCloseRef.current();
        return;
      }
      if (event.key !== "Tab" || !dialogRef.current) return;
      const focusable = Array.from(dialogRef.current.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled), [tabindex]:not([tabindex='-1'])"));
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.cancelAnimationFrame(focusInitial);
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
      previousFocus?.focus();
    };
  }, []);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return setError("Enter a category name.");
    if (trimmed.length > 30) return setError("Category names must be 30 characters or fewer.");
    if (categories.some((category) => category.name.toLowerCase() === trimmed.toLowerCase())) return setError("That category already exists.");
    setSubmitting(true);
    setError("");
    try {
      await api<MenuCategory>("/api/admin/menu/categories", json("POST", { name: trimmed }));
      await refreshCategories();
      setName("");
      notify(`Category “${trimmed}” added.`);
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : "Unable to add category.");
    } finally {
      setSubmitting(false);
    }
  };
  const remove = async () => {
    if (!pendingDelete) return;
    setDeletingId(pendingDelete.id);
    setError("");
    try {
      await api(`/api/admin/menu/categories/${pendingDelete.id}`, json("DELETE"));
      await refreshCategories();
      notify(`Category “${pendingDelete.name}” deleted.`);
      setPendingDelete(null);
    } catch (deleteError) {
      const message = deleteError instanceof Error ? deleteError.message : "Unable to delete category.";
      setError(message);
      notify(message, "error");
      setPendingDelete(null);
    } finally {
      setDeletingId(null);
    }
  };

  return createPortal(<div className="overlay menu-category-backdrop" onPointerDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section ref={dialogRef} className="menu-category-dialog" role="dialog" aria-modal="true" aria-labelledby="menu-category-title">
      <header className="menu-category-header"><div><span className="eyebrow eyebrow-dark">MENU STUDIO</span><h2 id="menu-category-title">Manage categories</h2></div><button type="button" className="modal-close" onClick={onClose} aria-label="Close category manager"><X /></button></header>
      <form className="menu-category-form" onSubmit={(event) => { void submit(event); }}>
        <label htmlFor="new-menu-category">Add category</label>
        <div><input ref={initialFocusRef} id="new-menu-category" value={name} maxLength={30} onChange={(event) => { setName(event.target.value); setError(""); }} placeholder="e.g. Brunch" autoComplete="off" /><button className="admin-action-button" type="submit" disabled={submitting}>{submitting ? <span className="button-spinner" /> : <Plus size={15} />} Add category</button></div>
      </form>
      {error && <p className="menu-category-error" role="alert">{error}</p>}
      {pendingDelete ? <div className="menu-category-confirmation" role="alertdialog" aria-labelledby="category-delete-title" aria-describedby="category-delete-message">
        <strong id="category-delete-title">Delete category?</strong><p id="category-delete-message">Delete “{pendingDelete.name}”? This cannot be undone.</p>
        <div><button className="admin-secondary-button" type="button" onClick={() => setPendingDelete(null)}>Cancel</button><button className="admin-danger-button" type="button" onClick={() => { void remove(); }} disabled={deletingId === pendingDelete.id}>{deletingId === pendingDelete.id ? "Deleting…" : "Delete category"}</button></div>
      </div> : blockedDelete ? <div className="menu-category-confirmation" role="alertdialog" aria-labelledby="category-block-title" aria-describedby="category-block-message">
        <strong id="category-block-title">Category is in use</strong><p id="category-block-message">{blockedDelete.itemCount} {blockedDelete.itemCount === 1 ? "item uses" : "items use"} “{blockedDelete.name}”. Move or delete those items first.</p>
        <div><button className="admin-secondary-button" type="button" onClick={() => setBlockedDelete(null)}>Close</button></div>
      </div> : loading ? <div className="menu-category-loading" aria-label="Loading categories"><span className="button-spinner" /> Loading categories…</div>
        : categories.length ? <ul className="menu-category-list">{categories.map((category) => <li className="menu-category-row" key={category.id}><span><strong>{category.name}</strong><small>{category.itemCount} {category.itemCount === 1 ? "item" : "items"}</small></span><button className="admin-danger-icon-button" type="button" aria-label={`Delete ${category.name}`} onClick={() => { setError(""); if (category.itemCount) setBlockedDelete(category); else setPendingDelete(category); }}><Trash2 size={16} /></button></li>)}</ul>
        : <div className="menu-category-empty"><Tag size={20} /><strong>No categories yet</strong><span>Add one to organize your menu.</span></div>}
    </section>
  </div>, document.body);
}

function MenuItemModal({ item, categories, refreshCategories, returnFocusRef, onClose, onSaved, notify }: {
  item: MenuItem | null; categories: MenuCategory[]; refreshCategories: () => Promise<MenuCategory[]>;
  returnFocusRef: React.RefObject<HTMLElement | null>; onClose: () => void; onSaved: () => Promise<void>;
  notify: (message: string, tone?: "success" | "error") => void;
}) {
  const defaultCategory = item
    ? categories.find((value) => value.name === item.category)?.name
      || categories.find((value) => value.name.toLowerCase() === item.category.toLowerCase())?.name
      || item.category
    : categories[0]?.name || "Coffee";
  const [name, setName] = useState(item?.name || "");
  const [category, setCategory] = useState(defaultCategory);
  const [description, setDescription] = useState(item?.description || "");
  const [price, setPrice] = useState(item?.price ?? "");
  const [unitCost, setUnitCost] = useState(item?.unitCost ?? "");
  const [discountType, setDiscountType] = useState<"percent" | "fixed">(item?.discountType || "percent");
  const [discountValue, setDiscountValue] = useState(item?.discountValue ? String(item.discountValue) : "");
  const [discountStartsAt, setDiscountStartsAt] = useState(toDateTimeLocal(item?.discountStartsAt));
  const [discountEndsAt, setDiscountEndsAt] = useState(toDateTimeLocal(item?.discountEndsAt));
  const [image, setImage] = useState(item?.image || "");
  const [featured, setFeatured] = useState(Boolean(item?.featured));
  const [available, setAvailable] = useState(item ? Boolean(item.available) : true);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [quickCategoryOpen, setQuickCategoryOpen] = useState(false);
  const [quickCategoryName, setQuickCategoryName] = useState("");
  const [quickCategoryError, setQuickCategoryError] = useState("");
  const [creatingCategory, setCreatingCategory] = useState(false);
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [touchedFields, setTouchedFields] = useState({ name: false, price: false });
  const [confirmingClose, setConfirmingClose] = useState(false);
  const dialogRef = useRef<HTMLFormElement | null>(null);
  const initialFocusRef = useRef<HTMLInputElement | null>(null);
  const initialValuesRef = useRef(JSON.stringify({
    name: item?.name || "", category: defaultCategory, description: item?.description || "",
    price: item?.price ?? "", unitCost: item?.unitCost ?? "", discountType: item?.discountType || "percent",
    discountValue: item?.discountValue ? String(item.discountValue) : "",
    discountStartsAt: toDateTimeLocal(item?.discountStartsAt), discountEndsAt: toDateTimeLocal(item?.discountEndsAt),
    image: item?.image || "", featured: Boolean(item?.featured), available: item ? Boolean(item.available) : true, quickCategoryName: "",
  }));
  const onCloseRef = useRef(onClose);
  const confirmingCloseRef = useRef(confirmingClose);
  const keepEditingRef = useRef<HTMLButtonElement | null>(null);
  onCloseRef.current = onClose;
  confirmingCloseRef.current = confirmingClose;
  const discountAmount = Number(discountValue);
  const numericPrice = Number(price);
  const hasDiscount = Number.isSafeInteger(discountAmount) && discountAmount > 0;
  const currentValues = {
    name, category, description, price, unitCost, discountType, discountValue,
    discountStartsAt, discountEndsAt, image, featured, available, quickCategoryName,
  };
  const hasUnsavedChanges = JSON.stringify(currentValues) !== initialValuesRef.current;
  const categoryExists = categories.some((value) => value.name.toLowerCase() === category.toLowerCase());
  const priceIsValid = price !== "" && Number.isSafeInteger(numericPrice) && numericPrice >= 0 && numericPrice <= 1000000000;
  const unitCostIsValid = unitCost === "" || Number.isSafeInteger(Number(unitCost)) && Number(unitCost) >= 0 && Number(unitCost) <= 1000000000;
  const discountedPrice = hasDiscount && Number.isSafeInteger(numericPrice)
    ? discountType === "percent" ? Math.round(numericPrice * (100 - discountAmount) / 100) : Math.max(0, numericPrice - discountAmount)
    : numericPrice;
  let discountError = "";
  if (discountValue.trim() && (!Number.isSafeInteger(discountAmount) || discountAmount < 0)) {
    discountError = "Enter a whole discount value.";
  } else if (hasDiscount && (!Number.isSafeInteger(numericPrice) || numericPrice <= 0)) {
    discountError = "Enter a valid price before setting a discount.";
  } else if (hasDiscount && discountType === "percent" && (discountAmount < 1 || discountAmount > 99)) {
    discountError = "Percent discounts must be from 1% to 99%.";
  } else if (hasDiscount && discountType === "fixed" && discountAmount >= numericPrice) {
    discountError = "Fixed discounts must be less than the menu price.";
  } else if (discountStartsAt && discountEndsAt && Date.parse(discountEndsAt) < Date.parse(discountStartsAt)) {
    discountError = "The end date must be after the start date.";
  }
  const previewSavings = Math.max(0, numericPrice - discountedPrice);
  const formIsValid = Boolean(name.trim()) && categoryExists && priceIsValid && unitCostIsValid && !discountError;
  const requestClose = () => {
    if (saving || uploading) return;
    if (hasUnsavedChanges) setConfirmingClose(true);
    else onCloseRef.current();
  };
  const requestCloseRef = useRef(requestClose);
  requestCloseRef.current = requestClose;

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    document.body.style.overflow = "hidden";
    const focusFrame = window.requestAnimationFrame(() => initialFocusRef.current?.focus());
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        if (confirmingCloseRef.current) setConfirmingClose(false);
        else requestCloseRef.current();
        return;
      }
      if (event.key !== "Tab" || !dialogRef.current) return;
      if (confirmingCloseRef.current) {
        const confirmButtons = dialogRef.current.querySelectorAll<HTMLButtonElement>(".menu-item-confirm-dialog button:not(:disabled)");
        if (confirmButtons.length) {
          const firstConfirmButton = confirmButtons[0];
          const lastConfirmButton = confirmButtons[confirmButtons.length - 1];
          if (event.shiftKey && document.activeElement === firstConfirmButton) {
            event.preventDefault();
            lastConfirmButton.focus();
          } else if (!event.shiftKey && document.activeElement === lastConfirmButton) {
            event.preventDefault();
            firstConfirmButton.focus();
          }
          return;
        }
      }
      const focusable = Array.from(dialogRef.current.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex='-1'])"));
      const listbox = document.getElementById("menu-category-listbox");
      if (listbox && !dialogRef.current.contains(listbox)) focusable.push(listbox);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && (document.activeElement === first || !dialogRef.current.contains(document.activeElement))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !dialogRef.current.contains(document.activeElement))) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.cancelAnimationFrame(focusFrame);
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
      if (returnFocusRef.current?.isConnected) returnFocusRef.current.focus();
      else previousFocus?.focus();
    };
  }, []);

  useEffect(() => {
    if (!confirmingClose) return;
    const frame = window.requestAnimationFrame(() => keepEditingRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [confirmingClose]);

  const uploadImage = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
      notify("Choose a JPEG, PNG, or WebP image.", "error");
      return;
    }
    if (file.size > 4 * 1024 * 1024) {
      notify("Choose an image smaller than 4 MB.", "error");
      return;
    }
    const formData = new FormData();
    formData.append("image", file);
    setUploading(true);
    try {
      const result = await api<{ url: string }>("/api/admin/upload", { method: "POST", body: formData });
      setImage(result.url);
      notify("Image uploaded.");
    } catch (error) {
      notify(error instanceof Error ? error.message : "Could not upload this image.", "error");
    } finally {
      setUploading(false);
    }
  };
  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setSubmitAttempted(true);
    if (!formIsValid || saving || uploading) return;
    setSaving(true);
    try {
      await api(item ? `/api/admin/menu/${item.id}` : "/api/admin/menu", json(item ? "PATCH" : "POST", {
        name, category, description, price: Number(price), unitCost: unitCost === "" ? null : Number(unitCost),
        discountType: hasDiscount ? discountType : null,
        discountValue: hasDiscount ? discountAmount : 0,
        discountStartsAt: hasDiscount ? toIsoDateTime(discountStartsAt) : null,
        discountEndsAt: hasDiscount ? toIsoDateTime(discountEndsAt) : null,
        image, featured, available,
      }));
      await onSaved();
    } catch (error) { notify(error instanceof Error ? error.message : "Could not save this item.", "error"); }
    finally { setSaving(false); }
  };
  const createQuickCategory = async () => {
    const trimmed = quickCategoryName.trim();
    if (!trimmed) return setQuickCategoryError("Enter a category name.");
    if (trimmed.length > 30) return setQuickCategoryError("Category names must be 30 characters or fewer.");
    if (categories.some((value) => value.name.toLowerCase() === trimmed.toLowerCase())) return setQuickCategoryError("That category already exists.");
    setCreatingCategory(true);
    setQuickCategoryError("");
    try {
      const created = await api<MenuCategory>("/api/admin/menu/categories", json("POST", { name: trimmed }));
      await refreshCategories();
      setCategory(created.name);
      setQuickCategoryName("");
      setQuickCategoryOpen(false);
      notify(`Category “${created.name}” added.`);
    } catch (error) {
      setQuickCategoryError(error instanceof Error ? error.message : "Unable to add category.");
    } finally {
      setCreatingCategory(false);
    }
  };

  return createPortal(<div className="overlay modal-overlay menu-item-backdrop" onPointerDown={(event) => { if (event.target === event.currentTarget) requestClose(); }}>
    <form ref={dialogRef} className="admin-form-modal menu-item-modal" onSubmit={(event) => { void save(event); }} role="dialog" aria-modal="true" aria-labelledby="menu-item-modal-title">
      <header className="admin-form-header"><div><span className="eyebrow eyebrow-dark">{item ? "A SMALL MENU UPDATE" : "SOMETHING NEW FOR THE MENU"}</span><h2 id="menu-item-modal-title">{item ? "Edit this favorite." : "Add a new favorite."}</h2></div><button type="button" className="modal-close" onClick={requestClose} aria-label="Close form"><X /></button></header>
      <div className="admin-form-body">
        <div className="admin-form-grid">
          <label>Item name<input ref={initialFocusRef} required maxLength={100} value={name} onChange={(event) => setName(event.target.value)} onBlur={() => setTouchedFields((current) => ({ ...current, name: true }))} placeholder="e.g. Shahi iced latte" aria-invalid={Boolean((submitAttempted || touchedFields.name) && !name.trim())} />{(submitAttempted || touchedFields.name) && !name.trim() && <small className="menu-item-field-error">Enter an item name.</small>}</label>
          <div className="menu-item-category-field"><span>Category</span><MenuCategorySelect categories={categories} value={category} onChange={setCategory} />
            <button type="button" className="menu-quick-category-trigger" onClick={() => { setQuickCategoryOpen((open) => !open); setQuickCategoryError(""); }}>+ New category</button>
            {quickCategoryOpen && <div className="menu-quick-category"><input aria-label="New category name" value={quickCategoryName} maxLength={30} onChange={(event) => { setQuickCategoryName(event.target.value); setQuickCategoryError(""); }} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void createQuickCategory(); } }} placeholder="Category name" /><button className="admin-action-button" type="button" disabled={creatingCategory} onClick={() => { void createQuickCategory(); }}>{creatingCategory ? "Adding…" : "Add"}</button></div>}
            {quickCategoryError && <small className="menu-item-field-error" role="alert">{quickCategoryError}</small>}
            {!categoryExists && <small className="menu-item-field-error" role="alert">Choose an existing category.</small>}
          </div>
          <label>Price (BDT) <small>REQUIRED</small><input required type="number" inputMode="numeric" min="0" max="1000000000" step="1" value={price} onChange={(event) => setPrice(event.target.value)} onBlur={() => setTouchedFields((current) => ({ ...current, price: true }))} placeholder="Enter price in BDT" aria-invalid={Boolean((submitAttempted || touchedFields.price) && !priceIsValid)} />{(submitAttempted || touchedFields.price) && !priceIsValid && <small className="menu-item-field-error">Enter a whole price from 0 to 1,000,000,000.</small>}</label>
          <label>Unit cost (BDT) <small>OPTIONAL · FOR FUTURE ORDERS</small><input type="number" inputMode="numeric" min="0" max="1000000000" step="1" value={unitCost} onChange={(event) => setUnitCost(event.target.value)} placeholder="Not recorded" aria-invalid={!unitCostIsValid} />{!unitCostIsValid && <small className="menu-item-field-error">Enter a whole unit cost from 0 to 1,000,000,000.</small>}</label>
          <section className="menu-discount-section form-span-2" aria-labelledby="menu-discount-heading">
            <div className="menu-discount-heading"><strong id="menu-discount-heading">Discount (optional)</strong>
              {item && item.discountValue ? <button type="button" className="menu-discount-remove" onClick={() => { setDiscountValue(""); setDiscountStartsAt(""); setDiscountEndsAt(""); }}>Remove discount</button> : null}
            </div>
            <div className="menu-discount-controls">
              <div className="menu-discount-type" role="group" aria-label="Discount type">
                <button type="button" className={discountType === "percent" ? "is-selected" : ""} aria-pressed={discountType === "percent"} onClick={() => setDiscountType("percent")}>Percent (%)</button>
                <button type="button" className={discountType === "fixed" ? "is-selected" : ""} aria-pressed={discountType === "fixed"} onClick={() => setDiscountType("fixed")}>Fixed amount (৳)</button>
              </div>
              <label>Discount value<input type="number" inputMode="numeric" min={discountType === "percent" ? 1 : 0} max={discountType === "percent" ? 99 : 1000000000} step="1" value={discountValue} onChange={(event) => setDiscountValue(event.target.value)} placeholder={discountType === "percent" ? "e.g. 10" : "e.g. 50"} /></label>
            </div>
            {discountType === "percent" && <div className="menu-discount-presets" aria-label="Quick discount values">{[5, 10, 15, 20, 25].map((value) => <button type="button" key={value} onClick={() => setDiscountValue(String(value))}>{value}%</button>)}</div>}
            <details className="menu-discount-schedule">
              <summary>Schedule (optional)</summary>
              <div><label>Starts<input type="datetime-local" value={discountStartsAt} onChange={(event) => setDiscountStartsAt(event.target.value)} /></label><label>Ends<input type="datetime-local" value={discountEndsAt} onChange={(event) => setDiscountEndsAt(event.target.value)} /></label></div>
            </details>
            {price === "" ? <p className="menu-discount-preview">Enter a price to preview</p> : hasDiscount && !discountError
              ? <div className="menu-discount-preview"><PriceTag price={numericPrice} finalPrice={discountedPrice} hasDiscount={discountedPrice < numericPrice} discountLabel={discountType === "percent" ? `${discountAmount}% OFF` : `৳${discountAmount} OFF`} savedAmount={previewSavings} /> <span>You save {money(previewSavings)}{discountType === "percent" ? ` (${discountAmount}%)` : ""}</span></div>
              : null}
            {hasDiscount && Number.isFinite(Number(unitCost)) && unitCost !== "" && discountedPrice < Number(unitCost) && <p className="menu-discount-warning" role="status">Selling below cost, profit will be negative.</p>}
            {discountError && <p className="menu-discount-error" role="alert">{discountError}</p>}
          </section>
          <label>Photo URL<input type="text" maxLength={500} value={image} onChange={(event) => setImage(event.target.value)} placeholder="https://... or Unsplash photo ID" /></label>
          <label>Upload a photo<input type="file" accept="image/jpeg,image/png,image/webp" disabled={uploading} onChange={uploadImage} />{uploading && <small className="upload-progress">Uploading image…</small>}</label>
          <label className="form-span-2">Description<textarea maxLength={300} rows={3} value={description} onChange={(event) => setDescription(event.target.value)} placeholder="What makes it special?" /></label>
        </div>
        <div className="form-switches"><label><input type="checkbox" checked={featured} onChange={(event) => setFeatured(event.target.checked)} /> Customer favorite</label><label><input type="checkbox" checked={available} onChange={(event) => setAvailable(event.target.checked)} /> Available to order</label></div>
      </div>
      <footer className="admin-modal-actions"><button type="button" className="admin-cancel" onClick={requestClose}>Cancel</button><button className="admin-action-button" disabled={!formIsValid || saving || uploading}>{saving ? "Saving..." : item ? "Save changes" : "Add to menu"} <ArrowRight size={15} /></button></footer>
      {confirmingClose && <div className="menu-item-confirm-overlay"><section className="menu-item-confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="menu-item-discard-title"><strong id="menu-item-discard-title">Discard unsaved changes?</strong><p>Your edits will be lost if you close this form.</p><div><button ref={keepEditingRef} type="button" className="admin-secondary-button" onClick={() => setConfirmingClose(false)}>Keep editing</button><button type="button" className="admin-danger-button" onClick={() => onCloseRef.current()}>Discard changes</button></div></section></div>}
    </form>
  </div>, document.body);
}

function MenuCategorySelect({ categories, value, onChange }: { categories: MenuCategory[]; value: string; onChange: (value: string) => void }) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(Math.max(0, categories.findIndex((category) => category.name === value)));
  const [position, setPosition] = useState({ left: 0, top: 0, width: 0, maxHeight: 240 });
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const listboxRef = useRef<HTMLDivElement | null>(null);
  const currentIndex = categories.findIndex((category) => category.name === value);
  const updatePosition = () => {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;
    const gap = 8;
    const below = window.innerHeight - rect.bottom - gap;
    const above = rect.top - gap;
    const expectedHeight = Math.min(240, Math.max(40, categories.length * 42));
    const openAbove = below < expectedHeight && above > below;
    const maxHeight = Math.max(80, Math.min(240, openAbove ? above : below));
    const height = Math.min(expectedHeight, maxHeight);
    const width = Math.min(rect.width, window.innerWidth - gap * 2);
    setPosition({
      left: Math.max(gap, Math.min(rect.left, window.innerWidth - width - gap)),
      top: openAbove ? Math.max(gap, rect.top - height - 4) : Math.min(window.innerHeight - height - gap, rect.bottom + 4),
      width,
      maxHeight,
    });
  };
  const openList = () => {
    updatePosition();
    setActiveIndex(Math.max(0, currentIndex));
    setOpen(true);
  };
  const choose = (index: number) => {
    const selected = categories[index];
    if (!selected) return;
    onChange(selected.name);
    setOpen(false);
    buttonRef.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    updatePosition();
    listboxRef.current?.focus();
    const closeOutside = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && !buttonRef.current?.contains(target) && !listboxRef.current?.contains(target)) setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        event.preventDefault();
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", closeOutside);
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    listboxRef.current?.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
      listboxRef.current?.removeEventListener("keydown", closeOnEscape);
    };
  }, [open, categories.length]);

  const handleListKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const direction = event.key === "ArrowDown" ? 1 : -1;
      setActiveIndex((index) => (index + direction + categories.length) % categories.length);
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      setActiveIndex(event.key === "Home" ? 0 : categories.length - 1);
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      choose(activeIndex);
    } else if (event.key === "Tab") {
      setOpen(false);
      buttonRef.current?.focus();
    }
  };
  return <div className="menu-category-select">
    <button ref={buttonRef} type="button" className="menu-category-select-trigger" role="combobox" aria-label="Category" aria-haspopup="listbox" aria-expanded={open} aria-controls="menu-category-listbox" onClick={() => open ? setOpen(false) : openList()} onKeyDown={(event) => {
      if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        if (open) setActiveIndex((index) => event.key === "ArrowUp" ? Math.max(0, index - 1) : Math.min(categories.length - 1, index + 1));
        else openList();
      }
    }} disabled={!categories.length}><span>{value || "Choose a category"}</span><ChevronDown size={15} /></button>
    {open && categories.length ? createPortal(<div ref={listboxRef} id="menu-category-listbox" className="menu-category-listbox" role="listbox" tabIndex={0} aria-label="Menu categories" aria-activedescendant={categories[activeIndex] ? `menu-category-option-${categories[activeIndex].id}` : undefined} style={position} onKeyDown={handleListKeyDown}>
      {categories.map((category, index) => <div id={`menu-category-option-${category.id}`} className={index === activeIndex ? "menu-category-option menu-category-option-active" : "menu-category-option"} key={category.id} role="option" aria-selected={category.name === value} onMouseEnter={() => setActiveIndex(index)} onClick={() => choose(index)}>{category.name}</div>)}
    </div>, document.body) : null}
  </div>;
}

function toDateTimeLocal(value?: string | null) {
  if (!value) return "";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 16);
}

function toIsoDateTime(value: string) {
  return value ? new Date(value).toISOString() : null;
}

function CouponManagement({ coupons, onNew, onEdit, onRefresh, notify }: {
  coupons: Coupon[]; onNew: () => void; onEdit: (coupon: Coupon) => void; onRefresh: () => Promise<void>; notify: (message: string, tone?: "success" | "error") => void;
}) {
  const toggle = async (coupon: Coupon) => {
    try {
      await api(`/api/admin/coupons/${coupon.code}`, json("PATCH", { discountPercent: coupon.discountPercent, active: !coupon.active, expiresAt: coupon.expiresAt }));
      await onRefresh();
      notify(`${coupon.code} ${coupon.active ? "paused" : "activated"}.`);
    } catch (error) {
      notify(error instanceof Error ? error.message : "Could not update offer.", "error");
    }
  };
  return <div className="admin-page">
    <div className="admin-page-heading"><div><span className="eyebrow">A LITTLE SOMETHING EXTRA</span><h1>Offers & <em>coupons.</em></h1><p>Every discount is validated on the server and applied to the order total.</p></div><button className="admin-action-button" onClick={onNew}><Plus size={16} /> Create an offer</button></div>
    <div className="coupon-admin-grid">{coupons.map((coupon) => <article className={`coupon-admin-card ${!coupon.active ? "coupon-paused" : ""}`} key={coupon.code}>
      <div className="coupon-card-icon"><BadgePercent size={19} /></div><div className="coupon-card-detail"><span>{coupon.active ? "LIVE OFFER" : "PAUSED"}</span><h2>{coupon.code}</h2><strong>{coupon.discountPercent}% <small>off an order</small></strong><p>{coupon.expiresAt ? `Valid through ${coupon.expiresAt}` : "No expiry date"}</p></div>
      <div className="coupon-card-actions"><button onClick={() => onEdit(coupon)}>Edit offer</button><button onClick={() => toggle(coupon)}>{coupon.active ? "Pause" : "Activate"}</button></div>
    </article>)}</div>
  </div>;
}

function CouponModal({ coupon, onClose, onSaved, notify }: { coupon: Coupon | null; onClose: () => void; onSaved: () => Promise<void>; notify: (message: string, tone?: "success" | "error") => void }) {
  const [code, setCode] = useState(coupon?.code || "");
  const [discountPercent, setDiscountPercent] = useState(String(coupon?.discountPercent || 10));
  const [active, setActive] = useState(Boolean(coupon?.active ?? true));
  const [expiresAt, setExpiresAt] = useState(coupon?.expiresAt || "");
  const [saving, setSaving] = useState(false);
  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    try {
      const body = { code, discountPercent: Number(discountPercent), active, expiresAt: expiresAt || null };
      await api(coupon ? `/api/admin/coupons/${coupon.code}` : "/api/admin/coupons", json(coupon ? "PATCH" : "POST", coupon ? { ...body, code: undefined } : body));
      await onSaved();
    } catch (error) {
      notify(error instanceof Error ? error.message : "Could not save this offer.", "error");
    } finally {
      setSaving(false);
    }
  };
  return <div className="overlay modal-overlay"><form className="admin-form-modal" onSubmit={save}>
    <button type="button" className="modal-close" onClick={onClose} aria-label="Close form"><X /></button><span className="eyebrow eyebrow-dark">MAKE A LITTLE MAGIC</span><h2>{coupon ? "Edit this offer." : "Create an offer."}</h2>
    <div className="admin-form-grid"><label>Coupon code<input required disabled={Boolean(coupon)} pattern="[A-Za-z0-9_-]{3,30}" maxLength={30} value={code} onChange={(event) => setCode(event.target.value.toUpperCase())} placeholder="ROYAL15" /></label><label>Discount (%)<input type="number" required min="1" max="90" value={discountPercent} onChange={(event) => setDiscountPercent(event.target.value)} /></label><label>Expiry date <small>OPTIONAL</small><input type="date" value={expiresAt} onChange={(event) => setExpiresAt(event.target.value)} /></label><label className="coupon-active-field"><input type="checkbox" checked={active} onChange={(event) => setActive(event.target.checked)} /> Offer is active</label></div>
    <div className="admin-modal-actions"><button type="button" className="admin-cancel" onClick={onClose}>Cancel</button><button className="admin-action-button" disabled={saving}>{saving ? "Saving..." : coupon ? "Save offer" : "Create offer"} <ArrowRight size={15} /></button></div>
  </form></div>;
}

function TablesManagement({ tables, onRefresh, notify }: { tables: CafeTable[]; onRefresh: () => Promise<void>; notify: (message: string, tone?: "success" | "error") => void }) {
  const [newNumber, setNewNumber] = useState("");
  const [codes, setCodes] = useState<Record<number, string>>({});
  const [printTableId, setPrintTableId] = useState<number | null>(null);
  useEffect(() => {
    let active = true;
    Promise.all(tables.map(async (table) => [table.id, await QRCode.toDataURL(`${window.location.origin}/menu?table=${table.table_number}`, { width: 240, margin: 1, color: { dark: "#28201b", light: "#ffffff" } })] as const))
      .then((entries) => active && setCodes(Object.fromEntries(entries)))
      .catch((error: Error) => active && notify(`Unable to generate QR codes: ${error.message}`, "error"));
    return () => { active = false; };
  }, [tables, notify]);
  useEffect(() => {
    if (printTableId === null) return;
    const clearPrintSelection = () => setPrintTableId(null);
    window.addEventListener("afterprint", clearPrintSelection);
    const frame = window.requestAnimationFrame(() => window.print());
    return () => {
      window.removeEventListener("afterprint", clearPrintSelection);
      window.cancelAnimationFrame(frame);
    };
  }, [printTableId]);
  const addTable = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!isValidTableNumber(newNumber)) {
      notify("Enter a table number from 01 to 99.", "error");
      return;
    }
    try {
      await api("/api/admin/tables", json("POST", { tableNumber: newNumber.padStart(2, "0") }));
      setNewNumber("");
      await onRefresh();
      notify("New table added. Its unique QR code is ready.");
    } catch (error) { notify(error instanceof Error ? error.message : "Could not add table.", "error"); }
  };
  const toggleTable = async (table: CafeTable) => {
    try {
      await api(`/api/admin/tables/${table.id}`, json("PATCH", { active: !table.active }));
      await onRefresh();
      notify(`Table ${table.table_number} ${table.active ? "paused" : "opened"}.`);
    } catch (error) { notify(error instanceof Error ? error.message : "Could not update table.", "error"); }
  };
  const renameTable = async (table: CafeTable) => {
    const value = window.prompt(`New number for Table ${table.table_number}`, table.table_number);
    if (value === null) return;
    if (!isValidTableNumber(value.trim())) {
      notify("Enter a table number from 01 to 99.", "error");
      return;
    }
    try {
      await api(`/api/admin/tables/${table.id}`, json("PATCH", { tableNumber: value.trim().padStart(2, "0") }));
      await onRefresh();
      notify("Table number updated. Its QR code now points to the new table.");
    } catch (error) {
      notify(error instanceof Error ? error.message : "Could not rename this table.", "error");
    }
  };
  const printCodes = () => window.print();
  const downloadCode = (table: CafeTable) => {
    const code = codes[table.id];
    if (!code) {
      notify("This QR code is still being generated. Try again shortly.", "error");
      return;
    }
    const link = document.createElement("a");
    link.href = code;
    link.download = `shahi-cafe-table-${table.table_number}-qr.png`;
    document.body.append(link);
    link.click();
    link.remove();
  };
  return <div className="admin-page"><div className="admin-page-heading"><div><span className="eyebrow">EVERY TABLE HAS ITS OWN LITTLE DOOR</span><h1>Tables & <em>QR codes.</em></h1><p>Guests scan, pick their favorites, and their order lands at the right table.</p></div><button className="admin-action-button" onClick={printCodes}><Printer size={16} /> Print table codes</button></div><form className="add-table-form" onSubmit={addTable}><div><strong>Set another place at the table</strong><span>Use any two-digit table number.</span></div><label>TABLE #<input aria-label="Table number" inputMode="numeric" value={newNumber} maxLength={2} pattern="0?[1-9]|[1-9][0-9]" required onChange={(event) => setNewNumber(event.target.value.replace(/\D/g, "").slice(0, 2))} placeholder="09" /></label><button className="admin-action-button"><Plus size={15} /> Add table</button></form><div className={`table-qr-grid ${printTableId !== null ? "print-single" : ""}`}>{tables.map((table) => <article className={`qr-card ${!table.active ? "qr-inactive" : ""} ${printTableId === table.id ? "qr-card-print-target" : ""}`} key={table.id}><div className="qr-card-top"><span className={table.active ? "table-live" : "table-paused"}><i />{table.active ? "OPEN FOR ORDERS" : "PAUSED"}</span><button onClick={() => renameTable(table)}>Edit #</button><button onClick={() => toggleTable(table)}>{table.active ? "Pause table" : "Open table"}</button></div><div className="qr-code-image">{codes[table.id] ? <img src={codes[table.id]} alt={`QR code for table ${table.table_number}`} /> : <span className="button-spinner" />}</div><h3>Table {table.table_number}</h3><p>Scan to open the menu at this table.</p><div className="qr-link">/menu?table={table.table_number}</div><div className="qr-card-actions"><button type="button" className="qr-card-action" onClick={() => downloadCode(table)} disabled={!codes[table.id]} aria-label={`Download QR code for table ${table.table_number}`}><Download size={14} /> Download</button><button type="button" className="qr-card-action" onClick={() => setPrintTableId(table.id)} disabled={!codes[table.id]} aria-label={`Print QR code for table ${table.table_number}`}><Printer size={14} /> Print</button></div></article>)}</div><p className="print-hint"><Sparkles size={15} /> Each QR code locks the guest’s order to its own table.</p></div>;
}

function FinanceManagement({ expenses, onNewExpense, onRefresh, notify }: { expenses: Expense[]; onNewExpense: () => void; onRefresh: () => Promise<void>; notify: (message: string, tone?: "success" | "error") => void }) {
  const [preset, setPreset] = useState<FinanceDatePreset>("last7");
  const [customStart, setCustomStart] = useState(todayInDhaka());
  const [customEnd, setCustomEnd] = useState(todayInDhaka());
  const [report, setReport] = useState<FinanceReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [chartMetric, setChartMetric] = useState<"grossSales" | "netRevenue" | "expenses" | "cogs" | "revenueExpenses" | "profits" | "margin">("grossSales");
  const range = useMemo(() => financeDateRange(preset, customStart, customEnd), [preset, customStart, customEnd]);
  const validRange = Boolean(range.startDate && range.endDate && range.startDate <= range.endDate);
  const loadFinance = useCallback(async (startDate: string, endDate: string, isActive: () => boolean = () => true) => {
    setLoading(true);
    setError("");
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 20000);
    try {
      const data = await api<FinanceReport>(`/api/admin/finance?startDate=${encodeURIComponent(startDate)}&endDate=${encodeURIComponent(endDate)}`, { signal: controller.signal });
      if (isActive()) setReport(data);
    } catch (requestError) {
      if (isActive()) {
        setError(requestError instanceof DOMException && requestError.name === "AbortError"
          ? "Finance analytics took too long to respond. Retry the report."
          : requestError instanceof Error ? requestError.message : "Unable to load finance analytics.");
        setReport(null);
      }
    } finally {
      window.clearTimeout(timeout);
      if (isActive()) setLoading(false);
    }
  }, []);
  useEffect(() => {
    if (!validRange) {
      setError("Choose a valid start and end date.");
      setReport(null);
      setLoading(false);
      return;
    }
    let active = true;
    loadFinance(range.startDate, range.endDate, () => active);
    return () => { active = false; };
  }, [expenses, loadFinance, range.endDate, range.startDate, validRange]);
  const refresh = async () => {
    await onRefresh();
    if (validRange) await loadFinance(range.startDate, range.endDate);
  };
  const filteredExpenses = expenses.filter((expense) => expense.date >= range.startDate && expense.date <= range.endDate);
  const expenseCategories = Object.entries(filteredExpenses.reduce<Record<string, number>>((totals, expense) => {
    totals[expense.category] = (totals[expense.category] || 0) + expense.amount;
    return totals;
  }, {})).sort((a, b) => b[1] - a[1]);
  const categoryTotal = expenseCategories.reduce((total, [, amount]) => total + amount, 0);
  const current = report?.current;
  const previous = report?.previous;
  const periodLabel = validRange ? `${formatFinanceDate(range.startDate)} – ${formatFinanceDate(range.endDate)}` : "Choose a valid date range";
  return <div className="admin-page finance-page">
    <div className="admin-page-heading"><div><span className="eyebrow">THE NUMBERS, WITHOUT THE NOISE</span><h1>Money <em>matters.</em></h1><p>Completed sales, recorded expenses, and clear indicators where source data is incomplete.</p></div><div className="admin-heading-actions finance-heading-actions"><button type="button" className="admin-action-button finance-add-expense-button" onClick={onNewExpense}><Plus size={15} /> Add expense</button><button type="button" className="admin-action-button" onClick={() => { void refresh(); }} disabled={loading}><TrendingUp size={15} /> {loading ? "Refreshing…" : "Refresh analytics"}</button></div></div>
    <section className="finance-filter-panel" aria-label="Finance date range">
      <label>Date range<select value={preset} onChange={(event) => setPreset(event.target.value as FinanceDatePreset)}>
        <option value="today">Today</option><option value="yesterday">Yesterday</option><option value="last7">Last 7 days</option><option value="last30">Last 30 days</option><option value="thisMonth">This month</option><option value="lastMonth">Last month</option><option value="thisYear">This year</option><option value="custom">Custom range</option>
      </select></label>
      {preset === "custom" && <div className="finance-custom-dates"><label>From<input type="date" value={customStart} max={customEnd} onChange={(event) => setCustomStart(event.target.value)} /></label><label>To<input type="date" value={customEnd} min={customStart} onChange={(event) => setCustomEnd(event.target.value)} /></label></div>}
      <div className="finance-range-caption"><strong>{periodLabel}</strong>{report && <small>Compared with {formatFinanceDate(report.previousStartDate)} – {formatFinanceDate(report.previousEndDate)}</small>}</div>
    </section>
    {error && <div className="finance-error finance-error-retry" role="alert"><span>{error}</span><button type="button" className="panel-link" onClick={() => { void refresh(); }} disabled={loading}>Retry</button></div>}
    <div className="finance-kpi-grid">
      <FinanceMetricCard title="Total Revenue" value={current?.grossSales ?? null} previous={previous?.grossSales ?? null} format="money" note="Gross sales from completed orders" tooltip="Sum of completed order subtotals before discounts and refunds. This is sales value, not verified cash received." loading={loading} />
      <FinanceMetricCard title="Net Revenue" value={current?.netRevenue ?? null} previous={previous?.netRevenue ?? null} format="money" note="After recorded discounts and refunds" tooltip="Gross sales minus order discounts and recorded refunds. Unavailable for periods before refund tracking began." loading={loading} />
      <FinanceMetricCard title="Total Expenses" value={current?.expenses ?? null} previous={previous?.expenses ?? null} format="money" note="Recorded expenses in the selected range" tooltip="Sum of expenses recorded with a date inside this range." inverse loading={loading} />
      <FinanceMetricCard title="COGS" value={current?.cogs ?? null} previous={previous?.cogs ?? null} format="money" note={report?.costCoverage.complete ? "Captured per-item cost snapshots" : `${report?.costCoverage.missingItems || 0} sold items lack cost data`} tooltip="Cost of goods sold uses unit-cost snapshots saved when each order was placed. Historical orders and items without a cost remain unavailable." inverse loading={loading} />
      <FinanceMetricCard title="Gross Profit" value={current?.grossProfit ?? null} previous={previous?.grossProfit ?? null} format="money" note="Net revenue minus COGS" tooltip="Unavailable when refund or cost coverage is incomplete." loading={loading} />
      <FinanceMetricCard title="Net Profit" value={current?.netProfit ?? null} previous={previous?.netProfit ?? null} format="money" note="Gross profit minus operating expenses" tooltip="Ingredients-category purchases are excluded from operating expenses to avoid counting costs twice; COGS comes from per-item snapshots." loading={loading} />
      <FinanceMetricCard title="Total Orders" value={current?.totalOrders ?? null} previous={previous?.totalOrders ?? null} format="count" note="Completed orders only" tooltip="Orders currently marked Completed, grouped by the order's creation date." loading={loading} />
      <FinanceMetricCard title="Average Order Value" value={current?.averageOrderValue ?? null} previous={previous?.averageOrderValue ?? null} format="money" note="Net revenue ÷ completed orders" tooltip="Unavailable when net revenue is unavailable or there are no completed orders." loading={loading} />
      <FinanceMetricCard title="Profit Margin" value={current?.profitMargin ?? null} previous={previous?.profitMargin ?? null} format="percent" note="Net profit ÷ net revenue" tooltip="Unavailable until net revenue and complete product-cost data are available." loading={loading} />
    </div>
    <section className="admin-panel finance-chart-panel finance-analytics-panel">
      <div className="panel-heading"><div><span className="panel-kicker">PERFORMANCE OVER TIME</span><h2>Revenue and expenses</h2></div><span className="period-chip">{report ? `${report.trend.length} DAYS` : "SELECTED RANGE"}</span></div>
      <div className="report-period-tabs finance-chart-tabs">{([
        ["grossSales", "Total revenue"], ["revenueExpenses", "Revenue vs expenses"], ["cogs", "COGS"], ["profits", "Profit"], ["margin", "Profit margin"],
      ] as const).map(([metric, label]) => <button key={metric} className={chartMetric === metric ? "report-period-active" : ""} onClick={() => setChartMetric(metric)}>{label}</button>)}</div>
      {loading ? <div className="finance-chart-skeleton" aria-label="Loading chart" /> : <FinanceTrendChart points={report?.trend || []} metric={chartMetric} />}
      <p className="finance-report-note">Sales include only Completed orders. Dates use the order creation date in Bangladesh time; older completion timestamps cannot be reconstructed. Net revenue, COGS, and profit remain unavailable where refund or cost records are incomplete.</p>
    </section>
    <div className="finance-split finance-analytics-split">
      <section className="admin-panel expense-category-panel"><div className="panel-heading"><div><span className="panel-kicker">WHERE IT GOES</span><h2>Expense mix</h2></div><Banknote size={18} className="muted-icon" /></div>{expenseCategories.length ? <div className="expense-categories">{expenseCategories.map(([category, amount]) => <div className="expense-category-row" key={category}><span>{category}</span><i><b style={{ width: `${Math.max(4, amount / (categoryTotal || 1) * 100)}%` }} /></i><strong>{money(amount)}</strong></div>)}</div> : <EmptyState title="No expenses in this range" text="Record expenses to see their category breakdown." />}</section>
      <section className="admin-panel expense-category-panel"><div className="panel-heading"><div><span className="panel-kicker">PAYMENT METHODS</span><h2>Recorded payments</h2></div><CreditCard size={18} className="muted-icon" /></div>{report?.paymentMethods === null || !report ? <p className="finance-unavailable">Payment data unavailable for this historical range.</p> : report.paymentMethods.length ? <FinanceDonutChart entries={report.paymentMethods.map((payment) => ({ label: payment.method.replaceAll("_", " "), value: payment.amount }))} /> : <EmptyState title="No payments recorded" text="Set an order bill to Paid when you print or download it." />}</section>
    </div>
    <div className="finance-split finance-analytics-split">
      <section className="admin-panel expense-category-panel"><div className="panel-heading"><div><span className="panel-kicker">MENU PERFORMANCE</span><h2>Category revenue</h2></div><UtensilsCrossed size={18} className="muted-icon" /></div><FinanceBarChart entries={(report?.categoryRevenue || []).map((entry) => ({ label: entry.category, value: entry.amount }))} emptyText="No item sales in this range." /></section>
      <section className="admin-panel expense-category-panel"><div className="panel-heading"><div><span className="panel-kicker">BEST SELLERS</span><h2>Top items</h2></div><ShoppingBag size={18} className="muted-icon" /></div><FinanceBarChart entries={(report?.topItems || []).map((entry) => ({ label: entry.name, value: entry.quantity, detail: `${entry.quantity} sold · ${money(entry.amount)}` }))} format="count" emptyText="No item sales in this range." /></section>
    </div>
    <section className="admin-panel finance-order-breakdown"><div className="panel-heading"><div><span className="panel-kicker">ORDER MIX</span><h2>Order status & type</h2></div><ShoppingCart size={18} className="muted-icon" /></div><div className="finance-order-mix">
      <div><h3>Status</h3><FinanceBarChart entries={(report?.statusBreakdown || []).map((entry) => ({ label: entry.status, value: entry.count }))} format="count" emptyText="No orders in this range." /></div>
      <div><h3>Order type</h3><FinanceBarChart entries={(report?.orderTypes || []).map((entry) => ({ label: entry.orderType === "dine_in" ? "Dine-in" : "Online", value: entry.count }))} format="count" emptyText="No order types in this range." /></div>
      <div><h3>Peak hours · Dhaka time</h3><FinanceBarChart entries={(report?.peakHours || []).map((entry) => ({ label: `${String(entry.hour).padStart(2, "0")}:00`, value: entry.count }))} format="count" emptyText="No hourly data in this range." /></div>
    </div></section>
    <section className="admin-panel expenses-panel"><div className="panel-heading"><div><span className="panel-kicker">EVERY LITTLE LINE ITEM</span><h2>Expense journal <small>{filteredExpenses.length} entries</small></h2></div><button className="panel-link" onClick={onNewExpense}><Plus size={14} /> Add expense</button></div>{filteredExpenses.length ? <div className="table-scroll"><table className="expenses-table"><thead><tr><th>EXPENSE</th><th>CATEGORY</th><th>DATE</th><th>DETAILS</th><th>RECORDED BY</th><th>AMOUNT</th></tr></thead><tbody>{filteredExpenses.map((expense) => <tr key={expense.id}><td><strong>{expense.title}</strong></td><td><span className="expense-category-tag">{expense.category}</span></td><td>{expense.date}</td><td>{expense.description || "—"}</td><td>{expense.recordedBy || "Not recorded"}</td><td><strong>{money(expense.amount)}</strong></td></tr>)}</tbody></table></div> : <EmptyState title="No expenses recorded" text="Record expenses to see your business outgoings." />}</section>
    <FinancePaymentHistoryPanel notify={notify} onChanged={refresh} />
  </div>;
}

function FinancePaymentHistoryPanel({ notify, onChanged }: { notify: (message: string, tone?: "success" | "error") => void; onChanged: () => Promise<void> }) {
  const [search, setSearch] = useState("");
  const [orders, setOrders] = useState<FinanceOrder[]>([]);
  const [selectedOrderId, setSelectedOrderId] = useState("");
  const [transactions, setTransactions] = useState<PaymentTransaction[]>([]);
  const [refundPaymentId, setRefundPaymentId] = useState("");
  const [amount, setAmount] = useState("");
  const [reference, setReference] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const idempotencyKeys = useRef(new Map<string, string>());
  const voidIdempotencyKeys = useRef(new Map<string, string>());
  const selectedOrder = orders.find((order) => order.id === selectedOrderId) || null;
  const voidedTransactionIds = new Set(transactions.filter((transaction) => transaction.transactionType === "void").map((transaction) => transaction.referenceTransactionId));
  const refundablePayments = transactions.filter((transaction) => transaction.transactionType === "payment" && !voidedTransactionIds.has(transaction.id)).map((transaction) => {
    const refunded = transactions.filter((entry) => entry.transactionType === "refund" && entry.referenceTransactionId === transaction.id).reduce((sum, entry) => sum + entry.amount, 0);
    return { ...transaction, refundableAmount: transaction.amount - refunded };
  }).filter((transaction) => transaction.refundableAmount > 0);
  const refundPayment = refundablePayments.find((transaction) => transaction.id === refundPaymentId) || refundablePayments[0] || null;
  const loadOrders = useCallback(async (query: string, active: () => boolean = () => true) => {
    try {
      const results = await api<FinanceOrder[]>(`/api/admin/finance/orders?search=${encodeURIComponent(query)}`);
      if (active()) {
        setOrders(results);
        setSelectedOrderId((current) => current && results.some((order) => order.id === current) ? current : results[0]?.id || "");
      }
    } catch (requestError) {
      if (active()) setError(requestError instanceof Error ? requestError.message : "Unable to find orders.");
    }
  }, []);
  const loadTransactions = useCallback(async (orderId: string) => {
    if (!orderId) {
      setTransactions([]);
      return;
    }
    setTransactions([]);
    try {
      setTransactions(await api<PaymentTransaction[]>(`/api/admin/finance/transactions?orderId=${encodeURIComponent(orderId)}`));
      setError("");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Unable to load payment history.");
    }
  }, []);
  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => { void loadOrders(search, () => active); }, 250);
    return () => { active = false; window.clearTimeout(timer); };
  }, [loadOrders, search]);
  useEffect(() => { void loadTransactions(selectedOrderId); }, [loadTransactions, selectedOrderId]);
  useEffect(() => {
    const availableIds = refundablePayments.map((transaction) => transaction.id);
    setRefundPaymentId((current) => availableIds.includes(current) ? current : availableIds[0] || "");
  }, [transactions]);
  const recordRefund = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selectedOrder || !refundPayment) return;
    const transaction = {
      orderId: selectedOrder.id,
      transactionType: "refund" as const,
      paymentMethod: refundPayment.paymentMethod,
      amount: Number(amount),
      reference,
      referenceTransactionId: refundPayment.id,
    };
    const fingerprint = JSON.stringify(transaction);
    const idempotencyKey = idempotencyKeys.current.get(fingerprint) || crypto.randomUUID();
    idempotencyKeys.current.set(fingerprint, idempotencyKey);
    setSaving(true);
    setError("");
    try {
      await api("/api/admin/finance/transactions", json("POST", { ...transaction, idempotencyKey }));
      idempotencyKeys.current.delete(fingerprint);
      setAmount("");
      setReference("");
      await loadOrders(search);
      await loadTransactions(selectedOrder.id);
      await onChanged();
      notify("Refund recorded.");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not record this refund.");
    } finally {
      setSaving(false);
    }
  };
  const voidPayment = async (transaction: PaymentTransaction) => {
    if (!selectedOrder || !window.confirm(`Void the ${money(transaction.amount)} payment for order ${selectedOrder.id}?`)) return;
    const idempotencyKey = voidIdempotencyKeys.current.get(transaction.id) || crypto.randomUUID();
    voidIdempotencyKeys.current.set(transaction.id, idempotencyKey);
    setSaving(true);
    setError("");
    try {
      await api("/api/admin/finance/transactions", json("POST", {
        orderId: selectedOrder.id,
        transactionType: "void",
        paymentMethod: "",
        amount: transaction.amount,
        reference: "",
        idempotencyKey,
        referenceTransactionId: transaction.id,
      }));
      voidIdempotencyKeys.current.delete(transaction.id);
      await loadOrders(search);
      await loadTransactions(selectedOrder.id);
      await onChanged();
      notify("Payment voided.");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not void this payment.");
    } finally {
      setSaving(false);
    }
  };
  return <section className="admin-panel finance-transactions-panel">
    <div className="panel-heading"><div><span className="panel-kicker">PAYMENT LEDGER</span><h2>Payment history & refunds</h2></div><CreditCard size={18} className="muted-icon" /></div>
    <p className="finance-capture-note">New order payments are recorded from Bills. Review payment history, issue refunds, or void an erroneous payment here.</p>
    <div className="finance-transaction-layout">
      <div className="finance-order-picker">
        <label>Find an order<input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Order number or table number" /></label>
        <label>Select order<select value={selectedOrderId} onChange={(event) => setSelectedOrderId(event.target.value)}><option value="">Choose an order</option>{orders.map((order) => <option key={order.id} value={order.id}>{displayOrderNumber(order.id)} · {order.orderType === "online" ? "Online delivery" : `Table ${order.tableNumber}`} · {order.status}</option>)}</select></label>
        {selectedOrder && <div className="finance-order-balance"><span>Order total <strong>{money(selectedOrder.total)}</strong></span><span>Recorded balance <strong>{money(selectedOrder.paidBalance)}</strong></span><small>{selectedOrder.status} · placed {formatOrderTimestamp(selectedOrder.createdAt)}</small></div>}
      </div>
      <form className="finance-transaction-form" onSubmit={(event) => { void recordRefund(event); }}>
        <label>Refund against<select value={refundPayment?.id || ""} onChange={(event) => setRefundPaymentId(event.target.value)} disabled={!refundablePayments.length}>{refundablePayments.map((payment) => <option value={payment.id} key={payment.id}>{payment.paymentMethod.replaceAll("_", " ")} · {money(payment.refundableAmount)} remaining</option>)}{!refundablePayments.length && <option value="">No refundable payments</option>}</select></label>
        <label>Amount (BDT)<input type="number" min="1" max={refundPayment?.refundableAmount || undefined} step="1" required value={amount} onChange={(event) => setAmount(event.target.value)} /></label>
        <label>Reference <small>OPTIONAL</small><input maxLength={120} value={reference} onChange={(event) => setReference(event.target.value)} placeholder="Refund or receipt reference" /></label>
        <button className="admin-action-button" disabled={saving || !selectedOrder || !refundPayment}>{saving ? "Saving…" : "Record refund"}</button>
      </form>
    </div>
    {error && <div className="finance-error" role="alert">{error}</div>}
    {selectedOrder && <div className="table-scroll finance-transaction-history"><table className="expenses-table"><thead><tr><th>TYPE</th><th>METHOD</th><th>AMOUNT</th><th>REFERENCE</th><th>RECORDED BY</th><th>DATE</th><th /></tr></thead><tbody>{transactions.map((transaction) => <tr key={transaction.id}><td>{transaction.transactionType}</td><td>{transaction.paymentMethod.replaceAll("_", " ") || "—"}</td><td>{money(transaction.amount)}</td><td>{transaction.reference || (transaction.referenceTransactionId ? `For ${transaction.referenceTransactionId}` : "—")}</td><td>{transaction.recordedBy}</td><td>{formatOrderTimestamp(transaction.createdAt)}</td><td>{transaction.transactionType === "payment" && !voidedTransactionIds.has(transaction.id) && !transactions.some((entry) => entry.transactionType === "refund" && entry.referenceTransactionId === transaction.id) && <button className="delete-expense" type="button" disabled={saving} onClick={() => { void voidPayment(transaction); }} aria-label={`Void ${money(transaction.amount)} payment`} title="Void payment"><X size={15} /></button>}</td></tr>)}</tbody></table>{!transactions.length && <EmptyState title="No payment activity" text="Payments recorded from Bills will appear here." />}</div>}
  </section>;
}

function FinanceMetricCard({ title, value, previous, format, note, tooltip, inverse = false, loading }: { title: string; value: number | null; previous: number | null; format: "money" | "count" | "percent"; note: string; tooltip: string; inverse?: boolean; loading: boolean }) {
  const change = value === null || previous === null || previous === 0 ? null : ((value - previous) / Math.abs(previous)) * 100;
  const positive = change === null || change === 0 ? null : (change > 0) !== inverse;
  const display = (amount: number | null) => amount === null ? "Unavailable" : format === "money" ? money(amount) : format === "count" ? amount.toLocaleString("en-BD") : `${amount.toFixed(1)}%`;
  return <article className={`finance-stat ${loading ? "finance-stat-loading" : ""}`} title={tooltip}>
    <div><span>{title}</span><i>{format === "money" ? <Banknote /> : <TrendingUp />}</i></div>
    <strong>{loading ? "—" : display(value)}</strong>
    <small>{loading ? "Loading" : note}</small>
    {!loading && <span className={`finance-metric-change ${positive === null ? "finance-change-neutral" : positive ? "finance-change-positive" : "finance-change-negative"}`}>
      {change === null ? "No comparable prior value" : `${change > 0 ? "↑" : change < 0 ? "↓" : "→"} ${Math.abs(change).toFixed(1)}% vs previous period`}
    </span>}
  </article>;
}

type FinanceChartMetric = "grossSales" | "netRevenue" | "expenses" | "cogs" | "revenueExpenses" | "profits" | "margin";

function FinanceTrendChart({ points, metric }: { points: FinanceTrendPoint[]; metric: FinanceChartMetric }) {
  const series = metric === "revenueExpenses"
    ? [{ label: "Revenue", color: "#d7ad72", values: points.map((point) => point.grossSales) }, { label: "Expenses", color: "#8eaa91", values: points.map((point) => point.expenses) }]
    : metric === "profits"
      ? [{ label: "COGS", color: "#9b8b79", values: points.map((point) => point.cogs) }, { label: "Gross profit", color: "#d7ad72", values: points.map((point) => point.grossProfit) }, { label: "Net profit", color: "#8eaa91", values: points.map((point) => point.netProfit) }]
      : metric === "margin"
        ? [{ label: "Profit margin", color: "#d7ad72", values: points.map((point) => point.profitMargin) }]
        : [{ label: { grossSales: "Revenue", netRevenue: "Net revenue", expenses: "Expenses", cogs: "COGS" }[metric], color: "#d7ad72", values: points.map((point) => point[metric]) }];
  const allValues = series.flatMap((entry) => entry.values.filter((value): value is number => value !== null));
  if (!points.length || !allValues.length) {
    const text = metric === "netRevenue" || metric === "profits" || metric === "margin"
      ? "Profit trends are unavailable while refund or item-cost coverage is incomplete."
      : metric === "cogs" ? "COGS trend is unavailable because some sold items have no cost snapshot." : "No data is available for this range.";
    return <div className="finance-chart-empty">{text}</div>;
  }
  const min = Math.min(0, ...allValues);
  const max = Math.max(metric === "margin" ? 100 : 0, ...allValues);
  const span = max - min || 1;
  const x = (index: number) => 28 + (index / Math.max(points.length - 1, 1)) * 704;
  const y = (value: number) => 142 - ((value - min) / span) * 112;
  const labelIndexes = [...new Set([0, Math.floor((points.length - 1) / 2), points.length - 1])];
  return <div className="finance-trend-chart">
    <svg viewBox="0 0 760 170" preserveAspectRatio="none" role="img" aria-label={`${series.map((entry) => entry.label).join(" and ")} trend for the selected date range`}>
      {[30, 66, 102, 142].map((line) => <line key={line} x1="25" x2="735" y1={line} y2={line} stroke="#ffffff10" strokeDasharray="3 5" />)}
      {series.map((entry) => {
        const segments: string[] = [];
        let segment: string[] = [];
        entry.values.forEach((value, index) => {
          if (value === null) {
            if (segment.length > 1) segments.push(segment.join(" "));
            segment = [];
          } else segment.push(`${x(index)},${y(value)}`);
        });
        if (segment.length > 1) segments.push(segment.join(" "));
        return <g key={entry.label}>
          {segments.map((segmentPoints, index) => <polyline key={index} points={segmentPoints} fill="none" stroke={entry.color} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />)}
          {entry.values.map((value, index) => value === null ? null : <circle key={points[index].day} cx={x(index)} cy={y(value)} r="3" fill={entry.color} stroke="#191919" strokeWidth="2"><title>{`${formatFinanceDate(points[index].day)} · ${entry.label}: ${metric === "margin" ? `${value.toFixed(1)}%` : money(value)}`}</title></circle>)}
        </g>;
      })}
    </svg>
    <div className="finance-chart-legend">{series.map((entry) => <span key={entry.label}><i style={{ backgroundColor: entry.color }} />{entry.label}</span>)}</div>
    <div className="finance-chart-labels">{labelIndexes.map((index) => <span key={points[index].day}>{formatFinanceDate(points[index].day)}</span>)}</div>
  </div>;
}

function FinanceBarChart({ entries, format = "money", emptyText }: { entries: { label: string; value: number; detail?: string }[]; format?: "money" | "count"; emptyText: string }) {
  const max = Math.max(0, ...entries.map((entry) => entry.value));
  if (!entries.length) return <div className="finance-chart-empty finance-bar-empty">{emptyText}</div>;
  return <div className="finance-insight-bars">{entries.map((entry) => <div className="finance-insight-row" key={entry.label}>
    <div className="finance-insight-label"><span>{entry.label}</span><strong>{entry.detail || (format === "money" ? money(entry.value) : entry.value.toLocaleString("en-BD"))}</strong></div>
    <i><b style={{ width: `${max ? Math.max(2, entry.value / max * 100) : 0}%` }} /></i>
  </div>)}</div>;
}

function FinanceDonutChart({ entries }: { entries: { label: string; value: number }[] }) {
  const colors = ["#d7ad72", "#8eaa91", "#a58cb9", "#d18c77", "#6f9ca8"];
  const total = entries.reduce((sum, entry) => sum + Math.max(0, entry.value), 0);
  if (!total) return <div className="finance-chart-empty finance-bar-empty">No positive payment totals in this range.</div>;
  let cursor = 0;
  const gradient = entries.map((entry, index) => {
    const start = cursor;
    cursor += Math.max(0, entry.value) / total * 100;
    return `${colors[index % colors.length]} ${start}% ${cursor}%`;
  }).join(", ");
  return <div className="finance-payment-donut">
    <div className="finance-donut" role="img" aria-label={`Recorded payment method split totaling ${money(total)}`} style={{ background: `conic-gradient(${gradient})` }}><span>{money(total)}</span></div>
    <div className="finance-donut-legend">{entries.map((entry, index) => <div key={entry.label}><i style={{ backgroundColor: colors[index % colors.length] }} /><span>{entry.label}</span><strong>{money(entry.value)}</strong></div>)}</div>
  </div>;
}

function ExpenseModal({ onClose, onSaved, notify }: { onClose: () => void; onSaved: () => Promise<void>; notify: (message: string, tone?: "success" | "error") => void }) {
  const [title, setTitle] = useState("");
  const [amount, setAmount] = useState("");
  const [category, setCategory] = useState("Ingredients");
  const [date, setDate] = useState(todayInDhaka());
  const [description, setDescription] = useState("");
  const [saving, setSaving] = useState(false);
  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    try { await api("/api/admin/expenses", json("POST", { title, amount: Number(amount), category, date, description })); await onSaved(); }
    catch (error) { notify(error instanceof Error ? error.message : "Could not save expense.", "error"); }
    finally { setSaving(false); }
  };
  return <div className="overlay modal-overlay"><form className="admin-form-modal expense-form-modal" onSubmit={save}><button type="button" className="modal-close" onClick={onClose} aria-label="Close form"><X /></button><span className="eyebrow eyebrow-dark">KEEP THE BOOKS CLEAR</span><h2>Record an expense.</h2><div className="admin-form-grid"><label>Expense title<input required maxLength={100} value={title} onChange={(event) => setTitle(event.target.value)} placeholder="e.g. Coffee beans" /></label><label>Amount (BDT)<input type="number" required min="0" step="1" value={amount} onChange={(event) => setAmount(event.target.value)} placeholder="4,500" /></label><label>Category<select value={category} onChange={(event) => setCategory(event.target.value)}>{["Ingredients", "Utilities", "Payroll", "Rent", "Other"].map((value) => <option key={value}>{value}</option>)}</select></label><label>Date<input type="date" required value={date} onChange={(event) => setDate(event.target.value)} /></label><label className="form-span-2">Description<textarea rows={3} maxLength={300} value={description} onChange={(event) => setDescription(event.target.value)} placeholder="A short note to remember it by." /></label></div><div className="admin-modal-actions"><button type="button" className="admin-cancel" onClick={onClose}>Cancel</button><button className="admin-action-button" disabled={saving}>{saving ? "Saving..." : "Record expense"} <ArrowRight size={15} /></button></div></form></div>;
}
