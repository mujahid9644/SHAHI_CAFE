import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownRight, ArrowRight, ArrowUpRight, BadgePercent, Banknote, Bell, Check, ChevronDown,
  ChevronLeft, ChevronRight, CircleCheck, Clock3, Coffee, CreditCard, Flame, LayoutDashboard,
  LogOut, Minus, Plus, Search, Settings2, ShoppingBag, ShoppingCart,
  Sparkles, Star, Table2, Trash2, TrendingUp, UtensilsCrossed, X,
} from "lucide-react";
import QRCode from "qrcode";
import { Link, NavLink, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { api, json } from "./api";
import { handleImageError, imageUrl } from "./image-assets";
import type { CafeTable, Coupon, CustomerReview, DashboardData, Expense, FinanceReport, MenuItem, Order, SiteSettings } from "./types";
import { ReviewsPage, StoryPage, VisitPage } from "./pages";
import { ReviewManagement, WebsiteSettingsManagement } from "./admin-pages";
import { updateSeoMetadata } from "./seo";

const money = (amount: number) => `৳${Number(amount || 0).toLocaleString("en-BD")}`;
const categories = ["All", "Coffee", "Food", "Snacks & Desserts"];
const orderStatuses = ["New Order", "Confirmed", "Preparing", "Ready to Serve", "Completed", "Cancelled"];
const heroImage = imageUrl("photo-1495474472287-4d71bcdd2085");
const todayInDhaka = () => {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const part = (type: string) => parts.find((value) => value.type === type)!.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
};
type CartLine = { item: MenuItem; quantity: number };
type ToastMessage = { text: string; tone?: "success" | "error" };

export default function App() {
  const [loading, setLoading] = useState(true);
  const location = useLocation();
  const routerNavigate = useNavigate();
  const path = location.pathname;
  const [menu, setMenu] = useState<MenuItem[]>([]);
  const [tables, setTables] = useState<CafeTable[]>([]);
  const [siteSettings, setSiteSettings] = useState<SiteSettings | null>(null);
  const [latestReviews, setLatestReviews] = useState<CustomerReview[]>([]);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [adminEmail, setAdminEmail] = useState<string | null>(null);
  const [toastKey, setToastKey] = useState(0);

  const notify = useCallback((text: string, tone: ToastMessage["tone"] = "success") => {
    setToast({ text, tone });
    setToastKey((key) => key + 1);
  }, []);

  const loadPublicData = useCallback(async () => {
    const [items, cafeTables, session, settings, reviews] = await Promise.all([
      api<MenuItem[]>("/api/menu"),
      api<CafeTable[]>("/api/tables"),
      api<{ authenticated: boolean; email: string | null }>("/api/admin/session"),
      api<SiteSettings>("/api/site-settings"),
      api<CustomerReview[]>("/api/reviews/latest"),
    ]);
    setMenu(items);
    setTables(cafeTables);
    setSiteSettings(settings);
    setLatestReviews(reviews);
    if (session.authenticated) setAdminEmail(session.email);
  }, []);

  useEffect(() => {
    let active = true;
    loadPublicData()
      .catch((error: Error) => notify(error.message, "error"))
      .finally(() => window.setTimeout(() => active && setLoading(false), 1800));
    return () => {
      active = false;
    };
  }, [loadPublicData, notify]);

  useEffect(() => {
    updateSeoMetadata(path, menu, siteSettings, import.meta.env.VITE_SITE_URL || window.location.origin);
  }, [path, menu, siteSettings]);

  const navigate = useCallback((next: string) => {
    routerNavigate(next);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, [routerNavigate]);

  const refreshMenu = useCallback(async () => {
    setMenu(await api<MenuItem[]>("/api/menu"));
  }, []);
  const refreshReviews = useCallback(async () => {
    setLatestReviews(await api<CustomerReview[]>("/api/reviews/latest"));
  }, []);
  const customerSite = <CustomerSite
    path={path}
    menu={menu}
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
          ? <AdminDashboard email={adminEmail} notify={notify} onLogout={() => { setAdminEmail(null); void loadPublicData().catch((error: Error) => notify(error.message, "error")); navigate("/"); }} />
          : <AdminLogin notify={notify} onLogin={(email) => setAdminEmail(email)} onHome={() => navigate("/")} />} />
        <Route path="/" element={customerSite} />
        <Route path="/menu" element={customerSite} />
        <Route path="/story" element={customerSite} />
        <Route path="/reviews" element={customerSite} />
        <Route path="/visit" element={customerSite} />
        <Route path="*" element={customerSite} />
      </Routes>
      {toast && <Toast key={toastKey} text={toast.text} tone={toast.tone || "success"} onClose={() => setToast(null)} />}
    </>
  );
}

function Toast({ text, tone, onClose }: { text: string; tone: string; onClose: () => void }) {
  useEffect(() => {
    const timer = window.setTimeout(onClose, 3600);
    return () => window.clearTimeout(timer);
  }, [onClose]);
  return <div className={`toast toast-${tone}`} role="status"><CircleCheck size={18} />{text}<button onClick={onClose} aria-label="Dismiss notification"><X size={15} /></button></div>;
}

