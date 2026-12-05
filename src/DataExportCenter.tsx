import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, Clock3, Download, FileArchive, RefreshCw, ShieldCheck } from "lucide-react";
import { api, downloadFile, json } from "./api";

type ExportColumn = { key: string; label: string };
type ExportCategory = { id: string; label: string; description: string; columns: ExportColumn[]; deletable: boolean; dateTracked: boolean };
type UnavailableCategory = { id: string; label: string; reason: string };
type ExportFormat = { id: "csv" | "json" | "xlsx" | "pdf"; label: string };
type ProtectedTable = { table: string; reason: string };
type Catalog = { available: ExportCategory[]; unavailable: UnavailableCategory[]; protectedTables: ProtectedTable[]; dateTrackingNotice: string; formats: ExportFormat[] };
type PreviewEntry = { id: string; label: string; summary: string };
type PreviewCategory = { id: string; label: string; count: number; columns: ExportColumn[]; sample: PreviewEntry[]; sampleLimit: number };
type ExportJob = {
  id: string;
  format: string;
  categories: string[];
  categoryCounts: { id: string; label: string; count: number }[];
  status: "queued" | "running" | "completed" | "failed";
  recordCount: number;
  processedCount: number;
  fileSize: number;
  error: string;
  createdAt: string;
  expiresAt: string;
  completedAt: string | null;
  downloadCount: number;
};
type Filters = { startDate: string; endDate: string; search: string; status: string; category: string; paymentMethod: string };

