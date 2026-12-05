import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, Download, FileText, Info, Plus, Printer, RefreshCw, Save, Search, Settings2, Trash2, X } from "lucide-react";
import QRCode from "qrcode";
import { api, downloadFile, json } from "./api";
import { PriceTag } from "./PriceTag";
import "./finance-bills.css";

type BillSettings = {
  cafeName: string;
  logoUrl: string;
  address: string;
  phone: string;
  email: string;
  vatBin: string;
  taxPercent: number;
  serviceChargePercent: number;
  footerMessage: string;
  currencySymbol: string;
  billNumberPrefix: string;
  paperSize: "A4" | "80mm";
};
type BillOrderListEntry = {
  id: string;
  tableNumber: string;
  orderType: "dine_in" | "online" | "manual";
  createdAt: string;
  total: number;
  status: string;
  customerName: string;
  customerPhone: string;
};
type BillOrder = BillOrderListEntry & {
  subtotal: number;
  discount: number;
  couponCode: string;
  items: { name: string; quantity: number; unitPrice: number; originalPrice?: number; discountLabel?: string }[];
  paidBalance: number;
  paymentMethods: string[];
  billPaymentStatus?: string;
};
type BillData = { order: BillOrder; settings: BillSettings; billNumber: string };
type BillEdits = { discount: number; customerName: string; note: string };
type BillRecord = {
  id: string;
  billNumber: string;
  mode: "order" | "manual";
  orderId: string | null;
  customerName: string;
  tableNumber: string;
  total: number;
  paymentStatus: string;
  createdAt: string;
};
type SavedBillSnapshot = BillData & {
  mode: "order" | "manual";
  orderId: string | null;
  overrides: Partial<BillEdits>;
  includeQr: boolean;
  paymentStatus: string;
};
type BillMenuItem = { id: number; name: string; category: string; price: number; finalPrice?: number; hasDiscount?: boolean; discountLabel?: string; available: boolean };
type BillLine = { name: string; quantity: number; unitPrice: number; menuItemId?: number; originalPrice?: number; discountLabel?: string };

const money = (amount: number, symbol: string) => `${symbol}${Number(amount || 0).toLocaleString("en-BD")}`;
const orderNumber = (id: string) => `#${id.slice(-6).toUpperCase()}`;
const newDraftToken = () => window.crypto.randomUUID().replace(/-/g, "").slice(-8).toUpperCase();
const formatTimestamp = (value: string) => {
  const timestamp = /(?:Z|[+-]\d{2}:\d{2})$/i.test(value) ? value : `${value.replace(" ", "T")}Z`;
  return new Date(timestamp).toLocaleString("en-BD", { timeZone: "Asia/Dhaka", dateStyle: "medium", timeStyle: "short" });
};
const billTotals = (order: BillOrder, settings: BillSettings, edits: BillEdits) => {
  const taxable = Math.max(0, order.subtotal - edits.discount);
  const tax = Math.round(taxable * settings.taxPercent / 100);
  const serviceCharge = Math.round(taxable * settings.serviceChargePercent / 100);
  return { taxable, tax, serviceCharge, total: taxable + tax + serviceCharge };
};
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (character) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[character] || character));
const htmlMoney = (amount: number, symbol: string) => escapeHtml(money(amount, symbol));

