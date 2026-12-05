import { useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { ArrowRight, ArrowUpRight, Check, Clock3, Coffee, MapPin, Search, Send, Star, UtensilsCrossed, X } from "lucide-react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import { api, json } from "./api";
import { handleImageError, imageUrl } from "./image-assets";
import { PriceTag } from "./PriceTag";
import type { CustomerReview, MenuReviewSummary, ReviewSummary, SiteSettings } from "./types";

const galleryPlaceholders = [
  "photo-1442512595331-e89e73853f31",
  "photo-1493857671505-72967e2e2760",
  "photo-1511920170033-f8396924c348",
  "photo-1495474472287-4d71bcdd2085",
];
const days = ["Saturday", "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday"];

function revealImage(event: React.SyntheticEvent<HTMLImageElement>) {
  event.currentTarget.classList.add("image-loaded");
}

function PageHero({ eyebrow, title, subtitle, image }: { eyebrow: string; title: string; subtitle: string; image: string }) {
  return <section className="editorial-hero" style={{ backgroundImage: `linear-gradient(90deg,rgba(30,23,19,.78),rgba(30,23,19,.18)),url("${imageUrl(image)}")` }}>
    <div><span className="eyebrow"><span />{eyebrow}</span><h1>{title}</h1><p>{subtitle}</p></div>
  </section>;
}

function Gallery({ images }: { images: string[] }) {
  const isPlaceholder = images.length === 0;
  const pictures = isPlaceholder ? galleryPlaceholders : images;
  return <div className="editorial-gallery">
    {pictures.map((src, index) => <figure key={`${src}-${index}`}><img className="image-fade-in" src={imageUrl(src)} alt={isPlaceholder ? "Representative cafe photography; replace in Website Settings" : `SHAHI CAFE gallery ${index + 1}`} loading="lazy" decoding="async" onLoad={revealImage} onError={handleImageError} />{isPlaceholder && <figcaption>Representative cafe photography</figcaption>}</figure>)}
  </div>;
}

export function StoryPage({ settings }: { settings: SiteSettings }) {
  return <div className="editorial-page story-page">
    <PageHero eyebrow="THE SHAHI CAFE STORY" title="Our Story" subtitle="A royal taste. A modern experience." image="photo-1495474472287-4d71bcdd2085" />
    <section className="story-introduction"><span className="eyebrow eyebrow-dark">A PLACE TO PAUSE</span><h2>Made for good moments<br />and <em>good company.</em></h2><p>{settings.story.intro}</p></section>
    <section className="story-chapters">
      <article><span>01 / THE BEGINNING</span><h2>Every story starts<br />somewhere.</h2><p>{settings.story.beginning}</p></article>
      <div className="chapter-image chapter-image-one"><img className="image-fade-in" src={imageUrl("photo-1493857671505-72967e2e2760")} alt="Warm cafe interior" loading="lazy" decoding="async" onLoad={revealImage} onError={handleImageError} /></div>
      <div className="chapter-image chapter-image-two"><img className="image-fade-in" src={imageUrl("photo-1442512595331-e89e73853f31")} alt="Coffee being prepared" loading="lazy" decoding="async" onLoad={revealImage} onError={handleImageError} /></div>
      <article><span>02 / OUR PHILOSOPHY</span><h2>Care in every<br /><em>little detail.</em></h2><p>{settings.story.philosophy}</p></article>
      <article><span>03 / OUR COFFEE</span><h2>A better kind<br />of <em>daily ritual.</em></h2><p>{settings.story.coffee}</p></article>
      <div className="chapter-image chapter-image-three"><img className="image-fade-in" src={imageUrl("photo-1509042239860-f550ce710b93")} alt="A cup of freshly served coffee" loading="lazy" decoding="async" onLoad={revealImage} onError={handleImageError} /></div>
      <div className="chapter-image chapter-image-four"><img className="image-fade-in" src={imageUrl("photo-1553909489-cd47e0ef937f")} alt="Cafe food photo unavailable" loading="lazy" decoding="async" onLoad={revealImage} onError={handleImageError} /></div>
      <article><span>04 / OUR FOOD</span><h2>Thoughtfully made.<br /><em>Easy to love.</em></h2><p>{settings.story.food}</p></article>
    </section>
    <section className="story-values"><span className="eyebrow eyebrow-dark">WHY SHAHI CAFE</span><h2>A little more <em>thoughtful.</em></h2><p>{settings.story.whyChoose}</p><div className="story-value-points"><span><Coffee />A considered cup</span><span><UtensilsCrossed />Food made with care</span><span><Check />A welcome for everyone</span></div></section>
    <section className="story-gallery"><div className="page-section-heading"><span className="eyebrow eyebrow-dark">A GLIMPSE INSIDE</span><h2>Good things, <em>in good company.</em></h2></div><Gallery images={settings.galleryImages} /></section>
    <section className="editorial-cta"><span className="eyebrow">YOUR TABLE IS WAITING</span><h2>Come experience<br />SHAHI CAFE.</h2><Link className="button button-gold" to="/visit">Plan your visit <ArrowRight size={17} /></Link></section>
  </div>;
}

export function ReviewsPage({ settings, notify }: { settings: SiteSettings; notify: (message: string, tone?: "success" | "error") => void }) {
  const [items, setItems] = useState<MenuReviewSummary[]>([]);
  const [summary, setSummary] = useState<ReviewSummary | null>(null);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("All");
  const [sort, setSort] = useState("newest");
  const [busy, setBusy] = useState(true);
  const [selected, setSelected] = useState<{ item: MenuReviewSummary; mode: "write" | "view" } | null>(null);
  const categories = useMemo(() => ["All", ...new Set(items.map((item) => item.category))], [items]);

  const load = async () => {
    setBusy(true);
    try {
      const [menu, stats] = await Promise.all([
        api<MenuReviewSummary[]>("/api/reviews/menu"),
        api<ReviewSummary>("/api/reviews/summary"),
      ]);
      setItems(menu);
      setSummary(stats);
    } catch (error) {
      notify(error instanceof Error ? error.message : "Unable to load food reviews.", "error");
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => { void load(); }, []);

  const visibleItems = useMemo(() => {
    const filtered = items.filter((item) => (category === "All" || item.category === category)
      && `${item.name} ${item.description}`.toLowerCase().includes(search.toLowerCase()));
    return filtered.sort((a, b) => {
      if (sort === "highest") return (b.averageRating - a.averageRating) || (b.reviewCount - a.reviewCount) || a.name.localeCompare(b.name);
      if (sort === "most") return (b.reviewCount - a.reviewCount) || (b.averageRating - a.averageRating) || a.name.localeCompare(b.name);
      return (b.latestReviewAt || "").localeCompare(a.latestReviewAt || "") || a.name.localeCompare(b.name);
    });
  }, [items, category, search, sort]);

  return <div className="editorial-page reviews-page">
    <PageHero eyebrow="CUSTOMER REVIEWS & DEMO EXAMPLES" title="What People Say" subtitle="Explore customer reviews and clearly labeled examples." image="photo-1498804103079-a6351b050096" />
    <section className="reviews-summary">
      <div className="overall-rating"><span className="eyebrow eyebrow-dark">THE SHAHI CAFE COMMUNITY</span><div className="overall-number">{summary?.totalReviews ? summary.averageRating.toFixed(1) : "—"}<span>/ 5</span></div><StarRow rating={summary?.averageRating || 0} /><p>{summary?.totalReviews ? `${summary.totalReviews} approved customer ${summary.totalReviews === 1 ? "review" : "reviews"}` : "No customer reviews yet. Be the first to share yours."}</p>{Boolean(summary?.demoReviewCount) && <small className="demo-review-disclosure">{summary?.demoReviewCount} demo examples are labeled and excluded from customer ratings.</small>}</div>
      <div className="rating-distribution">{[5, 4, 3, 2, 1].map((rating) => {
        const count = summary?.distribution[rating] || 0;
        const percent = summary?.totalReviews ? count / summary.totalReviews * 100 : 0;
        return <div className="rating-row" key={rating}><span>{rating} <Star size={12} fill="currentColor" /></span><div><i style={{ width: `${percent}%` }} /></div><small>{count}</small></div>;
      })}</div>
    </section>
    <section className="review-discovery">
      <div className="page-section-heading"><span className="eyebrow eyebrow-dark">EXPLORE THE MENU</span><h2>Every bite has a <em>story.</em></h2><p>Browse all available food and drinks, then share a review of your favorite.</p></div>
      <div className="review-toolbar">
        <label className="review-search"><Search size={16} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search every menu item" aria-label="Search food items" /></label>
        <label className="review-select"><span>Category</span><select value={category} onChange={(event) => setCategory(event.target.value)}>{categories.map((value) => <option key={value}>{value}</option>)}</select></label>
        <label className="review-select"><span>Sort by</span><select value={sort} onChange={(event) => setSort(event.target.value)}><option value="newest">Newest reviews</option><option value="highest">Highest rated</option><option value="most">Most reviewed</option></select></label>
      </div>
      {busy ? <div className="review-skeletons">{[1, 2, 3, 4].map((i) => <div key={i} className="review-skeleton" />)}</div>
        : visibleItems.length ? <div className="review-product-grid">{visibleItems.map((item) => <article className="review-product-card" key={item.id}>
          <div className="review-product-image"><img className="image-fade-in" src={imageUrl(item.image)} alt={item.name} loading="lazy" decoding="async" onLoad={revealImage} onError={handleImageError} /><span>{item.category}</span></div>
          <div className="review-product-copy"><h3>{item.name}</h3><div className="review-product-rating">{item.reviewCount ? <><StarRow rating={item.averageRating} /><strong>{item.averageRating.toFixed(1)}</strong><small>({item.reviewCount})</small>{Boolean(item.demoReviewCount) && <small>{item.demoReviewCount} demo</small>}</> : item.demoReviewCount ? <small>{item.demoReviewCount} demo {item.demoReviewCount === 1 ? "example" : "examples"} · not customer ratings</small> : <small>No reviews yet</small>}</div><PriceTag className="review-product-price" price={item.price} finalPrice={item.finalPrice} hasDiscount={item.hasDiscount} discountLabel={item.discountLabel} />
            <div className="review-product-actions"><button className="button button-dark" onClick={() => setSelected({ item, mode: "write" })}>Write a review <Send size={14} /></button><button className="button button-outline" onClick={() => setSelected({ item, mode: "view" })}>View reviews</button></div>
          </div>
        </article>)}</div>
          : <div className="empty-menu"><Search size={22} /><strong>No menu items match</strong><span>Try a different search or category.</span></div>}
    </section>
    {selected?.mode === "write" && <ReviewForm item={selected.item} requirePurchase={settings.reviewsRequirePurchase} notify={notify} onClose={() => setSelected(null)} onSubmitted={async () => { setSelected(null); await load(); }} />}
    {selected?.mode === "view" && <ReviewListDialog item={selected.item} onClose={() => setSelected(null)} />}
  </div>;
}

function StarRow({ rating }: { rating: number }) {
  return <span className="star-row" aria-label={`${rating.toFixed(1)} out of 5 stars`}>{[1, 2, 3, 4, 5].map((star) => <Star key={star} size={14} fill={star <= Math.round(rating) ? "currentColor" : "none"} />)}</span>;
}

function reviewToken() {
  const key = "shahi-review-token";
  let token = window.localStorage.getItem(key);
  if (!token || !/^[a-f0-9-]{36}$/i.test(token)) {
    token = window.crypto.randomUUID();
    window.localStorage.setItem(key, token);
  }
  return token;
}

function ReviewDialogOverlay({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  const overlayRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCloseRef.current();
      }
    };

    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", closeOnEscape);
    overlayRef.current?.querySelector<HTMLButtonElement>(".modal-close")?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", closeOnEscape);
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, []);

  return createPortal(
    <div
      ref={overlayRef}
      className="overlay review-overlay modal-overlay"
      onClick={(event) => {
        if (event.target === event.currentTarget) onCloseRef.current();
      }}
    >
      {children}
    </div>,
    document.body,
  );
}

