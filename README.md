# 🧹 Email Cleaner

> A multi-provider inbox decluttering engine that scans emails in 500-batch increments, aggregates messages by sender domain, protects critical senders, and executes bulk purges with a single click.

[![Node.js Version](https://img.shields.io/badge/Node.js-%3E%3D20.18.0-brightgreen.svg)](https://nodejs.org/)
[![React](https://img.shields.io/badge/React-19.0-61DAFB.svg?logo=react&logoColor=white)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6.svg?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Vite](https://img.shields.io/badge/Vite-8.x-646CFF.svg?logo=vite&logoColor=white)](https://vitejs.dev/)
[![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-v4-38B2AC.svg?logo=tailwind-css&logoColor=white)](https://tailwindcss.com/)
[![Express](https://img.shields.io/badge/Express-4.x-000000.svg?logo=express&logoColor=white)](https://expressjs.com/)
[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)

---

## 📋 Table of Contents

- [Overview](#overview)
- [Key Features](#key-features)
- [Supported Providers](#supported-providers)
  - [1. Google Gmail](#1-google-gmail)
  - [2. Microsoft Outlook / 365](#2-microsoft-outlook--365)
  - [3. Yahoo Mail](#3-yahoo-mail)
  - [4. Sample Demo Sandbox](#4-sample-demo-sandbox)
- [Architecture & Tech Stack](#architecture--tech-stack)
- [Getting Started](#getting-started)
  - [Prerequisites](#prerequisites)
  - [Installation](#installation)
  - [Running Locally](#running-locally)
- [Production Deployment](#production-deployment)
  - [Deploy to Render (Recommended)](#deploy-to-render-recommended)
  - [Deploy to Railway / Fly.io](#deploy-to-railway--flyio)
  - [Docker Deployment](#docker-deployment)
- [Configuration & Environment Variables](#configuration--environment-variables)
- [Security & Privacy Discipline](#security--privacy-discipline)
- [Project Structure](#project-structure)
- [Scripts Reference](#scripts-reference)
- [License](#license)

---

## 🌟 Overview

Most email accounts accumulate tens of thousands of marketing emails, newsletters, notification pings, and promotional blasts. Traditional email clients force users to hunt and delete one page at a time.

**Email Cleaner** flips the paradigm:
1. It fetches inbox metadata in **controlled 500-email batches** (adhering to provider API rate limits).
2. It aggregates messages by **sender domain** (e.g. `substack.com`, `promotions.walmart.com`, `linkedin.com`).
3. It displays sender counts, estimated reclaimed disk space, and sample message subjects.
4. Users can shield sensitive domains (like bank statements and receipts) and purge thousands of unwanted emails into the Trash in seconds.

---

## ⚡ Key Features

- **Incremental 500-Batch Engine**: Fetches messages in 500-increment windows using cursor-based pagination. Avoids hitting Google/Microsoft/Yahoo API limits.
- **Auto-Scan Mode**: Automatically chains through subsequent 500-email batches with built-in breathing delays until the entire inbox folder is mapped.
- **Domain Aggregation**: Organizes cluttered messages by sender root domain, identifying the biggest culprits consuming your inbox quota.
- **Safe Sender & Sensitive Domain Shield**:
  - Automatically identifies financial services (`alerts.chase.com`, `service.paypal.com`) and critical receipts (`receipts.apple.com`, `stripe.com`).
  - Users can toggle domain protection with one click, shielding critical senders from accidental deletion.
- **Dual Purge Modes**:
  - **Move to Trash (Recommended)**: Safely soft-deletes emails into the provider's Trash folder, where they stay recoverable until the provider empties it.
  - **Permanent Purge**: Completely deletes target emails, skipping the Trash folder to immediately free cloud quota.
- **Live Scanned Previews**: Inspect raw message subjects, sender addresses, timestamps, and snippets from the latest analyzed batch.
- **Folder Scope Selector**: Outlook can scan the Inbox or all folders; Yahoo/IMAP scans the Inbox. Gmail (and the demo) can target specific inbox scopes:
  - All Inbox Tabs (Primary + Promotions + Social + Updates)
  - Primary Inbox Only
  - Promotions Tab Only
  - Social Tab Only
  - Updates Tab Only
  - All Mail (including archived messages)
- **Instant Demo Sandbox**: Includes a built-in 2,500-email simulation sandbox. Test domain sorting, protection, filtering, and purging with zero setup or credentials required.
- **Responsive UI with Dark Mode**: Built with Tailwind CSS v4, smooth animations, Lucide icons, and celebratory purge confetti.

---

## 🔌 Supported Providers

### 1. Google Gmail
- **Authentication**: Firebase Authentication with `GoogleAuthProvider` or direct OAuth 2.0 access token.
- **Permissions**: `https://mail.google.com/` (full mailbox access). This is the only Gmail scope that allows **permanent** deletion (`messages.batchDelete`); it also covers reading metadata and moving to Trash.
- **Routing**: The browser calls the Gmail API directly, so access tokens don't pass through the server. The server proxy (`/api/gmail/scan`, `/api/gmail/delete`) is only used if the browser can't reach Google.
- **Google verification**: `https://mail.google.com/` is a *restricted* scope. Until the OAuth app passes Google's verification (including a third-party security assessment), users see an "unverified app" warning and the app is limited to 100 users. Plan for this before a public launch.

### 2. Microsoft Outlook / 365
- **Authentication**: **Sign in with Microsoft** (MSAL, pop-up or full-page redirect; tokens renew automatically). Requires a one-time, free Azure app registration: see [docs/microsoft-sign-in-setup.md](docs/microsoft-sign-in-setup.md). A pasted Microsoft Graph access token still works as a fallback.
- **Fallback (no Azure setup)**: paste an access token from [Microsoft Graph Explorer](https://developer.microsoft.com/en-us/graph/graph-explorer) after consenting to `Mail.ReadWrite`. These expire after about an hour.
- **Batch Processing**: Moves emails to Deleted Items (or permanently deletes them) with Graph's `$batch` endpoint, 20 per call. Each response is checked individually, throttled requests are retried, and any failures are reported instead of being counted as deleted.

### 3. Yahoo Mail
- **Protocol**: Secure IMAP over SSL (Port 993) powered by `imapflow`.
- **Authentication**: Yahoo Email + **16-Character App Password** (generated under Yahoo Account Security).
- **Execution**: IMAP needs server-side code (browsers can't open IMAP connections). It runs either in the Express server (`server.ts`) or, on Netlify, as Netlify Functions (`netlify/functions`); both use the same code in `server-lib/imap.ts`. Paging uses UIDs, so deleting mail between batches never causes messages to be skipped. On Netlify each request stops starting new work after ~6.5 s to stay inside the function time limit, and the next batch resumes exactly where it stopped.
- **Allowed servers**: The backend only connects to a fixed list of well-known IMAP servers on port 993 (see `src/shared/imapHosts.ts`). Arbitrary hosts are refused so the server can't be used to reach other machines.

### 4. Sample Demo Sandbox
- **Zero Configuration**: Ready out-of-the-box.
- **Realistic Dataset**: 2,500 simulated emails across 22 domains (marketing, newsletters, receipts, banking, and social notifications) with weighted distributions and size estimates.
- **Private to each visitor**: The sandbox runs entirely in the browser, so one visitor's deletions never affect anyone else.

---

## 🏗️ Architecture & Tech Stack

```
Email Cleaner
├── Frontend (React 19 SPA)
│   ├── Vite 8 + Tailwind CSS v4
│   ├── Lucide Icons + Canvas Confetti
│   └── Provider Adapters (GmailAdapter, MicrosoftGraphAdapter, YahooImapAdapter, DemoAdapter)
├── Shared (src/shared — used by both browser and server)
│   ├── gmailApi.ts / graphApi.ts (fetch-based Gmail & Graph clients)
│   └── aggregate.ts (domain grouping)
└── Backend (Node.js Express Server)
    ├── Gmail & Graph fallback proxies
    └── ImapFlow (RFC 3501 IMAP Client)
```

- **Frontend**: React 19, TypeScript, Tailwind CSS v4, Vite.
- **Backend**: Express 4, Node.js 20+, `imapflow`. Gmail and Graph are called with plain `fetch`.
- **Authentication**: Firebase Auth (v13 client SDK) + OAuth 2.0 Bearer tokens.
- **Dev Tooling**: `tsx` for TypeScript execution without pre-compilation; `esbuild` for bundling the production server.

---

## 🚀 Getting Started

### Prerequisites

- **Node.js**: `v20.18.0` or higher (LTS recommended)
- **npm**: `v10.x` or higher

### Installation

1. **Clone the repository**:
   ```bash
   git clone https://github.com/ebaraka5/Spam-Cleaner.git
   cd Spam-Cleaner
   ```

2. **Install dependencies**:
   ```bash
   npm install
   ```

### Running Locally

Start the development server with live reload:
```bash
npm run dev
```

The application will be accessible at:
```
http://localhost:3000
```

---

## 🌐 Production Deployment

Because **Yahoo Mail (IMAP)** requires a persistent Node.js TCP socket, deploy this application to a full-stack platform like **Render**, **Railway**, or **Fly.io** rather than a static-only CDN host.

### Deploy to Render (Recommended)

1. Sign in to [Render](https://render.com) and click **New > Web Service**.
2. Connect your GitHub repository (`Spam-Cleaner`).
3. Configure the service settings:
   - **Environment**: `Node`
   - **Branch**: `main`
   - **Build Command**:
     ```bash
     npm install && npm run build
     ```
   - **Start Command**:
     ```bash
     npm start
     ```
4. Click **Deploy Web Service**.

> **Note for Firebase Google Sign-In**:
> Once Render provisions your URL (e.g. `https://your-service.onrender.com`), add this domain to your Firebase Authorized Domains:
> 1. Open the [Firebase Console](https://console.firebase.google.com/).
> 2. Navigate to **Authentication > Settings > Authorized domains**.
> 3. Click **Add domain** and enter `your-service.onrender.com`.

---

### Deploy to Railway / Fly.io

1. **Build Step**: `npm run build` (builds the Vite client to `/dist` and bundles `server.ts` to `server.js`).
2. **Start Step**: `npm start` (runs `node server.js` which serves both static assets and API proxy endpoints on the assigned `$PORT`).

---

### Docker Deployment

You can containerize the app using the following multi-stage `Dockerfile`:

```dockerfile
FROM node:20-alpine AS builder
WORKDIR /app
COPY package*.json ./
RUN npm install
COPY . .
RUN npm run build

FROM node:20-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
COPY package*.json ./
RUN npm install --omit=dev
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/server.js ./server.js

EXPOSE 3000
CMD ["node", "server.js"]
```

---

## ⚙️ Configuration & Environment Variables

Create a `.env` file in the project root if needed (refer to `.env.example`):

```bash
PORT=3000
NODE_ENV=development
```

The server listens on `$PORT` (set automatically by Render, Railway and Fly.io) and falls back to `3000`.

> **Netlify:** `netlify.toml` builds the front end and deploys the Yahoo/IMAP routes (`/api/imap/scan`, `/api/imap/delete`, `/api/health`) as Netlify Functions, with Netlify's built-in per-IP rate limiting (60 requests/minute). Everything works on Netlify, with no separate server. On a purely static host with no server or functions (e.g. GitHub Pages), Gmail, Outlook and the demo still work and the Yahoo tab explains that it isn't available.

Firebase credentials are pre-configured in `firebase-applet-config.json` for client-side authentication.

---

## 🔒 Security & Privacy Discipline

- **No Remote Storage of Email Bodies**: Email Cleaner never stores, caches, or databases the body content of your emails. Only metadata (sender addresses, message IDs, dates, and subject headers) is processed in-memory for grouping.
- **Explicit Confirmation Safeguard**: No emails are deleted without explicit user review. A modal displays the total count of targeted emails, affected sender domains, and alerts if sensitive domains are selected.
- **Reversible Trashing**: Soft-deletion moves emails into the provider's standard Trash folder, where they remain recoverable until the provider empties it.
- **Domain Shielding**: `chase.com`, `paypal.com`, `receipts.apple.com` and `accounts.google.com` are shielded by default. Shielding a domain also covers its subdomains (protecting `chase.com` protects `alerts.chase.com`), and your shield list is saved in the browser between visits.
- **Safe-sender detection**: Banks, payment providers, receipts and account-security senders are flagged as *Important*, are never included by "Select Marketing & Social", and trigger a warning in the confirmation dialog.
- **Token handling**: The Google access token is kept in `sessionStorage` only (cleared when the tab closes) and is sent straight to Google from the browser.
- **Rate limiting**: The API is rate limited per IP, with a stricter limit on IMAP logins.
- **Security headers**: Pages are served with `X-Frame-Options: SAMEORIGIN` and `frame-ancestors 'self'` (other sites can't frame the app, preventing click-jacking of the purge buttons; same-site framing is allowed for Microsoft's silent token renewal), `nosniff` and a strict referrer policy. Note this also stops the app from being shown inside an iframe-based preview.
- **Session expiry**: Google and Microsoft access tokens expire after about an hour. When that happens the app clears the token and asks you to reconnect.

---

## 📁 Project Structure

```
├── .env.example                     # Sample environment variable template
├── firebase-applet-config.json      # Firebase Auth configuration
├── index.html                       # HTML entry point with SEO metadata
├── metadata.json                    # App metadata and capabilities
├── package.json                     # Dependencies, engines, and scripts
├── server.ts                        # Express server (IMAP + Gmail/Graph fallback proxies)
├── server-lib/imap.ts               # Yahoo/IMAP scan & delete, shared by server.ts and Netlify Functions
├── netlify/functions/               # Netlify Functions: /api/imap/scan, /api/imap/delete, /api/health
├── src/
│   ├── App.tsx                      # Primary application component & state machine
│   ├── main.tsx                     # React 19 DOM mounting entry point
│   ├── index.css                    # Tailwind CSS v4 directives & global styles
│   ├── components/
│   │   ├── ConfirmationModal.tsx    # Bulk purge review and safety confirmation
│   │   ├── ConnectModal.tsx         # Multi-provider authentication dialog
│   │   ├── DomainDetailsModal.tsx   # Sender inspect modal with sample subjects
│   │   ├── DomainTable.tsx          # Interactive table with search, filter, and sorting
│   │   ├── Header.tsx               # Top navigation, status indicator, and tabs
│   │   └── ScanProgressHeader.tsx   # 500-batch controls, auto-scan, metrics, and previews
│   ├── services/
│   │   ├── firebaseAuth.ts          # Firebase Google Auth popup and redirect flows
│   │   └── adapters/
│   │       ├── DemoAdapter.ts       # In-memory 2,500-message sandbox adapter
│   │       ├── GmailAdapter.ts      # Gmail REST API v1 adapter with proxy fallback
│   │       ├── MicrosoftGraphAdapter.ts # Microsoft Graph API adapter
│   │       └── YahooImapAdapter.ts  # Yahoo IMAP TCP socket adapter
│   ├── shared/
│   │   ├── aggregate.ts             # Domain grouping, retries, concurrency helpers
│   │   ├── gmailApi.ts              # Gmail scan/delete (browser + server)
│   │   ├── graphApi.ts              # Microsoft Graph scan/delete (browser + server)
│   │   └── imapHosts.ts             # Allow-listed IMAP servers
│   ├── types/
│   │   └── provider.ts              # TypeScript interfaces for domains, accounts, and batches
│   └── utils/
│       ├── confetti.ts              # Canvas confetti animations on purge completion
│       ├── domainParser.ts          # RFC 5322 header parser & domain categorizer
│       └── protection.ts            # Domain shield rules and persistence
├── tsconfig.json                    # TypeScript compiler configuration
└── vite.config.ts                   # Vite bundler and Tailwind configuration
```

---

## 📜 Scripts Reference

| Command | Description |
| :--- | :--- |
| `npm run dev` | Starts full-stack development server on port 3000 using `tsx` |
| `npm run build` | Builds Vite frontend into `dist/` and compiles `server.ts` into `server.js` |
| `npm run start` | Runs the production bundled server with `node server.js` |
| `npm run lint` | Runs TypeScript type checking with `tsc --noEmit` |
| `npm run clean` | Cleans previous build artifacts (`dist` and `server.js`) |
| `npm test` | Unit tests (Node's built-in runner): Gmail/Graph logic, retries, chunking, categories, protection, demo |
| `npm run test:e2e` | Browser tests with Playwright, run after `npm run build` (see below) |

### Tests

- **Unit tests** (`tests/unit`): run in about 2 seconds, with Gmail and Microsoft Graph simulated.
- **End-to-end tests** (`tests/e2e`): Playwright drives the built app. Gmail, Microsoft Graph and Microsoft's sign-in pages are simulated in the browser; Yahoo/IMAP runs the real server code against a fake IMAP server (`tests/e2e/fixtures/imap-server.cjs`), and a Netlify-style static copy checks the no-server behaviour. They also run an automated accessibility check (axe) on every screen in light and dark mode. Nothing touches a real mailbox.
- **CI**: `.github/workflows/ci.yml` runs type checking, the build, and both test suites on every pull request and push to `main`.

```bash
npm run build && npm test && npm run test:e2e
```

The IMAP test hook (`EMAIL_CLEANER_TEST_IMAP_SERVER`) is honoured only when `NODE_ENV=test`, so it can't be switched on in a production deployment.

---

## 📄 License

This project is licensed under the Apache License 2.0. See the [LICENSE](LICENSE) file for details.
