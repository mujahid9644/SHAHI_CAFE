import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import PDFDocument from "pdfkit";
import QRCode from "qrcode";
import { getEffectivePrice } from "./menu-pricing.js";

const publicDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../public");
const maxPercent = 50;

export function defaultBillSettings(siteSettings = {}) {
  return {
    cafeName: "SHAHI CAFE",
    logoUrl: "/logo.png",
    address: siteSettings.address === "Location not set — update Website Settings." ? "" : siteSettings.address || "",
    phone: siteSettings.phone || "",
    email: siteSettings.email || "",
    vatBin: "",
    taxPercent: 0,
    serviceChargePercent: 0,
    footerMessage: "Thank you for dining with us.",
    currencySymbol: "৳",
    billNumberPrefix: "SC-",
    paperSize: "80mm",
  };
}

export function normalizeBillSettings(input, fallback = defaultBillSettings()) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw badRequest("Enter valid bill settings.");
  const text = (key, max, fallbackValue = "") => {
    const value = input[key] === undefined ? fallback[key] ?? fallbackValue : input[key];
    if (typeof value !== "string" || value.trim().length > max) throw badRequest(`Check the ${key} field.`);
    return value.trim();
  };
  const percentage = (key) => {
    const value = input[key] === undefined ? fallback[key] ?? 0 : input[key];
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > maxPercent) {
      throw badRequest(`${key === "taxPercent" ? "Tax" : "Service charge"} must be between 0 and ${maxPercent}%.`);
    }
    return value;
  };
  const cafeName = text("cafeName", 100);
  const currencySymbol = text("currencySymbol", 5);
  const billNumberPrefix = text("billNumberPrefix", 20);
  const paperSize = input.paperSize === undefined ? fallback.paperSize || "A4" : input.paperSize;
  const logoUrl = text("logoUrl", 1000, "/logo.png");
  if (!cafeName || !currencySymbol || !billNumberPrefix) throw badRequest("Cafe name, currency symbol, and bill prefix are required.");
  if (!["A4", "80mm"].includes(paperSize)) throw badRequest("Choose A4 or 80mm thermal paper.");
  if (logoUrl && !isSafeLogoUrl(logoUrl)) throw badRequest("Use a cafe logo path or a secure HTTPS logo URL.");
  return {
    cafeName,
    logoUrl,
    address: text("address", 320),
    phone: text("phone", 40),
    email: text("email", 320),
    vatBin: text("vatBin", 64),
    taxPercent: percentage("taxPercent"),
    serviceChargePercent: percentage("serviceChargePercent"),
    footerMessage: text("footerMessage", 200),
    currencySymbol,
    billNumberPrefix,
    paperSize,
  };
}

export function normalizeBillOverrides(input, subtotal) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw badRequest("Enter valid bill edits.");
  const discount = input.discount === undefined ? undefined : Number(input.discount);
  if (discount !== undefined && (!Number.isInteger(discount) || discount < 0 || discount > subtotal)) {
    throw badRequest("Bill discount must be a whole amount between zero and the order subtotal.");
  }
  const customerName = input.customerName === undefined ? undefined : input.customerName;
  const note = input.note === undefined ? undefined : input.note;
  if (customerName !== undefined && (typeof customerName !== "string" || customerName.trim().length > 120)) {
    throw badRequest("Customer name must be 120 characters or fewer.");
  }
  if (note !== undefined && (typeof note !== "string" || note.trim().length > 300)) {
    throw badRequest("Bill note must be 300 characters or fewer.");
  }
  return {
    discount,
    customerName: customerName?.trim(),
    note: note?.trim(),
  };
}

export function normalizeBillItems(input, { allowEmpty = false } = {}) {
  if (!Array.isArray(input) || input.length > 50 || (!allowEmpty && !input.length)) {
    throw badRequest(allowEmpty ? "Add no more than 50 bill items." : "Add between 1 and 50 bill items.");
  }
  const items = input.map((item) => {
    if (!item || typeof item !== "object" || typeof item.name !== "string"
      || !item.name.trim() || item.name.trim().length > 100
      || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 100
      || !Number.isSafeInteger(item.unitPrice) || item.unitPrice < 0 || item.unitPrice > 1000000000
      || (item.menuItemId !== undefined && item.menuItemId !== null && (!Number.isSafeInteger(item.menuItemId) || item.menuItemId < 1))) {
      throw badRequest("Check each item name, quantity, and unit price.");
    }
    return {
      name: item.name.trim(), quantity: item.quantity, unitPrice: item.unitPrice,
      ...(item.menuItemId === undefined || item.menuItemId === null ? {} : { menuItemId: item.menuItemId }),
    };
  });
  const subtotal = items.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0);
  if (!Number.isSafeInteger(subtotal) || subtotal > 1000000000) throw badRequest("Bill item total is too large.");
  return { items, subtotal };
}

