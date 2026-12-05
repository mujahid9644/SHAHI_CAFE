# SHAHI CAFE

**A Royal Taste. A Modern Experience.**

SHAHI CAFE is a responsive cafe website and restaurant operations app. Guests can browse the menu, order from a table QR code, and share reviews; the cafe team can manage orders, tables, menu items, reviews, and expenses from a protected admin area.

[![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=white)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Vite](https://img.shields.io/badge/Vite-6-646CFF?logo=vite&logoColor=white)](https://vite.dev/)
[![Express](https://img.shields.io/badge/Express-5-000000?logo=express&logoColor=white)](https://expressjs.com/)
[![SQLite](https://img.shields.io/badge/Local%20Database-SQLite-003B57?logo=sqlite&logoColor=white)](https://sqlite.org/)

## Contents

- [Project overview](#project-overview)
- [Features](#features)
- [Security and SEO](#security-and-seo)
- [Technology stack](#technology-stack)
- [Project structure](#project-structure)
- [Getting started](#getting-started)
- [Environment variables](#environment-variables)
- [Database](#database)
- [Production](#production)
- [Screenshots](#screenshots)
- [Future improvements](#future-improvements)

## Project overview

The project combines a public-facing cafe website with an Express API and an admin dashboard. Local development uses SQLite; the Vercel deployment uses Supabase PostgreSQL and Supabase Storage for persistent serverless data. It uses SHAHI CAFE's espresso, cream, and gold visual identity, Bangladeshi Taka (৳) prices, and locally bundled cafe and menu photography.

The public pages include the home page, menu, Our Story, Reviews, and Visit Us. Contact, address, opening-hours, map, and social details are managed in the dashboard; unset details are shown as placeholders rather than invented business information.

The bundled cafe and menu photographs are stored locally and were sourced from Unsplash under the [Unsplash License](https://unsplash.com/license). One unavailable original image uses the app's local fallback.

## Features

### Customer website

- Responsive homepage, menu, Our Story, Reviews, and Visit Us pages.
- Menu search, category filters, product details, and locally stored food and cafe imagery.
- Shopping cart with quantity controls, item removal, order notes, subtotal, coupon discounts, and BDT totals.
- Optional customer name at checkout; online delivery requires a valid Bangladesh mobile number and written delivery address.
- Customer review submission with moderation; approved reviews contribute to ratings.
- Dedicated order-status lookup.
- Live customer-to-cafe order messages and table chat, plus timestamped order status updates. New message content is transient and disappears when the guest refreshes or leaves; status history remains stored.

### QR-based table ordering

- Each active cafe table has a unique QR code linking to a table-specific menu, such as `/menu?table=01`.
- The active QR table is displayed to the guest and locked for that ordering session.
- Guests may select a table manually when they did not arrive from a table QR code.
- The order is saved with its table number for the kitchen and admin team.
- Admins can add, rename, activate or deactivate tables, and print their QR codes.

### Admin dashboard and operations

| Area | Capabilities |
|---|---|
| Orders | Review orders, table, items, totals, and status; update order progress and reply to customer messages. The board refreshes by polling the API. |
| Menu | Add and edit menu items, prices, categories, availability, featured status, and images. |
| Tables | Manage table numbers and availability; generate printable QR codes. |
| Sales | Explore date-filtered completed-order KPIs, comparisons, expense trends, and payment/refund entries. Optional menu-item unit costs are snapshotted for future orders; historical costs, payments, and refunds are not backfilled. Profit metrics remain unavailable where required source data is missing. |
| Expenses | Record and remove expenses with a category, date, and description. |
| Reviews | Approve, reject, or delete submitted reviews and inspect review summaries. |
| Website settings | Configure cafe contact/location details, hours, social links, map URLs, story copy, and gallery images. |
| Offers | Manage coupon offers and their active/expiry settings. |

Orders move through **New Order**, **Confirmed**, **Preparing**, **Ready to Serve**, and **Completed**; orders can also be **Cancelled**. Finance sales summaries include only Completed orders and group them by their Dhaka-local order date; old completion timestamps cannot be reconstructed. Counter payment, refund, and void records can be entered by an administrator. Product unit costs are optional and are snapshotted only on new order items; historical costs are not fabricated. Gross/net profit and margin remain unavailable when refunds or sold-item costs lack complete coverage. No online payment provider or ingredient-level inventory/BOM is configured.

Order status history is stored from deployment onward. New order and table messages use Supabase Realtime broadcasts and are not written to the database or browser storage; earlier `order_messages` rows are preserved but are not loaded into new conversations. Conversations are temporary and disappear when the guest refreshes or leaves. Earlier status-change timestamps cannot be reconstructed for existing orders and are not fabricated.

Production live messaging uses Supabase Realtime. Configure `SUPABASE_URL` and the server-only `SUPABASE_SERVICE_ROLE_KEY` on the API, and set `VITE_SUPABASE_URL` plus the public Supabase anon/publishable key in `VITE_SUPABASE_ANON_KEY` for the frontend build. Enable Supabase Realtime for the project. Never expose the service-role key through a `VITE_*` variable. Local development automatically uses an in-memory polling fallback when the browser key is absent; this fallback is intentionally limited to a single local server process and is not suitable for serverless deployments.

### Reviews and demo content

Ten clearly labeled demo reviews are seeded once so the menu has example review content. They are not verified purchases, do not count toward customer ratings or homepage testimonials, and are excluded from structured review data. Admins can remove them from Review Management. Genuine customer reviews are stored separately and remain pending until approved.

## Security and SEO

The application currently includes:

- Admin authentication and backend-protected admin API routes; passwords are checked using bcrypt, and sessions use the configured database.
- `HttpOnly`/`SameSite` session cookies, with `Secure` enabled for HTTPS production requests, plus login throttling.
- Request validation, server-calculated order totals, same-origin checks for mutations, and rate limits on sensitive endpoints.
- Random public order identifiers act as bearer access codes for status history and customer messages. Keep the order ID private; public endpoints do not expose customer details, order items, or financial data.
- Upload type/signature and size checks, security headers, and HTTPS-only HSTS behavior.
- Route-specific page titles and descriptions, canonical and social metadata, `robots.txt`, a sitemap, and JSON-LD built from configured business information.
- Admin routes excluded from indexing. Production metadata and the sitemap require the real site origin to be configured with `SITE_URL`.

These safeguards do not replace secure deployment configuration. Set private production secrets, serve the site over HTTPS, and configure trusted proxy hops correctly for the hosting environment.

## Technology stack

- **Frontend:** React 19, TypeScript, React Router, Lucide React, and CSS.
- **Build tooling:** Vite 6.
- **Backend:** Node.js 22+, Express 5, and `better-sqlite3` for local development.
- **Authentication and uploads:** `express-session`, `bcryptjs`, and Multer.
- **QR codes:** `qrcode`.
- **Database:** SQLite locally; PostgreSQL on Supabase in Vercel.
- **Uploaded images:** Local disk locally; Supabase Storage in Vercel.

## Project structure

```text
.
├── public/
│   ├── logo.png
│   └── uploads/              # Bundled cafe/menu images and runtime uploads
├── server/
│   ├── index.js              # Express API and local SQLite setup
│   ├── data-exports.js       # Export allowlists, filters, previews, and file generation
│   └── postgres.js           # Supabase PostgreSQL schema and one-time seeds
├── api/
│   └── [...path].js          # Vercel serverless API entry point
├── src/
│   ├── App.tsx               # Customer website, routing, cart, and admin application
│   ├── DataExportCenter.tsx  # Admin export and job-history interface
│   ├── admin-pages.tsx       # Admin settings and review management
│   ├── api.ts                # Client API helper
│   ├── image-assets.ts       # Local photography mapping
│   ├── pages.tsx             # Customer-facing pages
│   ├── seo.ts                # Route metadata and structured data
│   ├── styles.css            # Customer and admin styling
│   └── types.ts              # Shared TypeScript types
├── .env.example              # Safe environment-variable template
├── index.html
├── package.json
├── package-lock.json
├── tsconfig.json
├── vercel.json               # Vercel SPA routing and security headers
└── vite.config.ts
```

The local SQLite database and runtime uploads are intentionally excluded from Git.

## Getting started

### Requirements

- Node.js 22 or newer and npm.
- Windows PowerShell, macOS, or Linux shell.

### Install and run

```powershell
git clone https://github.com/mujahid9644/SHAHI_CAFE.git
cd SHAHI_CAFE
npm install
Copy-Item .env.example .env
npm run dev
```

On macOS or Linux, use `cp .env.example .env` instead of `Copy-Item`. The development website is available at `http://localhost:5173`; the API runs on port `3001` by default. The admin page is available directly at `/admin`.

Set a private admin password and session secret in `.env` before using the app beyond local development. The server requires admin passwords to be at least 12 characters. If no admin password is configured during development, the server generates and prints a temporary one at startup.

### Available commands

| Command | Description |
|---|---|
| `npm run dev` | Start the Vite development server and watched Express API. |
| `npm run typecheck` | Run the TypeScript compiler without emitting files. |
| `npm run build` | Type-check and create the production frontend in `dist/`. |
| `npm start` | Start Express; with `NODE_ENV=production`, it serves the built frontend. |

## Environment variables

The `.env.example` file documents the supported variables. Keep real credentials in `.env` or the hosting provider's secret manager; never commit them.

| Variable | Purpose |
|---|---|
| `ADMIN_EMAIL` | Admin account email. |
| `ADMIN_PASSWORD` | Private admin password; at least 12 characters. |
| `OWNER_ADMIN_ID` | Separate owner-panel ID; set together with `OWNER_ADMIN_PASSWORD`. |
| `OWNER_ADMIN_PASSWORD` | Unique owner-only password; at least 12 characters. Required to enable permanent deletion. |
| `SESSION_SECRET` | Long, random, stable secret for production sessions. |
| `PORT` | Express server port; defaults to `3001`. |
| `NODE_ENV` | Set to `production` when running the deployed application. |
| `SITE_URL` | Real production origin, used for server-side SEO and same-origin checks. Required in production. |
| `VITE_SITE_URL` | The same production origin, provided before building to generate canonical and social metadata. |
| `VITE_API_URL` | Optional API origin. Leave empty when the frontend and API use the same origin; set to an HTTPS origin for a separately hosted API. |
| `CORS_ORIGINS` | Optional comma-separated list of exact frontend origins allowed to call a separately hosted API. |
| `SESSION_COOKIE_SAME_SITE` | Session cookie policy (`lax` by default; use `none` only for cross-site HTTPS deployments). |
| `TRUST_PROXY_HOPS` | Number of trusted reverse proxies in front of Express; use `1` on Vercel. |
| `DATABASE_URL` | Supabase transaction-pooler PostgreSQL URL; Vercel only. |
| `SUPABASE_URL` | Supabase project URL; Vercel only. |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-only Supabase service-role key. Never expose it with a `VITE_` prefix. |
| `SUPABASE_STORAGE_BUCKET` | Public Supabase Storage bucket used for image uploads. |
| `SUPABASE_EXPORTS_BUCKET` | Separate private Supabase Storage bucket for temporary exports. Required for Vercel exports; never use the public image bucket. |
| `SUPABASE_DB_CA_CERT_BASE64` | Optional base64-encoded Supabase database root certificate for TLS certificate verification. |

Do not use localhost as the production site URL. Until a real domain is configured, production sitemap and canonical URLs cannot be finalized.

See [DEPLOYMENT.md](./DEPLOYMENT.md) for the Vercel environment variables, routing, and download setup.

## Database

For local development, the server creates `server/shahi.sqlite`, initializes the schema, and inserts the starter menu, tables, offers, and one-time demo reviews. No separate database command is required.

On Vercel, the API initializes its PostgreSQL schema and seeds initial data on first startup. Initialization is serialized with a PostgreSQL advisory lock and recorded in the protected `app_seed_flags` table, so later serverless cold starts skip repeated DDL. When changing the PostgreSQL schema initializer, bump its `postgres-schema-init-vN` marker in `server/postgres.js` so the new migration runs once. Configure a Supabase **transaction pooler** connection string (port `6543`) as `DATABASE_URL`. Create a **public** Storage bucket named `shahi-uploads` (or use the value configured by `SUPABASE_STORAGE_BUCKET`) before image uploads. Existing local SQLite data is not automatically migrated to Supabase.

### Customer order access

New orders receive a random customer access token. Only its SHA-256 hash is stored in `order_access_tokens`; the browser persists only the order ID and token for the 12-hour My Order shortcut. The server rejects that token after 12 hours. Existing orders without a token remain accessible by their original order ID for compatibility. The table is created automatically by the local SQLite and Supabase PostgreSQL initializers. Equivalent one-time SQL and rollback scripts are in `migrations/`.

Before deploying this schema change, take a database backup. For local SQLite, stop the app first, then copy `server\shahi.sqlite` to a separate, timestamped backup path. For Supabase, verify that a restorable backup/PITR point exists before deploying. Do not apply a migration to production without that backup.

To roll back, first deploy the previous application version, then run the matching `.rollback.sql` script. This removes the token table and disables token checks with the previous code; new orders created by the upgraded version will no longer have private-token enforcement. Restore the backup if a full rollback of order records is needed.

### Online delivery orders

Customers can choose dine-in or online delivery from the header, bag, or product details. Delivery requires a written address and a valid Bangladesh mobile number; the customer name and browser location pin are optional. Sharing a browser location pin does not call an external geocoding service. QR table orders remain dine-in and keep using their scanned table. Online orders appear as **Online** on the admin order board and in Finance; staff can use the provided phone/map links to fulfill them. The app does not collect online payments: record payments/refunds in Admin Finance when they are received.

The server initializes the new order fields and unread-message tracking automatically. Equivalent SQL is in `migrations/2026-12-04_online_delivery.*.sql` for environments where the schema is applied manually; do not run those scripts after the automatic migration has already completed. Before deploying, take a restorable SQLite/Supabase backup as described above. SQLite upgrades rebuild the `orders` table to make its table reference optional; the migration preserves existing orders and child records. Do not roll back the schema after online orders have been placed, because the old schema cannot represent delivery orders; restore a pre-migration backup only if no post-backup orders need to be retained.

The Export Center stores files outside public web assets locally, and requires a separate private Storage bucket on Vercel. Export files are private, expire after 24 hours, and are served only after admin authentication and ownership checks. Create the bucket named by `SUPABASE_EXPORTS_BUCKET` manually as **private**; do not apply public access policies or reuse `shahi-uploads`. The bucket is not created automatically. Existing SQLite and PostgreSQL export-job tables are migrated additively to include the idempotency request hash used by export creation. The application uses the server-only service role to upload and stream files through the authenticated download endpoint with an attachment filename. Expired metadata/files are removed when the export history is loaded.

The local database, its SQLite journal files, private export files, and runtime uploads are application data. They are intentionally excluded from Git.

The regular admin **Data Exports** section supports filtered CSV, JSON, XLSX, and PDF exports for allowlisted records, with previews, asynchronous job status, and 24-hour downloads; permanent deletion is not available in the regular admin panel. Configure `OWNER_ADMIN_ID` and `OWNER_ADMIN_PASSWORD` in `.env` or the hosting secret manager, then open `/owner-admin` for owner-only controls. Owner credentials are checked by a separate server-side session and are never stored in the database. The owner panel can clear selected business categories either for a Bangladesh-time date range of up to seven days or for all time, including undated rows; all-time selection can include products, reviews, tables, coupons, and editable website settings. Website settings are reset to defaults while keeping the required settings row. Completed/failed export history can be cleared separately, including private export files; queued and running exports are preserved. Owners can also change the admin account password after re-entering the owner password; only a password hash is stored, staff sessions are invalidated, and the change persists across restarts. Once changed, the database password hash takes precedence over `ADMIN_PASSWORD`. The schema, owner/admin sessions and credentials, rate limits, finance metadata, and initialization markers are preserved.

All owner deletion previews are short-lived and signed. The server recounts the exact categories and checks foreign-key/relationship constraints again in a transaction before deleting. Related order items, conversations, status history, transactions, order-access tokens, and message-read rows are handled with their parent orders; reviews are detached from deleted products unless the reviews themselves are selected. Tables referenced by orders and transactions referenced by unselected transactions are blocked. The owner must type a confirmation phrase before execution. Permanent deletion endpoints and the individual delete actions formerly shown in the staff panel require owner authentication.

Creation timestamps were added for products, tables, coupons, and expenses so new records can participate in date-based actions. Existing rows are not assigned invented historical dates; records with a null creation timestamp remain excluded from date filters. Before deploying schema additions or using permanent deletion, take a restorable SQLite/Supabase backup. Invoices, inventory, employees, audit logs, and a consolidated finance report are not implemented as source tables; use the available Orders, Payments, Transactions, and Expenses records for underlying financial data. Export files are limited to 25 MB.

## Production

### Vercel with Supabase

1. Import the repository into Vercel and keep the project root at the repository root. `vercel.json` configures the Vite build, SPA deep links, API function, and security headers.
2. Create a Supabase project and copy its transaction-pooler URL, project URL, and service-role key into Vercel's environment settings. Keep the service-role key server-only.
3. Create a public Supabase Storage bucket named `shahi-uploads`.
4. Create a separate **private** bucket named `shahi-data-exports-private` (or set `SUPABASE_EXPORTS_BUCKET` to another private bucket name). Do not make it public and do not reuse `shahi-uploads`.
5. Configure all variables listed in `.env.example` in Vercel. Set `SITE_URL` and `VITE_SITE_URL` to the same real HTTPS production origin, and set `TRUST_PROXY_HOPS=1`.
6. Redeploy after adding or changing environment variables. Vercel runs `npm run build`; the Express API uses Supabase PostgreSQL and Storage.

The Supabase database starts empty and seeds the starter menu, tables, offers, and demo reviews on initialization. Existing local SQLite data must be migrated separately if it needs to be retained.

For a traditional Node host, configure `NODE_ENV=production`, a stable session secret and HTTPS `SITE_URL`, run `npm run build`, then `npm start`. SQLite and uploaded images require persistent storage on that host.

## Screenshots

No screenshots are currently committed to this repository. Add real captures of the running application here when they are available.

## Future improvements

- Integrate an online payment provider if the cafe chooses to accept online payments.
- Add automated end-to-end coverage for checkout, table QR sessions, and admin order workflows.
- Migrate any existing local SQLite content needed in Supabase before launch.
- Verify the production domain, environment settings, and Supabase Storage bucket after deployment.