function ReviewForm({ item, requirePurchase, notify, onClose, onSubmitted }: { item: MenuReviewSummary; requirePurchase: boolean; notify: (message: string, tone?: "success" | "error") => void; onClose: () => void; onSubmitted: () => Promise<void> }) {
  const [name, setName] = useState("");
  const [rating, setRating] = useState(0);
  const [content, setContent] = useState("");
  const [orderId, setOrderId] = useState("");
  const [photo, setPhoto] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (rating < 1) return notify("Choose a star rating before submitting.", "error");
    if (photo && (!photo.type.match(/^image\/(jpeg|png|webp)$/) || photo.size > 5 * 1024 * 1024)) return notify("Choose a JPG, PNG, or WebP photo under 5 MB.", "error");
    setSaving(true);
    try {
      let photoUrl = "";
      if (photo) {
        const formData = new FormData();
        formData.append("image", photo);
        const upload = await api<{ url: string }>("/api/reviews/upload", { method: "POST", body: formData });
        photoUrl = upload.url;
      }
      await api("/api/reviews", json("POST", { menuItemId: item.id, customerName: name, rating, content, photoUrl, orderId, reviewerToken: reviewToken() }));
      notify("Thank you — your review is saved and awaiting approval.");
      await onSubmitted();
    } catch (error) {
      notify(error instanceof Error ? error.message : "Unable to submit your review.", "error");
    } finally {
      setSaving(false);
    }
  };
  return <ReviewDialogOverlay onClose={onClose}>
    <form className="review-dialog" onSubmit={submit} role="dialog" aria-modal="true" aria-labelledby="review-form-title">
      <button type="button" className="modal-close" onClick={onClose} aria-label="Close review form"><X /></button>
      <span className="eyebrow eyebrow-dark">YOUR EXPERIENCE MATTERS</span><h2 id="review-form-title">Review {item.name}</h2><p className="review-dialog-note">Your review will appear after our team approves it.</p>
      <label className="form-label">Your name<input required minLength={2} maxLength={80} value={name} onChange={(event) => setName(event.target.value)} placeholder="Name shown with your review" /></label>
      <div className="review-rating-picker"><span>Your rating</span><div>{[1, 2, 3, 4, 5].map((star) => <button key={star} type="button" onClick={() => setRating(star)} aria-label={`${star} star${star > 1 ? "s" : ""}`}><Star size={25} fill={rating >= star ? "currentColor" : "none"} /></button>)}</div></div>
      <label className="form-label">Your review<textarea required minLength={10} maxLength={2000} rows={4} value={content} onChange={(event) => setContent(event.target.value)} placeholder="What did you enjoy about this item?" /></label>
      {requirePurchase && <label className="form-label">Completed order ID<input required value={orderId} onChange={(event) => setOrderId(event.target.value)} placeholder="For example, SC-..." /><small>Only completed orders containing this item are verified.</small></label>}
      <label className="form-label">Add a food photo <span>OPTIONAL</span><input type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => setPhoto(event.target.files?.[0] || null)} /><small>JPG, PNG, or WebP · up to 5 MB</small></label>
      <button className="button button-dark review-submit" disabled={saving}>{saving ? "Saving your review…" : <>Submit review <ArrowRight size={16} /></>}</button>
    </form>
  </ReviewDialogOverlay>;
}