function printableBill(data: BillData, edits: BillEdits, includeQr: boolean, qrData: string) {
  const { order, settings, billNumber } = data;
  const totals = billTotals(order, settings, edits);
  const paymentStatus = order.billPaymentStatus || (order.paidBalance >= totals.total ? "Paid" : order.paidBalance > 0 ? "Partially paid" : "Unpaid");
  const orderLabel = order.orderType === "manual"
    ? `Manual bill${order.tableNumber ? ` · Table ${escapeHtml(order.tableNumber)}` : ""}`
    : order.orderType === "online" ? "Online order" : `Table ${escapeHtml(order.tableNumber || "—")}`;
  const lines = order.items.map((item) => {
    const saved = Math.max(0, (item.originalPrice ?? item.unitPrice) - item.unitPrice);
    const savingsLine = saved ? `<small class="bill-savings">You saved ${htmlMoney(saved * item.quantity, settings.currencySymbol)}${item.discountLabel ? ` · ${escapeHtml(item.discountLabel)}` : ""}</small>` : "";
    const prices = saved ? `<del>${htmlMoney(item.originalPrice || item.unitPrice, settings.currencySymbol)}</del><br>` : "";
    return `<tr><td>${escapeHtml(item.name)}${savingsLine}</td><td>${item.quantity}</td><td>${prices}${htmlMoney(item.unitPrice, settings.currencySymbol)}</td><td>${htmlMoney(item.unitPrice * item.quantity, settings.currencySymbol)}</td></tr>`;
  }).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(billNumber)} · ${escapeHtml(settings.cafeName)}</title>
    <style>
      *{box-sizing:border-box}body{margin:0;padding:24px;color:#332c25;font:14px/1.45 Arial,sans-serif}.bill{width:100%;max-width:760px;margin:auto}.brand{text-align:center}.brand img{display:block;width:60px;height:60px;object-fit:contain;margin:0 auto 8px}.brand h1{margin:0;font:700 25px Georgia,serif}.brand p{margin:4px 0;color:#6b6259;font-size:12px}.meta{margin:18px 0;padding:12px;border-radius:6px;background:#f4efe8}.meta strong,.meta span{display:block}.meta span{margin-top:3px;color:#70675d;font-size:12px}.customer{display:flex;justify-content:space-between;gap:12px;margin:12px 0}.customer span{display:block;color:#71675c;font-size:12px}table{width:100%;border-collapse:collapse;font-size:12px}thead{color:#fff;background:#493a2d}th,td{padding:9px 7px;text-align:right}th:first-child,td:first-child{text-align:left}tbody tr:nth-child(even){background:#f8f6f2}.bill-savings{display:block;color:#527b58;font-size:10px}.totals{width:min(360px,100%);margin:14px 0 0 auto}.total-line{display:flex;justify-content:space-between;padding:5px 7px;font-size:13px}.grand{margin-top:4px;padding:9px;border-radius:4px;background:#f1ece5;font-weight:bold}.payment{margin-top:15px;font-size:12px}.note{margin-top:8px;color:#6b6259;font-size:12px}.qr{display:block;width:90px;height:90px;margin:16px auto 4px}.footer{margin-top:20px;text-align:center;color:#8a6743;font-weight:bold}.print-button{display:block;margin:20px auto;padding:10px 18px;border:0;border-radius:4px;background:#8b6a45;color:white;font-weight:bold}
      @page{size:${settings.paperSize === "80mm" ? "80mm auto" : "A4"};margin:${settings.paperSize === "80mm" ? "4mm" : "16mm"}}
      @media print{body{padding:0}.bill{max-width:none}.print-button{display:none}.brand h1{font-size:20px}.meta{margin:12px 0}th,td{padding:6px 4px}}
      ${settings.paperSize === "80mm" ? "body{padding:0;font-size:11px}.bill{width:72mm}.brand h1{font-size:18px}.meta{border-radius:0;background:#fff;border-top:1px dashed #555;border-bottom:1px dashed #555}table{font-size:10px}thead{color:#111;background:#fff}th{color:#111;background:#fff;border-bottom:1px solid #555}td{border-bottom:1px dotted #bbb}tbody tr:nth-child(even){background:#fff}.grand{border-radius:0;border-top:1px solid #555;background:#fff}th,td{padding:5px 2px}" : ""}
    </style></head><body><main class="bill">
      <header class="brand"><img src="${escapeHtml(settings.logoUrl)}" alt="${escapeHtml(settings.cafeName)} logo"><h1>${escapeHtml(settings.cafeName)}</h1>
      ${[settings.address, settings.phone, settings.email, settings.vatBin ? `VAT / BIN: ${settings.vatBin}` : ""].filter(Boolean).map((text) => `<p>${escapeHtml(text)}</p>`).join("")}</header>
      <section class="meta"><strong>Bill ${escapeHtml(billNumber)}</strong><span>${order.id.startsWith("SC-") ? `Order ${escapeHtml(orderNumber(order.id))} · ` : ""}${escapeHtml(formatTimestamp(order.createdAt))}</span></section>
      <section class="customer"><div><strong>${orderLabel}</strong><span>${escapeHtml(edits.customerName || "Guest")}</span><span>${escapeHtml(order.customerPhone || "")}</span></div><div><strong>${escapeHtml(paymentStatus)}</strong><span>${escapeHtml(order.paymentMethods.join(", ").replaceAll("_", " ") || "Payment not recorded")}</span></div></section>
      <table><thead><tr><th>Item</th><th>Qty</th><th>Unit price</th><th>Line total</th></tr></thead><tbody>${lines}</tbody></table>
      <section class="totals"><div class="total-line"><span>Subtotal</span><strong>${htmlMoney(order.subtotal, settings.currencySymbol)}</strong></div>
      ${edits.discount ? `<div class="total-line"><span>Discount${order.couponCode ? ` · ${escapeHtml(order.couponCode)}` : ""}</span><strong>−${htmlMoney(edits.discount, settings.currencySymbol)}</strong></div>` : ""}
      ${settings.taxPercent ? `<div class="total-line"><span>VAT (${settings.taxPercent}%)</span><strong>${htmlMoney(totals.tax, settings.currencySymbol)}</strong></div>` : ""}
      ${settings.serviceChargePercent ? `<div class="total-line"><span>Service charge (${settings.serviceChargePercent}%)</span><strong>${htmlMoney(totals.serviceCharge, settings.currencySymbol)}</strong></div>` : ""}
      <div class="total-line grand"><span>Grand total</span><strong>${htmlMoney(totals.total, settings.currencySymbol)}</strong></div></section>
      ${edits.note ? `<p class="note"><strong>Note:</strong> ${escapeHtml(edits.note)}</p>` : ""}
      ${includeQr && qrData ? `<img class="qr" src="${qrData}" alt="Bill QR code">` : ""}
      <footer class="footer">${escapeHtml(settings.footerMessage)}</footer><button class="print-button" onclick="window.print()">Print bill</button></main></body></html>`;
}

export function BillsManagement({ notify }: { notify: (message: string, tone?: "success" | "error") => void }) {
  const [settings, setSettings] = useState<BillSettings | null>(null);
  const [orders, setOrders] = useState<BillOrderListEntry[]>([]);
  const [menuItems, setMenuItems] = useState<BillMenuItem[]>([]);
  const [selectedOrderId, setSelectedOrderId] = useState("");
  const [mode, setMode] = useState<"order" | "manual">("order");
  const [extraItems, setExtraItems] = useState<BillLine[]>([]);
  const [menuQuery, setMenuQuery] = useState("");
  const [menuCategoryFilter, setMenuCategoryFilter] = useState("All");
  const [recentlyAddedMenuItem, setRecentlyAddedMenuItem] = useState<number | null>(null);
  const [customItemName, setCustomItemName] = useState("");
  const [customItemPrice, setCustomItemPrice] = useState("");
  const [manualToken, setManualToken] = useState(newDraftToken);
  const [manualOrderId, setManualOrderId] = useState("");
  const [manualCreatedAt, setManualCreatedAt] = useState(() => new Date().toISOString());
  const [manualPhone, setManualPhone] = useState("");
  const [manualTable, setManualTable] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("cash");
  const [paymentStatus, setPaymentStatus] = useState<"paid" | "unpaid">("unpaid");
  const [query, setQuery] = useState("");
  const [recordSearch, setRecordSearch] = useState("");
  const [recordStatusFilter, setRecordStatusFilter] = useState<"all" | "paid" | "unpaid">("all");
  const [billRecords, setBillRecords] = useState<BillRecord[]>([]);
  const [recordsLoading, setRecordsLoading] = useState(true);
  const [recordsError, setRecordsError] = useState("");
  const [recordsRevision, setRecordsRevision] = useState(0);
  const [recordActionId, setRecordActionId] = useState("");
  const [savedPaymentMethods, setSavedPaymentMethods] = useState<Record<string, string>>({});
  const [previewExpanded, setPreviewExpanded] = useState(false);
  const [billData, setBillData] = useState<BillData | null>(null);
  const [edits, setEdits] = useState<BillEdits>({ discount: 0, customerName: "", note: "" });
  const [includeQr, setIncludeQr] = useState(false);
  const [qrData, setQrData] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [processingBill, setProcessingBill] = useState(false);
  const [error, setError] = useState("");
  const [menuError, setMenuError] = useState("");
  const billPaymentKeys = useRef(new Map<string, string>());

  const loadBase = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [savedSettings, recentOrders] = await Promise.all([
        api<BillSettings>("/api/admin/finance/bill-settings"),
        api<BillOrderListEntry[]>("/api/admin/finance/orders?search="),
      ]);
      setSettings(savedSettings);
      setOrders(recentOrders);
      setSelectedOrderId((current) => current && recentOrders.some((order) => order.id === current) ? current : recentOrders[0]?.id || "");
      setMenuError("");
      try {
        const savedMenu = await api<BillMenuItem[]>("/api/admin/menu");
        setMenuItems(savedMenu.filter((item) => item.available));
      } catch {
        setMenuError("Menu items could not be loaded. You can still add custom bill items.");
      }
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Unable to load invoice settings and orders.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void loadBase(); }, [loadBase]);
  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      setRecordsLoading(true);
      setRecordsError("");
      api<BillRecord[]>(`/api/admin/finance/bill-records?search=${encodeURIComponent(recordSearch)}`)
        .then((result) => { if (active) setBillRecords(result); })
        .catch((loadError) => {
          if (active) setRecordsError(loadError instanceof Error ? loadError.message : "Unable to load saved bills.");
        })
        .finally(() => { if (active) setRecordsLoading(false); });
    }, 180);
    return () => { active = false; window.clearTimeout(timer); };
  }, [recordSearch, recordsRevision]);
  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      api<BillOrderListEntry[]>(`/api/admin/finance/orders?search=${encodeURIComponent(query)}`)
        .then((result) => {
          if (!active) return;
          setOrders(result);
          setSelectedOrderId((current) => current && result.some((order) => order.id === current) ? current : result[0]?.id || "");
        })
        .catch((loadError) => { if (active) setError(loadError instanceof Error ? loadError.message : "Unable to search orders."); });
    }, 250);
    return () => { active = false; window.clearTimeout(timer); };
  }, [query]);
  useEffect(() => {
    if (!selectedOrderId) {
      setBillData(null);
      return;
    }
    let active = true;
    setBillData(null);
    setExtraItems([]);
    api<BillData>(`/api/admin/finance/orders/${encodeURIComponent(selectedOrderId)}/bill`)
      .then((result) => {
        if (!active) return;
        setBillData(result);
        setEdits({ discount: result.order.discount, customerName: result.order.customerName, note: "" });
        setPaymentStatus(result.order.paidBalance >= result.order.total ? "paid" : "unpaid");
        setPaymentMethod(result.order.paymentMethods[0] || "cash");
        setSettings(result.settings);
        setError("");
      })
      .catch((loadError) => { if (active) setError(loadError instanceof Error ? loadError.message : "Unable to load this bill."); });
    return () => { active = false; };
  }, [selectedOrderId]);
  const currentOrder = useMemo<BillOrder | null>(() => {
    if (mode === "order") {
      if (!billData) return null;
      const additionsSubtotal = extraItems.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
      const orderWithAdditions = {
        ...billData.order,
        items: [...billData.order.items, ...extraItems],
        subtotal: billData.order.subtotal + additionsSubtotal,
      };
      const billTotal = billTotals(orderWithAdditions, billData.settings, edits).total;
      return {
        ...orderWithAdditions,
        paymentMethods: paymentStatus === "paid" ? [paymentMethod] : billData.order.paymentMethods,
        billPaymentStatus: paymentStatus === "paid"
          ? "Paid"
          : billData.order.paidBalance >= billTotal ? "Paid" : billData.order.paidBalance > 0 ? "Partially paid" : "Unpaid",
      };
    }
    if (!settings) return null;
    const subtotal = extraItems.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
    const draft: BillOrder = {
      id: manualOrderId || `MANUAL-${manualToken}`,
      tableNumber: manualTable,
      orderType: "manual",
      createdAt: manualCreatedAt,
      total: subtotal,
      status: paymentStatus === "paid" ? "Completed" : "Unpaid",
      customerName: edits.customerName,
      customerPhone: manualPhone,
      subtotal,
      discount: 0,
      couponCode: "",
      items: extraItems,
      paidBalance: 0,
      paymentMethods: [paymentMethod],
    };
    const total = billTotals(draft, settings, edits).total;
    return {
      ...draft,
      paidBalance: paymentStatus === "paid" ? total : 0,
      billPaymentStatus: paymentStatus === "paid" ? "Paid" : "Unpaid",
    };
  }, [billData, edits, extraItems, manualCreatedAt, manualOrderId, paymentMethod, paymentStatus, manualPhone, manualTable, manualToken, mode, settings]);
  const currentBillData = useMemo<BillData | null>(() => {
    if (!currentOrder || !settings) return null;
    return {
      order: currentOrder,
      settings,
      billNumber: mode === "manual" ? `${settings.billNumberPrefix}${manualToken}` : billData?.billNumber || "",
    };
  }, [billData?.billNumber, currentOrder, manualToken, mode, settings]);
  useEffect(() => {
    if (!includeQr || !currentBillData) {
      setQrData("");
      return;
    }
    let active = true;
    void QRCode.toDataURL(`${currentBillData.settings.cafeName} · ${currentBillData.billNumber}`, { margin: 1, width: 120 })
      .then((data) => { if (active) setQrData(data); })
      .catch((qrError: unknown) => { if (active) setError(qrError instanceof Error ? qrError.message : "Unable to create the bill QR code."); });
    return () => { active = false; };
  }, [currentBillData, includeQr]);
  const totals = useMemo(() => currentOrder && settings ? billTotals(currentOrder, settings, edits) : null, [currentOrder, edits, settings]);
  const discountValid = Boolean(currentOrder && Number.isSafeInteger(edits.discount)
    && edits.discount >= 0 && edits.discount <= currentOrder.subtotal);
  const canPrint = Boolean(currentBillData && currentOrder?.items.length && discountValid);
  const menuCategories = useMemo(() => [
    "All",
    ...new Set(menuItems.map((item) => item.category.trim()).filter((category) => Boolean(category) && category !== "All")),
  ], [menuItems]);
  const visibleMenuItems = useMemo(() => {
    const needle = menuQuery.trim().toLowerCase();
    return menuItems.filter((item) => (menuCategoryFilter === "All" || item.category === menuCategoryFilter)
      && (!needle || `${item.name} ${item.category}`.toLowerCase().includes(needle)));
  }, [menuCategoryFilter, menuItems, menuQuery]);
  const visibleBillRecords = useMemo(() => billRecords.filter((record) => recordStatusFilter === "all"
    || (recordStatusFilter === "paid" ? record.paymentStatus === "paid" : record.paymentStatus !== "paid")), [billRecords, recordStatusFilter]);
  const currentBillItemCount = currentOrder?.items.reduce((count, item) => count + item.quantity, 0) ?? 0;
  const handleMenuListKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
    if (!buttons.length) return;
    const target = event.target instanceof Element ? event.target.closest("button") : null;
    const currentIndex = buttons.findIndex((button) => button === target);
    const nextIndex = currentIndex < 0
      ? event.key === "ArrowDown" ? 0 : buttons.length - 1
      : (currentIndex + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
    event.preventDefault();
    buttons[nextIndex].focus();
  };
  const addItem = (item: BillLine) => {
    setExtraItems((current) => [...current, item]);
  };
  const updateItemQuantity = (index: number, quantity: number) => {
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100) return;
    setExtraItems((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, quantity } : item));
  };
  const startManualBill = () => {
    setMode("manual");
    setExtraItems([]);
    setMenuQuery("");
    setEdits({ discount: 0, customerName: "", note: "" });
    setManualToken(newDraftToken());
    setManualOrderId("");
    setManualCreatedAt(new Date().toISOString());
    setManualPhone("");
    setManualTable("");
    setPaymentMethod("cash");
    setPaymentStatus("unpaid");
  };
  const openOrderBills = () => {
    setMode("order");
    setExtraItems([]);
    if (billData) {
      setEdits({ discount: billData.order.discount, customerName: billData.order.customerName, note: "" });
      setPaymentStatus(billData.order.paidBalance >= billData.order.total ? "paid" : "unpaid");
      setPaymentMethod(billData.order.paymentMethods[0] || "cash");
    }
  };
  const updateSettings = <K extends keyof BillSettings>(key: K, value: BillSettings[K]) => {
    setSettings((current) => current ? { ...current, [key]: value } : current);
  };
  const saveSettings = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!settings) return;
    setSaving(true);
    setError("");
    try {
      const saved = await api<BillSettings>("/api/admin/finance/bill-settings", json("PUT", settings));
      setSettings(saved);
      if (billData) setBillData({ ...billData, settings: saved, billNumber: `${saved.billNumberPrefix}${billData.order.id.replace(/[^A-Za-z0-9]/g, "").slice(-8).toUpperCase()}` });
      notify("Bill settings saved.");
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Unable to save bill settings.");
    } finally {
      setSaving(false);
    }
  };
  const billRequestBody = () => ({
    mode,
    ...(mode === "order"
      ? { orderId: billData?.order.id, items: extraItems }
      : {
        draftToken: manualToken,
        items: extraItems,
        customerName: edits.customerName,
        customerPhone: manualPhone,
        tableNumber: manualTable,
        paymentMethod,
        isPaid: paymentStatus === "paid",
        createdAt: manualCreatedAt,
      }),
    discount: edits.discount,
    customerName: edits.customerName,
    note: edits.note,
    includeQr,
  });
  const recordBillPayment = async () => {
    if (mode !== "order" || paymentStatus !== "paid" || !billData || !currentOrder || !totals) return;
    if (currentOrder.paidBalance >= totals.total) return;
    const fingerprint = `${billData.order.id}:${totals.total}:${paymentMethod}`;
    let idempotencyKey = billPaymentKeys.current.get(fingerprint);
    if (!idempotencyKey) {
      idempotencyKey = window.crypto.randomUUID();
      billPaymentKeys.current.set(fingerprint, idempotencyKey);
    }
    const result = await api<{ recorded: boolean; amount: number; paidBalance: number }>("/api/admin/finance/bill-payments", json("POST", {
      orderId: billData.order.id,
      items: extraItems,
      discount: edits.discount,
      paymentMethod,
      paymentStatus,
      idempotencyKey,
    }));
    setBillData((current) => current ? {
      ...current,
      order: {
        ...current.order,
        paidBalance: result.paidBalance,
        paymentMethods: result.recorded ? [...new Set([...current.order.paymentMethods, paymentMethod])] : current.order.paymentMethods,
      },
    } : current);
    if (result.recorded) notify(`Payment recorded in Finance: ${money(result.amount, billData.settings.currencySymbol)}.`);
    else if (result.paidBalance >= totals.total) notify("This bill is already paid; no duplicate payment was added.");
  };
  const openPrintPreview = async () => {
    const billToPrint = currentBillData;
    const orderToPrint = currentOrder;
    const totalsToPrint = totals;
    if (!billToPrint || !orderToPrint || !totalsToPrint || !canPrint) return;
    const printWindow = window.open("", "_blank");
    if (!printWindow) {
      setError("Allow pop-ups to open the printable bill.");
      notify("Allow pop-ups to open the printable bill.", "error");
      return;
    }
    setProcessingBill(true);
    setError("");
    try {
      await recordBillPayment();
      const savedRecord = await api<BillRecord>("/api/admin/finance/bill-records", json("POST", billRequestBody()));
      setRecordsRevision((revision) => revision + 1);
      if (mode === "manual" && savedRecord.orderId) {
        setManualOrderId(savedRecord.orderId);
        setManualCreatedAt(savedRecord.createdAt);
      }
      const printData: BillData = {
        ...billToPrint,
        order: {
          ...orderToPrint,
          id: savedRecord.orderId || orderToPrint.id,
          createdAt: savedRecord.createdAt,
          paidBalance: paymentStatus === "paid" ? Math.max(orderToPrint.paidBalance, totalsToPrint.total) : orderToPrint.paidBalance,
          paymentMethods: paymentStatus === "paid" ? [paymentMethod] : orderToPrint.paymentMethods,
          billPaymentStatus: paymentStatus === "paid" ? "Paid" : orderToPrint.billPaymentStatus,
        },
      };
      printWindow.onload = () => { printWindow.focus(); printWindow.print(); };
      printWindow.document.open();
      printWindow.document.write(printableBill(printData, edits, includeQr, qrData));
      printWindow.document.close();
    } catch (printError) {
      printWindow.close();
      const message = printError instanceof Error ? printError.message : "Unable to prepare the bill for printing.";
      setError(message);
      notify(message, "error");
    } finally {
      setProcessingBill(false);
    }
  };
  const downloadPdf = async () => {
    if (!currentBillData || !canPrint) return;
    setError("");
    setProcessingBill(true);
    try {
      await recordBillPayment();
      const headers = await downloadFile("/api/admin/finance/bill-preview.pdf", `${currentBillData.billNumber}.pdf`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(billRequestBody()),
      });
      const orderId = headers.get("X-Order-Id");
      const createdAt = headers.get("X-Order-Created-At");
      if (mode === "manual" && orderId) {
        setManualOrderId(orderId);
        if (createdAt) setManualCreatedAt(createdAt);
      }
      setRecordsRevision((revision) => revision + 1);
    } catch (downloadError) {
      const message = downloadError instanceof Error ? downloadError.message : "Unable to download the bill PDF.";
      setError(message);
      notify(message, "error");
    } finally {
      setProcessingBill(false);
    }
  };
  const reprintSavedBill = async (record: BillRecord) => {
    const printWindow = window.open("", "_blank");
    if (!printWindow) {
      setRecordsError("Allow pop-ups to reprint a saved bill.");
      notify("Allow pop-ups to reprint a saved bill.", "error");
      return;
    }
    setRecordActionId(`${record.id}:print`);
    setRecordsError("");
    try {
      const snapshot = await api<SavedBillSnapshot>(`/api/admin/finance/bill-records/${encodeURIComponent(record.id)}`);
      const savedEdits: BillEdits = {
        discount: snapshot.overrides.discount ?? snapshot.order.discount ?? 0,
        customerName: snapshot.overrides.customerName ?? snapshot.order.customerName ?? "",
        note: snapshot.overrides.note ?? "",
      };
      const savedOrder = {
        ...snapshot.order,
        billPaymentStatus: snapshot.paymentStatus === "paid"
          ? "Paid" : snapshot.paymentStatus === "partially_paid" ? "Partially paid" : "Unpaid",
      };
      const savedQr = snapshot.includeQr
        ? await QRCode.toDataURL(`${snapshot.settings.cafeName} · ${snapshot.billNumber}`, { margin: 1, width: 120 })
        : "";
      printWindow.document.open();
      printWindow.document.write(printableBill({
        order: savedOrder,
        settings: snapshot.settings,
        billNumber: snapshot.billNumber,
      }, savedEdits, snapshot.includeQr, savedQr));
      printWindow.document.close();
      window.setTimeout(() => { printWindow.focus(); printWindow.print(); }, 350);
    } catch (loadError) {
      printWindow.close();
      const message = loadError instanceof Error ? loadError.message : "Unable to load the saved bill.";
      setRecordsError(message);
      notify(message, "error");
    } finally {
      setRecordActionId("");
    }
  };
  const downloadSavedBill = async (record: BillRecord) => {
    setRecordActionId(`${record.id}:pdf`);
    setRecordsError("");
    try {
      await downloadFile(
        `/api/admin/finance/bill-records/${encodeURIComponent(record.id)}.pdf`,
        `${record.billNumber}.pdf`,
      );
    } catch (downloadError) {
      const message = downloadError instanceof Error ? downloadError.message : "Unable to download the saved bill.";
      setRecordsError(message);
      notify(message, "error");
    } finally {
      setRecordActionId("");
    }
  };
  const recordSavedManualPayment = async (record: BillRecord) => {
    if (!record.orderId || record.mode !== "manual" || record.paymentStatus === "paid") return;
    const method = savedPaymentMethods[record.id] || "cash";
    const fingerprint = `saved-manual:${record.orderId}:${record.total}:${method}`;
    let idempotencyKey = billPaymentKeys.current.get(fingerprint);
    if (!idempotencyKey) {
      idempotencyKey = window.crypto.randomUUID();
      billPaymentKeys.current.set(fingerprint, idempotencyKey);
    }
    setRecordActionId(`${record.id}:payment`);
    setRecordsError("");
    try {
      const result = await api<{ recorded: boolean; amount: number }>("/api/admin/finance/bill-payments", json("POST", {
        orderId: record.orderId,
        items: [],
        paymentMethod: method,
        paymentStatus: "paid",
        idempotencyKey,
      }));
      setRecordsRevision((revision) => revision + 1);
      notify(result.recorded
        ? `Payment recorded: ${money(result.amount, settings?.currencySymbol || "৳")}.`
        : "This bill is already paid; no duplicate payment was added.");
    } catch (paymentError) {
      const message = paymentError instanceof Error ? paymentError.message : "Unable to record this bill payment.";
      setRecordsError(message);
      notify(message, "error");
    } finally {
      setRecordActionId("");
    }
  };
  const previewPaymentStatus = (currentOrder && totals
    ? currentOrder.billPaymentStatus || (currentOrder.paidBalance >= totals.total ? "Paid" : currentOrder.paidBalance > 0 ? "Partially paid" : "Unpaid")
    : "Unpaid").replaceAll("_", " ");
  const previewPaymentStatusClass = previewPaymentStatus.toLowerCase().replaceAll(" ", "-");

  return <section className="admin-page finance-bill-system" aria-labelledby="finance-bills-heading">
    <div className="admin-page-heading finance-bills-heading">
      <div><span className="eyebrow">COUNTER & ONLINE ORDERS</span><h1 id="finance-bills-heading">Bills</h1><p>Build a bill, review the items, then adjust and issue it.</p></div>
      <div className="admin-heading-actions">
        <span className="finance-bill-number-chip">{currentBillData?.billNumber || (mode === "manual" && settings ? `${settings.billNumberPrefix}${manualToken}` : "Choose an order")}</span>
        <span className="sync-chip"><span /> Bill settings saved</span>
      </div>
    </div>
    {loading && <div className="admin-loading" role="status">Loading orders, menu, and bill settings…</div>}
    {error && <div className="finance-error" role="alert">{error}</div>}
    <section className="admin-panel finance-bill-workspace">
      <div className="finance-bill-mode-switch" role="group" aria-label="Choose bill type">
        <button type="button" aria-pressed={mode === "order"} className={mode === "order" ? "finance-bill-mode-active" : ""} onClick={openOrderBills}>Bill an existing order</button>
        <button type="button" aria-pressed={mode === "manual"} className={mode === "manual" ? "finance-bill-mode-active" : ""} onClick={() => setMode("manual")}>Start a manual bill</button>
      </div>
      {mode === "order" ? <div className="finance-bill-controls">
        <label className="finance-bill-search"><span>Find an order</span><span><Search size={15} /><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Order number, table, customer, or phone" /></span></label>
        <label className="finance-bill-order-select">Choose order<select value={selectedOrderId} onChange={(event) => setSelectedOrderId(event.target.value)}><option value="">Choose an order</option>{orders.map((order) => <option value={order.id} key={order.id}>{orderNumber(order.id)} · {order.orderType === "online" ? "Online" : `Table ${order.tableNumber}`} · {order.customerName || "Guest"} · {order.status}</option>)}</select></label>
        <button type="button" className="admin-action-button" onClick={() => { void loadBase(); }} disabled={loading}><RefreshCw size={14} /> Refresh</button>
      </div> : <div className="finance-manual-bill-hint"><FileText size={16} /><span>Issuing a manual bill creates a completed order with a random order number. Mark it Paid to record the payment in Finance; unpaid bills create an order without a payment transaction.</span><button type="button" className="panel-link" onClick={startManualBill}>New blank bill</button></div>}
      {mode === "order" && !loading && !orders.length && <div className="admin-empty-state"><FileText size={22} /><strong>No matching orders</strong><span>Search for another order, or start a manual bill instead.</span><button className="admin-action-button" type="button" onClick={startManualBill}>Start a manual bill</button></div>}
      {mode === "manual" && <div className="finance-manual-fields">
        <label>Phone (optional)<input maxLength={40} value={manualPhone} onChange={(event) => setManualPhone(event.target.value)} placeholder="Customer phone" /></label>
        <label>Table (optional)<input maxLength={20} value={manualTable} onChange={(event) => setManualTable(event.target.value)} placeholder="Table number" /></label>
      </div>}
      {currentOrder && totals && currentBillData && settings && <div className={`finance-bill-layout ${previewExpanded ? "finance-bill-preview-expanded" : ""}`}>
        <div className="finance-bill-preview-column">
          <button type="button" className="finance-bill-preview-toggle" aria-expanded={previewExpanded} aria-controls="finance-bill-preview-card" onClick={() => setPreviewExpanded((expanded) => !expanded)}>
            {previewExpanded ? "Hide bill preview" : "View bill preview"}
          </button>
          <div id="finance-bill-preview-card" className={`finance-bill-preview ${settings.paperSize === "80mm" ? "finance-bill-preview-thermal" : ""}`}>
            <header><img src={settings.logoUrl || "/logo.png"} alt={`${settings.cafeName} logo`} /><h3>{settings.cafeName}</h3>
              {[settings.address, settings.phone, settings.email, settings.vatBin ? `VAT / BIN: ${settings.vatBin}` : ""].filter(Boolean).map((line) => <p key={line}>{line}</p>)}
            </header>
            <div className="finance-bill-meta"><strong>Bill {currentBillData.billNumber}</strong><span>{currentOrder.id.startsWith("SC-") ? `Order ${orderNumber(currentOrder.id)} · ` : ""}{formatTimestamp(currentOrder.createdAt)}</span></div>
            <div className="finance-bill-customer"><strong>{currentOrder.orderType === "manual" ? `Manual bill${currentOrder.tableNumber ? ` · Table ${currentOrder.tableNumber}` : ""}` : currentOrder.orderType === "online" ? "Online order" : `Table ${currentOrder.tableNumber || "—"}`}</strong><span>{edits.customerName || "Guest"}</span><span>{currentOrder.customerPhone || "Phone not provided"}</span></div>
            <table><thead><tr><th>Item</th><th>Qty</th><th>Unit price</th><th>Total</th></tr></thead><tbody>{currentOrder.items.map((item, index) => <tr key={`${item.name}-${index}`}><td>{item.name}{(item.originalPrice ?? item.unitPrice) > item.unitPrice && <small className="finance-bill-savings">You saved {money(((item.originalPrice ?? item.unitPrice) - item.unitPrice) * item.quantity, settings.currencySymbol)}{item.discountLabel && ` · ${item.discountLabel}`}</small>}</td><td>{item.quantity}</td><td><PriceTag className="finance-bill-price" price={item.originalPrice ?? item.unitPrice} finalPrice={item.unitPrice} hasDiscount={(item.originalPrice ?? item.unitPrice) > item.unitPrice} discountLabel={item.discountLabel} currencySymbol={settings.currencySymbol} /></td><td>{money(item.unitPrice * item.quantity, settings.currencySymbol)}</td></tr>)}</tbody></table>
            <div className="finance-bill-totals" aria-live="polite"><span>Subtotal<strong>{money(currentOrder.subtotal, settings.currencySymbol)}</strong></span><span>Discount{currentOrder.couponCode ? ` · ${currentOrder.couponCode}` : ""}<strong>{money(edits.discount, settings.currencySymbol)}</strong></span>
              {settings.taxPercent > 0 && <span>VAT ({settings.taxPercent}%)<strong>{money(totals.tax, settings.currencySymbol)}</strong></span>}
              {settings.serviceChargePercent > 0 && <span>Service charge ({settings.serviceChargePercent}%)<strong>{money(totals.serviceCharge, settings.currencySymbol)}</strong></span>}
              <span className="finance-bill-grand-total"><span>Grand total</span><strong>{money(totals.total, settings.currencySymbol)}</strong></span>
            </div>
            <div className="finance-bill-payment" role="status" aria-live="polite">
              <span className={`finance-bill-status-chip finance-bill-status-${previewPaymentStatusClass}`}>{previewPaymentStatus}</span>
              <span>{currentOrder.paymentMethods.join(", ").replaceAll("_", " ") || "Payment not recorded"}</span>
            </div>
            {edits.note && <p className="finance-bill-note"><strong>Note:</strong> {edits.note}</p>}
            {includeQr && qrData && <img className="finance-bill-qr" src={qrData} alt={`QR code for bill ${currentBillData.billNumber}`} />}
            <footer>{settings.footerMessage}</footer>
          </div>
          <div className="finance-bill-actions">
            <div className="finance-bill-mobile-total" role="status" aria-live="polite"><small>Grand total</small><strong>{money(totals.total, settings.currencySymbol)}</strong></div>
            <div className="finance-bill-action-buttons">
              <button className="admin-action-button" type="button" disabled={!canPrint || processingBill} onClick={() => { void openPrintPreview(); }}>
                {processingBill ? <span className="finance-bill-spinner" aria-hidden="true" /> : <Printer size={16} />}
                {processingBill ? "Recording…" : mode === "order" && paymentStatus === "paid" && currentOrder.paidBalance < totals.total ? "Record & print" : "Print bill"}
              </button>
              <button className="admin-action-button data-export-primary" type="button" disabled={!canPrint || processingBill} onClick={() => { void downloadPdf(); }}>
                {processingBill ? <span className="finance-bill-spinner" aria-hidden="true" /> : <Download size={16} />}
                {processingBill ? "Preparing…" : mode === "order" && paymentStatus === "paid" && currentOrder.paidBalance < totals.total ? "Record & download" : "Download PDF"}
              </button>
            </div>
          </div>
        </div>
        <div className="finance-bill-tools">
          <section className="finance-bill-tool-panel finance-bill-step-panel">
            <div className="finance-bill-step-heading"><span className="finance-bill-step-number">1</span><div><span className="panel-kicker">STEP 1</span><h3>Add items</h3><p>{mode === "order" ? "Add items taken at the counter without changing the saved order." : "Choose from the menu or add a custom item."}</p></div></div>
            <label className="finance-bill-menu-search"><span>Search menu</span><span className="finance-bill-menu-search-control"><Search size={16} /><input type="search" value={menuQuery} onChange={(event) => setMenuQuery(event.target.value)} placeholder="Find food or drinks" /><button type="button" aria-label="Clear menu search" onClick={() => setMenuQuery("")} disabled={!menuQuery}><X size={15} /></button></span></label>
            <div className="finance-bill-category-filters" role="group" aria-label="Filter menu by category">
              {menuCategories.map((category) => <button key={category} type="button" aria-pressed={menuCategoryFilter === category} className={menuCategoryFilter === category ? "finance-bill-category-active" : ""} onClick={() => setMenuCategoryFilter(category)}>
                {category}<span>{category === "All" ? menuItems.length : menuItems.filter((item) => item.category === category).length}</span>
              </button>)}
            </div>
            {loading ? <div className="finance-bill-menu-skeleton" role="status" aria-label="Loading menu items"><span /><span /><span /></div>
              : visibleMenuItems.length ? <div className="finance-bill-menu-results" aria-label="Menu items" onKeyDown={handleMenuListKeyDown}>
                {visibleMenuItems.map((item) => {
                  const discounted = item.hasDiscount ?? (item.finalPrice !== undefined && item.finalPrice < item.price);
                  return <button type="button" key={item.id} aria-label={`Add ${item.name} to bill`} disabled={extraItems.length >= 50} className={recentlyAddedMenuItem === item.id ? "finance-bill-menu-item-added" : ""} onClick={() => {
                    addItem({ name: item.name, quantity: 1, menuItemId: item.id, unitPrice: item.finalPrice ?? item.price, originalPrice: item.price, discountLabel: item.discountLabel });
                    setRecentlyAddedMenuItem(item.id);
                    window.setTimeout(() => setRecentlyAddedMenuItem((current) => current === item.id ? null : current), 220);
                  }}>
                    <span className="finance-bill-menu-item-name"><strong>{item.name}</strong><small>{item.category}</small></span>
                    <span className="finance-bill-menu-item-price"><PriceTag price={item.price} finalPrice={item.finalPrice} hasDiscount={discounted} discountLabel={item.discountLabel} currencySymbol={settings.currencySymbol} />
                      {discounted && <small className="finance-bill-discount-pill">{item.discountLabel || "Sale"}</small>}
                      <span className="finance-bill-menu-add-icon">{recentlyAddedMenuItem === item.id ? <Check size={17} /> : <Plus size={17} />}</span>
                    </span>
                  </button>;
                })}
              </div> : <p className="finance-bill-tool-empty">{menuItems.length ? "No items match. Try another category or search." : "No menu items available. Add a custom item below."}</p>}
            <form className="finance-bill-custom-item" onSubmit={(event) => {
              event.preventDefault();
              const price = Number(customItemPrice);
              if (!customItemName.trim() || !Number.isSafeInteger(price) || price < 1 || extraItems.length >= 50) return;
              addItem({ name: customItemName.trim(), quantity: 1, unitPrice: price });
              setCustomItemName("");
              setCustomItemPrice("");
            }}>
              <label>Custom item name<input required maxLength={100} value={customItemName} onChange={(event) => setCustomItemName(event.target.value)} placeholder="Item name" /><small className="finance-bill-field-error">Enter an item name.</small></label>
              <label>Unit price<input required type="number" inputMode="decimal" min="1" max="1000000000" step="1" value={customItemPrice} onChange={(event) => setCustomItemPrice(event.target.value)} placeholder="Price (৳)" /><small className="finance-bill-field-error">Price must be greater than 0.</small></label>
              <button type="submit" className="admin-action-button" disabled={extraItems.length >= 50}><Plus size={14} /> Add item</button>
            </form>
          </section>
          <section className="finance-bill-tool-panel finance-bill-step-panel finance-bill-items-panel">
            <div className="finance-bill-step-heading"><span className="finance-bill-step-number">2</span><div><span className="panel-kicker">STEP 2</span><h3>{mode === "order" ? "Review added items" : "Review items"}</h3><p>Adjust quantities or remove a line before issuing.</p></div></div>
            <div className="finance-bill-items-summary" role="status" aria-live="polite">
              <strong>{currentBillItemCount} {currentBillItemCount === 1 ? "item" : "items"}</strong><span>{money(totals.total, settings.currencySymbol)}</span>
            </div>
            <div className="finance-bill-added-items">
              {extraItems.length ? extraItems.map((item, index) => <div className="finance-bill-added-row" key={`${item.name}-${index}`}>
                <span className="finance-bill-added-name"><strong>{item.name}</strong><small><PriceTag price={item.originalPrice ?? item.unitPrice} finalPrice={item.unitPrice} hasDiscount={(item.originalPrice ?? item.unitPrice) > item.unitPrice} discountLabel={item.discountLabel} currencySymbol={settings.currencySymbol} /> each{(item.originalPrice ?? item.unitPrice) > item.unitPrice && <span className="finance-bill-item-savings"> · saved {money(((item.originalPrice ?? item.unitPrice) - item.unitPrice) * item.quantity, settings.currencySymbol)}</span>}</small></span>
                <div className="finance-bill-quantity-stepper">
                  <button type="button" aria-label={`Decrease quantity of ${item.name}`} disabled={item.quantity <= 1} onClick={() => updateItemQuantity(index, item.quantity - 1)}>−</button>
                  <input aria-label={`Quantity for ${item.name}`} type="number" min="1" max="100" step="1" value={item.quantity} onChange={(event) => updateItemQuantity(index, Number(event.target.value))} />
                  <button type="button" aria-label={`Increase quantity of ${item.name}`} disabled={item.quantity >= 100} onClick={() => updateItemQuantity(index, item.quantity + 1)}>+</button>
                </div>
                <strong className="finance-bill-line-total">{money(item.unitPrice * item.quantity, settings.currencySymbol)}</strong>
                <button type="button" className="finance-bill-remove-item" aria-label={`Remove ${item.name}`} onClick={() => setExtraItems((current) => current.filter((_, itemIndex) => itemIndex !== index))}><Trash2 size={16} /></button>
              </div>) : <p className="finance-bill-tool-empty">No items yet. Pick something from the menu or add a custom item.</p>}
            </div>
          </section>
          <section className="finance-bill-tool-panel finance-bill-step-panel finance-bill-adjust-panel">
            <div className="finance-bill-step-heading"><span className="finance-bill-step-number">3</span><div><span className="panel-kicker">STEP 3</span><h3>Adjust and pay</h3><p>Set the customer details, discount, and payment method.</p></div></div>
            <label className="finance-bill-field finance-bill-field-wide"><span className="finance-bill-field-title">Customer name</span><input maxLength={120} value={edits.customerName} onChange={(event) => setEdits((current) => ({ ...current, customerName: event.target.value }))} placeholder="Guest name" /></label>
            <div className="finance-bill-field-grid">
              <label className="finance-bill-field"><span className="finance-bill-field-title">Payment method</span><select value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value)}><option value="cash">Cash</option><option value="card">Card</option><option value="mobile_wallet">Mobile wallet</option><option value="bank_transfer">Bank transfer</option><option value="other">Other</option></select></label>
              <label className="finance-bill-field"><span className="finance-bill-field-title">Payment status</span><select value={paymentStatus} onChange={(event) => setPaymentStatus(event.target.value as "paid" | "unpaid")}><option value="unpaid">Unpaid</option><option value="paid">Paid</option></select></label>
            </div>
            <div className="finance-bill-payment-callout" role="note"><Info size={16} /><p>{mode === "order" ? "Mark Paid, then print or download to record the outstanding balance in Finance. Repeated clicks won’t duplicate payment." : "Issuing this bill creates an order. Mark Paid to add its payment to Finance; repeated issue attempts won’t duplicate the order or payment."}</p></div>
            <label className="finance-bill-field finance-bill-field-wide"><span className="finance-bill-field-title">Discount amount <small>BDT</small></span><input type="number" min="0" max={currentOrder.subtotal} step="1" value={edits.discount} onChange={(event) => setEdits((current) => ({ ...current, discount: Number(event.target.value) }))} /></label>
            {!discountValid && <p className="finance-bill-validation" role="alert">Discount must be a whole amount between ৳0 and the subtotal.</p>}
            <label className="finance-bill-field finance-bill-field-wide"><span className="finance-bill-field-title">Bill note <small>OPTIONAL</small></span><textarea rows={3} maxLength={300} value={edits.note} onChange={(event) => setEdits((current) => ({ ...current, note: event.target.value }))} placeholder="Add a note for this printed copy" /></label>
            <label className="finance-bill-checkbox"><input type="checkbox" checked={includeQr} onChange={(event) => setIncludeQr(event.target.checked)} /><span><strong>Include a bill QR code</strong><small>Adds a scannable code to the printed copy.</small></span></label>
            <div className="finance-bill-scope-note"><span>Order protected</span> Added items and edits apply only to this bill. The saved order is unchanged.</div>
          </section>
        </div>
      </div>}
      {menuError && <p className="finance-bill-tool-note" role="status">{menuError}</p>}
    </section>
    <section className="finance-bill-records admin-panel" aria-labelledby="finance-bill-records-heading">
      <div className="finance-bill-records-heading">
        <div><span className="panel-kicker">SAVED RECEIPTS</span><h2 id="finance-bill-records-heading">Bill records</h2><p>Reprint issued bills anytime. Only compact bill details are stored; PDF files are generated when needed.</p></div>
        <button type="button" className="admin-action-button" onClick={() => setRecordsRevision((revision) => revision + 1)} disabled={recordsLoading}><RefreshCw size={14} /> Refresh</button>
      </div>
      <label className="finance-bill-record-search"><span>Search bill number, customer, or table</span><span><Search size={15} /><input type="search" value={recordSearch} onChange={(event) => setRecordSearch(event.target.value)} placeholder="e.g. SC-1234ABCD or Table 03" /></span></label>
      <div className="finance-bill-record-filters" role="group" aria-label="Filter bill records by payment status">
        {(["all", "paid", "unpaid"] as const).map((filter) => <button key={filter} type="button" aria-pressed={recordStatusFilter === filter} className={recordStatusFilter === filter ? "finance-bill-record-filter-active" : ""} onClick={() => setRecordStatusFilter(filter)}>
          {filter === "all" ? "All" : filter === "paid" ? "Paid" : "Unpaid"}
        </button>)}
      </div>
      {recordsError && <div className="finance-error" role="alert">{recordsError}</div>}
      {recordsLoading ? <div className="finance-bill-record-skeleton" role="status" aria-label="Loading saved bills"><span /><span /><span /></div>
        : visibleBillRecords.length ? <div className="finance-bill-record-list">
          {visibleBillRecords.map((record) => <article className="finance-bill-record-row" key={record.id}>
            <div className="finance-bill-record-main">
              <strong>{record.billNumber}</strong>
              <span>{record.mode === "manual" ? "Manual bill" : "Order bill"}{record.orderId ? ` · Order ${orderNumber(record.orderId)}` : ""}{record.tableNumber ? ` · Table ${record.tableNumber}` : ""} · {record.customerName || "Guest"}</span>
              <small>{formatTimestamp(record.createdAt)}</small>
            </div>
            <div className="finance-bill-record-total"><strong>{money(record.total, settings?.currencySymbol || "৳")}</strong><span className={`finance-bill-record-status finance-bill-record-status-${record.paymentStatus.replaceAll("_", "-")}`}>{record.paymentStatus.replaceAll("_", " ")}</span></div>
            <div className="finance-bill-record-actions">
              {record.mode === "manual" && record.orderId && record.paymentStatus !== "paid" && <div className="finance-bill-record-payment">
                <select
                  aria-label={`Payment method for ${record.billNumber}`}
                  value={savedPaymentMethods[record.id] || "cash"}
                  onChange={(event) => setSavedPaymentMethods((current) => ({ ...current, [record.id]: event.target.value }))}
                  disabled={Boolean(recordActionId)}
                >
                  <option value="cash">Cash</option><option value="card">Card</option><option value="mobile_wallet">Mobile wallet</option><option value="bank_transfer">Bank transfer</option><option value="other">Other</option>
                </select>
                <button type="button" className="admin-action-button" disabled={Boolean(recordActionId)} onClick={() => { void recordSavedManualPayment(record); }}>
                  <Plus size={14} /> {recordActionId === `${record.id}:payment` ? "Recording…" : "Mark paid"}
                </button>
              </div>}
              <button type="button" className="admin-action-button" disabled={Boolean(recordActionId)} onClick={() => { void reprintSavedBill(record); }}><Printer size={14} /> {recordActionId === `${record.id}:print` ? "Opening…" : "Reprint"}</button>
              <button type="button" className="admin-action-button" disabled={Boolean(recordActionId)} onClick={() => { void downloadSavedBill(record); }}><Download size={14} /> {recordActionId === `${record.id}:pdf` ? "Preparing…" : "PDF"}</button>
            </div>
          </article>)}
        </div> : <div className="admin-empty-state"><FileText size={21} /><strong>{billRecords.length ? "No bills match this filter" : recordSearch ? "No matching bill records" : "No bills issued yet"}</strong><span>{billRecords.length ? "Choose another payment status to see more bills." : "Printed and downloaded bills will appear here for later reprinting."}</span></div>}
    </section>
    <details className="finance-bill-settings">
      <summary><Settings2 size={16} /> Bill settings <span>Saved for every invoice</span></summary>
      {settings && <form className="finance-bill-settings-form" onSubmit={(event) => { void saveSettings(event); }}>
        <label>Cafe name<input required maxLength={100} value={settings.cafeName} onChange={(event) => updateSettings("cafeName", event.target.value)} /></label>
        <label>Logo URL or path<input maxLength={1000} value={settings.logoUrl} onChange={(event) => updateSettings("logoUrl", event.target.value)} placeholder="/logo.png" /></label>
        <label className="finance-bill-wide-field">Address<textarea rows={2} maxLength={320} value={settings.address} onChange={(event) => updateSettings("address", event.target.value)} /></label>
        <label>Phone<input maxLength={40} value={settings.phone} onChange={(event) => updateSettings("phone", event.target.value)} /></label>
        <label>Email<input type="email" maxLength={320} value={settings.email} onChange={(event) => updateSettings("email", event.target.value)} /></label>
        <label>VAT / BIN number<input maxLength={64} value={settings.vatBin} onChange={(event) => updateSettings("vatBin", event.target.value)} /></label>
        <label>Tax / VAT percent<input type="number" min="0" max="50" step="0.1" value={settings.taxPercent} onChange={(event) => updateSettings("taxPercent", Number(event.target.value))} /></label>
        <label>Service charge percent<input type="number" min="0" max="50" step="0.1" value={settings.serviceChargePercent} onChange={(event) => updateSettings("serviceChargePercent", Number(event.target.value))} /></label>
        <label>Currency symbol<input required maxLength={5} value={settings.currencySymbol} onChange={(event) => updateSettings("currencySymbol", event.target.value)} /></label>
        <label>Bill number prefix<input required maxLength={20} value={settings.billNumberPrefix} onChange={(event) => updateSettings("billNumberPrefix", event.target.value)} /></label>
        <label>Paper size<select value={settings.paperSize} onChange={(event) => updateSettings("paperSize", event.target.value as BillSettings["paperSize"])}><option value="A4">A4</option><option value="80mm">80mm thermal receipt</option></select></label>
        <label className="finance-bill-wide-field">Footer message<input maxLength={200} value={settings.footerMessage} onChange={(event) => updateSettings("footerMessage", event.target.value)} /></label>
        <div className="finance-bill-settings-footer"><span>Invoice settings are stored in the application database.</span><button className="admin-action-button" disabled={saving}>{saving ? "Saving…" : <><Save size={14} /> Save bill settings</>}</button></div>
      </form>}
    </details>
  </section>;
}