export async function normalizePricedBillItems(input, { allowEmpty = false, lookupMenuItem, now = new Date() } = {}) {
  const normalized = normalizeBillItems(input, { allowEmpty });
  if (typeof lookupMenuItem !== "function") throw new TypeError("A menu item lookup is required.");
  const items = [];
  for (const line of normalized.items) {
    if (line.menuItemId === undefined || line.menuItemId === null) {
      if (line.unitPrice < 1) throw badRequest("Custom item price must be greater than zero.");
      items.push({ ...line, originalPrice: line.unitPrice, chargedPrice: line.unitPrice, discountLabel: "" });
      continue;
    }
    const menuItem = await lookupMenuItem(line.menuItemId);
    if (!menuItem) throw badRequest("A selected menu item is no longer available. Refresh the menu and try again.");
    const effective = getEffectivePrice(menuItem, now);
    items.push({
      ...line,
      name: menuItem.name,
      originalPrice: menuItem.price,
      unitPrice: effective.finalPrice,
      chargedPrice: effective.finalPrice,
      discountLabel: effective.discountLabel,
    });
  }
  const subtotal = items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
  if (!Number.isSafeInteger(subtotal) || subtotal > 1000000000) throw badRequest("Bill item total is too large.");
  return { items, subtotal };
}

export function calculateBillTotals(order, settings, overrides = {}) {
  const discount = overrides.discount ?? Number(order.discount || 0);
  const taxableAmount = Math.max(0, Number(order.subtotal || 0) - discount);
  const tax = Math.round(taxableAmount * settings.taxPercent / 100);
  const serviceCharge = Math.round(taxableAmount * settings.serviceChargePercent / 100);
  return {
    subtotal: Number(order.subtotal || 0),
    discount,
    taxableAmount,
    tax,
    serviceCharge,
    total: taxableAmount + tax + serviceCharge,
  };
}

export function calculateBillPaymentAmount(billTotal, paidBalance) {
  if (!Number.isSafeInteger(billTotal) || billTotal < 0 || billTotal > 1000000000
    || !Number.isSafeInteger(paidBalance) || paidBalance < 0) {
    throw badRequest("Bill payment balance is invalid.");
  }
  return Math.max(0, billTotal - paidBalance);
}

