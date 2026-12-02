import { useCallback, useEffect, useState } from "react";
import type { ChangeEvent, FormEvent } from "react";
import { Check, ExternalLink, ImagePlus, Save, Star, Trash2, X } from "lucide-react";
import { api, json } from "./api";
import { handleImageError, imageUrl } from "./image-assets";
import type { MenuItem, SiteSettings } from "./types";

type AdminReview = {
  id: number;
  menuItemId: number | null;
  itemName: string;
  customerName: string;
  rating: number;
  content: string;
  photoUrl: string;
  verified: number;
  isDemo: boolean;
  status: "pending" | "approved" | "rejected";
  createdAt: string;
};
type AdminReviewSummary = {
  totalReviews: number;
  averageRating: number;
  pendingReviews: number;
  demoReviewCount: number;
  items: { id: number; name: string; available: number; averageRating: number; reviewCount: number }[];
};

const days = ["Saturday", "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday"];
const storyFields: { key: keyof SiteSettings["story"]; label: string }[] = [
  { key: "intro", label: "Introduction" },
  { key: "beginning", label: "Our Beginning" },
  { key: "philosophy", label: "Our Philosophy" },
  { key: "coffee", label: "Our Coffee" },
  { key: "food", label: "Our Food" },
  { key: "whyChoose", label: "Why Choose SHAHI CAFE?" },
];

