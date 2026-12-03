import app from "../server/index.js";

const apiPathPattern = /^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/;

export default function handler(req, res) {
  const url = new URL(req.url, "http://localhost");
  const route = url.searchParams.get("__shahi_path");
  url.searchParams.delete("__shahi_path");

  if (!route || !apiPathPattern.test(route)) {
    return res.status(404).json({ error: "API endpoint not found." });
  }

  const query = url.searchParams.toString();
  req.url = `/api/${route}${query ? `?${query}` : ""}`;
  return app(req, res);
}