function isSafeLogoUrl(value) {
  if (value.startsWith("/")) return value === "/logo.png" || /^\/uploads\/[A-Za-z0-9._/-]+$/.test(value) && !value.includes("..");
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

function localLogoPath(value) {
  if (value === "/logo.png") return path.join(publicDirectory, "logo.png");
  if (!value.startsWith("/uploads/")) return null;
  const target = path.resolve(publicDirectory, `.${value}`);
  return target.startsWith(`${path.join(publicDirectory, "uploads")}${path.sep}`) ? target : null;
}

function timestampText(value) {
  const text = String(value || "").replace(" ", "T");
  const date = new Date(/(?:Z|[+-]\d{2}:\d{2})$/i.test(text) ? text : `${text}Z`);
  return Number.isNaN(date.getTime())
    ? String(value || "Date unavailable")
    : date.toLocaleString("en-BD", { timeZone: "Asia/Dhaka", dateStyle: "medium", timeStyle: "short" });
}

export function formatBillPdfMoney(value, symbol) {
  const pdfSymbol = /^[\x20-\x7E]*$/.test(symbol) ? symbol : "BDT ";
  return `${pdfSymbol}${Number(value || 0).toLocaleString("en-US")}`;
}

function money(value, symbol) {
  return formatBillPdfMoney(value, symbol);
}

function roundedRect(doc, x, y, width, height, radius, color) {
  doc.save().roundedRect(x, y, width, height, radius).fill(color).restore();
}

export async function createBillPdf(order, settings, overrides = {}, { includeQr = false, billNumber: requestedBillNumber } = {}) {
  const billNumber = requestedBillNumber || `${settings.billNumberPrefix}${String(order.id).replace(/[^A-Za-z0-9]/g, "").slice(-8).toUpperCase()}`;
  const totals = calculateBillTotals(order, settings, overrides);
  const isThermal = settings.paperSize === "80mm";
  const pageWidth = isThermal ? 226.77 : 595.28;
  const pageHeight = isThermal ? Math.max(760, 650 + order.items.length * 45 + (includeQr ? 110 : 0)) : 841.89;
  const doc = new PDFDocument({
    size: isThermal ? [pageWidth, pageHeight] : "A4",
    margins: isThermal ? { top: 18, right: 16, bottom: 18, left: 16 } : { top: 38, right: 46, bottom: 38, left: 46 },
    bufferPages: false,
  });
  const chunks = [];
  const output = new Promise((resolve, reject) => {
    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("error", reject);
    doc.on("end", () => resolve(Buffer.concat(chunks)));
  });
  const left = doc.page.margins.left;
  const contentWidth = pageWidth - left - doc.page.margins.right;
  const centered = { width: contentWidth, align: "center" };
  const logo = localLogoPath(settings.logoUrl);
  if (logo && fs.existsSync(logo)) doc.image(logo, pageWidth / 2 - 25, doc.y, { fit: [50, 42], align: "center" });
  if (logo && fs.existsSync(logo)) doc.y += 48;
  doc.font("Helvetica-Bold").fontSize(isThermal ? 16 : 21).fillColor("#3a3027").text(settings.cafeName, left, doc.y, centered);
  doc.moveDown(0.35);
  doc.font("Helvetica").fontSize(isThermal ? 8 : 10).fillColor("#6f6256");
  for (const contact of [settings.address, settings.phone, settings.email, settings.vatBin ? `VAT / BIN: ${settings.vatBin}` : ""].filter(Boolean)) {
    doc.text(contact, left, doc.y, centered);
  }
  doc.moveDown(0.7);
  const metaHeight = 58;
  if (isThermal) {
    doc.save().moveTo(left, doc.y).lineTo(left + contentWidth, doc.y).dash(2, { space: 2 }).lineWidth(0.7).strokeColor("#777777").stroke().restore();
  } else {
    roundedRect(doc, left, doc.y, contentWidth, metaHeight, 5, "#f2ece4");
  }
  const metaY = doc.y + 8;
  doc.font("Helvetica-Bold").fontSize(9).fillColor("#493c30").text(`BILL ${billNumber}`, left + 10, metaY, { width: contentWidth - 20 });
  doc.font("Helvetica").fontSize(8).fillColor("#74685d").text(`ORDER #${String(order.id).slice(-6).toUpperCase()}`, left + 10, metaY + 15, { width: contentWidth - 20 });
  doc.font("Helvetica").fontSize(8).fillColor("#74685d").text(timestampText(order.createdAt), left + 10, metaY + 28, { width: contentWidth - 20 });
  doc.y += metaHeight + 10;
  const details = [
    order.orderType === "manual"
      ? `Manual bill${order.tableNumber ? ` · Table ${order.tableNumber}` : ""}`
      : order.orderType === "online" ? "Online order" : `Table ${order.tableNumber || "—"}`,
    (overrides.customerName ?? order.customerName) || "Guest",
    order.customerPhone || "",
  ].filter(Boolean);
  for (const detail of details) doc.font("Helvetica").fontSize(9).fillColor("#51463d").text(detail, left, doc.y, { width: contentWidth });
  doc.moveDown(0.55);
  const nameWidth = isThermal ? contentWidth * 0.53 : contentWidth * 0.48;
  const qtyWidth = isThermal ? 24 : 42;
  const priceWidth = (contentWidth - nameWidth - qtyWidth) / 2;
  const drawItemHeader = () => {
    const y = doc.y;
    if (isThermal) {
      doc.save().moveTo(left, y).lineTo(left + contentWidth, y).lineWidth(0.6).strokeColor("#777777").stroke().restore();
    } else {
      doc.save().rect(left, y, contentWidth, 20).fill("#493a2d").restore();
    }
    doc.font("Helvetica-Bold").fontSize(isThermal ? 7 : 8).fillColor(isThermal ? "#222222" : "#ffffff");
    doc.text("ITEM", left + 5, y + 6, { width: nameWidth - 8 });
    doc.text("QTY", left + nameWidth, y + 6, { width: qtyWidth, align: "center" });
    doc.text("PRICE", left + nameWidth + qtyWidth, y + 6, { width: priceWidth - 3, align: "right" });
    doc.text("TOTAL", left + nameWidth + qtyWidth + priceWidth, y + 6, { width: priceWidth - 3, align: "right" });
    doc.y = y + 20;
    if (isThermal) {
      doc.save().moveTo(left, doc.y).lineTo(left + contentWidth, doc.y).lineWidth(0.6).strokeColor("#777777").stroke().restore();
    }
  };
  drawItemHeader();
  for (const [index, item] of order.items.entries()) {
    const lineTotal = Number(item.unitPrice) * Number(item.quantity);
    const savedAmount = Math.max(0, Number(item.originalPrice ?? item.unitPrice) - Number(item.unitPrice));
    const y = doc.y;
    doc.font("Helvetica").fontSize(isThermal ? 7 : 8);
    const nameHeight = doc.heightOfString(item.name, { width: nameWidth - 8 });
    const height = Math.max(22, nameHeight + (savedAmount ? 9 : 0) + 10);
    if (!isThermal && y + height > doc.page.height - 230) {
      doc.addPage();
      doc.y = doc.page.margins.top;
      drawItemHeader();
    }
    if (!isThermal && index % 2 === 1) doc.save().rect(left, doc.y, contentWidth, height).fill("#f8f6f2").restore();
    doc.font("Helvetica").fontSize(isThermal ? 7 : 8).fillColor("#453b33");
    doc.text(item.name, left + 5, doc.y + 6, { width: nameWidth - 8 });
    if (savedAmount) {
      doc.font("Helvetica").fontSize(6).fillColor("#527b58")
        .text(`You saved ${money(savedAmount * Number(item.quantity), settings.currencySymbol)}`, left + 5, doc.y + 6 + nameHeight, { width: nameWidth - 8 });
    }
    doc.text(String(item.quantity), left + nameWidth, doc.y + 6, { width: qtyWidth, align: "center" });
    doc.text(money(item.unitPrice, settings.currencySymbol), left + nameWidth + qtyWidth, doc.y + 6, { width: priceWidth - 3, align: "right" });
    doc.text(money(lineTotal, settings.currencySymbol), left + nameWidth + qtyWidth + priceWidth, doc.y + 6, { width: priceWidth - 3, align: "right" });
    doc.y += height;
    if (isThermal) {
      doc.save().moveTo(left, doc.y).lineTo(left + contentWidth, doc.y).lineWidth(0.35).strokeColor("#cccccc").stroke().restore();
    }
  }
  doc.moveDown(0.65);
  const totalsRows = [
    ["Subtotal", totals.subtotal],
    [`Discount${order.couponCode ? ` · ${order.couponCode}` : ""}`, -totals.discount],
    [`VAT (${settings.taxPercent}%)`, totals.tax],
    [`Service charge (${settings.serviceChargePercent}%)`, totals.serviceCharge],
    ["Grand total", totals.total],
  ];
  for (const [index, [label, value]] of totalsRows.entries()) {
    if (value === 0 && index > 0 && index < totalsRows.length - 1) continue;
    const bold = label === "Grand total";
    if (bold && !isThermal) roundedRect(doc, left, doc.y - 3, contentWidth, 27, 4, "#f2ece4");
    if (bold && isThermal) {
      doc.save().moveTo(left, doc.y - 3).lineTo(left + contentWidth, doc.y - 3).lineWidth(0.7).strokeColor("#777777").stroke().restore();
    }
    doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(isThermal ? 9 : 10).fillColor(bold ? "#3d3024" : "#63574c");
    doc.text(label, left + 6, doc.y + (bold ? 5 : 3), { width: contentWidth * 0.6 });
    doc.text(money(value, settings.currencySymbol), left + contentWidth * 0.58, doc.y + (bold ? 5 : 3), { width: contentWidth * 0.38, align: "right" });
    doc.y += bold ? 29 : 21;
  }
  doc.moveDown(0.3);
  const paidBalance = Number(order.paidBalance || 0);
  const paymentStatus = paidBalance >= totals.total ? "Paid" : paidBalance > 0 ? `Partially paid · ${money(paidBalance, settings.currencySymbol)} received` : "Unpaid";
  const paymentMethods = order.paymentMethods?.length ? order.paymentMethods.join(", ").replaceAll("_", " ") : "Not recorded";
  doc.font("Helvetica-Bold").fontSize(9).fillColor("#493c30").text(`Payment: ${paymentMethods} · ${paymentStatus}`, left, doc.y, { width: contentWidth });
  if (overrides.note) {
    doc.moveDown(0.5);
    doc.font("Helvetica").fontSize(8).fillColor("#6f6256").text(`Note: ${overrides.note}`, left, doc.y, { width: contentWidth });
  }
  if (includeQr) {
    const qrData = await QRCode.toDataURL(`${settings.cafeName} · ${billNumber}`, { margin: 1, width: 120 });
    doc.moveDown(0.8);
    doc.image(Buffer.from(qrData.split(",")[1], "base64"), pageWidth / 2 - 42, doc.y, { width: 84, height: 84 });
    doc.y += 88;
  }
  doc.moveDown(0.8);
  doc.font("Helvetica-Bold").fontSize(isThermal ? 9 : 11).fillColor("#8a6743").text(settings.footerMessage, left, doc.y, centered);
  doc.end();
  const buffer = await output;
  return { buffer, billNumber, totals, paymentStatus };
}

function badRequest(message) {
  return Object.assign(new Error(message), { status: 400 });
}
