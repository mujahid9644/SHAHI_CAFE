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
- Optional customer name and phone details during checkout.
- Customer review submission with moderation; approved reviews contribute to ratings.
- Dedicated order-status lookup.

### QR-based table ordering

- Each active cafe table has a unique QR code linking to a table-specific menu, such as `/menu?table=01`.
- The active QR table is displayed to the guest and locked for that ordering session.
- Guests may select a table manually when they did not arrive from a table QR code.
- The order is saved with its table number for the kitchen and admin team.
- Admins can add, rename, activate or deactivate tables, and print their QR codes.

### Admin dashboard and operations

| Area | Capabilities |
|---|---|
| Orders | Review orders, table, items, totals, and status; update orders through the order workflow. The board refreshes by polling the API. |
| Menu | Add and edit menu items, prices, categories, availability, featured status, and images. |
| Tables | Manage table numbers and availability; generate printable QR codes. |
| Sales | View daily, weekly, and monthly revenue, expense, and net-profit summaries. |
| Expenses | Record and remove expenses with a category, date, and description. |
| Reviews | Approve, reject, or delete submitted reviews and inspect review summaries. |
| Website settings | Configure cafe contact/location details, hours, social links, map URLs, story copy, and gallery images. |
| Offers | Manage coupon offers and their active/expiry settings. |

Orders move through **New Order**, **Confirmed**, **Preparing**, **Ready to Serve**, and **Completed**; orders can also be **Cancelled**. Payment is handled at the counter. No online payment provider is configured.

### Reviews and demo content

Ten clearly labeled demo reviews are seeded once so the menu has example review content. They are not verified purchases, do not count toward customer ratings or homepage testimonials, and are excluded from structured review data. Admins can remove them from Review Management. Genuine customer reviews are stored separately and remain pending until approved.

## Security and SEO

The application currently includes:

- Admin authentication and backend-protected admin API routes; passwords are checked using bcrypt, and sessions use the configured database.
- `HttpOnly`/`SameSite` session cookies, with `Secure` enabled for HTTPS production requests, plus login throttling.
- Request validation, server-calculated order totals, same-origin checks for mutations, and rate limits on sensitive endpoints.
- Random public order-tracking identifiers; the public tracking endpoint returns order status rather than customer or order details.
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
│   └── postgres.js           # Supabase PostgreSQL schema and one-time seeds
├── api/
│   └── [...path].js          # Vercel serverless API entry point
├── src/
│   ├── App.tsx               # Customer website, routing, cart, and admin application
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
| `SESSION_SECRET` | Long, random, stable secret for production sessions. |
| `PORT` | Express server port; defaults to `3001`. |
| `NODE_ENV` | Set to `production` when running the deployed application. |
| `SITE_URL` | Real production origin, used for server-side SEO and same-origin checks. Required in production. |
| `VITE_SITE_URL` | The same production origin, provided before building to generate canonical and social metadata. |
| `TRUST_PROXY_HOPS` | Number of trusted reverse proxies in front of Express; use `1` on Vercel. |
| `DATABASE_URL` | Supabase transaction-pooler PostgreSQL URL; Vercel only. |
| `SUPABASE_URL` | Supabase project URL; Vercel only. |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-only Supabase service-role key. Never expose it with a `VITE_` prefix. |
| `SUPABASE_STORAGE_BUCKET` | Public Supabase Storage bucket used for image uploads. |
| `SUPABASE_DB_CA_CERT_BASE64` | Optional base64-encoded Supabase database root certificate for TLS certificate verification. |

Do not use localhost as the production site URL. Until a real domain is configured, production sitemap and canonical URLs cannot be finalized.

## Database

For local development, the server creates `server/shahi.sqlite`, initializes the schema, and inserts the starter menu, tables, offers, and one-time demo reviews. No separate database command is required.

On Vercel, the API initializes its PostgreSQL schema and seeds initial data on first startup. Configure a Supabase **transaction pooler** connection string (port `6543`) as `DATABASE_URL`. Create a **public** Storage bucket named `shahi-uploads` (or use the value configured by `SUPABASE_STORAGE_BUCKET`) before image uploads. Existing local SQLite data is not automatically migrated to Supabase.

The local database, its SQLite journal files, and runtime uploads are application data. They are intentionally excluded from Git.

## Production

### Vercel with Supabase

1. Import the repository into Vercel and keep the project root at the repository root. `vercel.json` configures the Vite build, SPA deep links, API function, and security headers.
2. Create a Supabase project and copy its transaction-pooler URL, project URL, and service-role key into Vercel's environment settings. Keep the service-role key server-only.
3. Create a public Supabase Storage bucket named `shahi-uploads`.
4. Configure all variables listed in `.env.example` in Vercel. Set `SITE_URL` and `VITE_SITE_URL` to the same real HTTPS production origin, and set `TRUST_PROXY_HOPS=1`.
5. Redeploy after adding or changing environment variables. Vercel runs `npm run build`; the Express API uses Supabase PostgreSQL and Storage.

The Supabase database starts empty and seeds the starter menu, tables, offers, and demo reviews on initialization. Existing local SQLite data must be migrated separately if it needs to be retained.

For a traditional Node host, configure `NODE_ENV=production`, a stable session secret and HTTPS `SITE_URL`, run `npm run build`, then `npm start`. SQLite and uploaded images require persistent storage on that host.

## Screenshots

No screenshots are currently committed to this repository. Add real captures of the running application here when they are available.

## Future improvements

- Integrate an online payment provider if the cafe chooses to accept online payments.
- Add automated end-to-end coverage for checkout, table QR sessions, and admin order workflows.
- Migrate any existing local SQLite content needed in Supabase before launch.
- Verify the production domain, environment settings, and Supabase Storage bucket after deployment.