function ReviewListDialog({ item, onClose }: { item: MenuReviewSummary; onClose: () => void }) {
  const [reviews, setReviews] = useState<CustomerReview[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    const loadReviews = async () => {
      setLoading(true);
      setError("");
      try {
        const result = await api<CustomerReview[]>(`/api/reviews/items/${item.id}`);
        if (active) setReviews(result);
      } catch (reason) {
        if (active) setError(reason instanceof Error ? reason.message : "Unable to load reviews.");
      } finally {
        if (active) setLoading(false);
      }
    };
    void loadReviews();
    return () => {
      active = false;
    };
  }, [item.id, retry]);
  return <ReviewDialogOverlay onClose={onClose}>
    <div className="review-dialog review-list-dialog" role="dialog" aria-modal="true" aria-labelledby="review-list-title"><button type="button" className="modal-close" onClick={onClose} aria-label="Close reviews"><X /></button>
      <span className="eyebrow eyebrow-dark">CUSTOMER NOTES & DEMO EXAMPLES</span><h2 id="review-list-title">Reviews for {item.name}</h2>
      {loading ? <div className="review-load-state" role="status">Loading reviews…</div>
        : error ? <div className="review-load-state review-load-error" role="alert"><strong>We couldn’t load the reviews.</strong><span>{error}</span><button type="button" className="button button-outline review-retry-button" onClick={() => setRetry((current) => current + 1)}>Try again</button></div>
          : !reviews.length ? <div className="review-empty-state" role="status"><Star size={24} /><strong>No approved reviews yet</strong><span>Be the first to share your experience.</span></div>
            : <div className="review-list">{reviews.map((review) => <article key={review.id} className="customer-review"><div className="customer-review-heading"><div><strong>{review.customerName}</strong>{review.isDemo && <span className="demo-review-label">DEMO · NOT CUSTOMER FEEDBACK</span>}{!review.isDemo && review.verified && <span className="verified-purchase"><Check size={12} /> Verified purchase</span>}</div><small>{new Date(`${review.createdAt.replace(" ", "T")}Z`).toLocaleDateString()}</small></div><StarRow rating={review.rating} /><p>{review.content}</p>{review.photoUrl && <img className="customer-review-photo image-fade-in" src={imageUrl(review.photoUrl)} alt={`Photo shared by ${review.customerName}`} loading="lazy" decoding="async" onLoad={revealImage} onError={handleImageError} />}</article>)}</div>}
    </div>
  </ReviewDialogOverlay>;
}