const initialFilters: Filters = { startDate: "", endDate: "", search: "", status: "", category: "", paymentMethod: "" };
const formatBytes = (bytes: number) => bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
const displayDate = (value: string) => new Date(value).toLocaleString("en-BD", { dateStyle: "medium", timeStyle: "short" });
const getDhakaDate = () => {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const part = (type: string) => parts.find((value) => value.type === type)?.value || "";
  return `${part("year")}-${part("month")}-${part("day")}`;
};
const shiftDate = (value: string, days: number) => new Date(Date.parse(`${value}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);

export function DataExportCenter() {
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [jobs, setJobs] = useState<ExportJob[]>([]);
  const [preview, setPreview] = useState<PreviewCategory[]>([]);
  const [selectedCategories, setSelectedCategories] = useState<string[]>([]);
  const [selectedIds, setSelectedIds] = useState<Record<string, string[]>>({});
  const [filters, setFilters] = useState<Filters>(initialFilters);
  const [format, setFormat] = useState<ExportFormat["id"]>("csv");
  const [selectionMode, setSelectionMode] = useState<"all" | "selected">("all");
  const [loading, setLoading] = useState(true);
  const [previewing, setPreviewing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [downloadingJobId, setDownloadingJobId] = useState("");
  const [showAllJobs, setShowAllJobs] = useState(false);
  const [highlightedJobId, setHighlightedJobId] = useState("");
  const [error, setError] = useState("");

  const loadJobs = useCallback(async () => {
    const result = await api<ExportJob[]>("/api/admin/data-exports/jobs");
    setJobs(result);
    return result;
  }, []);

  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    const load = async () => {
      try {
        const [catalogData, jobData] = await Promise.all([
          api<Catalog>("/api/admin/data-exports/catalog"),
          api<ExportJob[]>("/api/admin/data-exports/jobs"),
        ]);
        if (active) {
          setCatalog(catalogData);
          setJobs(jobData);
          setError("");
        }
      } catch (loadError) {
        if (active) setError(loadError instanceof Error ? loadError.message : "Unable to load export center.");
      } finally {
        if (active) setLoading(false);
      }
      if (active) timer = window.setTimeout(load, 3000);
    };
    void load();
    return () => {
      active = false;
      if (timer) window.clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    if (!highlightedJobId) return;
    const timer = window.setTimeout(() => setHighlightedJobId(""), 1500);
    return () => window.clearTimeout(timer);
  }, [highlightedJobId]);

  useEffect(() => {
    setPreview([]);
    setSelectedIds({});
  }, [filters, selectedCategories]);

  const body = useMemo(() => ({
    format,
    categories: selectedCategories,
    filters,
    selectionMode,
    selectedIds,
  }), [filters, format, selectedCategories, selectedIds, selectionMode]);
  const selectedRecordCount = Object.values(selectedIds).reduce((total, ids) => total + ids.length, 0);
  const matchingRecordCount = preview.reduce((total, category) => total + category.count, 0);
  const visibleJobs = showAllJobs ? jobs : jobs.slice(0, 5);

  const toggleCategory = (id: string) => {
    setSelectedCategories((current) => current.includes(id) ? current.filter((value) => value !== id) : [...current, id]);
    setPreview([]);
  };

  const applyQuickDate = (preset: "today" | "yesterday" | "last7") => {
    const today = getDhakaDate();
    const startDate = preset === "today" ? today : preset === "yesterday" ? shiftDate(today, -1) : shiftDate(today, -6);
    const endDate = preset === "yesterday" ? startDate : today;
    setFilters((current) => ({ ...current, startDate, endDate }));
  };

  const loadPreview = async () => {
    if (!selectedCategories.length) {
      setError("Choose at least one data category to preview.");
      return;
    }
    setPreviewing(true);
    setError("");
    try {
      setPreview(await api<PreviewCategory[]>("/api/admin/data-exports/preview", json("POST", body)));
    } catch (previewError) {
      setError(previewError instanceof Error ? previewError.message : "Unable to preview export data.");
    } finally {
      setPreviewing(false);
    }
  };

  const createJob = async () => {
    setCreating(true);
    setError("");
    try {
      const createdJob = await api<{ id: string }>("/api/admin/data-exports/jobs", {
        ...json("POST", body),
        headers: { "Idempotency-Key": crypto.randomUUID() },
      });
      await loadJobs();
      setHighlightedJobId(createdJob.id);
    } catch (createError) {
      setError(createError instanceof Error ? createError.message : "Unable to start export.");
    } finally {
      setCreating(false);
    }
  };

  const toggleRecord = (categoryId: string, recordId: string) => {
    setSelectedIds((current) => {
      const currentIds = current[categoryId] || [];
      const nextIds = currentIds.includes(recordId) ? currentIds.filter((id) => id !== recordId) : [...currentIds, recordId];
      return { ...current, [categoryId]: nextIds };
    });
  };

  const downloadExport = async (job: ExportJob) => {
    setDownloadingJobId(job.id);
    setError("");
    try {
      await downloadFile(
        `/api/admin/data-exports/jobs/${encodeURIComponent(job.id)}/download`,
        `SHAHI_CAFE_Export.${job.format}`,
      );
    } catch (downloadError) {
      setError(downloadError instanceof Error ? downloadError.message : "Unable to download export.");
    } finally {
      setDownloadingJobId("");
    }
  };

  return <div className="admin-page data-export-page">
    <div className="admin-page-heading">
      <div><span className="eyebrow">DATA MANAGEMENT · PHASE 2</span><h1>Export <em>center.</em></h1><p>Prepare private, time-limited copies of the cafe’s business records.</p></div>
      <span className="data-export-private"><ShieldCheck size={15} /> PRIVATE EXPORTS · EXPIRE AFTER 24 HOURS</span>
    </div>
    <section className="admin-panel data-export-panel">
      <div className="panel-heading"><div><span className="panel-kicker">01 · CHOOSE DATA</span><h2>What would you like to export?</h2></div><button className="panel-link" type="button" disabled={!catalog?.available.length} onClick={() => setSelectedCategories(selectedCategories.length === (catalog?.available.length || 0) ? [] : catalog?.available.map((category) => category.id) || [])}>{selectedCategories.length === (catalog?.available.length || 0) && selectedCategories.length ? "Clear all" : "Select all"}</button></div>
      {loading ? <div className="data-export-skeleton" aria-label="Loading export categories" /> : <div className="data-export-category-grid">
        {catalog?.available.map((category) => <label className={`data-export-category ${selectedCategories.includes(category.id) ? "data-export-category-selected" : ""}`} key={category.id}>
          <input type="checkbox" checked={selectedCategories.includes(category.id)} onChange={() => toggleCategory(category.id)} />
          <span className="data-export-check">{selectedCategories.includes(category.id) && <Check size={13} />}</span>
          <span><strong>{category.label}</strong><small>{category.description}</small></span>
        </label>)}
      </div>}
      {catalog?.unavailable.length ? <details className="data-export-unavailable"><summary>Not available in this system yet</summary>{catalog.unavailable.map((entry) => <p key={entry.id}><strong>{entry.label}:</strong> {entry.reason}</p>)}</details> : null}
      {catalog?.protectedTables.length ? <details className="data-export-unavailable"><summary>Protected system and relationship tables</summary>{catalog.protectedTables.map((entry) => <p key={entry.table}><strong>{entry.table}:</strong> {entry.reason}</p>)}</details> : null}
    </section>

    <section className="admin-panel data-export-panel">
      <div className="panel-heading"><div><span className="panel-kicker">02 · FILTER & PREVIEW</span><h2>Refine your selection</h2></div></div>
      <div className="data-export-quick-dates" aria-label="Quick date filters">
        <span>Quick date</span>
        <button type="button" onClick={() => applyQuickDate("today")}>Today</button>
        <button type="button" onClick={() => applyQuickDate("yesterday")}>Yesterday</button>
        <button type="button" onClick={() => applyQuickDate("last7")}>Last 7 days</button>
        <label>Custom date<input aria-label="Custom export date" type="date" value={filters.startDate && filters.startDate === filters.endDate ? filters.startDate : ""} onChange={(event) => setFilters({ ...filters, startDate: event.target.value, endDate: event.target.value })} /></label>
      </div>
      <div className="data-export-filters">
        <label>From date<input type="date" value={filters.startDate} onChange={(event) => setFilters({ ...filters, startDate: event.target.value })} /></label>
        <label>To date<input type="date" value={filters.endDate} onChange={(event) => setFilters({ ...filters, endDate: event.target.value })} /></label>
        <label className="data-export-search">Search<input type="search" maxLength={100} placeholder="Order, customer, product..." value={filters.search} onChange={(event) => setFilters({ ...filters, search: event.target.value })} /></label>
        <label>Status<select value={filters.status} onChange={(event) => setFilters({ ...filters, status: event.target.value })}><option value="">All statuses</option>{["New Order", "Confirmed", "Preparing", "Ready to Serve", "Completed", "Cancelled", "pending", "approved", "rejected"].map((item) => <option key={item}>{item}</option>)}</select></label>
        <label>Product category<input maxLength={100} value={filters.category} onChange={(event) => setFilters({ ...filters, category: event.target.value })} placeholder="Coffee, Food..." /></label>
        <label>Payment method<select value={filters.paymentMethod} onChange={(event) => setFilters({ ...filters, paymentMethod: event.target.value })}><option value="">All methods</option>{["cash", "card", "mobile_wallet", "bank_transfer", "other"].map((item) => <option key={item} value={item}>{item.replaceAll("_", " ")}</option>)}</select></label>
      </div>
      <div className="data-export-mode">
        <label><input type="radio" name="export-selection" checked={selectionMode === "all"} onChange={() => setSelectionMode("all")} /> All records matching these filters</label>
        <label><input type="radio" name="export-selection" checked={selectionMode === "selected"} onChange={() => setSelectionMode("selected")} /> Only checked preview records</label>
      </div>
      <div className="data-export-actions">
        <label>File format<select value={format} onChange={(event) => setFormat(event.target.value as ExportFormat["id"])}>{catalog?.formats.map((item) => <option value={item.id} key={item.id}>{item.label}</option>)}</select></label>
        <button className="admin-action-button" type="button" disabled={previewing || !selectedCategories.length} onClick={() => { void loadPreview(); }}>{previewing ? <span className="button-spinner" /> : <RefreshCw size={14} />} Preview records</button>
        <button className="admin-action-button data-export-primary" type="button" disabled={creating || !selectedCategories.length || !preview.length || selectionMode === "selected" && !selectedRecordCount} onClick={() => { void createJob(); }}>{creating ? <span className="button-spinner" /> : <FileArchive size={15} />} Create private export</button>
      </div>
      {preview.length > 0 && <div className="data-export-count" role="status"><strong>{(selectionMode === "selected" ? selectedRecordCount : matchingRecordCount).toLocaleString()}</strong><span>{selectionMode === "selected" ? "selected records" : "matching records"} across {preview.length} categories</span></div>}
      {error && <div className="finance-error" role="alert">{error}</div>}
    </section>

    <section className="admin-panel data-export-panel">
      <div className="panel-heading"><div><span className="panel-kicker">03 · EXPORT HISTORY</span><h2>Your private exports</h2></div><div className="data-export-history-actions">
        {jobs.length > 5 && <button className="panel-link" type="button" onClick={() => setShowAllJobs((current) => !current)}>{showAllJobs ? "Show latest 5" : `Show all (${jobs.length})`}</button>}
        <button className="panel-link" type="button" onClick={() => { void loadJobs().catch((loadError) => setError(loadError instanceof Error ? loadError.message : "Unable to refresh export history.")); }}><RefreshCw size={14} /> Refresh</button>
      </div></div>
      {jobs.length ? <div className={`data-export-jobs ${showAllJobs ? "data-export-jobs-expanded" : ""}`}>{visibleJobs.map((job) => {
        const percent = job.recordCount ? Math.min(100, Math.round((job.processedCount / job.recordCount) * 100)) : job.status === "completed" ? 100 : 0;
        return <article className={`data-export-job ${job.id === highlightedJobId ? "data-export-job-highlighted" : ""}`} key={job.id}>
          <div className="data-export-job-main"><span className={`data-export-status data-export-status-${job.status}`}>{job.status === "completed" ? <Check size={12} /> : <Clock3 size={12} />}{job.status === "queued" || job.status === "running" ? "Processing" : job.status === "completed" ? "Completed" : "Failed"}</span><strong>{job.categories.map((id) => catalog?.available.find((category) => category.id === id)?.label || id).join(", ")}</strong><small>{job.format.toUpperCase()} · {job.recordCount.toLocaleString()} records · Started {displayDate(job.createdAt)}</small></div>
          {job.status === "running" || job.status === "queued" ? <div className="data-export-progress" aria-label={`${percent}% complete`}><span style={{ width: `${percent}%` }} /></div> : null}
          {job.status === "failed" && <p className="data-export-job-error" role="alert">{job.error}</p>}
          {job.status === "completed" && <div className="data-export-download"><small>{formatBytes(job.fileSize)} · Expires {displayDate(job.expiresAt)}</small><button className="admin-action-button" type="button" disabled={downloadingJobId === job.id} onClick={() => { void downloadExport(job); }}><Download size={14} /> {downloadingJobId === job.id ? "Downloading…" : "Download"}</button></div>}
        </article>;
      })}</div> : <div className="data-export-empty-state"><FileArchive size={22} /><strong>No exports yet</strong><span>When you create an export, its progress and download will appear here.</span></div>}
    </section>

    <details className="admin-panel data-export-preview-panel">
      <summary className="data-export-preview-summary"><span><strong>Preview records ({matchingRecordCount.toLocaleString()})</strong><small>{preview.length ? `${preview.length} categories` : "Expand to see preview records"}</small></span></summary>
      <div className="data-export-preview-content">
        {preview.length ? preview.map((category) => <div className="data-export-preview" key={category.id}>
          <div className="data-export-preview-heading"><strong>{category.label}</strong><span>{selectionMode === "selected" ? `${(selectedIds[category.id] || []).length} selected records` : `${category.count.toLocaleString()} matching records`} · {category.columns.length} columns</span></div>
          {selectionMode === "selected" && <p className="data-export-selection-hint">Choose records from this sample. At most 20 records per category are shown for selection.</p>}
          <div className="data-export-sample-list">{category.sample.map((record) => <label className={(selectedIds[category.id] || []).includes(record.id) ? "data-export-sample-selected" : ""} key={record.id}>
            <input type="checkbox" checked={(selectedIds[category.id] || []).includes(record.id)} onChange={() => toggleRecord(category.id, record.id)} />
            <span><strong>{record.label}</strong><small>{record.summary}</small></span>
          </label>)}</div>
          {!category.sample.length && <p className="data-export-empty">No records match these filters.</p>}
        </div>) : <p className="data-export-preview-empty">Choose categories and preview records to see their samples here.</p>}
      </div>
    </details>
  </div>;
}