function CustomerSite({ path, menu, tables, settings, latestReviews, notify, onMenuChanged, onReviewsChanged }: {
  path: string; menu: MenuItem[]; tables: CafeTable[]; settings: SiteSettings | null; latestReviews: CustomerReview[];
  notify: (message: string, tone?: "success" | "error") => void;
  onMenuChanged: () => Promise<void>; onReviewsChanged: () => Promise<void>;
}) {
  const location = useLocation();
  const params = new URLSearchParams(window.location.search);
  const queryQrNumber = params.get("table");
  const qrNumber = queryQrNumber ?? window.sessionStorage.getItem("shahi-cafe-qr-table");
  const queryHasTable = params.has("table");
  const tableFromQr = qrNumber && /^\d{2}$/.test(qrNumber) ? tables.find((table) => table.table_number === qrNumber && table.active) : undefined;
  const [tableNumber, setTableNumber] = useState(tableFromQr?.table_number || "");
  const [cart, setCart] = useState<Record<number, CartLine>>({});
  const [cartOpen, setCartOpen] = useState(false);
  const [mobileNav, setMobileNav] = useState(false);
  const [search, setSearch] = useState("");
  const [activeCategory, setActiveCategory] = useState("All");
  const [selectedItem, setSelectedItem] = useState<MenuItem | null>(null);
  const [customerName, setCustomerName] = useState("");
  const [instructions, setInstructions] = useState("");
  const [couponInput, setCouponInput] = useState("");
  const [appliedCoupon, setAppliedCoupon] = useState<{ code: string; discountPercent: number } | null>(null);
  const [applyingCoupon, setApplyingCoupon] = useState(false);
  const [placing, setPlacing] = useState(false);
  const [orderId, setOrderId] = useState("");
  const [statusOrder, setStatusOrder] = useState<{ status: string } | null>(null);
  const [statusTableNumber, setStatusTableNumber] = useState("");
  const [tableError, setTableError] = useState("");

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
    if (target) {
      window.setTimeout(() => document.getElementById(target)?.scrollIntoView({ behavior: "smooth" }), 40);
    } else {
      window.scrollTo({ top: 0 });
    }
    setMobileNav(false);
  }, [location.pathname, location.hash]);
  useEffect(() => {
    if (!mobileNav) return;
    const previousOverflow = document.body.style.overflow;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMobileNav(false);
    };
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", closeOnEscape);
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
    if (!orderId) return;
    let active = true;
    const update = () => api<{ status: string }>(`/api/orders/${orderId}`)
      .then((order) => active && setStatusOrder(order))
      .catch(() => undefined);
    update();
    const timer = window.setInterval(update, 6000);
    return () => { active = false; window.clearInterval(timer); };
  }, [orderId]);

  const filtered = useMemo(() => menu.filter((item) =>
    (activeCategory === "All" || item.category === activeCategory)
    && `${item.name} ${item.description}`.toLowerCase().includes(search.toLowerCase()),
  ), [menu, activeCategory, search]);
  const featuredCoffee = menu.filter((item) => item.category === "Coffee").slice(0, 3);
  const cartItems = Object.values(cart);
  const subtotal = cartItems.reduce((sum, line) => sum + line.item.price * line.quantity, 0);
  const discount = appliedCoupon ? Math.round(subtotal * appliedCoupon.discountPercent / 100) : 0;
  const itemCount = cartItems.reduce((sum, line) => sum + line.quantity, 0);

  const updateQuantity = (item: MenuItem, amount: number) => {
    setCart((current) => {
      const next = { ...current };
      const quantity = (next[item.id]?.quantity || 0) + amount;
      if (quantity <= 0) delete next[item.id];
      else next[item.id] = { item, quantity };
      return next;
    });
  };
  const addToCart = (item: MenuItem) => {
    updateQuantity(item, 1);
    setCartOpen(true);
    setSelectedItem(null);
    notify(`${item.name} added to your bag.`);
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
    setTableError("");
  };
  const placeOrder = async () => {
    if (!tableNumber) {
      setTableError("Choose your table before placing an order.");
      return;
    }
    if (cartItems.length === 0 || placing) return;
    setPlacing(true);
    try {
      const order = await api<{ id: string; tableNumber: string }>("/api/orders", json("POST", {
        tableNumber, customerName, instructions, couponCode: appliedCoupon?.code || "",
        items: cartItems.map(({ item, quantity }) => ({ id: item.id, quantity })),
      }));
      setOrderId(order.id);
      setStatusTableNumber(order.tableNumber);
      setStatusOrder(null);
      setCart({});
      setInstructions("");
      setAppliedCoupon(null);
      setCouponInput("");
      setCartOpen(false);
      notify("Your order is on its way to the kitchen.");
    } catch (error) {
      notify(error instanceof Error ? error.message : "Unable to place your order.", "error");
      await onMenuChanged();
    } finally {
      setPlacing(false);
    }
  };

  return (
    <div className="customer-app">
      <header className="site-header">
        <Link className="brand-link" to="/" onClick={() => setMobileNav(false)}><img src="/logo.png" alt="SHAHI CAFE" /></Link>
        <button className={`mobile-nav-backdrop ${mobileNav ? "is-visible" : ""}`} type="button" aria-label="Close navigation" tabIndex={mobileNav ? 0 : -1} onClick={() => setMobileNav(false)} />
        <nav id="primary-navigation" className={`main-nav ${mobileNav ? "nav-open" : ""}`} aria-label="Main navigation">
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
            <label className="table-select" aria-label="Select your table">
              <Table2 size={16} />
              <select value={tableNumber} onChange={(event) => selectTable(event.target.value)} disabled={itemCount > 0} title={itemCount > 0 ? "Empty your bag to change tables" : "Choose a table"}>
                <option value="">Select table</option>
                {tables.filter((table) => table.active).map((table) => <option key={table.id} value={table.table_number}>Table {table.table_number}</option>)}
              </select>
              <ChevronDown size={14} />
            </label>
          )}
          {tableFromQr && <div className="qr-table-pill"><span /> Ordering at Table {tableFromQr.table_number}</div>}
          <button className="bag-button" onClick={() => setCartOpen(true)} aria-label={`Open bag, ${itemCount} items`}><ShoppingBag size={18} /><span>Bag</span>{itemCount > 0 && <b>{itemCount}</b>}</button>
          <button className={`mobile-menu-toggle ${mobileNav ? "is-open" : ""}`} type="button" onClick={() => setMobileNav(!mobileNav)} aria-label={mobileNav ? "Close navigation" : "Open navigation"} aria-expanded={mobileNav} aria-controls="primary-navigation">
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
          <div className="featured-grid">{featuredCoffee.map((item, index) => <ProductCard key={item.id} item={item} index={index} onClick={() => setSelectedItem(item)} onAdd={() => addToCart(item)} />)}</div>
        </section>

        <section className="menu-band" id="menu">
          <div className="section menu-section">
            <div className="menu-intro">
              <div><span className="eyebrow eyebrow-dark">A TABLE FULL OF GOOD THINGS</span><h2>Find your <em>favorite.</em></h2><p>From the first sip to the last bite, everything is made to be savored.</p></div>
              <label className="menu-search"><Search size={17} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search the menu" aria-label="Search menu" />{search && <button onClick={() => setSearch("")} aria-label="Clear search"><X size={15} /></button>}</label>
            </div>
            <div className="menu-toolbar">
              <div className="category-tabs" role="tablist">{categories.map((category) => <button key={category} className={activeCategory === category ? "category-active" : ""} onClick={() => setActiveCategory(category)}>{category === "Coffee" ? <Coffee size={15} /> : category === "Food" ? <UtensilsCrossed size={15} /> : category === "Snacks & Desserts" ? <Sparkles size={15} /> : null}{category}</button>)}</div>
              <span className="menu-count">{filtered.length} delicious things</span>
            </div>
            {filtered.length ? <div className="product-grid">{filtered.map((item, index) => <ProductCard key={item.id} item={item} index={index} onClick={() => setSelectedItem(item)} onAdd={() => addToCart(item)} />)}</div> : <div className="empty-menu"><Search size={24} /><strong>No matches this time</strong><span>Try a different search or category.</span></div>}
          </div>
        </section>

        <section className="offer-section">
          <div className="offer-photo" style={{ backgroundImage: `url("${imageUrl("photo-1511920170033-f8396924c348")}")` }} />
          <div className="offer-copy"><span className="eyebrow">A LITTLE SOMETHING EXTRA</span><h2>Your afternoon<br />just got <em>better.</em></h2><p>Pair any signature coffee with a freshly baked treat and make your slow moments count.</p>          <span className="offer-code"><BadgePercent size={17} /> USE ROYAL10 FOR 10% OFF YOUR ORDER</span><Link className="button button-gold" to="/menu#menu">Find your pairing <ArrowRight size={17} /></Link></div>
          <span className="offer-watermark">SHAHI</span>
        </section>

        <section className="section story-section" id="story">
          <div className="story-images">
            <img className="story-main" src={imageUrl("photo-1442512595331-e89e73853f31")} alt="Freshly brewed coffee" loading="lazy" onError={handleImageError} />
            <img className="story-small" src={imageUrl("photo-1493857671505-72967e2e2760")} alt="A warm cafe corner" loading="lazy" onError={handleImageError} />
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
          <div className="footer-brand"><img src="/logo.png" alt="SHAHI CAFE" /><p>A royal taste.<br />A modern experience.</p></div>
          <div className="footer-column"><span>EXPLORE</span><Link to="/menu#menu">The menu</Link><Link to="/story">Our story</Link><Link to="/reviews">Customer reviews</Link><Link to="/visit">Visit us</Link></div>
          <div className="footer-column"><span>COME FIND US</span><p>{settings?.address && !settings.address.toLowerCase().includes("not set") ? settings.address : "Address not set yet."}</p><p><Link to="/visit">View opening hours</Link></p></div>
          <div className="footer-column footer-signoff"><span>A LITTLE NOTE</span><p>Good coffee tastes even better<br />when shared. Bring someone along.</p><Link to="/menu#menu">Order something lovely <ArrowRight size={15} /></Link></div>
        </div>
        <div className="footer-bottom"><span>© 2026 SHAHI CAFE. MADE WITH CARE.</span><span>BDT · ৳</span></div>
      </footer>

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
        tableNumber={tableNumber}
        onTableChange={selectTable}
        onQuantity={updateQuantity}
        onClose={() => setCartOpen(false)}
        customerName={customerName}
        onName={setCustomerName}
        instructions={instructions}
        onInstructions={setInstructions}
        placing={placing}
        onPlace={placeOrder}
        tableLocked={Boolean(tableFromQr)}
        tableError={tableError}
      />}
      {selectedItem && <ProductModal item={selectedItem} onClose={() => setSelectedItem(null)} onAdd={() => addToCart(selectedItem)} />}
      {orderId && <OrderStatusModal orderId={orderId} tableNumber={statusTableNumber} order={statusOrder} onClose={() => { setOrderId(""); setStatusOrder(null); setStatusTableNumber(""); }} />}
    </div>
  );
}

