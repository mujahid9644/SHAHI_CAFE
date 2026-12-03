import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, ArrowRight, Check, ChevronLeft, Clock3, Download, KeyRound, LogOut, RefreshCw, ShieldCheck, Trash2, X } from "lucide-react";
import { api, json } from "./api";

type OwnerSession = { authenticated: boolean; id: string | null; configured: boolean; adminEmail: string | null };
type DeletionCategory = { id: string; label: string; description: string };
type ProtectedTable = { table: string; reason: string };
type DeletionCatalog = { available: DeletionCategory[]; protectedTables: ProtectedTable[]; dateTrackingNotice: string };
type ExportHistoryJob = { id: string; format: string; categories: string[]; status: "queued" | "running" | "completed" | "failed"; recordCount: number; createdAt: string; expiresAt: string };
type ExportHistory = { totalCount: number; removableCount: number; activeCount: number; jobs: ExportHistoryJob[] };
type DeletionPreview = {
  categoryCounts: { id: string; label: string; count: number; untrackedCount: number; protectedCount: number }[];
  totalCount: number;
  totalRecordsDeleted: number;
  blockers: { label: string; count: number; message: string }[];
  relatedEffects: { label: string; count: number; note: string; deleted: boolean }[];
  canDelete: boolean;
  confirmationToken: string;
};
type DeletionResult = { totalDeleted: number; categoryDeleted: number; relatedDeleted: number };
type ExportHistoryDeleteResult = { deletedCount: number; failedCount: number; activePreserved: number };

const todayInDhaka = () => {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const part = (type: string) => parts.find((value) => value.type === type)?.value || "";
  return `${part("year")}-${part("month")}-${part("day")}`;
};
const shiftDate = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
const displayDate = (value: string) => new Date(value).toLocaleString("en-BD", { dateStyle: "medium", timeStyle: "short" });