export function WebsiteSettingsManagement({ notify }: { notify: (message: string, tone?: "success" | "error") => void }) {
  const [settings, setSettings] = useState<SiteSettings | null>(null);
  const [busy, setBusy] = useState(true);
  const [saving, setSaving] = useState(false);
  const [galleryInput, setGalleryInput] = useState("");
  const [galleryUploading, setGalleryUploading] = useState(false);

  const load = useCallback(async () => {
    try {
      const current = await api<SiteSettings>("/api/admin/site-settings");
      setSettings(current);
      setGalleryInput(current.galleryImages.join("\n"));
    } catch (error) {
      notify(error instanceof Error ? error.message : "Unable to load website settings.", "error");
    } finally {
      setBusy(false);
    }
  }, [notify]);
  useEffect(() => { void load(); }, [load]);

  const updateText = (key: "address" | "phone" | "email" | "latitude" | "longitude" | "mapEmbedUrl" | "directionsUrl", value: string) => {
    setSettings((current) => current ? { ...current, [key]: value } : current);
  };
  const uploadGalleryImage = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (!file.type.match(/^image\/(jpeg|png|webp)$/) || file.size > 5 * 1024 * 1024) return notify("Choose a JPG, PNG, or WebP image under 5 MB.", "error");
    const currentCount = galleryInput.split(/\r?\n/).map((value) => value.trim()).filter(Boolean).length;
    if (currentCount >= 12) return notify("The cafe gallery supports up to 12 images.", "error");
    setGalleryUploading(true);
    try {
      const formData = new FormData();
      formData.append("image", file);
      const uploaded = await api<{ url: string }>("/api/admin/upload", { method: "POST", body: formData });
      setGalleryInput((current) => [...current.split(/\r?\n/).map((value) => value.trim()).filter(Boolean), uploaded.url].join("\n"));
      notify("Gallery image uploaded. Save settings to publish it.");
    } catch (error) {
      notify(error instanceof Error ? error.message : "Unable to upload the gallery image.", "error");
    } finally {
      setGalleryUploading(false);
    }
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!settings) return;
    setSaving(true);
    try {
      const galleryImages = galleryInput.split(/\r?\n/).map((value) => value.trim()).filter(Boolean);
      const saved = await api<SiteSettings>("/api/admin/site-settings", json("PUT", { ...settings, galleryImages }));
      setSettings(saved);
      setGalleryInput(saved.galleryImages.join("\n"));
      notify("Website settings saved.");
    } catch (error) {
      notify(error instanceof Error ? error.message : "Unable to save website settings.", "error");
    } finally {
      setSaving(false);
    }
  };

  if (busy) return <div className="admin-page"><div className="admin-page-heading"><span className="eyebrow eyebrow-dark">PUBLIC WEBSITE</span><h1>Website settings</h1></div><div className="admin-loading">Loading saved settings…</div></div>;
  if (!settings) return <div className="admin-page"><div className="admin-page-heading"><span className="eyebrow eyebrow-dark">PUBLIC WEBSITE</span><h1>Website settings</h1></div><div className="admin-error-state">Website settings could not be loaded. Please try again.</div><button className="button button-dark" onClick={() => { setBusy(true); void load(); }}>Retry</button></div>;

  return <div className="admin-page website-settings-page">
    <div className="admin-page-heading"><div><span className="eyebrow eyebrow-dark">PUBLIC WEBSITE</span><h1>Website settings</h1><p>Update public contact details, location, hours, and page content. Unset values stay clearly marked on the site.</p></div><a className="admin-preview-link" href="/visit" target="_blank" rel="noreferrer">Preview Visit Us <ExternalLink size={14} /></a></div>
    <form className="website-settings-form" onSubmit={save}>
      <section className="settings-card"><div className="settings-card-heading"><span className="settings-number">01</span><div><h2>Location & contact</h2><p>Only enter verified cafe details. Map previews stay hidden until configured.</p></div></div>
        <div className="settings-fields"><label>Full address<input value={settings.address} onChange={(event) => updateText("address", event.target.value)} maxLength={320} placeholder="Street, area, city, postal code" /></label><label>Phone number<input value={settings.phone} onChange={(event) => updateText("phone", event.target.value)} maxLength={40} placeholder="+880 ..." /></label><label>Email address<input type="email" value={settings.email} onChange={(event) => updateText("email", event.target.value)} maxLength={320} placeholder="hello@example.com" /></label></div>
        <h3 className="settings-subheading">Google Maps</h3><div className="settings-fields"><label>Latitude<input value={settings.latitude} onChange={(event) => updateText("latitude", event.target.value)} placeholder="Example: 23.7806" inputMode="decimal" /></label><label>Longitude<input value={settings.longitude} onChange={(event) => updateText("longitude", event.target.value)} placeholder="Example: 90.4193" inputMode="decimal" /></label><label className="settings-span-two">Google Maps embed URL<input type="url" value={settings.mapEmbedUrl} onChange={(event) => updateText("mapEmbedUrl", event.target.value)} placeholder="https://www.google.com/maps/embed?..." /></label><label className="settings-span-two">Google Maps directions URL<input type="url" value={settings.directionsUrl} onChange={(event) => updateText("directionsUrl", event.target.value)} placeholder="https://www.google.com/maps/dir/..." /></label></div>
      </section>
      <section className="settings-card"><div className="settings-card-heading"><span className="settings-number">02</span><div><h2>Opening hours</h2><p>Leave both fields blank for a day that is closed or not yet configured.</p></div></div>
        <div className="settings-hours">{days.map((day) => <div className="settings-hour-row" key={day}><strong>{day}</strong><label>Opens<input type="time" value={settings.hours[day]?.open || ""} onChange={(event) => setSettings((current) => current ? { ...current, hours: { ...current.hours, [day]: { ...current.hours[day], open: event.target.value } } } : current)} /></label><label>Closes<input type="time" value={settings.hours[day]?.close || ""} onChange={(event) => setSettings((current) => current ? { ...current, hours: { ...current.hours, [day]: { ...current.hours[day], close: event.target.value } } } : current)} /></label></div>)}</div>
      </section>
      <section className="settings-card"><div className="settings-card-heading"><span className="settings-number">03</span><div><h2>Social links & gallery</h2><p>Use secure HTTPS links. Gallery URLs should point to images you have permission to publish.</p></div></div>
        <div className="settings-fields"><label>Instagram URL<input type="url" value={settings.social.instagram} onChange={(event) => setSettings((current) => current ? { ...current, social: { ...current.social, instagram: event.target.value } } : current)} placeholder="https://instagram.com/..." /></label><label>Facebook URL<input type="url" value={settings.social.facebook} onChange={(event) => setSettings((current) => current ? { ...current, social: { ...current.social, facebook: event.target.value } } : current)} placeholder="https://facebook.com/..." /></label><label>TikTok URL<input type="url" value={settings.social.tiktok} onChange={(event) => setSettings((current) => current ? { ...current, social: { ...current.social, tiktok: event.target.value } } : current)} placeholder="https://tiktok.com/@..." /></label><label className="settings-span-two">Cafe gallery image URLs (one per line)<textarea rows={5} value={galleryInput} onChange={(event) => setGalleryInput(event.target.value)} placeholder="https://...&#10;/uploads/cafe-interior.jpg" /><small>Up to 12 images. Supports HTTPS image URLs and uploaded files under /uploads/.</small></label><label className="settings-span-two gallery-upload-field">Upload a gallery photo<input type="file" accept="image/jpeg,image/png,image/webp" disabled={galleryUploading} onChange={uploadGalleryImage} /><small>{galleryUploading ? "Uploading image…" : "JPG, PNG, or WebP · up to 5 MB. Saving settings publishes the new image."}</small></label></div>
      </section>
      <section className="settings-card"><div className="settings-card-heading"><span className="settings-number">04</span><div><h2>Our Story content</h2><p>Replace each editable prompt with accurate business information before publishing it.</p></div></div>
        <div className="settings-fields story-settings-fields">{storyFields.map(({ key, label }) => <label key={key}>{label}<textarea rows={3} maxLength={3000} value={settings.story[key]} onChange={(event) => setSettings((current) => current ? { ...current, story: { ...current.story, [key]: event.target.value } } : current)} /></label>)}</div>
      </section>
      <section className="settings-card review-verification-setting"><div><span className="settings-number">05</span><div><h2>Review verification</h2><p>When enabled, customers must provide a completed order ID containing the reviewed item.</p></div></div><label className="settings-toggle"><input type="checkbox" checked={settings.reviewsRequirePurchase} onChange={(event) => setSettings({ ...settings, reviewsRequirePurchase: event.target.checked })} /><span />Require a verified purchase before review submission</label></section>
      <div className="settings-save-row"><span><Check size={15} /> Settings save to the application database</span><button className="button button-dark" disabled={saving}>{saving ? "Saving…" : <>Save website settings <Save size={16} /></>}</button></div>
    </form>
  </div>;
}