function ProductCard({ item, index, onClick, onAdd }: { item: MenuItem; index: number; onClick: () => void; onAdd: () => void }) {
  return (
    <article className="product-card" style={{ animationDelay: `${Math.min(index, 6) * 55}ms` }}>
      <button className="product-image" onClick={onClick} aria-label={`View ${item.name} details`}><img src={imageUrl(item.image)} alt={item.name} loading="lazy" onError={handleImageError} />{item.featured > 0 && <span className="product-tag"><Flame size={12} /> CUSTOMER FAVORITE</span>}<span className="product-view"><ArrowUpRight size={17} /></span></button>
      <div className="product-details"><div><span className="product-category">{item.category}</span><button className="product-name" onClick={onClick}>{item.name}</button><p>{item.description}</p><strong className="product-price">{money(item.price)}</strong></div><button className="add-button" onClick={onAdd} aria-label={`Add ${item.name} to bag`}><Plus size={19} /></button></div>
    </article>
  );
}

function CartDrawer({ cart, total, discount, appliedCoupon, couponInput, onCouponInput, onApplyCoupon, onRemoveCoupon, applyingCoupon, tables, tableNumber, onTableChange, onQuantity, onClose, customerName, onName, instructions, onInstructions, placing, onPlace, tableLocked, tableError }: {
  cart: CartLine[]; total: number; discount: number; appliedCoupon: { code: string; discountPercent: number } | null; couponInput: string;
  onCouponInput: (value: string) => void; onApplyCoupon: () => void; onRemoveCoupon: () => void; applyingCoupon: boolean;
  tables: CafeTable[]; tableNumber: string; onTableChange: (value: string) => void; onQuantity: (item: MenuItem, amount: number) => void; onClose: () => void;
  customerName: string; onName: (value: string) => void; instructions: string; onInstructions: (value: string) => void; placing: boolean; onPlace: () => void; tableLocked: boolean; tableError: string;
}) {
  return <div className="overlay" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
    <aside className="cart-drawer" role="dialog" aria-modal="true" aria-label="Your bag">
      <div className="drawer-heading"><div><span className="eyebrow eyebrow-dark">YOUR LITTLE ORDER</span><h2>Your bag <span>{cart.reduce((sum, line) => sum + line.quantity, 0)}</span></h2></div><button className="icon-button" onClick={onClose} aria-label="Close bag"><X /></button></div>
      <div className="cart-content">
        {cart.length ? <>
          <div className="cart-lines">{cart.map(({ item, quantity }) => <div className="cart-line" key={item.id}><img src={imageUrl(item.image)} alt="" loading="lazy" onError={handleImageError} /><div className="cart-line-info"><strong>{item.name}</strong><span>{money(item.price)}</span><div className="quantity-control"><button onClick={() => onQuantity(item, -1)} aria-label={`Remove one ${item.name}`}><Minus size={13} /></button><span>{quantity}</span><button onClick={() => onQuantity(item, 1)} aria-label={`Add one ${item.name}`}><Plus size={13} /></button></div></div><strong className="line-total">{money(item.price * quantity)}</strong></div>)}</div>
          <div className="cart-form">
            <label className="form-label">Your name <span>OPTIONAL</span><input value={customerName} onChange={(event) => onName(event.target.value)} maxLength={100} placeholder="What should we call you?" /></label>
            {!tableLocked && <label className="form-label">Your table<select value={tableNumber} onChange={(event) => onTableChange(event.target.value)}><option value="">Choose your table</option>{tables.map((table) => <option key={table.id} value={table.table_number}>Table {table.table_number}</option>)}</select></label>}
            {tableLocked && <div className="cart-table-locked"><Table2 size={17} /><span>Ordering at <strong>Table {tableNumber}</strong></span><Check size={16} /></div>}
            <label className="form-label">A note for the kitchen <span>OPTIONAL</span><textarea value={instructions} onChange={(event) => onInstructions(event.target.value)} maxLength={500} placeholder="Allergies, extra sauce, oat milk..." rows={3} /></label>
            <div className="coupon-box"><label htmlFor="coupon-code">A little something extra</label><div><input id="coupon-code" aria-label="Coupon code" value={couponInput} disabled={Boolean(appliedCoupon) || applyingCoupon} onChange={(event) => onCouponInput(event.target.value.toUpperCase())} placeholder="Enter a coupon code" maxLength={30} />{appliedCoupon ? <button type="button" className="coupon-remove" onClick={onRemoveCoupon}>Remove</button> : <button type="button" onClick={onApplyCoupon} disabled={applyingCoupon || !couponInput.trim()}>{applyingCoupon ? "Checking…" : "Apply"}</button>}</div>{appliedCoupon && <small>{appliedCoupon.code} · {appliedCoupon.discountPercent}% off applied</small>}</div>
            {tableError && <div className="inline-error">{tableError}</div>}
          </div>
        </> : <div className="cart-empty"><span className="empty-bag-icon"><ShoppingBag size={27} /></span><h3>Your bag is taking a breather.</h3><p>Something delicious is just around the corner.</p><button className="button button-dark" onClick={onClose}>Explore the menu <ArrowRight size={16} /></button></div>}
      </div>
      {cart.length > 0 && <div className="cart-checkout"><div className="checkout-row"><span>Subtotal</span><strong>{money(total)}</strong></div>{discount > 0 && <div className="checkout-row checkout-discount"><span>Coupon savings</span><strong>−{money(discount)}</strong></div>}<div className="checkout-row checkout-total"><span>Total</span><strong>{money(total - discount)}</strong></div><button className="button button-dark checkout-button" disabled={placing || !tableNumber} onClick={onPlace}>{placing ? <span className="button-spinner" /> : <>Place my order <ArrowRight size={17} /></>}</button><p><CreditCard size={13} /> Pay at the counter · No surprise fees</p></div>}
    </aside>
  </div>;
}