export function OwnerAdmin({ notify, onHome }: {
  notify: (message: string, tone?: "success" | "error") => void;
  onHome: () => void;
}) {
  const [session, setSession] = useState<OwnerSession | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [ownerId, setOwnerId] = useState("");
  const [password, setPassword] = useState("");
  const [signingIn, setSigningIn] = useState(false);
  const [catalog, setCatalog] = useState<DeletionCatalog | null>(null);
  const [selectedCategories, setSelectedCategories] = useState<string[]>([]);
  const [allTime, setAllTime] = useState(true);
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [loadingCatalog, setLoadingCatalog] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [preview, setPreview] = useState<DeletionPreview | null>(null);
  const [confirmation, setConfirmation] = useState("");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [exportHistory, setExportHistory] = useState<ExportHistory | null>(null);
  const [loadingExportHistory, setLoadingExportHistory] = useState(false);
  const [historyDialogOpen, setHistoryDialogOpen] = useState(false);
  const [historyConfirmation, setHistoryConfirmation] = useState("");
  const [deletingHistory, setDeletingHistory] = useState(false);
  const [ownerPassword, setOwnerPassword] = useState("");
  const [newAdminPassword, setNewAdminPassword] = useState("");
  const [confirmAdminPassword, setConfirmAdminPassword] = useState("");
  const [changingAdminPassword, setChangingAdminPassword] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [passwordError, setPasswordError] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    void api<OwnerSession>("/api/owner/session")
      .then((result) => { if (active) setSession(result); })
      .catch((requestError) => { if (active) setError(requestError instanceof Error ? requestError.message : "Unable to check owner access."); })
      .finally(() => { if (active) setCheckingSession(false); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!session?.authenticated) return;
    let active = true;
    setLoadingCatalog(true);
    void api<DeletionCatalog>("/api/owner/deletion/catalog")
      .then((result) => { if (active) setCatalog(result); })
      .catch((requestError) => { if (active) setError(requestError instanceof Error ? requestError.message : "Unable to load owner controls."); })
      .finally(() => { if (active) setLoadingCatalog(false); });
    return () => { active = false; };
  }, [session?.authenticated]);

  const loadExportHistory = useCallback(async () => {
    setLoadingExportHistory(true);
    try {
      setExportHistory(await api<ExportHistory>("/api/owner/export-history"));
      setHistoryError("");
    } catch (requestError) {
      setHistoryError(requestError instanceof Error ? requestError.message : "Unable to load export history.");
    } finally {
      setLoadingExportHistory(false);
    }
  }, []);

  useEffect(() => {
    if (session?.authenticated) void loadExportHistory();
  }, [session?.authenticated, loadExportHistory]);

  const allCategoriesSelected = Boolean(catalog?.available.length && selectedCategories.length === catalog.available.length);
  const confirmationPhrase = allTime && allCategoriesSelected ? "DELETE ALL" : "DELETE";
  const deletionRequest = useMemo(() => ({
    categories: selectedCategories,
    allTime,
    filters: allTime ? {} : { startDate, endDate },
  }), [allTime, endDate, selectedCategories, startDate]);

  const signIn = async (event: React.FormEvent) => {
    event.preventDefault();
    setSigningIn(true);
    setError("");
    try {
      const result = await api<{ id: string; adminEmail: string }>("/api/owner/login", json("POST", { id: ownerId, password }));
      setPassword("");
      setSession({ authenticated: true, id: result.id, configured: true, adminEmail: result.adminEmail });
      notify("Owner access granted.");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Unable to sign in as owner.");
    } finally {
      setSigningIn(false);
    }
  };

  const signOut = async () => {
    try {
      await api("/api/owner/logout", json("POST"));
      setSession({ authenticated: false, id: null, configured: true, adminEmail: null });
      setCatalog(null);
      setSelectedCategories([]);
      setPreview(null);
      setDialogOpen(false);
      notify("Owner signed out.");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Unable to sign out.");
    }
  };

  const setDatePreset = (preset: "today" | "yesterday" | "last7") => {
    const today = todayInDhaka();
    const start = preset === "today" ? today : preset === "yesterday" ? shiftDate(today, -1) : shiftDate(today, -6);
    setAllTime(false);
    setStartDate(start);
    setEndDate(preset === "yesterday" ? start : today);
    setSelectedCategories((current) => current.filter((id) => id !== "websiteSettings"));
    setPreview(null);
  };

  const toggleCategory = (id: string) => {
    setSelectedCategories((current) => current.includes(id) ? current.filter((value) => value !== id) : [...current, id]);
    setPreview(null);
    setError("");
  };

  const previewDeletion = async () => {
    if (!selectedCategories.length) {
      setError("Choose at least one category to review.");
      return;
    }
    if (!allTime && (!startDate || !endDate || startDate > endDate)) {
      setError("Choose a valid date range.");
      return;
    }
    setPreviewing(true);
    setError("");
    try {
      const result = await api<DeletionPreview>("/api/owner/deletion/preview", json("POST", deletionRequest));
      setPreview(result);
      setConfirmation("");
      setDialogOpen(true);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Unable to preview permanent deletion.");
    } finally {
      setPreviewing(false);
    }
  };

  const executeDeletion = async () => {
    if (!preview?.confirmationToken || confirmation !== confirmationPhrase) return;
    setDeleting(true);
    setError("");
    try {
      const result = await api<DeletionResult>("/api/owner/deletion/execute", json("POST", {
        ...deletionRequest,
        confirmationToken: preview.confirmationToken,
      }));
      setDialogOpen(false);
      setPreview(null);
      setConfirmation("");
      setSelectedCategories([]);
      notify(`Owner action completed: ${result.totalDeleted.toLocaleString()} records/settings affected.`);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Unable to permanently delete the selected data.");
    } finally {
      setDeleting(false);
    }
  };

  const deleteExportHistory = async () => {
    if (historyConfirmation !== "DELETE EXPORT HISTORY") return;
    setDeletingHistory(true);
    setHistoryError("");
    try {
      const result = await api<ExportHistoryDeleteResult>("/api/owner/export-history/delete", json("POST", {
        confirmation: historyConfirmation,
      }));
      setHistoryDialogOpen(false);
      setHistoryConfirmation("");
      await loadExportHistory();
      if (result.failedCount) {
        notify(`Removed ${result.deletedCount} export entries; ${result.failedCount} could not be removed. Check the server logs.`, "error");
      } else {
        notify(`Removed ${result.deletedCount} export history entries. ${result.activePreserved} active exports were preserved.`);
      }
    } catch (requestError) {
      setHistoryError(requestError instanceof Error ? requestError.message : "Unable to delete export history.");
    } finally {
      setDeletingHistory(false);
    }
  };

  const changeAdminPassword = async (event: React.FormEvent) => {
    event.preventDefault();
    if (newAdminPassword !== confirmAdminPassword) {
      setPasswordError("The new admin passwords do not match.");
      return;
    }
    setChangingAdminPassword(true);
    setPasswordError("");
    try {
      const result = await api<{ adminEmail: string; invalidatedSessions: number }>(
        "/api/owner/admin-password",
        json("POST", { ownerPassword, newPassword: newAdminPassword }),
      );
      setOwnerPassword("");
      setNewAdminPassword("");
      setConfirmAdminPassword("");
      notify(`Admin password updated for ${result.adminEmail}. ${result.invalidatedSessions} staff session${result.invalidatedSessions === 1 ? "" : "s"} ended.`);
    } catch (requestError) {
      setPasswordError(requestError instanceof Error ? requestError.message : "Unable to update the admin password.");
    } finally {
      setChangingAdminPassword(false);
    }
  };

  if (checkingSession) return <div className="loader-screen"><img src="/logo.png" alt="Shahi Cafe" /><span className="loader-steam" /><span className="loader-caption">CHECKING OWNER ACCESS</span></div>;

  if (!session?.authenticated) {
    return <div className="admin-login-screen owner-login-screen">
      <button className="login-back" type="button" onClick={onHome}><ChevronLeft size={17} /> Back to the cafe</button>
      <form className="login-card" onSubmit={signIn}>
        <img src="/logo.png" alt="SHAHI CAFE" />
        <span className="eyebrow eyebrow-dark">PRIVATE OWNER ACCESS</span>
        <h1>Owner sign in.</h1>
        <p>Permanent database controls are kept separate from staff administration.</p>
        <label>Owner ID<input autoComplete="username" required maxLength={100} value={ownerId} onChange={(event) => setOwnerId(event.target.value)} placeholder="Owner ID" /></label>
        <label>Password<input type="password" autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Owner password" /></label>
        <button className="button button-dark login-submit" disabled={signingIn || session?.configured === false}>
          {signingIn ? <span className="button-spinner" /> : <>Sign in securely <ArrowRight size={16} /></>}
        </button>
        {session?.configured === false && <small>Owner access is not configured. Set OWNER_ADMIN_ID and OWNER_ADMIN_PASSWORD in the server environment and restart.</small>}
        <small>Use a unique password of at least 12 characters. Never share owner credentials with staff.</small>
        {error && <div className="finance-error" role="alert">{error}</div>}
      </form>
      <span className="login-footer">SHAHI CAFE · OWNER</span>
    </div>;
  }

  return <main className="admin-page data-export-page owner-admin-page">
    <div className="admin-page-heading">
      <div><span className="eyebrow">PRIVATE OWNER CONTROLS</span><h1>Database <em>care.</em></h1><p>Review exact record counts before permanently clearing selected business data.</p></div>
      <div className="owner-admin-session"><span><ShieldCheck size={15} /> OWNER · {session.id}</span><button className="panel-link" type="button" onClick={() => { void signOut(); }}><LogOut size={14} /> Sign out</button></div>
    </div>
    <section className="admin-panel data-export-panel data-export-delete-panel">
      <div className="panel-heading"><div><span className="panel-kicker">OWNER ONLY · IRREVERSIBLE</span><h2>Choose what to clear</h2></div><span className="data-delete-warning"><AlertTriangle size={14} /> Cannot be undone</span></div>
      <p className="data-delete-intro">This removes only the categories you select. Related records are checked and handled in one database transaction. Select all categories to clear all business records and reset editable website settings.</p>
      <div className="panel-heading data-delete-select-heading"><strong>Database categories</strong><button className="panel-link" type="button" disabled={!catalog?.available.length} onClick={() => { setSelectedCategories(allCategoriesSelected ? [] : catalog?.available.map((category) => category.id) || []); setPreview(null); }}>{allCategoriesSelected ? "Clear all" : "Select all"}</button></div>
      {loadingCatalog ? <div className="data-export-skeleton" aria-label="Loading owner categories" /> : <div className="data-export-category-grid">
        {catalog?.available.map((category) => <label className={`data-export-category ${selectedCategories.includes(category.id) ? "data-export-category-selected" : ""}`} key={category.id} title={category.id === "websiteSettings" && !allTime ? "Website settings require an all-time reset." : undefined}>
          <input type="checkbox" checked={selectedCategories.includes(category.id)} disabled={category.id === "websiteSettings" && !allTime} onChange={() => toggleCategory(category.id)} />
          <span className="data-export-check">{selectedCategories.includes(category.id) && <Check size={13} />}</span>
          <span><strong>{category.label}</strong><small>{category.description}</small></span>
        </label>)}
      </div>}
      <div className="data-export-quick-dates owner-delete-dates" aria-label="Deletion date range">
        <span>Records from</span>
        <button type="button" className={allTime ? "owner-delete-date-active" : ""} onClick={() => { setAllTime(true); setStartDate(""); setEndDate(""); setPreview(null); }}>All time</button>
        <button type="button" onClick={() => setDatePreset("today")}>Today</button>
        <button type="button" onClick={() => setDatePreset("yesterday")}>Yesterday</button>
        <button type="button" onClick={() => setDatePreset("last7")}>Last 7 days</button>
        <label>From<input type="date" disabled={allTime} value={startDate} onChange={(event) => { setStartDate(event.target.value); setPreview(null); }} /></label>
        <label>To<input type="date" disabled={allTime} value={endDate} onChange={(event) => { setEndDate(event.target.value); setPreview(null); }} /></label>
      </div>
      {catalog?.protectedTables.length ? <details className="data-export-unavailable owner-protected-data"><summary>System data that is intentionally preserved</summary>{catalog.protectedTables.map((entry) => <p key={entry.table}><strong>{entry.table}:</strong> {entry.reason}</p>)}</details> : null}
      <p className="data-delete-note">Date filters use Bangladesh time. All-time actions include undated rows; website settings can only be reset in an all-time action.</p>
      {error && <div className="finance-error" role="alert">{error}</div>}
      <div className="data-export-actions data-delete-actions">
        <span className="data-delete-range">{allTime ? "All dates · selected categories only" : `${startDate || "Choose start"} – ${endDate || "Choose end"} · Bangladesh time`}</span>
        <button className="admin-action-button data-delete-button" type="button" disabled={previewing || loadingCatalog || !selectedCategories.length || !allTime && (!startDate || !endDate)} onClick={() => { void previewDeletion(); }}>
          {previewing ? <span className="button-spinner" /> : <Trash2 size={15} />} Review permanent deletion
        </button>
      </div>
    </section>
    <section className="admin-panel data-export-panel owner-history-panel">
      <div className="panel-heading">
        <div><span className="panel-kicker">OWNER ONLY · EXPORT STORAGE</span><h2>Export history</h2></div>
        <button className="panel-link" type="button" onClick={() => { void loadExportHistory(); }} disabled={loadingExportHistory}>
          {loadingExportHistory ? <span className="button-spinner" /> : <RefreshCw size={14} />} Refresh
        </button>
      </div>
      <p className="data-delete-intro">Remove completed and failed export history together with its private files. Queued or running exports are never removed.</p>
      <div className="owner-history-summary">
        <span><strong>{exportHistory?.totalCount.toLocaleString() || "0"}</strong>Total entries</span>
        <span><strong>{exportHistory?.removableCount.toLocaleString() || "0"}</strong>Can be removed</span>
        <span><strong>{exportHistory?.activeCount.toLocaleString() || "0"}</strong>Active · preserved</span>
      </div>
      {historyError && <div className="finance-error" role="alert">{historyError}</div>}
      {exportHistory?.jobs.length ? <div className="owner-history-list">
        {exportHistory.jobs.map((job) => <article key={job.id}>
          <span className={`data-export-status data-export-status-${job.status}`}>{job.status === "completed" ? <Check size={12} /> : <Clock3 size={12} />}{job.status}</span>
          <strong>{job.format.toUpperCase()} · {job.recordCount.toLocaleString()} records</strong>
          <small>{job.categories.join(", ") || "No categories"} · {displayDate(job.createdAt)}</small>
        </article>)}
      </div> : <div className="data-export-empty-state"><Download size={22} /><strong>{loadingExportHistory ? "Loading export history…" : "No export history"}</strong><span>Completed and failed exports will appear here.</span></div>}
      <div className="data-export-actions owner-history-actions">
        <span className="data-delete-range">Completed/failed entries only · {exportHistory?.removableCount.toLocaleString() || "0"} eligible</span>
        <button className="admin-action-button data-delete-button" type="button" disabled={loadingExportHistory || deletingHistory || !exportHistory?.removableCount} onClick={() => { setHistoryConfirmation(""); setHistoryDialogOpen(true); }}>
          <Trash2 size={15} /> Delete export history
        </button>
      </div>
    </section>
    <section className="admin-panel data-export-panel owner-password-panel">
      <div className="panel-heading"><div><span className="panel-kicker">OWNER ONLY · STAFF ACCESS</span><h2>Admin password</h2></div><KeyRound size={17} /></div>
      <p className="data-delete-intro">Change the password for {session.adminEmail || "the admin account"}. The new password is stored as a secure hash, survives server restarts, and signs out existing staff sessions.</p>
      <form className="owner-password-form" onSubmit={(event) => { void changeAdminPassword(event); }}>
        <label>Re-enter owner password<input type="password" autoComplete="current-password" required value={ownerPassword} onChange={(event) => setOwnerPassword(event.target.value)} /></label>
        <label>New admin password<input type="password" autoComplete="new-password" minLength={12} maxLength={200} required value={newAdminPassword} onChange={(event) => setNewAdminPassword(event.target.value)} /></label>
        <label>Confirm new admin password<input type="password" autoComplete="new-password" minLength={12} maxLength={200} required value={confirmAdminPassword} onChange={(event) => setConfirmAdminPassword(event.target.value)} /></label>
        <button className="admin-action-button" type="submit" disabled={changingAdminPassword || newAdminPassword.length < 12 || newAdminPassword !== confirmAdminPassword}>
          {changingAdminPassword ? <span className="button-spinner" /> : <KeyRound size={15} />} Change admin password
        </button>
      </form>
      {passwordError && <div className="finance-error" role="alert">{passwordError}</div>}
    </section>
    {dialogOpen && preview && <div className="overlay data-delete-overlay">
      <section className="data-delete-dialog" role="dialog" aria-modal="true" aria-labelledby="owner-delete-title">
        <button className="modal-close" type="button" aria-label="Close deletion confirmation" disabled={deleting} onClick={() => setDialogOpen(false)}><X size={18} /></button>
        <span className="panel-kicker">{allTime ? "FINAL REVIEW · ALL TIME" : `FINAL REVIEW · ${startDate} TO ${endDate}`}</span>
        <h2 id="owner-delete-title">Permanently clear selected data?</h2>
        <p className="data-delete-dialog-warning"><AlertTriangle size={16} /> This cannot be undone. Authentication, schema, and system tables are preserved.</p>
        <div className="data-delete-total"><span>Records/settings affected</span><strong>{preview.totalRecordsDeleted.toLocaleString()}</strong></div>
        <div className="data-delete-counts">{preview.categoryCounts.map((entry) => <div key={entry.id}><span>{entry.label}{entry.untrackedCount ? <small>{entry.untrackedCount.toLocaleString()} undated rows excluded</small> : null}{entry.protectedCount ? <small>{entry.protectedCount.toLocaleString()} starter coupons protected</small> : null}</span><strong>{entry.count.toLocaleString()}</strong></div>)}</div>
        {preview.relatedEffects.map((effect) => <p className="data-delete-related" key={effect.label}><strong>{effect.count.toLocaleString()} {effect.label}{effect.deleted ? " · removed automatically" : " · preserved"}:</strong> {effect.note}</p>)}
        {preview.blockers.length > 0 && <div className="data-delete-blockers" role="alert"><strong>Deletion blocked by related records</strong>{preview.blockers.map((blocker) => <p key={blocker.label}><b>{blocker.count.toLocaleString()} {blocker.label}.</b> {blocker.message}</p>)}</div>}
        {!preview.totalCount && <p className="data-delete-empty">No matching records were found for these categories.</p>}
        {preview.canDelete && <label className="data-delete-confirm-label">Type <strong>{confirmationPhrase}</strong> to confirm<input autoComplete="off" value={confirmation} onChange={(event) => setConfirmation(event.target.value)} /></label>}
        <div className="data-delete-dialog-actions">
          <button className="admin-action-button" type="button" disabled={deleting} onClick={() => setDialogOpen(false)}>Cancel</button>
          <button className="admin-action-button data-delete-button" type="button" disabled={deleting || !preview.canDelete || confirmation !== confirmationPhrase} onClick={() => { void executeDeletion(); }}>
            {deleting ? <span className="button-spinner" /> : <Trash2 size={15} />} Permanently delete {preview.totalRecordsDeleted.toLocaleString()}
          </button>
        </div>
      </section>
    </div>}
    {historyDialogOpen && exportHistory && <div className="overlay data-delete-overlay">
      <section className="data-delete-dialog" role="dialog" aria-modal="true" aria-labelledby="owner-export-history-title">
        <button className="modal-close" type="button" aria-label="Close export history confirmation" disabled={deletingHistory} onClick={() => setHistoryDialogOpen(false)}><X size={18} /></button>
        <span className="panel-kicker">FINAL REVIEW · EXPORT HISTORY</span>
        <h2 id="owner-export-history-title">Delete export history?</h2>
        <p className="data-delete-dialog-warning"><AlertTriangle size={16} /> This removes completed/failed export records and their private files. This cannot be undone.</p>
        <div className="data-delete-total"><span>History entries to remove</span><strong>{exportHistory.removableCount.toLocaleString()}</strong></div>
        <p className="data-delete-related">{exportHistory.activeCount.toLocaleString()} queued/running exports will be preserved.</p>
        <label className="data-delete-confirm-label">Type <strong>DELETE EXPORT HISTORY</strong> to confirm<input autoComplete="off" value={historyConfirmation} onChange={(event) => setHistoryConfirmation(event.target.value)} /></label>
        {historyError && <div className="finance-error" role="alert">{historyError}</div>}
        <div className="data-delete-dialog-actions">
          <button className="admin-action-button" type="button" disabled={deletingHistory} onClick={() => setHistoryDialogOpen(false)}>Cancel</button>
          <button className="admin-action-button data-delete-button" type="button" disabled={deletingHistory || !exportHistory.removableCount || historyConfirmation !== "DELETE EXPORT HISTORY"} onClick={() => { void deleteExportHistory(); }}>
            {deletingHistory ? <span className="button-spinner" /> : <Trash2 size={15} />} Delete {exportHistory.removableCount.toLocaleString()} entries
          </button>
        </div>
      </section>
    </div>}
  </main>;
}
