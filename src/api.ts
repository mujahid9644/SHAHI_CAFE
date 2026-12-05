const configuredApiUrl = import.meta.env.VITE_API_URL?.trim().replace(/\/+$/, "") || "";
export const ADMIN_SESSION_EXPIRED_EVENT = "shahi:admin-session-expired";

function reportExpiredAdminSession(url: string, status: number): void {
  if (status === 401 && url.startsWith("/api/admin/") && !url.startsWith("/api/admin/login")) {
    window.dispatchEvent(new Event(ADMIN_SESSION_EXPIRED_EVENT));
  }
}

export function apiUrl(path: string): string {
  if (!configuredApiUrl) return path;
  return new URL(path, `${configuredApiUrl}/`).toString();
}

export async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(apiUrl(url), {
    ...init,
    headers: {
      ...(init?.body && !(init.body instanceof FormData) ? { "Content-Type": "application/json" } : {}),
      ...init?.headers,
    },
    credentials: "include",
  });
  const data = await response.json().catch(() => ({}));
  reportExpiredAdminSession(url, response.status);
  if (!response.ok) throw new Error(data.error || "Something went wrong. Please try again.");
  return data as T;
}

function filenameFromDisposition(value: string | null, fallbackName: string): string {
  if (!value) return fallbackName;
  const encoded = value.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  if (encoded) {
    try {
      return decodeURIComponent(encoded.replace(/^"|"$/g, ""));
    } catch {
      return fallbackName;
    }
  }
  return value.match(/filename="?([^";]+)"?/i)?.[1] || fallbackName;
}

async function responseError(response: Response): Promise<string> {
  const contentType = response.headers.get("Content-Type") || "";
  if (contentType.includes("application/json")) {
    const body = await response.json().catch(() => ({}));
    if (typeof body.error === "string" && body.error) return body.error;
  } else {
    const message = (await response.text().catch(() => "")).trim();
    if (message) return message.slice(0, 300);
  }
  return `Download failed (${response.status}). Please try again.`;
}

export async function downloadFile(
  url: string,
  fallbackName: string,
  init?: RequestInit,
): Promise<Headers> {
  const response = await fetch(apiUrl(url), {
    ...init,
    credentials: "include",
  });
  reportExpiredAdminSession(url, response.status);
  if (!response.ok) throw new Error(await responseError(response));

  const blob = await response.blob();
  if (!blob.size) throw new Error("The downloaded file is empty. Please try again.");
  if (fallbackName.toLowerCase().endsWith(".pdf")) {
    if (!response.headers.get("Content-Type")?.toLowerCase().startsWith("application/pdf")) {
      throw new Error("The server did not return a PDF. Please try again.");
    }
    const signature = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
    if (new TextDecoder().decode(signature) !== "%PDF") {
      throw new Error("The downloaded PDF is invalid. Please try again.");
    }
  }
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = filenameFromDisposition(response.headers.get("Content-Disposition"), fallbackName);
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  return response.headers;
}

export const json = (method: string, body?: unknown): RequestInit => ({
  method,
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