function ProductModal({ item, onClose, onAdd }: { item: MenuItem; onClose: () => void; onAdd: () => void }) {
  return <div className="overlay modal-overlay" onMouseDown={(event) => event.target === event.currentTarget && onClose()}><div className="product-modal" role="dialog" aria-modal="true" aria-label={`${item.name} details`}><button className="modal-close" onClick={onClose} aria-label="Close details"><X /></button><img src={imageUrl(item.image)} alt={item.name} onError={handleImageError} /><div className="product-modal-copy"><span className="eyebrow eyebrow-dark">{item.category}</span><h2>{item.name}</h2><p>{item.description}</p><div className="modal-price">{money(item.price)} <span>Freshly made, just for you.</span></div><button className="button button-dark" onClick={onAdd}>Add to your bag <Plus size={17} /></button></div></div></div>;
}

function OrderStatusModal({ orderId, tableNumber, order, onClose }: { orderId: string; tableNumber: string; order: { status: string } | null; onClose: () => void }) {
  const current = orderStatuses.indexOf(order?.status || "New Order");
  return <div className="overlay modal-overlay"><div className="status-modal" role="dialog" aria-modal="true" aria-label="Order status"><button className="modal-close" onClick={onClose} aria-label="Close status"><X /></button><span className="status-icon"><Coffee /></span><span className="eyebrow eyebrow-dark">ORDER PLACED WITH LOVE</span><h2>We’ve got it.</h2><p className="status-order-id">Order {orderId} {tableNumber && `· Table ${tableNumber}`}</p><div className="status-steps">{orderStatuses.slice(0, 5).map((status, index) => <div className={`status-step ${index < current ? "step-done" : ""} ${index === current ? "step-current" : ""}`} key={status}><span>{index < current ? <Check size={12} /> : index + 1}</span><label>{status}</label></div>)}</div><p className="status-message"><Clock3 size={15} /> {order ? `Right now: ${order.status}` : "Getting your order details…"}</p><button className="button button-dark" onClick={onClose}>Lovely, thanks <ArrowRight size={16} /></button><small>Your order status updates here automatically.</small></div></div>;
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

function AdminDashboard({ email, notify, onLogout }: { email: string; notify: (message: string, tone?: "success" | "error") => void; onLogout: () => void }) {
  const [section, setSection] = useState("Overview");
  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [menu, setMenu] = useState<MenuItem[]>([]);
  const [tables, setTables] = useState<CafeTable[]>([]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [finance, setFinance] = useState<FinanceReport | null>(null);
  const [coupons, setCoupons] = useState<Coupon[]>([]);
  const [search, setSearch] = useState("");
  const [menuModal, setMenuModal] = useState<MenuItem | "new" | null>(null);
  const [couponModal, setCouponModal] = useState<Coupon | "new" | null>(null);
  const [expenseModal, setExpenseModal] = useState(false);
  const [busy, setBusy] = useState(true);
  const lastOrder = useRef("");

  const loadDashboard = useCallback(async (silent = false) => {
    try {
      const data = await api<DashboardData>("/api/admin/dashboard");
      if (lastOrder.current && data.recentOrders[0]?.id !== lastOrder.current && data.recentOrders[0]?.status === "New Order") {
        notify(`New order · Table ${data.recentOrders[0].tableNumber}`);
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
      const [menuData, tableData, expenseData, financeData, couponData] = await Promise.all([
        api<MenuItem[]>("/api/admin/menu"), api<CafeTable[]>("/api/admin/tables"), api<Expense[]>("/api/admin/expenses"), api<FinanceReport>("/api/admin/finance"), api<Coupon[]>("/api/admin/coupons"),
      ]);
      setMenu(menuData);
      setTables(tableData);
      setExpenses(expenseData);
      setFinance(financeData);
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

  const changeStatus = async (order: Order, status: string) => {
    try {
      await api(`/api/admin/orders/${order.id}`, json("PATCH", { status }));
      await loadDashboard(true);
      notify(`${order.id} moved to ${status.toLowerCase()}.`);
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
    setSection(next);
    if (["Menu", "Tables", "Finance", "Offers"].includes(next)) loadAdminData();
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  return <div className="admin-shell">
    <aside className="admin-sidebar">
      <div className="admin-brand"><img src="/logo.png" alt="SHAHI CAFE" /><span>BACK OFFICE<small>CAFE MANAGEMENT</small></span></div>
      <div className="admin-workspace"><span className="online-dot" />CAFE WORKSPACE <ChevronDown size={14} /></div>
      <span className="sidebar-label">WORKSPACE</span>
      <nav className="admin-nav">
        <AdminNavButton icon={<LayoutDashboard size={17} />} label="Overview" active={section === "Overview"} onClick={() => switchSection("Overview")} />
        <AdminNavButton icon={<ShoppingCart size={17} />} label="Orders" badge={dashboard?.pending || 0} active={section === "Orders"} onClick={() => switchSection("Orders")} />
        <AdminNavButton icon={<UtensilsCrossed size={17} />} label="Menu" active={section === "Menu"} onClick={() => switchSection("Menu")} />
        <AdminNavButton icon={<Table2 size={17} />} label="Tables & QR" active={section === "Tables"} onClick={() => switchSection("Tables")} />
        <AdminNavButton icon={<BadgePercent size={17} />} label="Offers" active={section === "Offers"} onClick={() => switchSection("Offers")} />
        <AdminNavButton icon={<Banknote size={17} />} label="Finance" active={section === "Finance"} onClick={() => switchSection("Finance")} />
        <AdminNavButton icon={<Star size={17} />} label="Reviews" active={section === "Reviews"} onClick={() => switchSection("Reviews")} />
        <AdminNavButton icon={<Settings2 size={17} />} label="Website Settings" active={section === "Website Settings"} onClick={() => switchSection("Website Settings")} />
      </nav>
      <div className="sidebar-note"><span><Sparkles size={15} /></span><strong>A small reminder</strong><p>Great hospitality is in all the little things.</p></div>
      <div className="admin-profile"><span className="profile-avatar">{email.slice(0, 1).toUpperCase()}</span><div><strong>{email.split("@")[0]}</strong><small>Administrator</small></div><button onClick={handleLogout} title="Sign out"><LogOut size={17} /></button></div>
    </aside>
    <main className="admin-main">
      <header className="admin-topbar"><div className="admin-crumb">SHAHI CAFE <ChevronRight size={13} /> <strong>{section}</strong></div><div className="admin-top-actions"><span className="live-status"><span /> LIVE</span><span className="admin-date">{new Date().toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })}</span><span className="admin-user-mini">{email.split("@")[0]}</span></div></header>
      <div className="admin-content">
        {section === "Overview" && <OverviewSection dashboard={dashboard} busy={busy} onOrders={() => switchSection("Orders")} onStatus={changeStatus} />}
        {section === "Orders" && <OrdersSection orders={dashboard?.recentOrders || []} onStatus={changeStatus} />}
        {section === "Menu" && <MenuManagement menu={menu} search={search} onSearch={setSearch} onNew={() => setMenuModal("new")} onEdit={setMenuModal} onRefresh={loadAdminData} notify={notify} />}
        {section === "Tables" && <TablesManagement tables={tables} onRefresh={loadAdminData} notify={notify} />}
        {section === "Offers" && <CouponManagement coupons={coupons} onNew={() => setCouponModal("new")} onEdit={setCouponModal} onRefresh={loadAdminData} notify={notify} />}
        {section === "Finance" && <FinanceManagement report={finance} dashboard={dashboard} expenses={expenses} onNewExpense={() => setExpenseModal(true)} onRefresh={loadAdminData} notify={notify} />}
        {section === "Reviews" && <ReviewManagement notify={notify} />}
        {section === "Website Settings" && <WebsiteSettingsManagement notify={notify} />}
      </div>
    </main>
    {menuModal && <MenuItemModal item={menuModal === "new" ? null : menuModal} onClose={() => setMenuModal(null)} onSaved={async () => { setMenuModal(null); await loadAdminData(); notify("Menu saved. It’s live on the customer menu."); }} notify={notify} />}
    {couponModal && <CouponModal coupon={couponModal === "new" ? null : couponModal} onClose={() => setCouponModal(null)} onSaved={async () => { setCouponModal(null); await loadAdminData(); notify("Offer saved."); }} notify={notify} />}
    {expenseModal && <ExpenseModal onClose={() => setExpenseModal(false)} onSaved={async () => { setExpenseModal(false); await loadAdminData(); notify("Expense recorded."); }} notify={notify} />}
  </div>;
}

function AdminNavButton({ icon, label, active, badge, onClick }: { icon: React.ReactNode; label: string; active: boolean; badge?: number; onClick: () => void }) {
  return <button className={`admin-nav-button ${active ? "admin-nav-active" : ""}`} aria-label={label} title={label} onClick={onClick}>{icon}<span>{label}</span>{Boolean(badge) && <b>{badge}</b>}</button>;
}

function OverviewSection({ dashboard, busy, onOrders, onStatus }: { dashboard: DashboardData | null; busy: boolean; onOrders: () => void; onStatus: (order: Order, status: string) => void }) {
  const greeting = new Date().getHours() < 12 ? "Good morning" : new Date().getHours() < 17 ? "Good afternoon" : "Good evening";
  const weekday = new Date().toLocaleDateString("en-BD", { weekday: "long" }).toUpperCase();
  const statCards = [
    { label: "TODAY’S REVENUE", value: money(dashboard?.revenue || 0), icon: <Banknote />, change: "Today so far", tone: "gold" },
    { label: "TODAY’S ORDERS", value: dashboard?.orders || 0, icon: <ShoppingBag />, change: "Orders received", tone: "green" },
    { label: "NEEDS YOUR EYES", value: dashboard?.pending || 0, icon: <Clock3 />, change: "Open orders", tone: "amber" },
    { label: "TODAY’S EXPENSES", value: money(dashboard?.expenses || 0), icon: <ArrowDownRight />, change: "Recorded today", tone: "amber" },
    { label: "NET PROFIT TODAY", value: money(dashboard?.profit || 0), icon: <TrendingUp />, change: "Revenue − expenses", tone: "violet" },
    { label: "ACTIVE TABLES", value: dashboard?.activeTables || 0, icon: <Table2 />, change: "Ready for guests", tone: "green" },
  ];
  return <div className="admin-page">
    <div className="admin-page-heading"><div><span className="eyebrow">{weekday} · A FRESH START</span><h1>{greeting}<span>,</span> team.</h1><p>Here’s the shape of your cafe today.</p></div><div className="admin-heading-actions"><span className="sync-chip"><span /> Updates every 5 sec</span><button className="admin-action-button" onClick={onOrders}><ShoppingCart size={15} /> View orders <ArrowRight size={15} /></button></div></div>
    <div className="stat-grid">{statCards.map((card) => <div className="stat-card" key={card.label}><div className="stat-top"><span>{card.label}</span><span className={`stat-icon stat-${card.tone}`}>{card.icon}</span></div><strong>{busy ? "—" : card.value}</strong><small>{card.change}</small></div>)}</div>
    <div className="overview-grid">
      <section className="admin-panel sales-panel"><div className="panel-heading"><div><span className="panel-kicker">THE BIG PICTURE</span><h2>Sales at a glance</h2></div><span className="period-chip">LAST 7 DAYS <ChevronDown size={13} /></span></div><SalesChart sales={dashboard?.sales || []} /><div className="chart-foot"><span><i className="legend-dot" /> Daily revenue</span><strong>{money((dashboard?.sales || []).reduce((total, point) => total + point.revenue, 0))}<small> · this week</small></strong></div></section>
      <section className="admin-panel popular-panel"><div className="panel-heading"><div><span className="panel-kicker">THE CROWD-PLEASERS</span><h2>Most loved</h2></div><span className="popular-icon"><Flame size={16} /></span></div>{dashboard?.popular.length ? <div className="popular-list">{dashboard.popular.map((item, index) => <div className="popular-row" key={item.name}><span className={`popular-rank rank-${index + 1}`}>0{index + 1}</span><span className="popular-name">{item.name}<small>{item.quantity} ordered</small></span><span className="popular-bars"><i style={{ width: `${Math.max(14, (item.quantity / (dashboard.popular[0].quantity || 1)) * 100)}%` }} /></span></div>)}</div> : <EmptyState title="Your next best-seller is brewing" text="Popular orders will appear here." />}</section>
    </div>
    <section className="admin-panel recent-panel"><div className="panel-heading"><div><span className="panel-kicker">FRESH FROM THE FLOOR</span><h2>Recent orders</h2></div><button className="panel-link" onClick={onOrders}>All orders <ArrowRight size={14} /></button></div><OrderTable orders={(dashboard?.recentOrders || []).slice(0, 5)} onStatus={onStatus} compact /></section>
    <div className="dashboard-bottom-note"><span><Sparkles size={16} /></span><p><strong>Taking care of the little things?</strong> You’re making someone’s day, one cup at a time.</p><span className="bottom-note-stars">✳</span></div>
  </div>;
}

function SalesChart({ sales }: { sales: DashboardData["sales"] }) {
  const values = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(Date.now() - (6 - index) * 86400000).toISOString().slice(0, 10);
    return sales.find((sale) => sale.day === date)?.revenue || 0;
  });
  const max = Math.max(...values, 1000);
  const points = values.map((value, index) => `${32 + index * 75},${122 - (value / max) * 92}`).join(" ");
  const labels = Array.from({ length: 7 }, (_, index) => new Date(Date.now() - (6 - index) * 86400000).toLocaleDateString("en-GB", { weekday: "short" }));
  return <div className="chart-wrap"><svg viewBox="0 0 510 150" preserveAspectRatio="none" role="img" aria-label="Daily sales over the last seven days"><defs><linearGradient id="salesFill" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor="#c99b61" stopOpacity=".22" /><stop offset="100%" stopColor="#c99b61" stopOpacity="0" /></linearGradient></defs>{[30, 65, 100, 135].map((y) => <line key={y} x1="25" x2="500" y1={y} y2={y} stroke="#2b292a" strokeDasharray="3 5" />)}<polygon points={`32,136 ${points} 482,136`} fill="url(#salesFill)" /><polyline points={points} fill="none" stroke="#d7ad72" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />{values.map((value, index) => <circle key={index} cx={32 + index * 75} cy={122 - (value / max) * 92} r={index === 6 ? 4 : 2.5} fill={index === 6 ? "#d7ad72" : "#f1e4d1"} stroke="#1b191a" strokeWidth="2" />)}</svg><div className="chart-labels">{labels.map((label, index) => <span className={index === 6 ? "chart-label-today" : ""} key={label}>{label}</span>)}</div></div>;
}

function OrderTable({ orders, onStatus, compact = false }: { orders: Order[]; onStatus: (order: Order, status: string) => void; compact?: boolean }) {
  if (!orders.length) return <EmptyState title="No orders just yet" text="When an order comes in, you’ll see it right here." />;
  return <div className="table-scroll"><table className={`orders-table ${compact ? "orders-table-compact" : ""}`}><thead><tr><th>ORDER</th><th>TABLE</th><th>WHAT THEY ORDERED</th><th>AMOUNT</th><th>TIME</th><th>STATUS</th></tr></thead><tbody>{orders.map((order) => <tr key={order.id}><td><strong className="order-id">{order.id}</strong>{order.customerName && <small className="order-customer">{order.customerName}</small>}</td><td><span className="table-number-badge">T{order.tableNumber}</span></td><td><span className="ordered-items">{order.items.map((item) => `${item.quantity}× ${item.name}`).join(", ")}</span>{order.instructions && <small className="order-instructions" title={order.instructions}>✦ {order.instructions}</small>}</td><td><strong>{money(order.total)}</strong></td><td><span className="order-time">{new Date(order.createdAt + (order.createdAt.includes("Z") ? "" : "Z")).toLocaleTimeString("en-BD", { hour: "2-digit", minute: "2-digit" })}</span></td><td><select className={`status-select status-${order.status.toLowerCase().replaceAll(" ", "-")}`} value={order.status} onChange={(event) => onStatus(order, event.target.value)} aria-label={`Update status for ${order.id}`}>{orderStatuses.map((status) => <option value={status} key={status}>{status}</option>)}</select></td></tr>)}</tbody></table></div>;
}

function OrdersSection({ orders, onStatus }: { orders: Order[]; onStatus: (order: Order, status: string) => void }) {
  const [filter, setFilter] = useState("All orders");
  const filtered = filter === "All orders" ? orders : orders.filter((order) => order.status === filter);
  return <div className="admin-page"><div className="admin-page-heading"><div><span className="eyebrow">THE HEART OF THE CAFE</span><h1>Order <em>board.</em></h1><p>Everything that’s cooking, ready to go, or already served.</p></div><span className="live-status live-status-large"><span /> LIVE · REFRESHES EVERY 5 SEC</span></div><div className="order-filter-row">{["All orders", "New Order", "Preparing", "Ready to Serve", "Completed"].map((item) => <button className={filter === item ? "order-filter-active" : ""} key={item} onClick={() => setFilter(item)}>{item}{item === "All orders" && <span>{orders.length}</span>}</button>)}</div><section className="admin-panel full-orders-panel"><div className="panel-heading"><div><span className="panel-kicker">TODAY & RECENT</span><h2>Order queue <small>{filtered.length} orders</small></h2></div><span className="sync-chip"><span /> Live</span></div><OrderTable orders={filtered} onStatus={onStatus} /></section><p className="orders-footnote"><Bell size={14} /> New orders appear automatically. Select any status to update its progress.</p></div>;
}

function EmptyState({ title, text }: { title: string; text: string }) {
  return <div className="admin-empty"><span><Coffee size={19} /></span><strong>{title}</strong><p>{text}</p></div>;
}

function MenuManagement({ menu, search, onSearch, onNew, onEdit, onRefresh, notify }: {
  menu: MenuItem[]; search: string; onSearch: (value: string) => void; onNew: () => void; onEdit: (item: MenuItem) => void; onRefresh: () => Promise<void>; notify: (message: string, tone?: "success" | "error") => void;
}) {
  const filtered = menu.filter((item) => item.name.toLowerCase().includes(search.toLowerCase()));
  const deleteItem = async (item: MenuItem) => {
    if (!window.confirm(`Remove ${item.name} from the menu?`)) return;
    try {
      await api(`/api/admin/menu/${item.id}`, json("DELETE"));
      await onRefresh();
      notify(`${item.name} removed from the menu.`);
    } catch (error) { notify(error instanceof Error ? error.message : "Could not remove item.", "error"); }
  };
  const toggleAvailability = async (item: MenuItem) => {
    try {
      await api(`/api/admin/menu/${item.id}`, json("PATCH", { ...item, featured: Boolean(item.featured), available: !item.available }));
      await onRefresh();
      notify(`${item.name} is now ${item.available ? "unavailable" : "available"}.`);
    } catch (error) { notify(error instanceof Error ? error.message : "Could not update item.", "error"); }
  };
  return <div className="admin-page"><div className="admin-page-heading"><div><span className="eyebrow">A MENU MADE WITH CARE</span><h1>Menu <em>studio.</em></h1><p>Keep the good things current. Changes go live on the customer menu.</p></div><button className="admin-action-button" onClick={onNew}><Plus size={16} /> Add a menu item</button></div><div className="management-toolbar"><label className="admin-search"><Search size={16} /><input value={search} onChange={(event) => onSearch(event.target.value)} placeholder="Find something..." /></label><span>{menu.length} items · {menu.filter((item) => item.available).length} available</span></div><div className="admin-menu-grid">{filtered.map((item) => <article className={`admin-menu-card ${!item.available ? "item-unavailable" : ""}`} key={item.id}><img src={imageUrl(item.image)} alt={item.name} loading="lazy" onError={handleImageError} /><div className="admin-menu-info"><div className="admin-menu-meta"><span>{item.category}</span><button className={`availability-toggle ${item.available ? "is-available" : ""}`} onClick={() => toggleAvailability(item)} aria-label={`Mark ${item.name} ${item.available ? "unavailable" : "available"}`}>{item.available ? "Available" : "Paused"}</button></div><h3>{item.name}</h3><p>{item.description}</p><div className="admin-menu-card-bottom"><strong>{money(item.price)}</strong><div><button onClick={() => onEdit(item)} aria-label={`Edit ${item.name}`}><Settings2 size={15} /></button><button onClick={() => deleteItem(item)} aria-label={`Delete ${item.name}`}><Trash2 size={15} /></button></div></div></div></article>)}</div></div>;
}

function MenuItemModal({ item, onClose, onSaved, notify }: { item: MenuItem | null; onClose: () => void; onSaved: () => Promise<void>; notify: (message: string, tone?: "success" | "error") => void }) {
  const [name, setName] = useState(item?.name || "");
  const [category, setCategory] = useState(item?.category || "Coffee");
  const [description, setDescription] = useState(item?.description || "");
  const [price, setPrice] = useState(item?.price ?? "");
  const [image, setImage] = useState(item?.image || "");
  const [featured, setFeatured] = useState(Boolean(item?.featured));
  const [available, setAvailable] = useState(item ? Boolean(item.available) : true);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const uploadImage = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      notify("Choose an image smaller than 5 MB.", "error");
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
    setSaving(true);
    try {
      await api(item ? `/api/admin/menu/${item.id}` : "/api/admin/menu", json(item ? "PATCH" : "POST", { name, category, description, price: Number(price), image, featured, available }));
      await onSaved();
    } catch (error) { notify(error instanceof Error ? error.message : "Could not save this item.", "error"); }
    finally { setSaving(false); }
  };
  return <div className="overlay modal-overlay"><form className="admin-form-modal" onSubmit={save}><button type="button" className="modal-close" onClick={onClose} aria-label="Close form"><X /></button><span className="eyebrow eyebrow-dark">{item ? "A SMALL MENU UPDATE" : "SOMETHING NEW FOR THE MENU"}</span><h2>{item ? "Edit this favorite." : "Add a new favorite."}</h2><div className="admin-form-grid"><label>Item name<input required maxLength={100} value={name} onChange={(event) => setName(event.target.value)} placeholder="e.g. Shahi iced latte" /></label><label>Category<select value={category} onChange={(event) => setCategory(event.target.value)}>{["Coffee", "Food", "Snacks & Desserts"].map((value) => <option key={value}>{value}</option>)}</select></label><label>Price (BDT)<input required type="number" min="0" step="1" value={price} onChange={(event) => setPrice(event.target.value)} placeholder="320" /></label><label>Photo URL<input maxLength={500} value={image} onChange={(event) => setImage(event.target.value)} placeholder="https://... or Unsplash photo ID" /></label><label>Upload a photo<input type="file" accept="image/jpeg,image/png,image/webp" disabled={uploading} onChange={uploadImage} />{uploading && <small className="upload-progress">Uploading image…</small>}</label><label className="form-span-2">Description<textarea maxLength={300} rows={3} value={description} onChange={(event) => setDescription(event.target.value)} placeholder="What makes it special?" /></label></div><div className="form-switches"><label><input type="checkbox" checked={featured} onChange={(event) => setFeatured(event.target.checked)} /> Customer favorite</label><label><input type="checkbox" checked={available} onChange={(event) => setAvailable(event.target.checked)} /> Available to order</label></div><div className="admin-modal-actions"><button type="button" className="admin-cancel" onClick={onClose}>Cancel</button><button className="admin-action-button" disabled={saving || uploading}>{saving ? "Saving..." : item ? "Save changes" : "Add to menu"} <ArrowRight size={15} /></button></div></form></div>;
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
  const remove = async (coupon: Coupon) => {
    if (!window.confirm(`Delete offer ${coupon.code}?`)) return;
    try {
      await api(`/api/admin/coupons/${coupon.code}`, json("DELETE"));
      await onRefresh();
      notify(`${coupon.code} removed.`);
    } catch (error) {
      notify(error instanceof Error ? error.message : "Could not remove offer.", "error");
    }
  };
  return <div className="admin-page">
    <div className="admin-page-heading"><div><span className="eyebrow">A LITTLE SOMETHING EXTRA</span><h1>Offers & <em>coupons.</em></h1><p>Every discount is validated on the server and applied to the order total.</p></div><button className="admin-action-button" onClick={onNew}><Plus size={16} /> Create an offer</button></div>
    <div className="coupon-admin-grid">{coupons.map((coupon) => <article className={`coupon-admin-card ${!coupon.active ? "coupon-paused" : ""}`} key={coupon.code}>
      <div className="coupon-card-icon"><BadgePercent size={19} /></div><div className="coupon-card-detail"><span>{coupon.active ? "LIVE OFFER" : "PAUSED"}</span><h2>{coupon.code}</h2><strong>{coupon.discountPercent}% <small>off an order</small></strong><p>{coupon.expiresAt ? `Valid through ${coupon.expiresAt}` : "No expiry date"}</p></div>
      <div className="coupon-card-actions"><button onClick={() => onEdit(coupon)}>Edit offer</button><button onClick={() => toggle(coupon)}>{coupon.active ? "Pause" : "Activate"}</button>{coupon.code !== "ROYAL10" && <button className="coupon-delete" onClick={() => remove(coupon)} aria-label={`Delete ${coupon.code}`}><Trash2 size={15} /></button>}</div>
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
  useEffect(() => {
    let active = true;
    Promise.all(tables.map(async (table) => [table.id, await QRCode.toDataURL(`${window.location.origin}/menu?table=${table.table_number}`, { width: 240, margin: 1, color: { dark: "#28201b", light: "#ffffff" } })] as const))
      .then((entries) => active && setCodes(Object.fromEntries(entries)))
      .catch((error: Error) => active && notify(`Unable to generate QR codes: ${error.message}`, "error"));
    return () => { active = false; };
  }, [tables, notify]);
  const addTable = async (event: React.FormEvent) => {
    event.preventDefault();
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
    if (!/^\d{1,2}$/.test(value.trim())) {
      notify("Enter a one- or two-digit table number.", "error");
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
  return <div className="admin-page"><div className="admin-page-heading"><div><span className="eyebrow">EVERY TABLE HAS ITS OWN LITTLE DOOR</span><h1>Tables & <em>QR codes.</em></h1><p>Guests scan, pick their favorites, and their order lands at the right table.</p></div><button className="admin-action-button" onClick={printCodes}><CreditCard size={16} /> Print table codes</button></div><form className="add-table-form" onSubmit={addTable}><div><strong>Set another place at the table</strong><span>Use any two-digit table number.</span></div><label>TABLE #<input value={newNumber} maxLength={2} pattern="\\d{1,2}" required onChange={(event) => setNewNumber(event.target.value.replace(/\D/g, "").slice(0, 2))} placeholder="09" /></label><button className="admin-action-button"><Plus size={15} /> Add table</button></form><div className="table-qr-grid">{tables.map((table) => <article className={`qr-card ${!table.active ? "qr-inactive" : ""}`} key={table.id}><div className="qr-card-top"><span className={table.active ? "table-live" : "table-paused"}><i />{table.active ? "OPEN FOR ORDERS" : "PAUSED"}</span><button onClick={() => renameTable(table)}>Edit #</button><button onClick={() => toggleTable(table)}>{table.active ? "Pause table" : "Open table"}</button></div><div className="qr-code-image">{codes[table.id] ? <img src={codes[table.id]} alt={`QR code for table ${table.table_number}`} /> : <span className="button-spinner" />}</div><h3>Table {table.table_number}</h3><p>Scan to open the menu at this table.</p><div className="qr-link">/menu?table={table.table_number}</div></article>)}</div><p className="print-hint"><Sparkles size={15} /> Each QR code locks the guest’s order to its own table.</p></div>;
}

function FinanceManagement({ report, dashboard, expenses, onNewExpense, onRefresh, notify }: { report: FinanceReport | null; dashboard: DashboardData | null; expenses: Expense[]; onNewExpense: () => void; onRefresh: () => Promise<void>; notify: (message: string, tone?: "success" | "error") => void }) {
  const [period, setPeriod] = useState<"daily" | "weekly" | "monthly">("daily");
  const totalExpenses = report?.expenses[period] || 0;
  const revenue = report?.revenue[period] || 0;
  const profit = report?.profit[period] || 0;
  const allExpenses = expenses.reduce((sum, expense) => sum + expense.amount, 0);
  const deleteExpense = async (expense: Expense) => {
    if (!window.confirm(`Remove expense “${expense.title}”?`)) return;
    try { await api(`/api/admin/expenses/${expense.id}`, json("DELETE")); await onRefresh(); notify("Expense removed."); }
    catch (error) { notify(error instanceof Error ? error.message : "Could not remove expense.", "error"); }
  };
  return <div className="admin-page">
    <div className="admin-page-heading"><div><span className="eyebrow">THE NUMBERS, WITHOUT THE NOISE</span><h1>Money <em>matters.</em></h1><p>A clear view of what came in, what went out, and what’s left.</p></div><button className="admin-action-button" onClick={onNewExpense}><Plus size={16} /> Add an expense</button></div>
    <div className="report-period-tabs">{(["daily", "weekly", "monthly"] as const).map((value) => <button key={value} className={period === value ? "report-period-active" : ""} onClick={() => setPeriod(value)}>{value[0].toUpperCase() + value.slice(1)} report</button>)}</div>
    <div className="finance-stat-grid"><FinanceStat title={`${period[0].toUpperCase() + period.slice(1)} revenue`} amount={revenue} note="Orders excluding cancellations" icon={<ArrowUpRight />} /><FinanceStat title={`${period[0].toUpperCase() + period.slice(1)} expenses`} amount={totalExpenses} note="Recorded business expenses" icon={<ArrowDownRight />} /><FinanceStat title={`${period[0].toUpperCase() + period.slice(1)} net profit`} amount={profit} note="Revenue − expenses" icon={<TrendingUp />} accent /></div>
    <div className="finance-period-summary"><span>DAILY <strong>{money(report?.profit.daily || 0)}</strong></span><i /><span>WEEKLY <strong>{money(report?.profit.weekly || 0)}</strong></span><i /><span>MONTHLY <strong>{money(report?.profit.monthly || 0)}</strong></span></div>
    <div className="finance-split">
      <section className="admin-panel finance-chart-panel"><div className="panel-heading"><div><span className="panel-kicker">A WEEK IN THE CAFE</span><h2>Revenue rhythm</h2></div><span className="period-chip">LAST 7 DAYS</span></div><SalesChart sales={dashboard?.sales || []} /><div className="finance-report-note"><span><TrendingUp size={15} /></span><p>Net profit = revenue from placed orders − business expenses. Cancelled orders are excluded.</p></div></section>
      <section className="admin-panel expense-category-panel"><div className="panel-heading"><div><span className="panel-kicker">WHERE IT GOES</span><h2>Expense mix</h2></div><Banknote size={18} className="muted-icon" /></div>{expenses.length ? <div className="expense-categories">{Object.entries(expenses.reduce<Record<string, number>>((acc, expense) => { acc[expense.category] = (acc[expense.category] || 0) + expense.amount; return acc; }, {})).map(([category, amount]) => <div className="expense-category-row" key={category}><span>{category}</span><i><b style={{ width: `${Math.max(6, amount / (allExpenses || 1) * 100)}%` }} /></i><strong>{money(amount)}</strong></div>)}</div> : <EmptyState title="Start with the small stuff" text="Record your first expense to see the mix." />}</section>
    </div>
    <section className="admin-panel expenses-panel"><div className="panel-heading"><div><span className="panel-kicker">EVERY LITTLE LINE ITEM</span><h2>Expense journal <small>{expenses.length} entries</small></h2></div><button className="panel-link" onClick={onNewExpense}><Plus size={14} /> Add expense</button></div>{expenses.length ? <div className="table-scroll"><table className="expenses-table"><thead><tr><th>EXPENSE</th><th>CATEGORY</th><th>DATE</th><th>DETAILS</th><th>AMOUNT</th><th /></tr></thead><tbody>{expenses.map((expense) => <tr key={expense.id}><td><strong>{expense.title}</strong></td><td><span className="expense-category-tag">{expense.category}</span></td><td>{expense.date}</td><td>{expense.description || "—"}</td><td><strong>{money(expense.amount)}</strong></td><td><button className="delete-expense" onClick={() => deleteExpense(expense)} title="Delete expense"><Trash2 size={15} /></button></td></tr>)}</tbody></table></div> : <EmptyState title="No expenses recorded" text="Add your daily costs to get a clearer picture of profit." />}</section>
  </div>;
}

function FinanceStat({ title, amount, note, icon, accent = false }: { title: string; amount: number; note: string; icon: React.ReactNode; accent?: boolean }) {
  return <article className={`finance-stat ${accent ? "finance-stat-accent" : ""}`}><div><span>{title}</span><i>{icon}</i></div><strong>{money(amount)}</strong><small>{note}</small></article>;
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