export function VisitPage({ settings }: { settings: SiteSettings }) {
  const directions = settings.directionsUrl || (settings.latitude && settings.longitude
    ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(`${settings.latitude},${settings.longitude}`)}`
    : "");
  const hasAddress = settings.address && !settings.address.toLowerCase().includes("not set");
  return <div className="editorial-page visit-page">
    <PageHero eyebrow="WE LOOK FORWARD TO WELCOMING YOU" title="Find Your Way to SHAHI CAFE" subtitle="We look forward to welcoming you." image="photo-1497366754035-f200968a6e72" />
    <section className="visit-introduction"><div><span className="eyebrow eyebrow-dark">COME AS YOU ARE</span><h2>Your next favorite<br /><em>table awaits.</em></h2><p>We look forward to welcoming you. Find our location and current opening hours below.</p></div><div className="visit-address-card"><span className="visit-icon"><MapPin /></span><div><small>OUR ADDRESS</small><strong>{settings.address || "Address not set yet."}</strong><span>{!hasAddress && "Update the real cafe address in Website Settings."}</span></div></div></section>
    <section className="location-section"><div className="location-map">
      {settings.mapEmbedUrl ? <iframe title="SHAHI CAFE Google Maps location" src={settings.mapEmbedUrl} loading="lazy" referrerPolicy="no-referrer-when-downgrade" allowFullScreen /> : <div className="map-placeholder"><span><MapPin size={28} /></span><strong>Map location not set yet</strong><p>Add a Google Maps embed URL in Website Settings to show the real cafe location here.</p></div>}
    </div><div className="location-details"><span className="eyebrow eyebrow-dark">PLAN YOUR VISIT</span><h2>Easy to find.<br /><em>Lovely to stay.</em></h2><p>{hasAddress ? settings.address : "The cafe address will appear here once configured by the SHAHI CAFE team."}</p>
      {directions ? <a className="button button-dark" href={directions} target="_blank" rel="noopener noreferrer">Get directions <ArrowUpRight size={16} /></a> : <button className="button button-disabled" disabled>Directions available soon</button>}
      <dl className="visit-contact-list"><div><dt>Call</dt><dd>{settings.phone ? <a href={`tel:${settings.phone.replace(/[^\d+]/g, "")}`}>{settings.phone}</a> : "Phone number not set"}</dd></div><div><dt>Email</dt><dd>{settings.email ? <a href={`mailto:${settings.email}`}>{settings.email}</a> : "Email not set"}</dd></div></dl>
      <div className="visit-contact-actions">{settings.phone ? <a className="button button-outline" href={`tel:${settings.phone.replace(/[^\d+]/g, "")}`}>Call now <ArrowUpRight size={14} /></a> : <button className="button button-disabled" disabled>Call details soon</button>}{settings.email ? <a className="button button-outline" href={`mailto:${settings.email}`}>Contact us <ArrowUpRight size={14} /></a> : <button className="button button-disabled" disabled>Contact details soon</button>}</div>
      <div className="visit-socials"><span>Follow SHAHI CAFE</span>{settings.social.instagram && <a href={settings.social.instagram} target="_blank" rel="noopener noreferrer">Instagram <ArrowUpRight size={11} /></a>}{settings.social.facebook && <a href={settings.social.facebook} target="_blank" rel="noopener noreferrer">Facebook <ArrowUpRight size={11} /></a>}{settings.social.tiktok && <a href={settings.social.tiktok} target="_blank" rel="noopener noreferrer">TikTok <ArrowUpRight size={11} /></a>}{!settings.social.instagram && !settings.social.facebook && !settings.social.tiktok && <small>Social links will appear when configured.</small>}</div>
    </div></section>
    <section className="hours-section"><div className="page-section-heading"><span className="eyebrow eyebrow-dark">OPENING HOURS</span><h2>Make a little time<br />for <em>something good.</em></h2><p>Hours are set by the cafe team and may change on holidays.</p></div><div className="hours-card">{days.map((day) => {
      const hours = settings.hours[day];
      return <div className="hours-row" key={day}><span>{day}</span><strong>{hours?.open && hours?.close ? `${formatTime(hours.open)} — ${formatTime(hours.close)}` : "Hours not set"}</strong></div>;
    })}</div></section>
    <section className="visit-services"><span className="eyebrow eyebrow-dark">A GOOD VISIT, YOUR WAY</span><h2>Drop by for a <em>while.</em></h2><div className="service-grid"><article><Coffee /><strong>Stay for coffee</strong><span>Find a cup that suits your moment.</span></article><article><UtensilsCrossed /><strong>Share a bite</strong><span>Explore the full menu before you arrive.</span></article><article><Clock3 /><strong>Take your time</strong><span>Check our current hours before visiting.</span></article></div></section>
    <section className="story-gallery"><div className="page-section-heading"><span className="eyebrow eyebrow-dark">THE SHAHI CAFE SPACE</span><h2>A little look <em>around.</em></h2></div><Gallery images={settings.galleryImages} /></section>
    <section className="visit-faq"><span className="eyebrow eyebrow-dark">A FEW HELPFUL NOTES</span><h2>Before you <em>visit.</em></h2><details><summary>Can I order before I arrive?</summary><p>Yes. Browse the menu and place an order online. For dine-in, use your table's QR code or choose an available table.</p></details><details><summary>How do I get directions?</summary><p>Use the directions link once the cafe team has configured the real location in Website Settings.</p></details><details><summary>Where can I find the latest opening hours?</summary><p>The schedule above is maintained by the cafe team. Please check back for updates around holidays.</p></details></section>
    <section className="editorial-cta"><span className="eyebrow">A ROYAL TASTE. A MODERN EXPERIENCE.</span><h2>We’ll save you<br />a <em>seat.</em></h2><Link className="button button-gold" to="/menu#menu">View the menu <ArrowRight size={17} /></Link></section>
  </div>;
}

function formatTime(value: string) {
  const [hour, minute] = value.split(":").map(Number);
  return new Date(2000, 0, 1, hour, minute).toLocaleTimeString("en", { hour: "numeric", minute: "2-digit" });
}