export function ReviewManagement({ notify }: { notify: (message: string, tone?: "success" | "error") => void }) {
  const [reviews, setReviews] = useState<AdminReview[]>([]);
  const [menu, setMenu] = useState<MenuItem[]>([]);
  const [summary, setSummary] = useState<AdminReviewSummary | null>(null);
  const [status, setStatus] = useState("pending");
  const [itemId, setItemId] = useState("");
  const [busy, setBusy] = useState(true);

  const load = useCallback(async () => {
    setBusy(true);
    try {
      const query = new URLSearchParams({ status });
      if (itemId) query.set("itemId", itemId);
      const [list, menuItems, stats] = await Promise.all([
        api<AdminReview[]>(`/api/admin/reviews?${query.toString()}`),
        api<MenuItem[]>("/api/admin/menu"),
        api<AdminReviewSummary>("/api/admin/reviews/summary"),
      ]);
      setReviews(list);
      setMenu(menuItems);
      setSummary(stats);
    } catch (error) {
      notify(error instanceof Error ? error.message : "Unable to load reviews.", "error");
    } finally {
      setBusy(false);
    }
  }, [status, itemId, notify]);
  useEffect(() => { void load(); }, [load]);

  const moderate = async (review: AdminReview, nextStatus: AdminReview["status"]) => {
    try {
      await api(`/api/admin/reviews/${review.id}`, json("PATCH", { status: nextStatus }));
      notify(`Review ${nextStatus}.`);
      await load();
    } catch (error) {
      notify(error instanceof Error ? error.message : "Unable to update this review.", "error");
    }
  };
  const remove = async (review: AdminReview) => {
    if (!window.confirm(`Permanently delete the review for ${review.itemName}?`)) return;
    try {
      await api(`/api/admin/reviews/${review.id}`, { method: "DELETE" });
      notify("Review deleted.");
      await load();
    } catch (error) {
      notify(error instanceof Error ? error.message : "Unable to delete this review.", "error");
    }
  };

  return <div className="admin-page review-management-page">
    <div className="admin-page-heading"><div><span className="eyebrow eyebrow-dark">CUSTOMER VOICE</span><h1>Review management</h1><p>Demo seed entries are labeled, unverified, removable, and excluded from customer ratings.</p></div></div>
    <div className="review-admin-summary"><article><span>CAFE AVERAGE</span><strong>{summary?.totalReviews ? summary.averageRating.toFixed(1) : "—"}<small> / 5</small></strong></article><article><span>APPROVED REVIEWS</span><strong>{summary?.totalReviews || 0}</strong></article><article><span>AWAITING APPROVAL</span><strong>{summary?.pendingReviews || 0}</strong></article></div>
    <details className="review-rating-breakdown"><summary>Average ratings by menu item</summary><div>{summary?.items.map((item) => <span key={item.id}>{item.name}<strong>{item.reviewCount ? `${item.averageRating.toFixed(1)} / 5` : "No ratings"}<small>{item.reviewCount ? ` · ${item.reviewCount}` : ""}</small></strong></span>)}</div></details>
    <div className="review-admin-toolbar"><label>Status<select value={status} onChange={(event) => setStatus(event.target.value)}><option value="pending">Pending</option><option value="approved">Approved</option><option value="rejected">Rejected</option><option value="all">All reviews</option></select></label><label>Menu item<select value={itemId} onChange={(event) => setItemId(event.target.value)}><option value="">All items</option>{menu.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label><span>{reviews.length} {reviews.length === 1 ? "review" : "reviews"}</span></div>
    {busy ? <div className="admin-loading">Loading customer reviews…</div> : !reviews.length ? <div className="admin-empty-state"><Star size={24} /><strong>No reviews in this view</strong><span>New customer submissions will appear here for moderation.</span></div> : <div className="admin-review-list">{reviews.map((review) => <article className="admin-review-card" key={review.id}>
      <div className="admin-review-image">{review.photoUrl ? <img src={imageUrl(review.photoUrl)} alt="Customer-submitted review" loading="lazy" onError={handleImageError} /> : <ImagePlus size={22} />}</div>
      <div className="admin-review-body"><div className="admin-review-meta"><span className={`review-status-pill review-status-${review.status}`}>{review.status}</span>{review.isDemo && <span className="demo-review-label">DEMO SEED · NOT A CUSTOMER</span>}<small>{new Date(`${review.createdAt.replace(" ", "T")}Z`).toLocaleString()}</small></div><h3>{review.itemName}</h3><div className="admin-review-customer"><strong>{review.customerName}</strong>{!review.isDemo && review.verified ? <span><Check size={12} /> Verified purchase</span> : null}<span className="admin-review-stars">{Array.from({ length: 5 }, (_, i) => <Star size={13} key={i} fill={i < review.rating ? "currentColor" : "none"} />)}</span></div><p>{review.content}</p>
        <div className="admin-review-actions">{review.status !== "approved" && <button className="admin-approve-button" onClick={() => moderate(review, "approved")}><Check size={14} /> Approve</button>}{review.status !== "rejected" && <button className="admin-reject-button" onClick={() => moderate(review, "rejected")}><X size={14} /> Reject</button>}<button className="admin-delete-button" onClick={() => void remove(review)}><Trash2 size={14} /> Delete</button></div>
      </div>
    </article>)}</div>}
  </div>;
}
