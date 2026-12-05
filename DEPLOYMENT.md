# Production deployment (Vercel)

The repository is configured for Vercel: `vercel.json` sends `/api/*` to the Express serverless function and rewrites the client routes to `index.html`. Keep the frontend and API on the same origin when possible. The checked-in `.env.production` leaves `VITE_API_URL` empty so downloads and other API calls use same-origin `/api` URLs.

## Required Vercel environment variables

Set these for the Production environment. Use the same `SITE_URL` for the live frontend origin; never add a path or trailing route.

| Variable | Value / purpose |
|---|---|
| `ADMIN_EMAIL` | Admin sign-in email. |
| `ADMIN_PASSWORD` | Private admin password, at least 12 characters. |
| `SESSION_SECRET` | Stable, high-entropy secret used to sign sessions. |
| `SITE_URL` | `https://shahi-cafe.vercel.app` (or your custom HTTPS origin). |
| `VITE_SITE_URL` | Same origin; set before the Vite production build. |
| `VITE_API_URL` | Leave empty for this same-origin Vercel setup. If the API is on a different origin, set its HTTPS origin. |
| `TRUST_PROXY_HOPS` | `1` for Vercel. |
| `DATABASE_URL` | Supabase PostgreSQL transaction-pooler URL (port `6543`). |
| `SUPABASE_URL` | Supabase project URL. |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-only Supabase service-role key. |
| `SUPABASE_STORAGE_BUCKET` | Public image bucket (defaults to `shahi-uploads`). |
| `SUPABASE_EXPORTS_BUCKET` | Separate **private** bucket for exports (for example `shahi-data-exports-private`). Create it in Supabase; do not make it public. |
| `VITE_SUPABASE_URL` | Supabase project URL used by browser Realtime. |
| `VITE_SUPABASE_ANON_KEY` | Public anon/publishable key; never use the service-role key here. |

`OWNER_ADMIN_ID` and `OWNER_ADMIN_PASSWORD` are optional and should be set together if owner-only controls are needed. `CORS_ORIGINS` is normally unnecessary for same-origin hosting. For a separately hosted frontend, set it to a comma-separated list of exact HTTPS frontend origins and configure `VITE_API_URL` to the API origin. The API returns credentialed CORS responses and exposes `Content-Disposition` and bill metadata headers. For a cross-site frontend/API pair, also set `SESSION_COOKIE_SAME_SITE=none`; HTTPS is required. The site's Content Security Policy must allow the separate API origin in `connect-src`.

## Routing and file downloads

- Deploy from the repository root with `npm run build` and the `dist` output directory.
- Keep the API route in `vercel.json`; it maps `/api/*` to `api/router.js`. The explicit client-route rewrites preserve `/menu`, `/admin`, and other SPA routes.
- Downloads use authenticated fetch requests with session cookies, then save the returned blob using the server's attachment filename. Keep the frontend and API origins aligned with `VITE_API_URL` and `CORS_ORIGINS`.
- Export files are generated in `/tmp` and stored in the private Supabase bucket before their job is marked complete. Bill PDFs are generated in memory with PDFKit and are not persisted to local disk.
- Inspect Vercel Function logs for `Unable to prepare data export download` and `Unhandled API request error` if a request still fails. A 401 means the admin session is missing or expired; a 404/410 indicates an unavailable or expired export job.

Do not commit production secrets. `.env.example` contains placeholders for local setup; use the Vercel project environment for real credentials.

## Menu categories

The server creates the persistent `menu_categories` table and seeds the original menu categories plus any legacy product categories during startup. No additional Vercel environment variable or manual API configuration is required. The admin category create/delete routes require an authenticated admin session; categories containing menu items cannot be deleted.

## Menu-discount database migration

Back up the production PostgreSQL database before deployment. For Vercel, apply the PostgreSQL migration once using the Supabase direct/session connection string (not the transaction pooler if it rejects DDL):

```powershell
$env:DATABASE_URL = "your-production-postgres-connection-string"
psql $env:DATABASE_URL -v ON_ERROR_STOP=1 -f migrations/2026-12-05_menu_discounts.postgres.sql
```

The migration runs in a transaction, adds nullable schedule/type fields and immutable order-item price snapshots, and backfills existing snapshots from `unit_price`. The server also applies the same additive schema changes at startup; its PostgreSQL schema marker is versioned so existing installations do not skip them. After migration, deploy the application and verify existing bills still show their original totals before enabling discounts.

For local SQLite deployments, the server applies the equivalent migration during startup. The one-time SQL file is `migrations/2026-12-05_menu_discounts.sqlite.sql`; back up `server/shahi.sqlite` before applying it manually.
