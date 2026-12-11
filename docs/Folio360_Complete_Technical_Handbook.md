# Folio360 — Complete Technical Documentation & Hackathon Judges Handbook

**Platform:** Folio360 — Unified Digital Academic, Professional & Lifelong Learning Identity Platform  
**Repository Baseline:** `main` (Verified through Alembic `0031_taxonomy_destinations`, Local Quick Sort `local-hybrid-bge-minilm-v2.0.0`, Frontend Mobile & Dual-Cloud Architecture)  
**Document Purpose:** Reverse-engineered developer & hackathon judging reference covering architecture, algorithms, APIs, database schema, storage security, testing evidence, and spoken Q&A preparation.  
**Accuracy Policy:** Every file path, symbol name, endpoint, column, threshold, and metric in this handbook is verified directly against source files in this repository. Unverified production deployments or untested scenarios are explicitly marked.

---

## Table of Contents

- [Chapter 1 — Folio360 Overview](#chapter-1--folio360-overview)
- [Chapter 2 — Complete System Architecture](#chapter-2--complete-system-architecture)
- [Chapter 3 — Technology Stack](#chapter-3--technology-stack)
- [Chapter 4 — Frontend Deep Dive](#chapter-4--frontend-deep-dive)
- [Chapter 5 — Complete Feature Documentation](#chapter-5--complete-feature-documentation)
- [Chapter 6 — Backend Deep Dive](#chapter-6--backend-deep-dive)
- [Chapter 7 — Database Architecture](#chapter-7--database-architecture)
- [Chapter 8 — Quick Sort: Complete Technical Deep Dive](#chapter-8--quick-sort-complete-technical-deep-dive)
- [Chapter 9 — Local Machine Learning Algorithm](#chapter-9--local-machine-learning-algorithm)
- [Chapter 10 — Gemini Integration and Hybrid AI](#chapter-10--gemini-integration-and-hybrid-ai)
- [Chapter 11 — Document Storage and Security](#chapter-11--document-storage-and-security)
- [Chapter 12 — Security and Privacy](#chapter-12--security-and-privacy)
- [Chapter 13 — Testing and Reliability](#chapter-13--testing-and-reliability)
- [Chapter 14 — Deployment and Configuration](#chapter-14--deployment-and-configuration)
- [Chapter 15 — Engineering Decisions and Trade-offs](#chapter-15--engineering-decisions-and-trade-offs)
- [Chapter 16 — Known Limitations and Future Improvements](#chapter-16--known-limitations-and-future-improvements)
- [Chapter 17 — Hackathon Judge Question Bank (60 Questions)](#chapter-17--hackathon-judge-question-bank)
- [Chapter 18 — Quick Revision Sheet](#chapter-18--quick-revision-sheet)
- [Glossary & Primary Source Index](#glossary--primary-source-index)

---

## Chapter 1 — Folio360 Overview

### 1.1 Problem Statement
Students, graduates, and early-career professionals scatter their verifiable evidence across incompatible silos: marksheets in university portals, certificates across course websites, code repositories on GitHub, experience letters in email threads, and evolving drafts in disconnected word processors. Sharing a tailored subset of those records with a recruiter, scholarship committee, or faculty reviewer typically requires manual file renaming, repeatedly filling out redundant forms, and either exposing private documents permanently or emailing static attachments that cannot be revoked.

### 1.2 Why Folio360 Exists
Folio360 unifies structured portfolio records (education, projects, skills, certificates, achievements, experiences), private-by-default document storage, offline-capable document sorting (**Quick Sort**), an interactive resume studio, and consent-first selective sharing (public profiles, QR codes, and expiring share bundles) on top of a **single source of truth** in PostgreSQL and object storage.

### 1.3 Target Users
- **Students & Recent Graduates:** Organizing semester marksheets, internship letters, hackathon awards, capstone reports, and academic milestones alongside ATS-ready resumes.
- **Software & Technical Builders:** Linking GitHub repositories via OAuth, showcasing project image galleries, tagging verified/self-reported skills, and matching resumes against job descriptions.
- **Educators, Recruiters & Reviewers (Read-Only Consumers):** Viewing curated public portfolio profiles (`/@slug`), scanning vCard/URL QR codes, or opening time-bound, revocable private share links (`/shared/:token`).

### 1.4 Core Functionality Implemented
1. **Identity, Session & Account Security:** Argon2id credentials, email verification, password reset, Google OAuth (OIDC JWKS) and GitHub OAuth (PKCE), single-use family refresh token rotation, active session revocation, security audit log, JSON account export, and soft-to-hard deletion lifecycle.
2. **Structured Portfolio Workspace:** Profile builder with onboarding wizard, current activities, interests catalog, Education timeline, Projects (+ GitHub OAuth repository import & cover image galleries), Skills (+ gap analysis & skill import preview), Certificates & Achievements, and Experience timeline.
3. **Private-by-Default Document Vault:** Bounded upload (`<= 10 MiB`), magic-byte & structural file validation (blocking PDF active JavaScript/Launch actions), ClamAV malware scanning, `quarantine/` to `trusted/` object promotion, Backblaze B2 primary storage + Tigris asynchronous replication, short-lived signed access, and 30-day soft-delete retention.
4. **Folio360 Quick Sort (Hybrid Local ML + Gemini Vision):** Batch upload or Vault selection routed through a 26-class taxonomy separating *what a document is* (`document_type`), *Vault category* (`category`), and *application destination* (`upload_destination`), running CPU-local hybrid ML (`BAAI/bge-small-en-v1.5` + `MiniLM-L6` + `LogisticRegression`) with automatic multi-key Gemini failover and safe manual-review fallback.
5. **Resume Studio & Document Extraction:** 6 HTML/A4 live-editable templates (`ATS Standard`, `Modern Split`, etc.), deterministic 100-point Resume Quality scoring, AI writing assist and JD keyword matching, Vault document-to-resume extraction, pure-TypeScript `.docx` export, and print-ready A4 PDF export.
6. **Public Profiles, Client QR & Revocable Sharing:** Customizable `/@slug` public portfolios with strict privacy scrubbing (no DOB, private contact info, CGPA, or marksheets), pure-TypeScript QR PNG/SVG generator, privacy-filtered analytics, and AES-256-GCM recoverable expiring share links.

### 1.5 What Makes Folio360 Different
- **Strict Separation of AI Classification vs. Credential Verification:** Quick Sort, Stage 6 Document Analyzer, and Resume AI never mark any record as issuer-verified (`is_verified` is unconditionally forced to `False`). Only explicit user confirmation updates `Document.category` and `Document.upload_destination`.
- **Fail-Closed Security Boundaries:** Unscanned files stay isolated in `quarantine/` and cannot be previewed, downloaded, or analyzed. Production boot fails closed if Backblaze B2, ClamAV, split Postgres roles, or CSRF origin rules are misconfigured (`app/core/config.py`, `app/server.py`).
- **Offline-Resilient Hybrid Classification:** When Gemini quotas (`HTTP 429`) or network outages hit all 5 configured API key slots, PyMuPDF + RapidOCR ONNX + `local-hybrid-bge-minilm-v2.0.0` continue classifying digital and scanned documents locally without failing jobs or stalling users.

### 1.6 Scope & Explicit Non-Goals
- **In Scope:** Single-owner student/professional portfolio management, private document lifecycle, hybrid classification suggestions with human confirmation, selective link sharing, and resume authoring.
- **Explicit Non-Goals (Not Implemented):** Third-party cryptographic university/employer credential verification (e.g., DigiLocker/OpenBadges/issuing-authority webhooks), multi-tenant organization workspaces/RBAC admin portals, real-time collaborative resume editing, and server-side Headless Chromium PDF rendering for resumes.

---

## Chapter 2 — Complete System Architecture

### 2.1 High-Level Architecture Overview
Folio360 is structured as a decoupled three-runtime system backed by PostgreSQL 17 and dual S3-compatible object stores:
1. **Frontend SPA (`frontend/Folio360_frontend`):** React 19 + TypeScript + Vite 8 + Tailwind CSS v4 single-page application. In development (`vite.config.ts`), Vite runs on `127.0.0.1:5173` and proxies `/api` to `http://127.0.0.1:8000`. In unified container builds (`Dockerfile`), the compiled `dist/` bundle is served directly by FastAPI from `FRONTEND_DIST_DIR`.
2. **Backend Web API (`backend/Folio360_backend/app/main.py` & `app/server.py`):** Synchronous FastAPI ASGI3 service wrapped in `Folio360FastAPI` and launched via `VerifiedUvicornConfig` (`uvicorn app.server`). Exposes 17 routers under `API_V1_PREFIX` (`/api/v1`).
3. **Two Isolated PostgreSQL-Backed Workers:**
   - **Storage Worker (`app/worker.py`):** Polls every `5.0s` to replicate `trusted/` documents from Backblaze B2 primary to Tigris secondary and purge expired `pending_delete` documents + deactivated accounts.
   - **AI Sort Worker (`app/ai_sort_worker.py`):** Runs `3` concurrent worker threads polling every `0.4s` (`_IDLE_WAIT_SECONDS = 0.4`, `_WORKER_CONCURRENCY = 3`) for `AiSortJobItem` tasks using PostgreSQL `FOR UPDATE SKIP LOCKED` and attempt fencing.

![System Architecture Diagram](diagrams/01_system_architecture.svg)
*Figure 2.1 — Complete Folio360 three-tier architecture, storage separation, dual background workers, and hybrid ML/Gemini integration.*

### 2.2 How a Request Travels Through the System
1. **Client Construction (`src/services/http.ts`):** When a page or `useApiQuery` hook calls a domain client (e.g., `documentsService.list()`), `httpClient` attaches the in-memory `Authorization: Bearer <jwt>` from `tokenStore` (never `localStorage`), sets `credentials: 'include'` and `cache: 'no-store'`, and on cookie-mutating auth endpoints (`/auth/login`, `/auth/refresh`, `/auth/logout`) attaches `X-Client-Type: web` plus double-submitted `X-CSRF-Token` read from `f360_csrf`.
2. **Edge & ASGI Security Middleware (`app/main.py`):**
   - `CORSMiddleware` (outermost) validates allowed origins with `allow_credentials=True`.
   - `SecurityHeadersMiddleware` stamps `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Permissions-Policy`, strict API/SPA CSP, `Strict-Transport-Security` (in `production`), and `Cache-Control: no-store` on `/auth*` and `/account*`.
   - `OAuthSecurityResponseMiddleware` wraps `/auth/oauth*` to scrub binding/exchange cookies on errors and catch unhandled OAuth 500s cleanly inside CORS.
   - `SelectiveGZipMiddleware` compresses responses `>= 1024` bytes while exempting `/api/v1/auth*` and `/api/v1/account*` against BREACH attacks.
   - `RequestBodySizeLimitMiddleware` enforces streaming pre-spool limits (`2 MiB` default; `max(DOCUMENT_MAX_SIZE_BYTES, PROJECT_IMAGE_MAX_SIZE_BYTES, 5 MiB) + 2 MiB` = `12 MiB` on document, avatar, and project-image upload paths).
3. **Router Dependencies (`app/api/deps/auth.py`):**
   - `resolve_client_ip()` reads strictly `request.client.host` populated by ASGI `ProxyHeadersMiddleware` (which enforces exact IP/CIDR allowlisting via `VerifiedProxyPolicy`, ignoring spoofed raw `X-Forwarded-For`).
   - `rate_limit_dependency()` checks sliding-window IP buckets (in-memory LRU or Redis Lua ZSET).
   - `get_current_verified_user()` verifies HS256 JWT (`iss`, `aud`, `exp`, `sub`, `ver`), checks `User.auth_version == token.ver`, `User.is_active`, and `User.is_email_verified`.
4. **Service, Storage & Transaction Boundary:** Route delegates to a stateless service function with `db: Session = Depends(get_db)`. All external network calls (SMTP emails, OAuth token exchanges, Gemini API, B2/Tigris streaming) execute outside open `FOR UPDATE` DB locks, and explicit commits bound row-state transitions.
5. **Coalesced Refresh Recovery (`src/services/http.ts`):** If a request returns `HTTP 401` (`TOKEN_EXPIRED` or `INVALID_ACCESS_TOKEN`), `httpClient` coalesces all simultaneous failing callers behind a single `POST /api/v1/auth/refresh` promise using the `HttpOnly` cookie + `X-CSRF-Token`, updates `tokenStore`, and replays each original request once.

![Frontend-to-Backend Request Lifecycle](diagrams/02_request_lifecycle.svg)
*Figure 2.2 — End-to-end request, middleware, authentication, 401 refresh coalescing, and exception sanitization lifecycle.*

---

## Chapter 3 — Technology Stack

Every dependency and runtime below was verified in `frontend/Folio360_frontend/package.json`, `backend/Folio360_backend/requirements.txt`, `Dockerfile`, and `docker-compose.yml`.

| Layer | Technology & Version | Role in Folio360 | Why Selected & Where Implemented | Alternatives & Trade-offs |
|---|---|---|---|---|
| **Frontend UI** | **React `^19.3.1`**, `react-dom ^19.3.1` | Component rendering, lazy page code-splitting, Context state | Concurrent transitions and broad ecosystem; `src/App.tsx`, all `src/features/*` | Vue / Next.js SSR; Vite SPA keeps API decoupling clean, trade-off is client-side meta tags |
| **Routing** | **React Router DOM `^7.18.5`** | Public routes (`/@slug`, `/shared/:token`), auth callbacks, protected workspace | Declarative nested `<Outlet>` routes + `<Navigate>` guards; `src/App.tsx` | TanStack Router; React Router chosen for simplicity with Vite lazy chunks |
| **Language & Styling** | **TypeScript `^7.0.2`**, **Tailwind CSS `^4.3.5`** (`@tailwindcss/vite`) | Strict compile-time DTO safety and theme-token styling | CSS-first `@theme` + custom dark variant in `src/design/tokens.css`, `strict: true` in `tsconfig.json` | CSS Modules / styled-components; Tailwind v4 eliminates runtime CSS-in-JS cost |
| **Build & Icons** | **Vite `^8.3.8`**, **Lucide React `^1.73.0`** | Dev proxy (`/api` -> `:8000`), Rollup vendor chunking, editorial icons | Sub-second HMR and tiny manual chunks; `vite.config.ts` | Webpack / Next; faster local rebuilds (2.15s prod build) |
| **Client PDF Preview** | **`pdfjs-dist ^6.5.438`** | Client-side page-1 PDF thumbnail rasterization into Blob URLs | Avoids server thumbnail storage/CPU cost; `src/features/certificates/DocumentThumbnail.tsx` | Server thumbnail worker; adds `444 KB` lazy PDF chunk on client |
| **Frontend Tests** | **Vitest `^5.1.2`**, **Testing Library `^16.3.3`**, **jsdom `^31.0.1`** | Unit & mocked E2E UI verification (17 suites, 91 tests) | Fast Vite-native test execution; `src/__tests__/*` | Jest / Playwright component tests; jsdom lacks real layout metrics |
| **Backend Web** | **FastAPI `0.163.1`**, **Starlette `1.10.0`**, **Uvicorn `0.54.0`**, `uvloop 0.23.0` (non-Win32) | Async-capable ASGI3 HTTP layer, OpenAPI schema, dependency injection | High-performance ASGI3 boundary + Pydantic v2 validation; `app/main.py`, `app/server.py` | Django / Flask; FastAPI gives tight Pydantic contracts & middleware control |
| **Validation & Settings** | **Pydantic `2.14.3`**, **pydantic-settings `2.16.3`**, `email-validator 2.4.0` | Request/response schemas & fail-closed env validation | Strict `extra="forbid"` config/LLM output schemas; `app/core/config.py`, `app/schemas/*` | Marshmallow; Pydantic v2 runs in Rust (`pydantic_core`) |
| **Database & ORM** | **PostgreSQL `17`**, **SQLAlchemy `2.0.38`**, **psycopg `3.3.9`**, **Alembic `1.20.1`** | Relational persistence, `SKIP LOCKED` job queues, 32 linear migrations | Strong CHECK constraints + partial indexes + transactional locking; `app/models/*`, `alembic/versions/*` | MySQL / AsyncPG; sync psycopg chosen over asyncpg to simplify transactional service boundaries |
| **Security & Crypto** | **Argon2-cffi `25.1.0`**, **PyJWT `2.15.1`**, **cryptography `50.0.2`** | Argon2id password hashing, HS256/RS256 JWT + JWKS, AES-256-GCM encryption | Memory-hard password hashing & AEAD OAuth/share-token cipher; `app/core/security.py` | bcrypt / Fernet; Argon2id + AES-GCM give explicit AAD binding |
| **HTTP & Caching** | **HTTPX `0.28.1`**, **Redis `8.2.0`** (with `redis:7-alpine` in Compose) | Connection-pooled outbound Gemini/OAuth/GitHub client; multi-worker sliding window | Sync pooling with strict `follow_redirects=False` & timeout guards; `app/core/http_client.py`, `rate_limit.py` | `requests` / Celery; avoids extra broker dependency in dev while supporting Redis in prod |
| **Object Storage & Scan** | **Boto3 `1.44.12`**, **Backblaze B2**, **Tigris S3**, **ClamAV (`clamav:stable`)** | S3v4 primary/replica streams, presigned URLs, `zINSTREAM` malware scan | Vendor-neutral `StorageBackend` + zero ETag trust via streaming SHA-256; `app/services/storage_service.py` | Single AWS S3 bucket; dual-cloud B2+Tigris avoids single-provider lock-in |
| **Document Parsing & OCR** | **PyMuPDF `2.2`**, **Pillow `13.0.0`**, **RapidOCR ONNX `1.4.4`**, **pytesseract `0.3.13`** (`tesseract-ocr`) | Fast PDF text extraction, EXIF transpose/resize, CPU ONNX OCR + Tesseract fallback | RapidOCR works cross-platform on Windows/Linux without external binary setup; `document_preprocessor.py` | Cloud OCR (Textract/Document AI); kept offline for speed, privacy, and zero per-page API cost |
| **Local ML Engine** | **scikit-learn `1.10.0`**, **FastEmbed `0.9.1`**, **scipy `1.18.1`**, **numpy `2.5.5`**, **joblib `1.6.0`** | Word TF-IDF, `BAAI/bge-small-en-v1.5`, `MiniLM-L6` cross-encoder, calibrated LogReg | Runs fast (<1.6s CPU/doc) with zero PyTorch/GPU runtime overhead; `quick_sort_classifier.py`, `quick_sort_embeddings.py` | PyTorch LayoutLMv3 / Donut; rejected for Docker image size, RAM footprint, and CPU latency |
| **External AI & OAuth** | **Google Gemini API** (`gemini-3.5-flash` / `3.8-flash`), **Google & GitHub OAuth**, **SMTP** | Fallback classification vision, Stage 6 marksheet/cert extraction, Resume AI, SSO, emails | REST calls via `httpx` with strict `responseSchema` & 5-key rotation; `ai_sort_provider.py`, `ai_analyzer_provider.py` | OpenAI / local VLM; Gemini structured JSON handles multi-modal scans with low token cost |

---

## Chapter 4 — Frontend Deep Dive

### 4.1 Entry Point, Theme Initialization & Conditional Mocking
- **`frontend/Folio360_frontend/index.html`** loads fonts (`Instrument Serif`, `Manrope`, `IBM Plex Mono`), sets `<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />`, light/dark `theme-color`, and executes `/theme-init.js` synchronously before paint to read `f360_theme` from `localStorage` and set `<html data-theme="...">`.
- **`src/main.tsx`** boots React 19 inside `<StrictMode>`. Only when `API_CONFIG.useMocks` (`import.meta.env.DEV && VITE_USE_MOCKS === 'true'`) is enabled does it dynamically import `src/services/mock/mockAdapter.ts` and call `initMockAdapter()`. In production builds (`VITE_USE_MOCKS=false` or non-DEV), `vite` strips mock adapter execution from live paths.

### 4.2 Routing & Navigation Structure (`src/App.tsx`)
Every route component (including `WorkspaceLayout`) is code-split using `React.lazy(...)` wrapped in `<Suspense fallback={<LoadingState fullScreen label="Loading page" />}>`.

| Route Pattern | Guard / Layout | Component | Notes |
|---|---|---|---|
| `/` | Public (`PublicLayout`) | `HomePage` | Hero, `01..06` Platform Pillars, How It Works, Explore profiles |
| `/shared/:token` | Public (Standalone) | `SharedBundlePage` | Consumes expiring share link token |
| `/u/:slug`, `/:handle` | Public (Standalone) | `PublicProfilePage` | `/:handle` requires `@` prefix; fetches early while auth restores |
| `/auth/login`, `/auth/register` | Public (`AuthShell`) | `LoginPage`, `RegisterPage` | Redirects to `/workspace` or `/onboarding/profile` once signed in |
| `/auth/verify-email`, `/verify-email` (+ status pages) | Public (`AuthShell`) | `VerifyEmailPages` | Scrubs `?token=` from `window.history` immediately on mount |
| `/auth/forgot-password`, `/auth/reset-password`, `/reset-password` | Public (`AuthShell`) | `PasswordResetPages` | Scrubs `?token=` immediately; validates 12–128 char password |
| `/auth/callback`, `/auth/oauth/callback` | Public (`AuthShell`) | `OAuthCallbackPage` | Rejects URL tokens; exchanges single-use OAuth code via PKCE |
| `/onboarding/profile`, `/onboarding/username` | `ProtectedRoute(requireProfileComplete=false)` | `ProfileCreationPage` | 3-step onboarding; `/onboarding/username` redirects to `/onboarding/profile` |
| `/workspace` (`index`) | `ProtectedRoute` + `WorkspaceLayout` | `OverviewPage` | Dashboard summary, Continue Working On, Quick Actions, Recent Docs |
| `/workspace/profile` | Protected Workspace | `ProfilePage` | Profile Overview, Editor, Links, Activities, Identity docs |
| `/workspace/education` | Protected Workspace | `EducationPage` | Timeline CRUD + collapsible Academic Documents (`destination=education`) |
| `/workspace/documents` | Protected Workspace | `DocumentVaultPage` | Central repository (`all` docs), `?destination=` filter, upload & details |
| `/workspace/documents/ai-sort` | Protected Workspace | `AiSortPage` | Quick Sort mass upload, job watcher, 3-field review & confirm |
| `/workspace/projects` | Protected Workspace | `ProjectsPage` | Projects grid, gallery modal, GitHub OAuth import, `project_report` docs |
| `/workspace/skills` | Protected Workspace | `SkillsPage` | 3-group skills grid, career gap AI analysis, catalog/text import |
| `/workspace/certificates` | Protected Workspace | `CertificatesPage` | Certificates, Achievements & `destination=certificates` Vault docs |
| `/workspace/experience` | Protected Workspace | `ExperiencePage` | Grid/timeline roles & `destination=experience` Vault docs |
| `/workspace/resumes` | Protected Workspace | `ResumesPage` | Resume list + lazy `ResumeEditor` (`?resume=<id>&mode=manual`) |
| `/workspace/sharing` | Protected Workspace | `SharingPage` | Public toggle, Share Links, QR PNG/SVG generator, Analytics |
| `/workspace/settings` | Protected Workspace | `SettingsPage` | Email change, visibility, theme, password, sessions, OAuth, delete |

### 4.3 Authentication State & Protected Routes (`src/app/`)
- **`AuthContext.tsx`:** Holds `{ user, isAuthenticated, isInitializing }`. On mount, calls `httpClient.tryRestoreSession()`, then `/auth/me`. Crucially, if `email_verified` is false, it treats the user as unauthenticated and clears `tokenStore`. On `logout()` or `logoutAll()`, it clears in-memory JWTs and calls `clearDocumentThumbnailCache()` (`src/features/certificates/documentThumbnailCache.ts`) to revoke every cached Blob URL.
- **`ProtectedRoute.tsx` & `profileCompletion.ts`:** Blocks unauthenticated users (redirecting to `/auth/login` with safe internal `from` state sanitized via `sanitizeInternalRedirect`). When `requireProfileComplete` is true (all `/workspace/*` routes), `isProfileComplete(user)` redirects users with `profile_completed === false` to `/onboarding/profile`.

### 4.4 API Communication, State Management & Forms
- **Transport (`src/services/http.ts` & `src/services/api/*`):** `tokenStore` keeps `accessToken` strictly in closure memory (never Web Storage or cookies). `httpClient` uses native `fetch` with `credentials: 'include'`, parses backend `{ error: { code, message, details } }` payloads into typed `ApiClientError` instances, deduplicates concurrent `401` refresh calls, and forwards `AbortSignal` from UI hooks/debounced searches.
- **State & Caching:** Uses focused React Contexts (`AuthContext`, `ThemeProvider`, `NotificationProvider`, `AiSortNotificationProvider`), the lightweight `useApiQuery` hook (`src/hooks/useApiQuery.ts`), and custom window events (`folio360:dashboard-invalidate`) fired by `documentsService` mutations so `WorkspaceLayout` and `OverviewPage` refresh counts automatically without Redux/Zustand overhead.
- **Form Validation (`src/features/auth/validation.ts`, `src/utils/urlSecurity.ts`):** Enforces client-side schema bounds (password length 12..128, canonical slug `^[a-z0-9_]{3,30}$`, URL scheme `http:`/`https:` checks blocking `javascript:`/`data:` and embedded credentials) before submitting, and maps backend `details.errors` field arrays directly onto inline field errors.

### 4.5 Notifications & Background Upload Pop-down
1. **`NotificationContext.tsx` + `NavbarNotificationCenter.tsx`:** Maintains a 50-item history queue, suppresses duplicate messages within `500ms`, displays a single latest toast (`4s` success/info, `5s` error, hover-pauses), auto-marks unread items read when opening the bell popover, and links pending OCR reviews straight to `/workspace/documents`.
2. **`AiSortNotificationContext.tsx` (`AiSortPopdownNotification`):** Lives above `<Outlet>` in `WorkspaceLayout` so mass-uploading up to 20 files keeps a pinned live progress widget visible (`uploading` -> `scanning` -> `sorting` -> `completed` / `partial_failure` / `cancelled` / `failed`) even when the user navigates across Overview, Education, or Vault pages. Supports one-click navigation to `/workspace/documents/ai-sort?job=<id>`, in-flight job cancellation, and `(x)` dismissal.

### 4.6 Design System & Responsive Mobile Shell
- **Editorial Design Language (`src/design/tokens.css`, `src/design/strands/StrandCanvas.tsx`):** Warm alabaster light mode (`#FDFDFC` / `#F7F4EF`) and warm obsidian dark mode (`#171513` / `#24201C`) anchored by Instrument Serif headings, Manrope UI text, IBM Plex Mono eyebrows/metadata, and animated Catmull-Rom SVG ribbon strands (`StrandCanvas` automatically throttles FPS, halves strand density on `< 768px`, and pauses via `IntersectionObserver` / `prefers-reduced-motion`).
- **Mobile Architecture (`src/hooks/useIsMobileViewport.ts`, `WorkspaceLayout.tsx`, modals):**
  - Below `1024px`, desktop `<aside>` swaps cleanly for a fixed 5-slot bottom quick-navigation bar (`Overview`, `Docs`, `AI Sort`, `Share`, `More`) plus a `role="dialog"` slide-over drawer containing all 10 workspace sections.
  - `DocumentUploadModal` and `DocumentDetailsModal` transition to bottom sheets on `< 640px` (`rounded-t-2xl`, `max-h-[92dvh]`, drag handle, `.f360-safe-bottom`).
  - Filter toolbars become touch-scrollable horizontal strips (`.f360-scroll-x`), and `@media (hover: none) and (pointer: coarse)` sets input/select fonts to `16px` to eliminate iOS Safari auto-zoom.

---
## Chapter 5 — Complete Feature Documentation

Each section below documents an implemented feature verified in both frontend and backend source trees (along with explicit verification status and omissions).

### 5.1 Authentication, Session Rotation & Social OAuth
1. **Purpose:** Authenticate users via password or Google/GitHub SSO while protecting refresh tokens and preventing account takeover.
2. **User Problem Solved:** Eliminates persistent `localStorage` JWT theft risks, unverified email logins, stale passwords, and unsafe email-based OAuth account hijacking.
3. **Workflow:** User registers -> receives verification link via SMTP -> verifies token -> signs in (credential or OAuth PKCE exchange) -> receives 15-minute in-memory Access JWT + `HttpOnly` refresh cookie -> rotates session on expiry -> can view/revoke active sessions or sign out everywhere.
4. **Frontend Components:** `LoginPage.tsx`, `RegisterPage.tsx`, `OAuthCallbackPage.tsx`, `VerifyEmailPages.tsx`, `PasswordResetPages.tsx`, `AuthControls.tsx`, `AuthShell.tsx`, `AuthContext.tsx`, `http.ts`.
5. **Backend Endpoints:** `/api/v1/auth/{register, verify-email, resend-verification, login, refresh, logout, logout-all, me, forgot-password, reset-password, change-password, sessions, sessions/{id}}`, `/api/v1/auth/oauth/{provider}/start`, `.../callback`, `.../exchange`.
6. **Backend Services:** `auth_service.py`, `oauth_service.py`, `oauth_providers.py`, `email_service.py`.
7. **Database Tables:** `users`, `email_verification_tokens`, `password_reset_tokens`, `refresh_sessions`, `oauth_accounts`, `oauth_states`, `oauth_exchange_codes`.
8. **Processing Logic:** Passwords hashed with `Argon2Type.ID` (`DUMMY_PASSWORD_HASH` equalizes missing-email latency); web login requires `Origin` + `X-Client-Type: web` + CSRF double-submit cookie `f360_csrf`; refresh rotation locks `users -> refresh_sessions`, checks single-use hash, and revokes the entire `family_id` on token reuse (`REFRESH_TOKEN_REUSE_DETECTED`). OAuth executes a 3-phase flow closing DB locks before outbound HTTP/JWKS (`>=2048`-bit RS256 Google keys) and never auto-merges unlinked accounts by email alone.
9. **Validation & Security:** 12–128 char non-email passwords, exact redirect URI matching (`uri_policy.py`), `[CONSUMED]` PKCE scrub on callback, 60s `OAuthExchangeCode`, `?token=` scrubbed via `window.history.replaceState` on mount.
10. **Error Scenarios:** Unverified login -> `403 EMAIL_NOT_VERIFIED` with resend action; expired/reused refresh -> family revoked & cleared; OAuth provider outage -> bounded timeout redirect without orphan locks.
11. **Relevant Tests:** Backend `test_auth_flows.py`, `test_auth_security_unit.py`, `test_password_flows.py`, `test_oauth_stage3c1..c7_*`; Frontend `authSecurity.test.tsx`, `oauthCallbackSecurity.test.tsx`.
12. **Known Limitations:** Dev `mock` auth throws `503 OAUTH_UNAVAILABLE` for `/oauth/exchange`; `auth_service` SMTP depends on external mail relay reachability unless mocked/bypassed in tests.

### 5.2 Profile Management, Onboarding, Public Profiles & QR Code
1. **Purpose:** Maintain identity details, public slug (`/@slug`), profile picture, current focus activities, interests, visibility controls, and a shareable public portfolio + QR identity.
2. **User Problem Solved:** Replaces static link-trees and exposed resumes with a curated public showcase where private contacts, DOB, interests, and academic grades remain hidden by default.
3. **Workflow:** First-time users complete 3-step onboarding (`Identity/Slug/Bio` -> `Avatar Cropper` -> `Activities/Interests`) -> manage `/workspace/profile` (links, academic metadata, identity docs, section toggles) -> inspect live preview at `/@slug` -> download QR PNG/SVG in `/workspace/sharing`.
4. **Frontend Components:** `ProfileCreationPage.tsx`, `ProfilePage.tsx`, `ProfilePictureEditorModal.tsx`, `InterestsSelector.tsx`, `PublicProfilePage.tsx`, `src/features/profile/public/*`, `SharingPage.tsx` (`qrGenerator.ts`).
5. **Backend Endpoints:** `/api/v1/profile/{slug-availability, me, me/slug, me/avatar, avatars/{profile_id}, me/visibility, me/preferences}`, `/api/v1/public/profiles/{explore, {slug}, {slug}/documents/{id}}`.
6. **Backend Services:** `profile_service.py`, `sharing_service.py` (view event logging).
7. **Database Tables:** `user_profiles`, `user_profile_activities`, plus visibility-filtered reads across `educations`, `projects`, `skills`, `certificates`, `achievements`, `experiences`, `documents`.
8. **Processing Logic:** Avatar cropper exports `640x640` canvas JPEG/PNG/WebP (`<= 5 MB`), backend strips EXIF/text metadata (`strip_image_metadata`), scans with ClamAV, serves with ETag/`304`, and gates private avatars with HMAC scoped tokens. Public profile view splits `achievement.category == 'publication'` into its own `[01]` section and renders deterministic `StrandCanvas` portrait fallbacks when hidden/absent.
9. **Validation & Security:** Canonical slug regex `^[a-z0-9_]{3,30}$` excluding `RESERVED_SLUGS`; `urlSecurity.ts` strips `javascript:`/`data:` links; private contacts (`contact_email`, `phone`, `links.whatsapp`) only serialize when explicit visibility keys are enabled; marksheets and `show_result_publicly` marks are strictly excluded (`public_profile_omits_marks`).
10. **Error Scenarios:** Unavailable slug -> `409` feedback; private profile accessed by non-owner -> clean 404 screen (note: `PublicProfilePage` fetches early while auth initializes so owners aren't flashed a 404).
11. **Relevant Tests:** Backend `test_profile_*`, `test_sharing_unit.py`; Frontend `profilePortfolioLinks.test.tsx`, `publicProfileAndUrlSecurity.test.tsx`, `sharingAndQr.test.tsx`, `stage2aPerformance.test.tsx`.
12. **Known Limitations:** `ProfilePage.tsx` invokes `profileService.getCompleteness()` (`GET /api/v1/profile/me/completeness`), which returns `404` on backend (caught cleanly via `.catch(() => null)` falling back to `dashboard.completeness.percent`).

### 5.3 Education Timeline & Academic Documents
1. **Purpose:** Track schooling, diplomas, undergraduate/postgraduate degrees, certifications, and store academic marksheets/transcripts under `/workspace/education`.
2. **User Problem Solved:** Keeps degree milestones and scanned marksheets organized in one private place while preventing accidental exposure of CGPA or marksheets on public profiles.
3. **Workflow:** Add/edit/delete education records on vertical timeline -> attach supporting Vault documents -> toggle Education document drawer ("Your Academic Documents") to upload directly to `upload_destination="education"` or inspect Quick Sort-routed documents.
4. **Frontend Components:** `EducationPage.tsx`, `EducationFormModal.tsx`, `educationHelpers.ts`, `DocumentUploadWidget.tsx`, `DocumentDetailsModal.tsx`, `DocumentThumbnail.tsx`.
5. **Backend Endpoints:** `GET/POST /api/v1/education`, `GET/PATCH/DELETE /api/v1/education/{id}`, `POST/GET/PATCH/DELETE /api/v1/documents`.
6. **Backend Services:** `education_service.py`, `document_service.py`.
7. **Database Tables:** `educations`, `education_documents`, `documents`.
8. **Processing Logic:** Queries merge owned `Education` records alongside documents where `upload_destination == "education"` (canonical record stays in `documents`, never duplicated).
9. **Validation & Security:** `visibility` defaults to `'private'` (`0017_education_private_default`); DB CHECKs enforce valid month/year ranges and forbid `end_year` when `is_current=True`; public profiles filter out marksheets and academic results.
10. **Error Scenarios:** Deleting an education-linked document without `?force=true` raises `409 DOCUMENT_IN_USE`; details modal prompts explicit unlink confirmation.
11. **Relevant Tests:** Backend `test_education_flows_db.py`, `test_education_models_db.py`, `test_education_schemas_unit.py`; Frontend `documentCategoryDisplay.test.tsx`.
12. **Known Limitations:** CGPA/SGPA and structured curriculum tracking (`academics.service.ts`) exist as legacy/unused frontend service code — `EducationFormModal.tsx` deliberately submits `result_type: null, result_value: null, show_result_publicly: false`.

### 5.4 Document Vault & Malware-Quarantined File Management
1. **Purpose:** Serve as the canonical private collection of all uploaded documents regardless of destination section (`Education`, `Certificates`, `Experience`, or `Document Vault`).
2. **User Problem Solved:** Guarantees single-record persistence with consistent preview/download, search, destination/category filtering, and fail-closed malware protection.
3. **Workflow:** Upload via Document Vault drawer or Overview `DocumentUploadModal` -> choose optional title, `Upload Destination` (4 choices), and optional notes/visibility -> track scan status -> search/filter/preview/download/edit/delete.
4. **Frontend Components:** `DocumentVaultPage.tsx`, `DocumentUploadWidget.tsx`, `DocumentUploadModal.tsx`, `DocumentDetailsModal.tsx`, `DocumentStatusBadge.tsx`, `CategoryDocumentsSection.tsx`, `DocumentThumbnail.tsx`.
5. **Backend Endpoints:** `/api/v1/documents` (POST, GET, GET categories), `/api/v1/documents/{id}` (GET, PATCH, DELETE, `POST /rescan`, `GET /preview`, `GET /preview-content`, `GET /download`, `GET /content`).
6. **Backend Services:** `document_service.py`, `file_validation.py`, `malware_scanner.py`, `storage_service.py`, `replication_service.py`.
7. **Database Tables:** `documents`, `document_replicas`, `storage_recovery_events`.
8. **Processing Logic:** Bounded 64 KiB upload stream (`<= 10 MiB`) -> magic-byte + structural validation (blocks PDF active JS) -> write `quarantine/<uid>/<did>` + SHA-256 -> ClamAV `zINSTREAM` scan -> promote `trusted/<uid>/<did>` + enqueue Tigris replica -> unlock signed URL (`300s` TTL) & Bearer `preview-content`. Deleting moves doc to `pending_delete` with `30d` purge retention.
9. **Validation & Security:** Unscanned or non-trusted documents fail closed (`403`); path keys regex-enforced; local storage URLs HMAC-SHA256 bound to `(document_id, disposition)`; same-origin `/preview-content` sets `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`.
10. **Error Scenarios:** Active PDF scripts -> `422 UNSAFE_DOCUMENT_CONTENT`; malware found -> `rejected` + deleted from quarantine; ClamAV down -> `scan_failed` retryable up to `3` times via `/rescan`.
11. **Relevant Tests:** Backend `test_document_unit.py`, `test_document_models_db.py`, `test_document_flows_db.py`, `test_document_stage5_*`, `test_phase2_*`, `test_phase3_dual_cloud_*`; Frontend `documentAccessSecurity.test.tsx`, `documentCategoryDisplay.test.tsx`.
12. **Known Limitations:** In local dev, `MALWARE_SCANNER_BACKEND=mock` and `clamd` runs under an optional Compose profile (`--profile security`). Also `DocumentAnalysisModal.tsx` (Stage 6 single-doc UI) has no active frontend caller.

### 5.5 AI Sort / Quick Sort (Hybrid Local ML + Gemini + Manual Review)
*(Covered in full engineering depth in Chapters 8, 9, and 10.)*
1. **Purpose:** Automatically classify multi-file document uploads across 26 canonical types, suggest Vault category + Upload destination, and route documents upon explicit human confirmation.
2. **Workflow:** User clicks `AI Sort` (inside Overview Upload modal or `/workspace/documents/ai-sort`) -> selects up to 20 files -> pinned top-right `AiSortPopdownNotification` tracks upload, scan, and worker job across pages -> user reviews predictions (`Document Type`, `Vault Category`, `Upload Destination`), edits any field, and clicks `Confirm category` -> documents appear across Vault + destination page while staying `is_verified = False`.
3. **Key Files:** `AiSortPage.tsx`, `AiSortMassUploadPanel.tsx`, `AiSortDocumentSelector.tsx`, `AiSortJobProgressPanel.tsx`, `AiSortResultsReview.tsx`, `AiSortNotificationContext.tsx`, `aiSortHelpers.ts`; backend `ai_sort.py`, `ai_sort_worker.py`, `ai_sort_service.py`, `ai_sort_provider.py`, `document_taxonomy.py`, `document_preprocessor.py`, `quick_sort_classifier.py`, `quick_sort_embeddings.py`.
4. **DB Tables:** `ai_sort_jobs`, `ai_sort_job_items`, `document_analyses`, `documents`.
5. **Known Limitations:** Legacy `is_production_sufficient=False` manifests restrict local ML strictly to `project_report`; active `local-hybrid-bge-minilm-v2.0.0` reaches `95.83%` (`69/72`) real-world destination accuracy (`69.44%` 26-class fine-grained accuracy; `87.50%` on OCR scans), so fine-grained sub-types still benefit from user review / Gemini vision when available.

### 5.6 Projects & GitHub OAuth Repository Import
1. **Purpose:** Showcase engineering projects with tech stacks, screenshots, timelines, attached project reports, and verified GitHub metadata import.
2. **User Problem Solved:** Avoids manually copying repository stats, languages, and URLs across portfolios while separating public GitHub import OAuth from login OAuth.
3. **Workflow:** Add/edit project manually via `ProjectFormModal` (upload up to multiple JPEG/PNG/WebP cover images, attach `project_report` PDF) OR connect GitHub -> select repos in `GitHubImportModal` -> de-duplicated import via partial unique `(user_id, github_repo_id)` -> browse attached `project_report` documents below.
4. **Frontend Components:** `ProjectsPage.tsx`, `ProjectFormModal.tsx`, `GitHubImportModal.tsx`, `projectHelpers.ts`, `CategoryDocumentsSection.tsx`.
5. **Backend Endpoints:** `/api/v1/projects` (CRUD + `POST/PATCH/DELETE/GET .../images/{id}/content`), `/api/v1/github/{connect, callback, connection, repositories, repositories/import}`.
6. **Backend Services & Tables:** `project_service.py`, `github_service.py`; `projects`, `project_images`, `github_connections`, `github_oauth_states`.
7. **Security & Validation:** Separate GitHub OAuth app credentials (`GITHUB_PORTFOLIO_CLIENT_ID`), AES-256-GCM encrypted token at rest (`v1:` with AAD `github_connection:{user_id}`), state-scoped HS256 binding cookie (`folio360_github_connect_bind`), ClamAV + EXIF stripping on uploaded `project_images`.
8. **Relevant Tests:** `test_project_flows_db.py`, `test_project_schemas_unit.py`.

### 5.7 Skills, Catalog/Text Auto-Import & AI Career Gap Analysis
1. **Purpose:** Manage skills grouped across 3 profession-neutral domains (`technical`, `tool`, `soft`), infer missing skills from saved projects/resumes/experience, and run AI career gap analysis against a target role.
2. **Frontend Components:** `SkillsPage.tsx`, `AddSkillModal.tsx`, `ImportSkillsModal.tsx`.
3. **Backend Endpoints:** `/api/v1/skills` & `/api/v1/skills/me` (list, create, update, delete), `/analyze-gaps`, `/import-preview`, `/bulk`.
4. **Backend Services & Tables:** `skill_analysis_service.py`, `skill_import_service.py`; `skills`, `certificate_skills`, `experience_skills`.
5. **Processing & Limitations:** Dual endpoint alias families (`/skills` & `/skills/me`) maintain client compatibility. `skill_import_service` has a deterministic regex/technology classification fallback (`_classify_technology_fallback`) alongside optional Gemini extraction. In `VITE_USE_MOCKS=true`, write/import mutations are unimplemented (`404`).

### 5.8 Certificates & Achievements
1. **Purpose:** Manage credentials (`Certificate` + `Achievement` + Vault `certificates` destination documents) with verification status labels (`self_reported`, `link_provided`, `issuer_verified` field-level enum), skill tags, and live PDF/image thumbnails.
2. **Frontend Components:** `CertificatesPage.tsx`, `CertificateFormModal.tsx`, `CertificateDetailsModal.tsx`, `AchievementFormModal.tsx`, `EvidenceDocumentPicker.tsx`, `DocumentThumbnail.tsx`, `certificateHelpers.ts`.
3. **Backend Endpoints:** `/api/v1/certificates`, `/api/v1/achievements` (full CRUD).
4. **Backend Services & Tables:** `certificate_service.py`; `certificates`, `certificate_skills`, `achievements`, `achievement_documents`, `documents`.
5. **Validation & Important Behavior:** Deleting a linked document sets `certificates.document_id = NULL` (`ON DELETE SET NULL`) rather than deleting the Certificate record. `DocumentThumbnail` fetches `/api/v1/documents/{id}/preview-content` with Bearer auth, rasterizes PDF page 1 via `pdfjs-dist` worker, and revokes all Blob URLs on logout (`clearDocumentThumbnailCache`). Achievements with `category="publication"` render separately in a Publications block on Public Profiles.

### 5.9 Experience Timeline
1. **Purpose:** Record internships, full/part-time jobs, freelance work, research, leadership, volunteering, and mentoring alongside attached evidence letters and tagged skills.
2. **Frontend Components:** `ExperiencePage.tsx` (Grid & Chronological Timeline views), `ExperienceFormModal.tsx`, `ExperienceDetailsModal.tsx`, `experienceHelpers.ts`.
3. **Backend Endpoints & Services:** `GET/POST /api/v1/experience`, `GET/PATCH/DELETE /api/v1/experience/{id}`; `experience_service.py`.
4. **Database Tables:** `experiences`, `experience_skills`, `experience_documents`, `documents` (merges `upload_destination == "experience"` files).

### 5.10 Resume Studio, AI Assist, Document Extract & Exports
1. **Purpose:** Author, reorder, format, AI-refine, score, and export ATS-friendly resumes hydrated directly from Folio360's verified user records without AI fabrication.
2. **Workflow:** Create resume (`Title` + `Target Role`, or AI-Generate from portfolio) -> edit inside 3-pane studio (left Editor/AI Assist/Job Match/Quality, center A4 live canvas with inline bold/italic/underline editing & 40-step Undo/Redo, right 6-template picker + Health score) -> import Vault documents via `Folio360ImportModal` -> export PDF (A4 print window) or `.docx` (client OpenXML ZIP).
3. **Frontend Components:** `ResumesPage.tsx`, `ResumeEditor.tsx` (lazy-loaded), `ManualResumeWorkspace.tsx`, `ResumePreviewCanvas.tsx`, `TemplateSelectorPanel.tsx`, `DocumentEditingToolbar.tsx`, `Folio360ImportModal.tsx`, `InlineEditableText.tsx`, `resumeQuality.ts`, `resumeExport.ts`, `resumeTemplates.ts`.
4. **Backend Endpoints & Services:** `/api/v1/resumes` (templates, CRUD, duplicate, `PATCH /{id}/config`, `POST /{id}/preview`, `POST /{id}/generate-pdf`, `GET /ai/context`, `POST /ai/generate-resume`, `POST /ai/assist`, `POST /ai/analyze-job`, `POST /extract-documents`); `resume_service.py`, `resume_context_service.py`, `resume_ai_service.py`, `resume_document_extract_service.py`.
5. **Database Table:** `resumes`.
6. **Grounding & Limitations:** `generate-resume` reconstructs all structured sections purely from authorized database IDs (AI only selects `section_order`, `ordered_skill_ids`, summary, and bullet rewrites). **Important note:** `POST /resumes/{id}/generate-pdf` records `last_pdf_at` and returns `{ filename, html, generated_at }` — actual PDF generation happens client-side via `exportResumeToPdf()` print window (`window.print()`) rather than a server PDF binary, and `.docx` export is generated pure-client via `buildDocxBlob()`. `academics` sections are intentionally skipped (`sec.type === 'academics'`).

### 5.11 Private Expiring Share Links & Portfolio Analytics
1. **Purpose:** Let users generate selective, time-bounded, revocable links exposing *only* chosen projects, certificates, and documents, plus track privacy-respecting portfolio & QR views.
2. **Frontend Components:** `SharingPage.tsx`, `CreateShareLinkModal.tsx`, `SharedBundlePage.tsx`, `qrGenerator.ts`.
3. **Backend Endpoints & Services:** `/api/v1/sharing/links` (`POST`, `GET`, `PATCH`, `DELETE`), `/api/v1/sharing/access/{token}`, `.../documents/{doc_id}`, `/api/v1/sharing/analytics/portfolio`; `sharing_service.py`.
4. **Database Tables:** `share_links`, `portfolio_view_events`, `portfolio_view_daily_stats`.
5. **Security:** Raw bearer link token (`secrets.token_urlsafe(32)`) is hashed (`token_hash`) AND AES-256-GCM encrypted (`token_ciphertext`, added in `0029`) with AAD `share_link:{user_id}:{token_prefix}` so owners can re-copy active links anytime while DB leaks never expose plaintext tokens. Bundle viewers cannot access unlinked docs, expired links (`HTTP 410`/`404`), revoked links, or attachments when `allow_download=False`. Portfolio analytics ignore owner self-views (`get_optional_current_user`), localhost/loopback hosts, and `Purpose: prefetch` requests, rolling daily counts into `portfolio_view_daily_stats` and pruning individual events to the 10 most recent per owner.

### 5.12 Account Settings, Security Audit Log & Scheduled Account Deletion
1. **Purpose:** Central security cockpit for email changes, theme/visibility preferences, password change, session revocation, OAuth link/unlink, JSON data export (`GDPR`-style portability), and safe account deletion.
2. **Frontend Components:** `SettingsPage.tsx`, `DeleteAccountModal.tsx`.
3. **Backend Endpoints & Services:** `/api/v1/account` (`GET`, `POST /email`, `POST /email/confirm`, `GET /security-log`, `GET /connections`, `DELETE /connections/{provider}`, `POST /export`, `DELETE /account`); `account_service.py`.
4. **Database Tables:** `users`, `security_audit_events`, `email_change_tokens`, `refresh_sessions`, `oauth_accounts`, `documents`.
5. **Security & Limitations:** Deleting an OAuth connection requires fresh auth (`<= 300s` `auth_time`) and blocks removing the sole auth method (`LAST_AUTH_METHOD`). Account deletion with active documents deactivates `User` immediately, bumps `auth_version`, moves all docs into `pending_delete` for the 30-day retention window, and hard-deletes the user row only after `app.worker` verifies zero objects remain on B2 and Tigris.

### 5.13 Dashboard Overview Analytics
1. **Purpose:** Present unified progress bar, actionable "Continue Working On" checklist, recent activity stream (merged across profile, education, projects, certificates, achievements, experience, documents, resumes), Quick Actions (Upload, Create Resume, Add Project, Share), Public Handle badge, and top 4 Recent Documents.
2. **Components & Endpoints:** `OverviewPage.tsx`, `WorkspaceLayout.tsx`; `GET /api/v1/analytics/dashboard` (`analytics_service.py`).
3. **Verified Behavior:** `WorkspaceLayout` fetches `/analytics/dashboard` once and shares it via `<Outlet context>` (avoiding duplicate mount fetches, verified by `workspaceDashboardDedup.test.tsx`), refreshing cleanly on `'folio360:dashboard-invalidate'` events.

---

## Chapter 6 — Backend Deep Dive

### 6.1 FastAPI Boot & ASGI3 Enforcement (`app/main.py`, `app/server.py`)
- **`Folio360FastAPI`** subclasses `FastAPI` and overrides `__call__(self, scope, receive, send)`: in `production`, it calls `assert_production_lifespan_verified(self)` on `http` and `websocket` scopes so an unverified server launch without `VerifiedUvicornConfig` fails closed. Zero-argument `__call__()` probes (which Uvicorn triggers when attempting ASGI2 heuristics) fail immediately in production unless `_ACTIVE_VERIFIED_CONFIG_LOAD` is active.
- **`VerifiedUvicornConfig`** (`app/server.py`) validates `lifespan="on"`, `interface="asgi3"`, `TRUSTED_PROXY_IPS` (forbidding `*` or empty allowlist when `PROXY_HEADERS_ENABLED=true`), rejects `ASGI2Middleware` / `WSGIMiddleware` / `MessageLoggerMiddleware` wrappers, and enforces `RATE_LIMIT_BACKEND="redis"` when `WEB_CONCURRENCY > 1` or `UVICORN_WORKERS > 1` in `production`/`staging`.
- **`create_app(settings)`** wires lifespan management (DB engines, shared `httpx.Client` pool via `app/core/http_client.py`, cached `boto3` S3 clients via `storage_service.py`, Google JWK client), global exception handlers (`AppException`, `RequestValidationError`, unhandled 500s), the 5-layer security middleware stack, all 17 routers under `settings.API_V1_PREFIX`, and conditional static SPA fallback from `FRONTEND_DIST_DIR`.

### 6.2 Dependencies & Authorization Boundaries (`app/api/deps/auth.py`)
- **`resolve_client_ip(request)`:** Reads strictly ASGI `request.client.host` (never unvalidated `X-Forwarded-For` headers).
- **`rate_limit_dependency(bucket, limit, window_seconds=900)`:** Checks sliding window quota via `app.state.rate_limiter` and sets HTTP `Retry-After` on `429 RATE_LIMIT_EXCEEDED`.
- **`get_current_auth_context(credentials, db)`:** Decodes HS256 Bearer JWT (`iss="folio360"`, `aud="folio360-api"`, `type="access"`), queries active `User`, enforces `token.ver == user.auth_version`, and exposes `auth_time` (`int` epoch preserved across refresh rotations for fresh-auth checks).
- **`get_current_verified_user`:** Calls `get_current_auth_context` and enforces `user.is_email_verified` (else `403 EMAIL_NOT_VERIFIED`). Used by virtually every workspace write/read endpoint.
- **`get_optional_current_user`:** Attempts Bearer JWT extraction, falling back to SHA-256 lookup of the `HttpOnly` refresh cookie in `refresh_sessions` (for public profile owner detection without failing public viewers).

### 6.3 Error Handling & Log Sanitization (`app/core/exceptions.py`, `app/core/logging.py`)
- Standard error JSON envelope returned by all handlers:
  ```json
  {
    "error": {
      "code": "ERROR_CODE",
      "message": "Safe human-readable description",
      "details": { "optional_sanitized_fields": "..." }
    }
  }
  ```
- Unhandled `Exception` -> `500 INTERNAL_SERVER_ERROR` with static `"Internal server error"` and `details=None` (zero stack traces or DB strings leaked to clients).
- `RequestValidationError` -> `422 VALIDATION_ERROR`, stripping raw `input` values and unsafe `ctx` fields.
- `SecurityFilter` wraps root and Uvicorn loggers, scrubbing Bearer tokens, cookies, secret query keys, Resend keys, 3-segment JWTs, URI `user:pass@`, DB DSNs, and SQL keywords (`fail-closed` returning `[LOG_SANITIZATION_FAILED]` if regex scrubbing raises).

### 6.4 Background Workers Summary
| Worker | Entry Module | Poll Interval | Concurrency | Primary Claim Query | Heartbeat Healthcheck |
|---|---|---|---|---|---|
| **Storage Worker** | `app/worker.py` | `5.0s` idle | 1 thread (`<=20` replicas, `<=10` purges/cycle) | `DocumentReplica` (`pending`/`retrying`, `FOR UPDATE SKIP LOCKED`) & expired `Document` (`purge_after <= now`) | `<tmp>/folio360_storage_worker_heartbeat` (`<= 60s`) via `--healthcheck` |
| **AI Sort Worker** | `app/ai_sort_worker.py` | `0.4s` idle | `3` daemon threads (`<=10` items/thread/cycle) | `AiSortJobItem` (`pending`/`retrying`, excluding currently `processing` `document_id`s, `FOR UPDATE SKIP LOCKED`) | `<tmp>/folio360_ai_sort_worker_heartbeat` (`<= 60s`) via `--healthcheck` |

### 6.5 Grouped Backend API Reference (`/api/v1`)

| Domain | Endpoints & Methods | Rate Limit Highlights |
|---|---|---|
| **Health** | `GET /health`, `GET /health/ready` | None |
| **Auth** | `POST /auth/{register, verify-email, resend-verification, login, refresh, logout, logout-all, forgot-password, reset-password, change-password}`, `GET /auth/me`, `GET /auth/sessions`, `DELETE /auth/sessions/{id}` | `login`: 10/15m IP + 15/15m email; `register`: 5/15m |
| **OAuth** | `GET /auth/oauth/{provider}/start`, `GET /auth/oauth/{provider}/callback`, `POST /auth/oauth/exchange` | `start`/`callback`: 20/15m; `exchange`: 10/15m |
| **Account** | `GET /account`, `POST /account/email`, `POST /account/email/confirm`, `GET /account/security-log`, `GET /account/connections`, `DELETE /account/connections/{provider}`, `POST /account/export`, `DELETE /account` | `delete`: 5/15m; `export`/`disconnect`: 10/15m |
| **Profile & Public** | `GET /profile/slug-availability`, `GET/PATCH /profile/me`, `PATCH /profile/me/slug`, `POST/DELETE /profile/me/avatar`, `GET /profile/avatars/{id}`, `GET/PATCH /profile/me/{visibility, preferences}`, `GET /public/profiles/{explore, {slug}, {slug}/documents/{doc_id}}` | `avatar-serve`: 120/15m; `public`: 60–120/15m |
| **Education** | `GET/POST /education`, `GET/PATCH/DELETE /education/{id}` | `create`: 30/15m; `update`: 60/15m |
| **Projects & GitHub** | `GET/POST /projects`, `GET/PATCH/DELETE /projects/{id}`, `POST/PATCH/DELETE /projects/{id}/images...`, `GET /projects/{id}/images/{img}/content`, `POST /github/connect`, `GET /github/callback`, `GET/DELETE /github/connection`, `GET /github/repositories`, `POST /github/repositories/import` | `upload-image`: 30/15m; `import`: 30/15m |
| **Skills** | `GET/POST /skills` & `/skills/me`, `PUT /skills/{id}`, `PATCH /skills/me/{id}`, `DELETE /skills/{id}` & `/skills/me/{id}`, `POST /skills{/me}/analyze-gaps`, `.../import-preview`, `.../bulk` | `analyze-gaps` & `import-preview`: 10/15m |
| **Credentials & Exp.** | `GET/POST/GET/PATCH/DELETE` on `/certificates`, `/achievements`, and `/experience` | `create`: 30/15m; `update`: 60/15m |
| **Document Vault** | `GET /documents/categories`, `POST /documents`, `GET /documents`, `GET/PATCH/DELETE /documents/{id}`, `POST /documents/{id}/rescan`, `GET /documents/{id}/{preview, preview-content, download, content}` | `upload`: 20/15m; `preview-content`: 240/15m |
| **Document Analysis** | `POST /documents/{id}/analysis`, `GET /documents/{id}/analysis`, `POST /documents/{id}/analysis/retry` | `create`/`retry`: 10/15m |
| **AI Sort** | `POST /ai-sort/jobs`, `GET /ai-sort/jobs`, `GET /ai-sort/jobs/{id}`, `POST /ai-sort/jobs/{id}/cancel`, `GET /ai-sort/documents/{doc_id}`, `POST /ai-sort/confirm` | `create_job`: 10/15m; `confirm`: 30/15m; `get_job`: 300/15m |
| **Resume Studio** | `GET /resumes/templates`, `POST /resumes/extract-documents`, `GET /resumes/ai/context`, `POST /resumes/ai/{generate-resume, assist, analyze-job}`, CRUD + `config` + `duplicate` + `preview` + `generate-pdf` on `/resumes` | `ai_generate`: 15/15m; `ai_assist`: 40/15m; `update`: 120/15m |
| **Sharing & Analytics** | `POST/GET /sharing/links`, `GET/PATCH/DELETE /sharing/links/{id}`, `GET /sharing/access/{token}`, `GET .../documents/{doc_id}`, `GET /sharing/analytics/portfolio`, `GET /analytics/dashboard` | `access`: 60/15m; `access-doc`: 120/15m |

---

## Chapter 7 — Database Architecture

### 7.1 Engine Configuration & Split Least-Privilege Roles (`app/db/`, `docker/`)
- PostgreSQL 17 with SCRAM-SHA-256 authentication and strict constraint naming (`POSTGRES_NAMING_CONVENTION` in `app/db/base.py`: `pk_`, `fk_`, `uq_`, `ck_`, `ix_`).
- **Least-Privilege Role Separation:**
  - `MIGRATION_DATABASE_URL` (`folio360_dev_migrator` in dev): Schema owner permitted to run Alembic DDL (`CREATE TABLE`, `ALTER TABLE`, `CREATE INDEX CONCURRENTLY`). Never used by web API or workers.
  - `DATABASE_URL` (`folio360_dev_app` in dev): DML-only runtime role (`SELECT`, `INSERT`, `UPDATE`, `DELETE`) with zero DDL privileges.
- `app/db/session.py` configures `hide_parameters=True`, `pool_pre_ping=True`, `pool_recycle=1800`, and isolates `/api/v1/health/ready` onto a `NullPool` engine (`DB_READINESS_CONNECT_TIMEOUT=3s`) bounded by a 2-slot `BoundedSemaphore` and `SET LOCAL statement_timeout = 1000`.

![Database Entity-Relationship Diagram](diagrams/03_database_er_diagram.svg)
*Figure 7.1 — Core PostgreSQL Entity-Relationship Diagram across all 33 ORM tables (Identity, Documents/Quick Sort, Portfolio, Resumes, and Sharing).*

### 7.2 Complete 33-Table Catalog (`app/models/`)

| Domain | Table Name | Key Columns, Constraints & Cascade Rules |
|---|---|---|
| **Auth Core** | `users` | PK `id` (`gen_random_uuid()`); `email` (UNIQUE, trimmed/lowercase checks); `password_hash`; `is_active`; `is_email_verified`; `auth_version` (`>=0`) |
| **Auth Core** | `refresh_sessions` | FK `user_id` (`CASCADE`), self-FKs `parent_session_id`/`replaced_by_session_id` (`SET NULL`), `token_hash` (UNIQUE 64-hex), `family_id`, `expires_at <= family_expires_at`, `revoked_at`, `revoke_reason` |
| **Auth Tokens** | `email_verification_tokens`, `password_reset_tokens`, `email_change_tokens` | FK `user_id` (`CASCADE`), 64-hex `token_hash` (UNIQUE), `delivery_status` check, mutual exclusion (`not_both_consumed_revoked`), `uq_email_change_tokens_active_new_email` partial unique index |
| **Auth OAuth** | `oauth_accounts`, `oauth_states`, `oauth_exchange_codes` | Unique `(provider, provider_user_id)` & `(user_id, provider)` (no email-only auto-merge); `oauth_states.pkce_verifier_encrypted` scrubbed to `'[CONSUMED]'` after use |
| **Security Audit** | `security_audit_events` | FK `user_id` (`CASCADE`), `action`, `ip_address`, `device_label`, index `(user_id, created_at)` |
| **Profile** | `user_profiles`, `user_profile_activities` | 1:1 `user_profiles.user_id` (`CASCADE`), unique `slug` (`3..30` `[a-z0-9_]`), JSONB `links`, `interests`, `visibility_settings`, covering index `ix_user_profiles_explore_discoverable`; 1:N `user_profile_activities` (`CASCADE`, 9 activity keys) |
| **Education** | `educations`, `education_documents` | `educations`: `visibility` (default `'private'`, `'public'|'private'|'unlisted'|'connections'`), `show_result_publicly` (default `false`), date/current checks; `education_documents`: composite PK `(education_id, document_id)` `CASCADE` |
| **Documents** | `documents` | FK `user_id` (`CASCADE`); `category` (6), `upload_destination` (4, default `'document_vault'`), `visibility` (default `'private'`), `storage_backend` (`'local'|'s3'`), unique `storage_key`, `sha256` (64-hex), `processing_status` (5), `storage_state` (`'quarantine'|'trusted'|'pending_delete'|'deleted'`), `status_storage_consistency` check, soft-delete `is_deleted`/`deleted_at`/`purge_after`, `ix_documents_pending_purge` |
| **Quick Sort & Analysis** | `document_analyses`, `ai_sort_jobs`, `ai_sort_job_items` | `document_analyses` (1:1 `documents`, `CASCADE`): Stage 6 columns + isolated `ai_sort_*` columns, `ai_sort_document_type` `VARCHAR(64)` accepting 26 canonical + 6 legacy types, `suggested_destination` & `confirmed_destination` checks. `ai_sort_jobs`: `allow_reclassify`, bounded counts (`completed + failed <= total`). `ai_sort_job_items`: unique `(job_id, document_id)`, `attempt_count`, `locked_at`, `next_retry_at` |
| **Dual-Cloud Storage** | `document_replicas`, `storage_recovery_events` | `document_replicas`: unique `(document_id, provider)` (`'tigris'`), 8-state status check, `sha256`, `byte_length`, `attempt_count`, `next_retry_at`. `storage_recovery_events`: FK `document_id` (`SET NULL`), snapshot IDs & checksum audit |
| **Projects & GitHub** | `projects`, `project_images`, `github_connections`, `github_oauth_states` | `projects`: `visibility` (`'private'|'public'`), partial unique `(user_id, github_repo_id)`; `project_images`: unique `storage_key`, JPEG/PNG/WebP; `github_connections`: 1:1 `user_id`, encrypted OAuth token |
| **Skills** | `skills`, `certificate_skills`, `experience_skills` | `skills`: `name`, `category`, `proficiency`, index `ix_skills_user_created`; M2M links to certificates & experiences (`CASCADE`) |
| **Credentials & Exp.** | `certificates`, `achievements`, `achievement_documents`, `experiences`, `experience_documents` | `certificates.document_id` (`ON DELETE SET NULL`), `verification_status` check (`self_reported|link_provided|issuer_verified`), `visibility` default `'private'`; join tables `achievement_documents` & `experience_documents` (`CASCADE`) |
| **Resumes** | `resumes` | FK `user_id` (`CASCADE`), `mode` (`'standard'|'tailored'`), `status` (`'draft'|'ready'`), JSONB `personal`, `sections`, `custom_sections`, `overrides`, `content`, `last_pdf_at` |
| **Sharing & Analytics** | `share_links`, `portfolio_view_events`, `portfolio_view_daily_stats` | `share_links`: `token_hash` (unique index), `token_ciphertext` (`Text`), JSONB `items`, `allow_download`, `expires_at`, `revoked_at`; `portfolio_view_events` (`public|qr|share_link`); `portfolio_view_daily_stats` unique `(owner_user_id, view_date)` |

### 7.3 Alembic Migration Chain (`0001` through `0031`, 32 Revisions)
All migrations form a **single linear chain** verified by `alembic heads` -> `0031_taxonomy_destinations (head)`:
- **`0001`–`0004`:** `users`, `email_verification_tokens`, `refresh_sessions`, `password_reset_tokens`, `oauth_accounts`, `oauth_states`, `oauth_exchange_codes`.
- **`0005`–`0009`:** `user_profiles` + activities, `educations`, `documents` + `education_documents`, quarantine/scan lifecycle upgrade (`0008`), `document_analyses` (`0009`).
- **`0010`, `5727dc82b2a9`, `0011`–`0012`:** `projects`, `project_images`, GitHub OAuth tables (`0010`), `skills`, `certificates`/`achievements` (`0011`), `experiences` (`0012`).
- **`0013`–`0018`:** Profile visibility/theme settings (`0013`), `security_audit_events` + `email_change_tokens` (`0014`–`0015`), profile details & avatar storage (`0016`), private-by-default education (`0017`–`0018`).
- **`0019`–`0024`:** `resumes` (`0019`, upgraded in `0021`), `share_links` & `portfolio_view_events` (`0020`), daily rollup (`0022`), academic profile fields (`0023`), concurrent explore/skills/share indexes (`0024`).
- **`0025`–`0028`:** Dual-cloud storage (`primary_provider`, `document_replicas`, `storage_recovery_events`, soft-delete retention) & AI Sort jobs/analyses (`0025`), Stage 6 vs AI Sort column isolation (`0026`), rejected/deleted check fix (`0027`), `upload_destination` routing (`0028`).
- **`0029`–`0031`:** `0029_share_link_token_cipher` (`share_links.token_ciphertext`), `0030_document_visibility` (`documents.visibility`), `0031_taxonomy_destinations` (`document_analyses.suggested_destination`, `confirmed_destination`, and `VARCHAR(64)` 26+6 type check).

### 7.4 Transaction Boundaries & Soft-to-Hard Deletion Lifecycle
1. **Strict Outbound Isolation:** `oauth_service.py` closes/avoids open DB transactions (`ensure_no_open_db_transaction()`) before external HTTP calls; `auth_service.py` commits tokens before SMTP background delivery; `ai_sort_service.py` and `replication_service.py` commit `"processing"` claims *before* reading S3 objects or calling Gemini, then verify `attempt_count` (`attempt fencing`) before committing results.
2. **Soft Delete (`30-Day Retention`) -> Hard Purge:** Deleting a document sets `is_deleted=True`, `storage_state='pending_delete'`, `deleted_at=now`, `purge_after=now + 30d`, retains any completed Tigris replica as `'retained'`, and cancels queued AI Sort items. Only after `purge_after <= now` does `app.worker` delete the B2 primary object, delete the Tigris replica, confirm `head_object.exists == False` on both, delete the `Document` row, and hard-delete any deactivated `User` whose `account_deletion_scheduled` audit event is satisfied (`remaining_docs == 0`).

---
## Chapter 8 — Quick Sort: Complete Technical Deep Dive

### 8.1 End-to-End Quick Sort Pipeline Overview
Folio360 Quick Sort enables a user to drop up to `20` PDF, JPEG, or PNG files (or pick existing `ready`/`trusted` Vault documents) without manually specifying destinations beforehand. Each document passes through an auditable, human-in-the-loop classification and routing pipeline:

**Upload (`POST /documents`)** -> **Magic-Byte/Structural Validation & Malware Scan (`ClamAV`)** -> **B2 Trusted Promotion** -> **Durable Batch Job (`POST /ai-sort/jobs`)** -> **3-Thread Background Worker (`app.ai_sort_worker`)** -> **Adaptive Extraction & Preprocessing (`PyMuPDF` / `RapidOCR`)** -> **Local Hybrid ML (`local-hybrid-bge-minilm-v2.0.0`)** -> **Reliability & Routing Gate (`document_taxonomy.py`)** -> **Adaptive Multi-Key Gemini Vision Fallback (only when required)** -> **Result Persistence (`document_analyses.ai_sort_*`)** -> **Human 3-Field Review & Correction** -> **Explicit Confirmation (`POST /ai-sort/confirm`)** -> **Canonical `Document` Routing (`category` + `upload_destination`)**

![Quick Sort End-to-End Sequence Diagram](diagrams/04_quick_sort_sequence.svg)
*Figure 8.1 — End-to-end Quick Sort sequence from multi-file upload through local ML/Gemini fallback and explicit 3-field human confirmation.*

### 8.2 Three-Concept Separation (`document_type` vs. `category` vs. `upload_destination`)
Quick Sort separates three distinct fields resolved deterministically by `app/services/document_taxonomy.py`:
1. **`document_type` (26 Canonical + 6 Legacy Types):** What the uploaded file actually is semantically (e.g., `internship_completion_letter`, `semester_marksheet`, `course_completion_certificate`, `project_report`).
2. **`category` (6 Vault Categories):** Internal Document Vault classification (`marksheet`, `certificate`, `resume`, `identity`, `project_report`, `other`).
3. **`upload_destination` (4 Application Sections):** Where the single canonical `Document` record appears in Folio360 UI tabs (`education`, `certificates`, `experience`, `document_vault`).

For example, an `internship_completion_letter` maps to `category="other"` and `upload_destination="experience"`, whereas a `semester_marksheet` maps to `category="marksheet"` and `upload_destination="education"`. Unrecognized or ambiguous inputs deterministically fall back to `("other_document", "other", "document_vault")` — never guessing `education` or `certificates` purely from weak substrings.

### 8.3 Batch Upload, Durable Jobs & Item Lifecycle
- **Frontend Mass Upload (`AiSortNotificationContext.tsx`):** Accepts up to `20` files (`MAX_AI_SORT_BATCH`), uploads each sequentially to `POST /api/v1/documents`, polls scan readiness (`600ms` x max `25` checks), and submits **one** `POST /api/v1/ai-sort/jobs` request with deduplicated ready `document_ids`.
- **Job & Item State Machines (`app/models/ai_sort_job.py`, `app/services/ai_sort_service.py`):**
  - `AiSortJob.status` ∈ `{pending, processing, completed, partial_failure, failed}`.
  - `AiSortJobItem.status` ∈ `{pending, processing, retrying, completed, failed}`.
  - Server enforces `total_documents <= 100` (UI default `20`), validates ownership + `ready`/`trusted` state on every ID, rejects already-confirmed docs (`409 ALREADY_CONFIRMED`) unless `allow_reclassify=True`, and rejects/handles active overlapping jobs cleanly without creating duplicate jobs.
  - Note: Client-side 10 MB filtering is *not* used to gate Vault eligibility; server size (`AI_ANALYZER_MAX_INPUT_BYTES = 10 MiB`) and scan/trust state are checked authoritatively on the backend (`aiSortFlow.test.tsx`).

### 8.4 Background Worker, Concurrency, Attempt Fencing & Retries
- **`app/ai_sort_worker.py`:** Launches `_WORKER_CONCURRENCY = 3` threads (`ai-sort-worker-0`..`2`) polling every `_IDLE_WAIT_SECONDS = 0.4s` (up to `10` items/thread/cycle) after warming `get_local_quick_sort_classifier(settings)`.
- **Safe Claiming (`process_next_ai_sort_item`):**
  - Uses a subquery (`busy_doc_subq`) to skip any `document_id` currently `'processing'` in another job item (preventing concurrent mutation of the same `DocumentAnalysis` row).
  - Claims the oldest due `'pending'`/`'retrying'` item via PostgreSQL `ORDER BY created_at ASC, id ASC LIMIT 1 FOR UPDATE SKIP LOCKED`.
  - Locks parent `AiSortJob`, increments `item.attempt_count += 1` (`claimed_attempt`), sets `status="processing"`, `locked_at=now`, and **commits immediately** before reading B2 bytes or running ML/Gemini.
- **Attempt Fencing & Stale Recovery:**
  - Before writing completion/retry results, the worker re-fetches `AiSortJobItem` with `FOR UPDATE` and verifies `item.status == "processing"` and `item.attempt_count == claimed_attempt`. If a cancellation or stale recovery (`recover_abandoned_ai_sort_items`, `stale_seconds=300`) already superseded the attempt, the stale result is discarded cleanly.
  - Transient storage/unexpected errors retry with bounded exponential backoff (`compute_backoff_seconds`: `15s`, `30s`, `60s`, ...) up to `max_attempts = 3`. Job cancellation (`POST /ai-sort/jobs/{id}/cancel`) marks `pending`/`retrying` items `'failed'` (`cancelled_by_user`) while preserving already-completed results.

### 8.5 Multi-Page Document Processing & Result Isolation
- **Adaptive Page Selection (`select_pdf_pages_for_inspection`):** Inspects page `1` first for local classification. If `low`/`insufficient` confidence on a multi-page PDF, `classify_and_save_document` expands up to `local_probe_limit` pages (or `3` pages for adaptive Gemini Vision), always protecting cover/summary/final pages (`[1, 2, midpoint, total_pages]`).
- **Stage 6 Isolation (`0026_ai_sort_analysis_isolation`):** Quick Sort writes exclusively to `document_analyses.ai_sort_*`, `suggested_category`, `suggested_destination`, `confirmed_*`, `pages_inspected`, and `needs_review`. Stage 6 deep extraction (`status`, `document_type`, `extracted_data`) on the same 1:1 `DocumentAnalysis` row remains completely isolated.

### 8.6 Human Review, Correction, Confirmation & Security Guards
- **Unverified Status Enforcement:** Both local ML and Gemini paths force `ai_sort_data["is_verified"] = False`, and the schema (`AiSortResultResponse`) exposes `is_verified: False` alongside a prominent UI **Mandatory Unverified Notice**. Quick Sort never creates verified `Education`, `Certificate`, or `Experience` records automatically.
- **3-Field Review & Explicit Confirmation (`POST /api/v1/ai-sort/confirm`):**
  - Users can override `document_type`, `category`, and `upload_destination` independently (`documentTypeDrafts`, `categoryDrafts`, `destinationDrafts` in `AiSortPage.tsx` & `AiSortResultsReview.tsx`).
  - `confirm_ai_sort_results()` locks `(Document, DocumentAnalysis)` in deterministic sorted `document_id` order (preventing deadlocks), rejects cross-user document IDs (`404 NOT_FOUND`), checks `ai_sort_status == "completed"`, preserves the original AI `suggested_category` / `suggested_destination` / `ai_sort_document_type`, updates `Document.category`, `Document.upload_destination`, `confirmed_category`, `confirmed_destination`, `confirmed_at`, clears `needs_review=False`, records `classification_confirmation_mode` (`"manual"` if `ai_sort_provider_name == "manual_review"`, else `"ai_assisted"`), and forces `is_verified=False`.
  - **Duplicate/Overwrite Protection:** Re-submitting identical confirmed values is idempotent (`200 OK`); changing any confirmed field raises `409 CONFIRMATION_CONFLICT` unless `allow_recategorize=True`.

---

## Chapter 9 — Local Machine Learning Algorithm

Folio360 Quick Sort executes real CPU-local supervised classification (`app/services/quick_sort_classifier.py`, `app/services/quick_sort_embeddings.py`, `scripts/train_quick_sort_v2.py`) — zero hardcoded keyword rules or filename heuristics are used in `LocalQuickSortClassifier`.

![Local Hybrid ML Inference Pipeline](diagrams/05_local_ml_pipeline.svg)
*Figure 9.1 — Complete inference flow for `local-hybrid-bge-minilm-v2.0.0`, including pre-gates, 3-branch FeatureUnion, OOD guards, Logistic Regression, calibration, and confidence banding.*

### 9.1 Dataset Construction & Document Taxonomy
- **Legacy Seed Dataset (`app/ml_data/quick_sort_seed_dataset.json`):** `96` synthetic records (`64` train / `16` val / `16` test) across `16/26` classes (excluded from Phase 4+ training; kept for unit test fixtures).
- **v4 Hybrid Corpus (`datasets/quick_sort_v4_training/v4_training_corpus.jsonl`, `2,102` rows):** Built strictly with SHA-256 deduplication and group/issuer isolation on top of:
  - Phase 3.2 curated public documents (`788` rows: `AyoubChLin/Company-document-dataset-v2` Apache-2.0 + `sinabis-group/sinabis-10k-synthetic-docx/pdf` CC BY 4.0).
  - Phase 3.4/3.5.1 remediated synthetic corpus (`1,111` rows: `828` unique parent docs + `283` Tesseract OCR scan variants across all 26 classes after removing split/class identifier leakage).
  - Real public & open documents (`203` additional disjoint records across `anujs_public_ccby4` 65, `real_hf_image` 30, `real_hf_pdf` 30, `real_robotics_cert` 25, `real_rvl_resume` 15, `real_arxiv_pdf` 12, `real_rvl_train_ood` 8, `real_github_pdf` 5, `real_wm_scanned` 4, `real_rvl_scientific_report` 4, `real_web_pdf` 4, `real_edu_pdf` 1).
- **Compact Diverse Training Subset (`train_quick_sort_v2.py`):** Downsamples repetitive synthetic templates to **`561` balanced training rows** across all **26 canonical classes** (`13`–`72` rows/class) and **`190` validation rows** (`312` internal held-out test rows untouched).

### 9.2 Group-Isolated Splits & Leakage Prevention
- Validation and 3-fold calibration use `StratifiedGroupKFold(n_splits=3)` grouped strictly by `source_group_id` (matching issuer/template families and keeping every parent PDF co-located with any derived OCR scans).
- SHA-256 content hashes and source-group IDs were audited with **0 overlaps** between `train`, `validation`, internal `test`, and `v4_realworld_eval`. Notice also that during Phase 3.5, class/split-encoded synthetic reference strings (`Ref SYN-...`) were identified and replaced with independent seeded opaque codes (`Phase 3.5.2` statistical independence check passed).

### 9.3 Text Extraction, Cleaning & Preprocessing
- `document_preprocessor.py` extracts embedded text via PyMuPDF (`min 40` chars), falling back to JPEG rasterization + RapidOCR ONNX (then Tesseract on `ImportError`).
- `normalize_document_text()` (`quick_sort_dataset.py`) normalizes Unicode NFKC, strips null bytes/control characters, collapses repeated whitespace/newlines, and truncates cleanly at `12,000` characters (`DEFAULT_MAX_TOTAL_EXTRACTED_CHARS`).
- **Compact Passage Windows for Transformers (`quick_sort_embeddings.py`):** Because educational marksheets, offer letters, and resumes put crucial identity headers at the top and signatures/totals at the bottom:
  - Bi-Encoder (`FastEmbedSemanticTransformer`): extracts `text[:950]` + `" ... "` + `text[-450:]` when `len(text) > 1400`.
  - Cross-Encoder (`FastEmbedCrossEncoderTransformer`): extracts `text[:450]` + `" ... "` + `text[-150:]` when `len(text) > 650`.

### 9.4 Mathematical Explanation of TF-IDF (With Worked Example)
In scikit-learn (`TfidfVectorizer(..., sublinear_tf=True)`), each term $t$ in document $d$ within a corpus of $N$ training documents is weighted by combining **sublinear term frequency** and **smoothed inverse document frequency**:

$$\text{tf}_{\text{sub}}(t, d) = \begin{cases} 1 + \ln\big(\text{count}(t, d)\big) & \text{if } \text{count}(t, d) > 0 \\ 0 & \text{otherwise} \end{cases}$$

$$\text{idf}(t) = \ln\!\left(\frac{1 + N}{1 + \text{df}(t)}\right) + 1$$

$$\text{tfidf}(t, d) = \frac{\text{tf}_{\text{sub}}(t, d) \cdot \text{idf}(t)}{\sqrt{\sum_{u \in d} \big(\text{tf}_{\text{sub}}(u, d) \cdot \text{idf}(u)\big)^2}}$$

**Worked Illustrative Example ($N = 3$ documents):**
- $d_1$: `"semester marksheet grade"`
- $d_2$: `"internship completion letter"`
- $d_3$: `"semester semester transcript"` (notice `"semester"` appears twice)

Check term `"semester"` vs `"marksheet"` in $d_1$:
- $\text{df}(\text{"semester"}) = 2$ (appears in $d_1, d_3$); $\text{df}(\text{"marksheet"}) = 1$ (only $d_1$).
- $\text{idf}(\text{"semester"}) = \ln((1+3)/(1+2)) + 1 = \ln(4/3) + 1 \approx 1.2877$.
- $\text{idf}(\text{"marksheet"}) = \ln((1+3)/(1+1)) + 1 = \ln(2) + 1 \approx 1.6931$.
- Rare, discriminative terms (`"marksheet"`, `"grade"`) naturally receive higher IDF weight (`1.6931`) than common cross-class words (`"semester"`, `1.2877`), and in $d_3$, repeating `"semester"` twice scales by $1 + \ln(2) \approx 1.6931$ rather than doubling linearly (preventing boilerplate repetition from dominating), before L2 normalization converts every document vector to unit length.

### 9.5 Three-Branch Feature Union (`build_semantic_cross_encoder_union`)
While legacy v1 artifacts used `word` (`(1, 2)`-gram) + `char_wb` (`(3, 5)`-gram) TF-IDF (`min_df=1..2`, `12,000..20,000` dims/branch), the promoted **`local-hybrid-bge-minilm-v2.0.0`** model combines three complementary feature extractors:
1. **`word` TF-IDF (`min_df=2`, `ngram_range=(1, 2)`, `max_features=10,000`, `transformer_weights["word"] = 0.0`):** Retained inside the pickled `FeatureUnion` specifically so runtime inference can inspect `nonzero_features` for vocabulary overlap without letting raw surface tokens bias classifier weights across unseen templates.
2. **`semantic` Bi-Encoder (`FastEmbedSemanticTransformer`, `BAAI/bge-small-en-v1.5`, 384-d unit vector, weight `1.0`):** Captures dense semantic representation of academic, HR HR/internship, certificate, and report language; also stores the 26 per-class L2-normalized training centroids $\mu_c \in \mathbb{R}^{384}$ for cosine OOD detection.
3. **`cross_encoder` (`FastEmbedCrossEncoderTransformer`, `Xenova/ms-marco-MiniLM-L-6-v2`, 20 dense dims, weight `2.0`):** Scores the document jointly via full cross-attention against **10 domain cluster queries** (`DEFAULT_CLUSTER_QUERIES` spanning marksheet, transcript, graduation degree, course cert, workshop/participation, internship, employment/offer HR letter, resume/CV, capstone/research report, and OOD invoice/fax/form), concatenating sigmoid and softmax projections:
   $$\mathbf{z}_{\text{ce}}(d) = \Big[\sigma\big(\text{clip}(\mathbf{s}, -10, 10)\big) \;\Vert\; \text{softmax}(\mathbf{s})\Big] \in \mathbb{R}^{20}$$
*(Total feature vector width passed to Logistic Regression = `10,000 [zero-weighted] + 384 + 20 = 10,404` dimensions, serializing **zero** ONNX sessions inside `model.joblib` — only `299,975` bytes on disk.)*

### 9.6 Logistic Regression & Sigmoid Probability Calibration
- **Multinomial Logistic Regression:** Given concatenated feature vector $\mathbf{x} \in \mathbb{R}^D$, the linear model computes logits $a_k = \mathbf{w}_k^\top \mathbf{x} + b_k$ for each class $k \in \{1..26\}$ regularized with $L_2$ inverse penalty `C = 6.0` (`max_iter=2000`, `class_weight="balanced"` inversely weighting rare classes so underrepresented types stay competitive):
  $$P_{\text{raw}}(y = k \mid \mathbf{x}) = \frac{\exp(a_k)}{\sum_{j=1}^{26} \exp(a_j)}$$
- **Probability Calibration (`CalibratedClassifierCV(method="sigmoid", cv=StratifiedGroupKFold(3))`):** Fits a parametric Platt sigmoid $P_{\text{cal}}(y=k \mid s_k) = \frac{1}{1 + \exp(A_k s_k + B_k)}$ per one-vs-rest fold using held-out group folds, averaged across the 3 fold estimators (`sigmoid` prevented the `0.837` overconfident OOD spikes observed with non-parametric `isotonic` calibration in Phase 4.1).

### 9.7 Probability vs. Confidence vs. Margin vs. Reliability (Crucial Distinction!)
Judges often ask how the system avoids overconfident mistakes. Folio360 separates four quantities:
1. **Raw Model Probability:** Softmax output from a single `LogisticRegression` estimator before calibration — can be overconfident on sparse/unseen inputs.
2. **Calibrated Confidence ($p_1 = \max_k \hat{P}(y=k \mid \mathbf{x})$):** Average calibrated probability across the 3 `StratifiedGroupKFold` calibrators (`manifest`: `high_confidence = 0.55`, `medium_confidence = 0.374`).
3. **Prediction Margin ($\Delta p = p_1 - p_2$):** Gap between the highest-probability class $p_1$ and runner-up class $p_2$. A prediction with $p_1 = 0.58$ and $p_2 = 0.52$ ($\Delta p = 0.06 < 0.08$) signals an ambiguous tie (e.g., transcript vs. marksheet) even though $p_1 \ge 0.55$, so the band gate demotes it!
4. **Empirical Reliability (Correctness):** Even a `high`-band prediction (`>= 0.55`, margin `>= 0.08`) is a statistical estimate, *never* cryptographic truth — in `v4_realworld_eval` (`78` docs), `high`-band destination precision reached **`100.0%`**, whereas overall 26-class fine-grained accuracy was **`69.44%`** (because adjacent fine subtypes like `grade_card` vs. `semester_marksheet` both route cleanly to `education`).

### 9.8 Pre-Gates, OOD Rejection & Class Selection (`LocalQuickSortClassifier.predict`)
1. **Length Gate:** `< 80` normalized chars OR `< 12` tokens (`>= 2`-char alphanumerics) -> returns `other_document`, `band="insufficient"`.
2. **Lexical OOD Gate:** Counts nonzero features across TF-IDF branches (`word` in v2); `< 5` matches -> `band="low"` (`"out_of_distribution_low_vocabulary_match"`).
3. **Semantic Centroid OOD Gate:** Computes $\max_{c} (\mathbf{e}_{\text{bge}}(d)^\top \mu_c)$; if `< 0.55` (`ood_min_semantic_cosine`), forces `band="low"` (`"out_of_distribution_low_semantic_similarity"`). On RVL-CDIP invoices & forms (`6/6`), `0` false-high portfolio leaks occurred.
4. **Support Gate:** Predicted class must have `>= 3` training samples (`class_train_counts[top] >= min_class_support`).
5. **Final Banding & Routing:** `high` if $p_1 \ge 0.55$ and $\Delta p \ge 0.08$; `medium` if $p_1 \ge 0.374$ and $\Delta p \ge 0.04$; else `low`. Selected `document_type` then passes through deterministic `resolve_classification_routing()`.

### 9.9 Model Manifest Integrity, Runtime Performance & Limitations
- **`active/manifest.json` (`local-hybrid-bge-minilm-v2.0.0`):** Verified against `APP_CLASSIFIER_CONTRACT_VERSION == "1.0.0"` and `SHA-256(model.joblib) == aa303a2d...c831957` on every load (`LocalClassifierUnavailableError` on tampering/mismatch).
- **Performance & Benchmarks (Verified Across Separate Regimes):**

| Evaluation Benchmark | Scope & Sample Count | Destination Accuracy | 26-Class Accuracy | High-Conf Precision / OOD Safety |
|---|---|---|---|---|
| **Phase 4.1 Winner (`p41_e5` TF-IDF)** | Synthetic+Public Test3 (`312` docs) + `40` B2B OOD | `100.0%` (synthetic/public) | `100.0%` (LogLoss `0.0703`) | `0/40` false-high OOD |
| **Phase 4.2 Hybrid (`p42_hybrid`)** | Combined Test (`312`) + Expanded OOD (`91`) | `100.0%` (historical test) | `100.0%` (ECE `0.0983`) | **`97.80%` (`89/91`) strict `low`**, `0/91` FH |
| **Phase 4.3 Frozen Real-World** *(Old TF-IDF models)* | `77` eligible EN + `4` specimen ID + `15` RVL OOD | `49.35%–68.83%` (**FAIL** local generalization) | `28.57%–37.66%` (`0/32` resume recall) | `0.0%` false-high; `15/15` OOD safe |
| **v4 Active (`local-hybrid-bge-minilm-v2.0.0`)** | Validation (`190`) / Internal Test (`312`) | `100.0%` val / **`99.68%` test** | `96.32%` val / `92.95%` test | LogLoss `0.3838` val / `0.5375` test |
| **v4 Disjoint Real-World Eval** *(Downloaded PDFs/Scans)* | **`78` total** (`72` in-domain + `6` OOD; `56` PDF + `22` RapidOCR) | **`95.83%` (`69/72`)** in-domain (`96.15%` all `78`) | `69.44%` (fine-grained) | **`100.0%`** high-conf precision; **`6/6`** OOD safe (`0` leaks); `1,528 ms/doc` CPU |

- **Current Local ML Limitations:** (1) Predominantly English corpus (`v4_realworld_eval` had `0` Phase 4.3 cross-run because `phase4_3_realworld` field was `null` in `v4_training_benchmark.json`); (2) OCR slice accuracy is lower (`87.50%`, `14/16`) than clean embedded-text PDFs (`98.21%`, `55/56`), with `85.71%` (`12/14`) in Education due to dense marksheet scan tables; (3) Fine-grained subtype accuracy (`69.44%`) means adjacent subtypes (e.g., `grade_card` vs `semester_marksheet`) sometimes swap even when destination routing (`education`) is accurate; (4) Cold-start ONNX FastEmbed session initialization adds one-time load latency in worker startup.

---
## Chapter 10 — Gemini Integration and Hybrid AI

### 10.1 Hybrid AI Division of Responsibility (AI vs. Deterministic Code)
| Responsibility | Handled By | Source Module |
|---|---|---|
| Text extraction, OCR, EXIF transpose & resizing | Deterministic Preprocessor (`PyMuPDF`, `Pillow`, `RapidOCR` / `Tesseract`) | `app/services/document_preprocessor.py` |
| Initial classification (`provider='local_ml'`) | Calibrated Local ML (`local-hybrid-bge-minilm-v2.0.0`) | `app/services/quick_sort_classifier.py` |
| Structured multimodal classification fallback (`provider='gemini'`) | Gemini Vision REST (`generateContent`, `temperature=0.0`, `responseSchema`) | `app/services/ai_sort_provider.py` |
| Mapping `document_type` + `subcategory` -> `(document_type, category, upload_destination)` | Deterministic Taxonomy Resolver | `app/services/document_taxonomy.py` |
| Enforcing `is_verified = False` & updating `Document` | Deterministic Backend Service + DB Checks | `app/services/ai_sort_service.py` |

![Gemini Hybrid Fallback Flow](diagrams/06_gemini_fallback_flow.svg)
*Figure 10.1 — Adaptive hybrid escalation, 5-key ordered failover, cooldown circuit breaker, and offline fallback flow.*

### 10.2 Gemini API Integration, Prompts & Schema (`ai_sort_provider.py`)
- **Strict Key Isolation:** `GeminiAiSortProvider` loads `AI_SORT_GEMINI_API_KEY` (primary), `AI_SORT_GEMINI_BACKUP_API_KEY`, and `AI_SORT_GEMINI_BACKUP_API_KEYS` (up to 5 distinct slots in `.env` configuration). It *never* falls back to `AI_ANALYZER_API_KEY`. Default fallback model constant is `gemini-3.8-flash` (configured to `gemini-3.5-flash-lite` in local `.env`).
- **System Prompt & Guardrails:** `_SYSTEM_PROMPT` instructs untrusted-document prompt-injection defense, strictly forbids fabricating missing fields, mandates `is_verified=false`, explains all 26 document types, instructs `needs_more_pages=true` on cover/blank pages, and instructs `needs_review=true` if uncertain or `confidence < 0.70`.
- **Structured Response Schema (`_GEMINI_RESPONSE_SCHEMA`):** Enforces `responseMimeType: "application/json"`, `temperature: 0.0`, a 26-class `enum` on `document_type`, `subcategory`, `summary`, `confidence` (`0..1`), `uncertain_fields[]`, `needs_more_pages`, `needs_review`, `is_verified`, `extracted_metadata` (institution, organization, issuer, course_name, certificate_title, student_name, candidate_name, academic_term, degree_or_program, role_title, issue_date, duration, year, identifier, notes), and `page_evidence[]` (`page_number`, `source`, `fields`). Server code overwrites `parsed["is_verified"] = False` prior to Pydantic validation.

### 10.3 Adaptive Page Processing & Cost Optimization
- Instead of rasterizing and sending all PDF pages unconditionally (`Phase 1` baseline spent `30–50ms/page` rendering digital PDFs), `ai_sort_service.py` selects up to `3` representative pages (`select_pdf_pages_for_inspection`), inspects pages iteratively (`AI_SORT_MAX_REQUESTS_PER_DOC = 3`), and **skips `render_pages_for_vision()` whenever `text_source == "embedded_text"` and `len(extracted_text.strip()) >= 200`**. Only scanned, blank, or sparse pages get JPEG bytes attached alongside extracted OCR/embedded text. Calling stops early once `not needs_more_pages and not needs_review and (confidence is None or confidence >= 0.70)`.

### 10.4 HTTP 429 Quota Failover, Key Health Tracker & Offline Fallback
- **`_KeySlotHealthTracker`:** Tracks health in memory keyed by `(provider_scope, sha256(key)[:16])`:
  - `rejected` (`HTTP 401`/`403`) cooldown = **`600s`**
  - `rate_limit` (`HTTP 429`) cooldown = **`60s`**
  - `transient` (`HTTP 500`/`502`/`503`/`504`, `TimeoutException`, `RequestError`) cooldown = **`20s`**
  - `order_keys()` tries the last-succeeded healthy key -> other healthy keys -> cooled-down keys -> rejected keys.
- **Fail-Fast Key Rotation:** `classify_pages()` passes `fail_fast_on_429=True` and `fail_fast_on_transient=has_next`. On `429` or transient errors with remaining backup keys, the provider immediately marks the failing key in cooldown and tries the next key (`timeout = 30.0s`). Only on the last available key do transient 5xx/timeouts retry (up to `max_retries = 3` with `min(1.5, 0.25 * attempt)` backoff).
- **Global Cooldown & Graceful Exhaustion Fallback (`_finalize_fallback`):**
  - When all configured keys hit `429` (or timeout/503), `_GEMINI_COOLDOWN` activates (`AI_SORT_GEMINI_COOLDOWN_SECONDS = 60s` for `429`; `<= 30s` for `503`/timeout) so queued documents skip external HTTP hammering immediately.
  - First checks if the active v2 `local_ml` classifier produced a clean (`embedded_text` or `ocr_status == "ok"`), non-OOD `high`/`medium` prediction (`provider="local_ml"`).
  - If illegible, OOD, or legacy `is_production_sufficient=False` non-project document, persists `provider="manual_review"`, `document_type="other_document"`, `confidence=None`, `needs_review=True`, preserving `document_title`, `extracted_text_preview` (`<= 600` chars), `pages_with_text`, and `extraction_method` so the user can classify manually in `AiSortResultsReview.tsx` without stuck jobs.

### 10.5 Stage 6 Document Analyzer & Resume AI Integrations
- **Stage 6 Document Analyzer (`ai_analyzer_provider.py`, `document_analysis_service.py`):** Triggered explicitly on `/documents/{id}/analysis` using `AI_ANALYZER_API_KEY` (`AI_ANALYZER_MODEL`, default `gemini-2.5-flash`). Sends trusted bytes (`<= 10 MiB`) to extract structured subject marks (`MarksheetExtraction`) or award metadata (`CertificateExtraction`), always storing `is_verified=False` in Stage 6 columns (`DocumentAnalysis.status`, `extracted_data`).
- **Resume AI (`resume_ai_service.py`, `resume_document_extract_service.py`):** Uses `AI_ANALYZER_API_KEY` (`temperature=0.2` for rewriting/JD matching; `0.1` for Vault document extraction) grounded strictly in database records (`gather_user_resume_context()`). Document extraction (`POST /resumes/extract-documents`) cleanly falls back to regex/heuristic extraction (`_heuristic_extract`) if Gemini is unavailable.

---

## Chapter 11 — Document Storage and Security

![Document Upload, Validation, and Malware Scan Pipeline](diagrams/07_document_upload_malware_flow.svg)
*Figure 11.1 — Document upload quarantine, structural validation, ClamAV scanning, and trusted promotion lifecycle.*

### 11.1 Upload -> Quarantine -> Validation -> Scan -> Trusted Promotion
1. **Bounded Chunked Read (`read_bounded_upload`):** Streams `UploadFile` in `64 KiB` chunks enforcing `DOCUMENT_MAX_SIZE_BYTES = 10 MiB` (`413 FILE_TOO_LARGE`). Empty payloads raise `422 EMPTY_FILE`.
2. **Deep Magic-Byte & Structural Validation (`file_validation.py`):**
   - Rejects files whose header is not `%PDF-`, `\xff\xd8\xff`, or `\x89PNG\r\n\x1a\n` (`415 UNSUPPORTED_FILE_TYPE`).
   - **PDFs:** Require `%PDF-1.x` / `%PDF-2.x`, `%%EOF` within trailing 1024 bytes, structural markers (`endobj`/`xref`/`/Root`), and **block active PDF content** matching `/(?:JavaScript|JS|Launch|RichMedia|SubmitForm|ImportData|EmbeddedFiles)` (`422 UNSAFE_DOCUMENT_CONTENT`).
   - **PNGs:** Walk chunks verifying exact `CRC32`, 13-byte `IHDR` first, positive dimensions, and terminating zero-byte `IEND` at EOF.
   - **JPEGs:** Walk marker frames past `0xDA` (SOS) entropy data (handling `0x00` stuffing & `RSTn`) to `0xD9` (EOI).
3. **Quarantine Write (`document_service.py`, `storage_service.py`):** Computes SHA-256 hex digest, stores under server-generated key `quarantine/<user_id>/<doc_id>` (never trusting user filenames), and commits `Document(processing_status='pending_scan', storage_state='quarantine')`.
4. **ClamAV Malware Scan (`malware_scanner.py`):** Claims row via `FOR UPDATE SKIP LOCKED` -> `'scanning'`, reads quarantine bytes, re-verifies SHA-256 and MIME parity, and streams bytes in `32 KiB` chunks over `ClamAVScanner` binary `zINSTREAM` protocol (`TCP 3310` or Unix socket, 10s timeout). Any protocol anomaly raises `ScannerProtocolError` (fail-closed `scan_failed`, retryable up to `3` times via `POST /documents/{id}/rescan`; mock scanner is strictly forbidden in `production`/`staging`). Infected files transition to `rejected` (`malware_detected`) and delete quarantine bytes (`0027_rejected_deleted_check`).
5. **Trusted Promotion:** Clean scans call `backend.promote_object("quarantine/...", "trusted/...")` (S3 `copy_object` with `MetadataDirective="REPLACE"` + `delete_object`), commit `processing_status='ready'`, `storage_state='trusted'`, and atomically insert `DocumentReplica(provider='tigris', status='pending')` if Tigris is configured.

### 11.2 Dual-Cloud Storage Abstraction, Key Policy & SHA-256 Integrity
- **`StorageBackend` (`app/services/storage_service.py`):** Uniform interface implemented by `S3CompatibleStorage` (`boto3` `s3v4`, cached clients per config) and `LocalFilesystemStorage` (atomic temp-file + `os.fsync()` + `0o640` permissions + `os.replace()`, strict symlink/path-traversal `relative_to` check).
- **Primary vs. Replica Routing (`resolve_document_storage`):** Authoritative reads strictly resolve `doc.primary_provider` (`"b2"`, `"local"`, or `"s3"`). Reads **never silently fall back to Tigris** (preventing split-brain stale reads; disaster recovery requires explicit audited restoration).
- **Why S3 ETags Must NOT Be Treated as SHA-256 Checksums:** `StorageObjectMetadata` explicitly warns `etag is provider metadata, not SHA-256`. S3/B2/Tigris `ETag` headers are typically MD5 digests for single-part puts or `<md5>-<part_count>` multipart hashes (`-N`), neither of which guarantees cryptographic SHA-256 end-to-end equivalence. Instead, `compute_object_sha256_and_size()` in `storage_service.py` streams `iter_chunks()` through `hashlib.sha256()` directly on upload, scan re-check, Tigris replication read-back, B2 migration (`scripts/migrate_local_to_b2.py`), and DR restore (`scripts/recover_from_tigris.py`).

### 11.3 Replication Queue, Soft-Delete Retention & Disaster Recovery
![Dual-Cloud Replication, Retention Purge & Recovery Flow](diagrams/08_storage_replication_purge_flow.svg)
*Figure 11.2 — Asynchronous B2-to-Tigris replication, 30-day soft-delete retention purge, and audited Tigris-to-B2 disaster recovery.*

- **Tigris Replication (`app/worker.py`, `replication_service.py`):** Claims `'pending'`/`'retrying'` `DocumentReplica` rows (`FOR UPDATE SKIP LOCKED`, recovering locks stale `> 300s`), streams B2 -> Tigris, verifies SHA-256 + byte length via read-back stream from Tigris, and retries mismatches/errors with bounded backoff $\min(900,\, 15 \cdot 2^{\text{attempt}-1})$ seconds up to `5` attempts.
- **Deletion Retention & Permanent Purge:** Soft deletion enforces `409 DOCUMENT_IN_USE` if linked unless `?force=true`, transitions to `is_deleted=True`, `storage_state='pending_delete'`, `purge_after = now + 30d`, sets completed replicas `'retained'`, and cancels pending AI Sort items. After `purge_after`, `process_expired_document_purges()` deletes objects from B2 & Tigris, verifies `head_object().exists == False` on both, deletes the `Document` row, and purges inactive `User` rows once `remaining_docs == 0`.
- **Audited Recovery (`scripts/recover_from_tigris.py`, `storage_recovery_service.py`):** Requires `--operator` attribution, aborts (`409 PRIMARY_OBJECT_HEALTHY`) if primary B2 already matches `doc.sha256`, verifies Tigris replica SHA-256, streams Tigris -> B2, re-verifies B2 SHA-256, and logs an immutable `StorageRecoveryEvent`.

---

## Chapter 12 — Security and Privacy

![Authentication, OAuth PKCE & Private Sharing Security Flows](diagrams/09_auth_oauth_sharing_flow.svg)
*Figure 12.1 — Credential rotation, 3-phase PKCE OAuth, re-authentication gates, private share links, and public portfolio privacy.*

| Security Domain | Implemented Mechanism & Code Citation |
|---|---|
| **Password Security** | `Argon2id` (`argon2-cffi`), 12–128 char policy excluding email/whitespace, `DUMMY_PASSWORD_HASH` timing mitigation on unknown-email login (`app/core/security.py`, `auth_service.py`) |
| **Token & CSRF Storage** | Frontend stores short-lived (15m) HS256 Access JWT **only in JS memory** (`tokenStore` in `src/services/http.ts`); web Refresh Token lives in `HttpOnly` cookie (`SameSite=Lax`/`None`) paired with double-submit `X-CSRF-Token` (`f360_csrf`) + strict `Origin` header check (`CORS_ORIGINS` exact match) |
| **Refresh Family Reuse Detection** | Single-use SHA-256 hashed sessions sharing `family_id`; replaying an already-rotated token revokes the entire `family_id` (`REFRESH_TOKEN_REUSE_DETECTED`), forcing re-login (`auth_service.py`) |
| **3-Phase OAuth & PKCE** | Encrypted PKCE verifier (`v1:` AES-256-GCM with AAD `provider:state_hash`) scrubbed immediately to `'[CONSUMED]'` on callback; outbound JWKS/token HTTP runs outside DB transactions (`ensure_no_open_db_transaction`); zero email-only auto-merge across providers; 60s single-use `OAuthExchangeCode` bound to cookie + challenge; RS256 Google keys `>= 2048` bits (`oauth_service.py`, `oauth_providers.py`) |
| **Re-Authentication Gate** | Immutable `auth_time` propagated across refresh tokens; changing email, disconnecting OAuth, or deleting accounts requires password OR OAuth fresh login (`<= 300s` since `auth_time`, else `403 REAUTHENTICATION_REQUIRED`) (`account_service.py`) |
| **User Isolation (IDOR Guard)** | Every workspace DB query (`documents`, `educations`, `projects`, `skills`, `certificates`, `achievements`, `experiences`, `resumes`, `share_links`, `ai_sort_jobs`, `ai-sort/confirm`) filters by `user_id == current_user.id` and returns `404` across users |
| **Private Document Access** | Unscanned/quarantined/deleted docs fail closed (`403`/`404`). S3/B2 presigned URLs expire in `300s` with `ResponseCacheControl: private, no-store` & sanitized RFC 6266 `Content-Disposition`. Local URLs & private project/avatar images use scoped HMAC-SHA256 tokens (`generate_local_content_token` / `generate_scoped_content_token`) |
| **Public Profile & QR Privacy** | `PublicProfilePage` & `/api/v1/public/profiles/{slug}` omit `date_of_birth`, private contact fields unless toggled on, `interests`, all CGPA/SGPA scores (`show_result_publicly` / `Academics`), and all `marksheet` documents; owner views, loopback hosts, and prefetch headers never inflate view stats (`public.py`, `sharing_service.py`, `PublicProfilePage.tsx`) |
| **Share Link Token Security** | Opaque 32-byte token hashed via SHA-256 (`token_hash`) for lookup + encrypted via AES-256-GCM (`token_ciphertext`, AAD `share_link:{uid}:{prefix}`) for owner re-copy; viewer endpoints enforce `expires_at`, `revoked_at`, owner `is_active`, item membership, and `allow_download` |
| **AI Verification Guard** | AI Sort (`local_ml`, `gemini`, `manual_review`), Stage 6 Document Analyzer, and Resume AI enforce `is_verified = False`; AI outputs never auto-issue credentials or override confirmed Vault data without explicit user `POST /ai-sort/confirm` |
| **Log & Error Redaction** | Global exception handler scrubs 5xx stack traces & validation `input` echoes; `SecurityFilter` redacts Bearer tokens, cookies, API keys, JWTs, DB URLs, and SQL strings (`exceptions.py`, `logging.py`) |

---

## Chapter 13 — Testing and Reliability

Folio360 distinguishes clearly between **offline unit suites**, **PostgreSQL DB/migration suites**, **mocked API/fallback tests**, **ML evaluation benchmarks**, and **live authenticated browser runs**.

### 13.1 Backend Test Inventory (`76` Files in `backend/Folio360_backend/tests/`)
- **45 Unit & Offline Files** (no live Postgres needed): Cover config/URI validation, security/crypto, rate limiting (LRU & Redis circuit breaker), magic-byte validation, ClamAV protocol mock, B2/Tigris `boto3` mocks, taxonomy routing, preprocessor PDF/image edge cases, hybrid ML integrity/OOD gates, Gemini 5-key rotation/cooldown/fallback, AI Sort routes/worker attempt fencing, auth/OAuth/PKCE, sharing/analytics privacy helpers, resume schemas, and ASGI3/CSP/CORS boundary enforcement.
  - **Verified Complete Unit Run (`pytest -m "not db and not migration"` after `document_preprocessor.py` `ImportError` fix):** **`684 passed, 1 skipped, 0 failed, 0 errors`** (`226` `@pytest.mark.db` / `migration` tests cleanly deselected when running without `TEST_DATABASE_URL`). *(Note: the 1 skipped case is a POSIX file-permission check skipped on Windows.)*
- **30 PostgreSQL DB Integration Files (`*_db.py`, `test_auth_flows.py`, `test_password_flows.py`, `test_user_model.py`):** Exercise real PostgreSQL constraints, concurrent `SKIP LOCKED` claims, OAuth transaction isolation, split-role privileges, and retention purge flows against isolated `db_test` (`127.0.0.1:5434` / `TEST_DATABASE_URL`). *(Not re-executed as a bulk DB suite in the final offline pass after `0031` merge; individual isolated `0029` migration upgrade/downgrade tests passed earlier on disposable DB.)*
- **1 Migration Suite (`test_migrations.py`):** Full `0001 -> head` upgrade, populated-row survival, schema/constraint/index inspection, and downgrade verification (`updated for 0031_taxonomy_destinations`). Additionally `alembic heads` verified single head `0031_taxonomy_destinations (head)`, and offline DDL generation `--sql` verified `0030 -> 0031 -> 0030`.

### 13.2 Frontend Automated Suite (`17` Files in `src/__tests__/`)
- Executed via `npx vitest run` (jsdom + Testing Library + mocked `fetch`/service spies) alongside `npx tsc --noEmit` and `npm run build`:
  - **`npx tsc --noEmit`:** **PASS (`0` errors)**
  - **`npx vitest run`:** **PASS (`17` test files, `91/91` tests passing)** — including `aiSortFlow.test.tsx` (16/16 covering pagination, abort, retry, popdown notification, 3-field correction, manual quota fallback), `authSecurity.test.tsx` (5/5), `publicProfileAndUrlSecurity.test.tsx` (13/13), `documentCategoryDisplay.test.tsx` (3/3), `resumeQualityScoring.test.tsx` (10/10), `resumeStudio.test.tsx` (7/7), `profilePortfolioLinks.test.tsx` (3/3), `navbarNotifications.test.tsx` (2/2), `sharingAndQr.test.tsx` (3/3).
  - **`npm run build`:** **PASS (Vite 8 build in `2.15s`)**.

### 13.3 Controlled Mocked Quota Tests vs. Live Application Browser Runs
- **Quota Exhaustion (Controlled Mocks Only — Never Burning Live Keys):** `test_phase45_quota_resilient_fallback.py` (backend pytest) and `aiSortFlow.test.tsx` verify simulated primary `429` -> single backup failover, backup `429` / timeout / `503` cooldown without retry loops, local `v2` fallback eligibility (`test_phase46_local_quick_sort_offline_fallback.py`), and `manual_review` UI rendering (`data-testid="ai-sort-manual-fallback-banner"`).
- **Live Authenticated Browser Acceptance (`http://127.0.0.1:5173` -> FastAPI `:8000` -> `folio360_dev` `0031` -> Backblaze B2):**
  1. *Quick Sort Live E2E (`quick_sort_final_browser_acceptance_report.md`):* Uploaded 3 synthetic PDFs (`resume`, `marksheet`, `certificate`) in one batch -> B2 storage -> AI Sort worker -> Gemini classification (`0.980` confidence) -> edited all 3 fields -> `POST /ai-sort/confirm` (`200 OK`) -> reload & destination routing verified with `is_verified=False`.
  2. *Full 15-Module Live Audit (Post-Merge & Mobile Upgrade):* Audited all 15 desktop routes + modals + `390×844` mobile bottom nav & bottom sheets with **`0` console errors, `0` page errors, `0` HTTP `5xx` errors, and `0` horizontal scroll overflow** (`horizontalScrollDeltaX === 0`). (Logged 1 non-blocking pre-existing `404` on `GET /api/v1/profile/me/completeness` inside `/workspace/profile`, handled cleanly by frontend fallback.)

### 13.4 Untested / Partially Verified Production Scenarios
- **ClamAV Live Malware EICAR Scan & Live Tigris Failover in Local Windows Dev:** Local dev runs with `MALWARE_SCANNER_BACKEND=mock`; live `clamd` TCP scans and full Tigris object-loss recovery were verified via unit mocks and `test_phase3_dual_cloud_storage_unit.py` rather than live `clamav:stable` Docker run during the final merge pass.
- **Google/GitHub OAuth Live Remote Callback After Final Merge:** OAuth 3-phase flow is covered extensively by unit/DB suites (`test_oauth_stage3c1..c7`) and earlier browser tests, while live Google/GitHub credential redirects depend on provider portal callback settings.
- **Redis Multi-Worker Rate Limiting Under Distributed Load:** Redis Lua atomic script and 10s fallback circuit breaker are unit-verified (`test_rate_limit_shared_unit.py`), not benchmarked under multi-container load testing.

---
## Chapter 14 — Deployment and Configuration

### 14.1 Local Development Startup (4 Coordinating Processes)
1. **PostgreSQL 17 (`127.0.0.1:5433`):** Started via `docker compose up -d db` (using `docker/postgres/init-least-privilege.sh` to create `folio360_dev_migrator` DDL owner and `folio360_dev_app` DML role under SCRAM-SHA-256). Migrations apply cleanly using `MIGRATION_DATABASE_URL` (`alembic upgrade head` -> `0031_taxonomy_destinations`).
2. **FastAPI Backend (`127.0.0.1:8000`):** From `backend/Folio360_backend/`:
   ```powershell
   .\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000
   ```
   *(Or production runner: `python -m app.server --host 0.0.0.0 --port 8000` via `VerifiedUvicornConfig`.)*
3. **AI Sort Worker (`app.ai_sort_worker`):**
   ```powershell
   .\.venv\Scripts\python.exe -m app.ai_sort_worker
   ```
4. **Storage Replication & Purge Worker (`app.worker` — optional in local dev unless testing Tigris sync/30d purge):**
   ```powershell
   .\.venv\Scripts\python.exe -m app.worker
   ```
5. **Frontend Dev Server (`127.0.0.1:5173`):** From `frontend/Folio360_frontend/`:
   ```powershell
   npm run dev -- --host 127.0.0.1 --port 5173
   ```
   Vite proxies `/api/*` requests directly to `http://localhost:8000` (`vite.config.ts`). Production SPA compilation runs `npm run build` (`tsc --noEmit && vite build`), outputting static assets to `frontend/Folio360_frontend/dist/`.

### 14.2 Containerized Docker Architecture (`Dockerfile` & `docker-compose.yml`)
- **Unified Full-Stack Container (`/Dockerfile`):** Multi-stage build using `node:22-alpine` (compiles React SPA with `VITE_USE_MOCKS=false`) and `python:3.13-slim` (installs `tesseract-ocr`, `requirements.txt`, UID `1000` non-root `appuser`, copies `dist/` to `/app/frontend_dist` with `FRONTEND_DIST_DIR=/app/frontend_dist`). Note: because `requirements.txt` pins `uvloop==0.23.0; sys_platform != "win32"`, Linux Docker containers automatically use `uvloop` without breaking Windows local dev.
- **Compose Services & Optional Profiles:**
  - Core stack: `db` (`postgres:17`), `migrator` (`alembic upgrade head`), `web` (`app.server`, exposes `127.0.0.1:8000`), `storage_worker` (`app.worker`), `ai_sort_worker` (`app.ai_sort_worker`).
  - Optional `--profile security` / `--profile clamav`: adds `clamd` (`clamav/clamav:stable`, internal port `3310`, `clamdcheck.sh`).
  - Optional `--profile redis` / `--profile multiworker`: adds `redis` (`redis:7-alpine`) for shared multi-worker rate limiting.
  - Test DB (`backend/Folio360_backend/docker-compose.yml`): `db_test` (`postgres:17` on `tmpfs`, port `5434`) + `test` profile service.

### 14.3 Safe Environment Variable Categories (No Real Secrets Printed)
*(Templates live in `backend/Folio360_backend/.env.example` and `frontend/Folio360_frontend/.env.example`; real `.env` files are strictly gitignored.)*
- **Database & Pool:** `DATABASE_URL` (app DML role), `MIGRATION_DATABASE_URL` (DDL migrator only), `DB_POOL_SIZE`, `DB_MAX_OVERFLOW`, `DB_READINESS_MAX_CONCURRENCY`.
- **Auth, CSRF & OAuth:** `JWT_SECRET_KEY` (`>= 32` chars in prod), `COOKIE_DEPLOYMENT_MODE` (`same_site` vs `cross_site`), `OAUTH_PKCE_ENCRYPTION_KEY` (canonical 32-byte URL-safe Base64), `GOOGLE_CLIENT_ID/SECRET`, `GITHUB_CLIENT_ID/SECRET`, `GITHUB_PORTFOLIO_CLIENT_ID/SECRET`, `SMTP_*`.
- **Dual-Cloud Storage & Scan:** `DOCUMENT_SIGNING_SECRET`, `B2_ENDPOINT_URL`/`B2_BUCKET_NAME`/`B2_*`, `TIGRIS_ENDPOINT_URL`/`TIGRIS_BUCKET_NAME`/`TIGRIS_*`, `MALWARE_SCANNER_BACKEND` (`clamav` in prod), `DOCUMENT_DELETE_RETENTION_DAYS` (`30`).
- **AI Isolation & Tuning:** `AI_ANALYZER_PROVIDER`, `AI_ANALYZER_API_KEY`, `AI_ANALYZER_MODEL`; isolated `AI_SORT_PROVIDER`, `AI_SORT_GEMINI_API_KEY`, `AI_SORT_GEMINI_BACKUP_API_KEY`, `AI_SORT_GEMINI_BACKUP_API_KEYS`, `AI_SORT_GEMINI_MODEL`, `AI_SORT_TIMEOUT_SECONDS`, `AI_SORT_MAX_RETRIES`, `AI_SORT_IMAGE_MAX_DIM_PX`, `AI_SORT_IMAGE_JPEG_QUALITY`.
- **Production Boot Fail-Closed Validation (`Settings.validate_runtime_requirements()`):** Refuses startup if `ENVIRONMENT in {"production", "staging"}` has `DEBUG=True`, `DB_ECHO=True`, weak `JWT_SECRET_KEY`, missing B2 credentials, partial Tigris keys, `MALWARE_SCANNER_BACKEND="mock"`, `mock` AI providers, insecure cookies, wildcard proxy trust, or missing Redis when `workers > 1`.

### 14.4 Health Probes
- **Liveness:** `GET /api/v1/health` -> HTTP `200 {"status":"ok"}`.
- **DB Readiness:** `GET /api/v1/health/ready` -> acquires 2-permit semaphore -> `SET LOCAL statement_timeout = 1000` + `SELECT 1` on `NullPool` readiness engine -> `200 {"status":"ready"}` or `503`.
- **Worker Healthchecks:** `python -m app.worker --healthcheck` and `python -m app.ai_sort_worker --healthcheck` exit `0` only if their temporary heartbeat timestamp is `<= 60.0s` old.

---

## Chapter 15 — Engineering Decisions and Trade-offs

1. **Dual-Worker PostgreSQL `FOR UPDATE SKIP LOCKED` Queue vs. Celery / RabbitMQ:**
   - *Choice:* Pure PostgreSQL job tables (`ai_sort_jobs`/`ai_sort_job_items`, `document_replicas`) claimed with `SKIP LOCKED`, attempt fencing, and dedicated Python worker loops (`app.worker` & `app.ai_sort_worker`).
   - *Trade-off:* Eliminates broker infrastructure, broker/DB dual-write inconsistencies, and starvation of storage replication by slow Gemini vision calls, while making worker-health checks trivial. Scaling beyond tens of thousands of jobs/minute later would warrant partitioning or a dedicated stream broker.
2. **Synchronous SQLAlchemy + psycopg3 vs. Async SQLAlchemy (`asyncpg`):**
   - *Choice:* Sync SQLAlchemy sessions (`get_db`, explicit commit before outbound HTTP/S3 calls).
   - *Trade-off:* Deterministic locking (`FOR UPDATE`), explicit `ensure_no_open_db_transaction()` guards during OAuth, and simple PyMuPDF/scikit-learn CPU integration without async event-loop blocking hazards; trades single-process coroutine concurrency for thread-pool scaling (`--workers`).
3. **Hybrid CPU ML (`BGE-Small` + `MiniLM-L6` + `LogisticRegression`) vs. LayoutLMv3/PyTorch or Gemini-Only:**
   - *Choice:* Lightweight FastEmbed ONNX (`fastembed`) + RapidOCR ONNX + `scikit-learn` (`300 KB` `model.joblib`, zero PyTorch dependencies) paired with Gemini multimodal fallback.
   - *Trade-off:* Avoids multi-GB GPU/PyTorch images and stops token burn / `429` failures on routine digital PDFs, while keeping Vision LLM understanding for ambiguous scans.
4. **Canonical 3-Field Taxonomy (`document_type` / `category` / `upload_destination`) + Human Gate:**
   - *Choice:* Never conflate what a document *is* with where it lives, and never auto-verify credentials.
   - *Trade-off:* Adds one explicit confirmation click in `AiSortResultsReview`, eliminating silent misfiling and compliance/liability risks of fake "verified" AI claims.
5. **Streaming SHA-256 Computation vs. Trusting S3 ETag:**
   - *Choice:* Dedicated streaming SHA-256 read-back verification across B2, Tigris, migration, and recovery scripts.
   - *Trade-off:* Costs double network bandwidth during Tigris replication and recovery, but guarantees bit-exact integrity regardless of S3 multipart chunking or provider ETag semantics.
6. **Client-Side In-Memory JWT + Browser PDF/DOCX/QR Engines:**
   - *Choice:* Zero JWT persistence in `localStorage`; `pdfjs-dist`, pure-TS QR matrix generator, and pure-TS `.docx` builder run on client.
   - *Trade-off:* Eliminates XSS token exfiltration and heavy server headless-Chrome dependencies; however, browser refresh hits `/auth/refresh` once on mount, and resume PDF export relies on browser Print-to-PDF window (`window.print()`).

### Discrepancies & Technical Debt Observed in Codebase
- **Missing `/api/v1/profile/me/completeness` Route:** `ProfilePage.tsx` calls `profileService.getCompleteness()`, which returns `HTTP 404 Not Found` because completeness is served via `GET /api/v1/analytics/dashboard` (`ProfilePage` catches `.catch(() => null)` safely and falls back to dashboard percentage).
- **Orphaned Frontend Modules:** `ModuleScaffoldPage.tsx`, `DocumentAnalysisModal.tsx` (Stage 6 standalone UI), and `services/api/academics.service.ts` remain in `src/` with zero active callers (CGPA/SGPA was intentionally excluded from the Education/Resume UI).
- **Stage 2/4 Historical Mock Gap (`mockAdapter.ts`):** Dev `VITE_USE_MOCKS=true` mode does not implement `/ai-sort/*`, `/account/*`, `/sharing/access/:token`, or `/skills`/`/certificates`/`/experience` mutations (`404`).
- **Stale Project Markdown Docs & `requirements.in` Drift:** `frontend/Folio360_frontend/README.md` still references `motion/react` (not in `package.json`) and old mock defaults; `requirements.txt` pins Quick Sort ML packages (`fastembed`, `rapidocr-onnxruntime`, `scikit-learn`, `scipy`, `numpy`, `joblib`) not yet mirrored in `requirements.in`.
- **Minor UI/UX Polish Items:** Directly uploaded certificate cards and `AiSortPage` post-reload `<select>` initialization had minor cosmetic edge cases logged in browser acceptance (`formatCredentialDate` ISO fix was applied cleanly for Certificates; post-reload `<select>` default vs `confirmed_*` UX enhancement in `AiSortPage` remains open). Also Alembic migrations `0010`–`0014`, `0019`, and `0020` carry explicit `ck_<table>_` strings that produce double-prefixed constraint names cleanly ignored by runtime models.

---

## Chapter 16 — Known Limitations and Future Improvements

### Classification of Current Feature Maturity

| Status Category | Components & Honest Scope |
|---|---|
| **1. Fully Implemented** | Auth + Refresh Family Rotation + Session Revocation; 3-Phase Google/GitHub OAuth PKCE; Account Export & Deletion Scheduling; Profile Onboarding + Links + Interests + Private/Public Controls; Education + Documents (`destination=education`); Projects + Image Gallery + GitHub Import; Skills + Catalog/AI Import + Gap Analysis; Certificates + Achievements + PDF/Image Thumbnails; Experience Timeline; Document Vault + Magic-Byte/PDF Active-Script Blocking + Quarantine->Trusted Promotion; Dual-Cloud B2/Tigris Config & Sync/Recovery Code; Quick Sort Backend Queue (`FOR UPDATE SKIP LOCKED`, attempt fencing, 26-class taxonomy, 5-key Gemini failover, offline local ML `v2.0.0`, quota-resilient manual fallback, 3-field confirmation); Resume Studio (6 templates, live A4 inline canvas, Undo/Redo, AI Assist, JD Match, Quality Engine, `.docx`/Print PDF); Public Profiles + Client QR + Expiring Revocable Share Links; Responsive Mobile Bottom Nav & Bottom Sheets. |
| **2. Implemented But Not Comprehensively Validated Live Recently** | Live ClamAV EICAR scanning in Docker `clamd` profile (verified in unit/stage5 suites; local dev uses `MALWARE_SCANNER_BACKEND=mock`); Live multi-worker Redis rate limiting (`test_rate_limit_shared_unit.py` verified via unit/Lua logic); Live Tigris disaster-recovery object loss simulation (`storage_recovery_service.py` verified via `boto3` mocks + recovery tests); Live Google/GitHub OAuth redirect after the latest mobile/Quick Sort merge; Bulk PostgreSQL `@pytest.mark.db` execution (`30` files) after `0031` merge (`folio360_dev` itself was safely migrated and exercised live). |
| **3. Partially Implemented** | Profile completeness endpoint parity (`/profile/me/completeness` frontend call falls back to dashboard summary due to 404); Dev Mock Mode (`mockAdapter.ts` lacks AI Sort, Settings, and Share Bundle endpoints); Fine-grained 26-class offline subtype accuracy (`69.44%` subtype vs `95.83%` real-world 4-destination accuracy; non-English / dense OCR table scans lower at `85.7%–87.5%`). |
| **4. Planned / Not Implemented** | Cryptographic issuer verification (e.g., university digital signatures, DigiLocker, OpenBadges/Verifiable Credentials); Real-time collaborative editing; Multi-tenant / recruiter seat management; Server-side Headless Chrome PDF binary generation inside `POST /resumes/{id}/generate-pdf`; Unified UI for Stage 6 marksheet subject-table editing (`DocumentAnalysisModal.tsx` exists unused). |

---
## Chapter 17 — Hackathon Judge Question Bank (60 Questions)

All answers below reflect actual code implemented in this repository so developers can answer judge questions accurately without bluffing.

### Section A — Project & Architecture (Q1–Q15)

**Q1. Why did you choose this architecture instead of a monolith or serverless-only design?**  
Folio360 separates concerns cleanly into an ASGI3 FastAPI API server, a React 19 SPA, and two dedicated PostgreSQL-backed background workers (`app.worker` for storage replication/purges and `app.ai_sort_worker` for OCR/ML/Gemini jobs). Fast web requests (dashboard, CRUD, signed URLs) never block on 15-second OCR scans, multi-megabyte Tigris streams, or Gemini calls, yet we don't pay the operational overhead of Kubernetes + Celery + RabbitMQ because PostgreSQL `FOR UPDATE SKIP LOCKED` handles durable queuing transactionally.

**Q2. Why run two separate background workers (`app.worker` and `app.ai_sort_worker`) instead of one?**  
To enforce bulkhead isolation. Slow AI inference or Gemini HTTP rate limits must never starve Tigris backup replication or 30-day soft-delete compliance purges (`app.worker`). Conversely, streaming a 10 MiB document across clouds shouldn't delay a quick 0.4s-polled Quick Sort job. Both workers expose independent `--healthcheck` heartbeat probes.

**Q3. Why synchronous SQLAlchemy with `psycopg3` rather than async SQLAlchemy (`asyncpg`)?**  
Our critical flows rely heavily on deterministic pessimistic locks (`FOR UPDATE SKIP LOCKED`), explicit transaction boundaries (`ensure_no_open_db_transaction()` in OAuth), and synchronous CPU libraries (`pymupdf`, `scikit-learn`, `fastembed`, `boto3`). Synchronous sessions keep transaction lifetimes explicit and eliminate accidental event-loop blocking, while horizontal capacity scales cleanly via Uvicorn `--workers`.

**Q4. How do you ensure a document is stored only once while showing up across Vault, Education, Certificates, and Experience?**  
`documents` stores a single canonical row and one physical object key (`trusted/<user_id>/<doc_id>`). We decoupled `category` (6 Vault categories) from `upload_destination` (`education`, `certificates`, `experience`, `document_vault`). Category sections query/filter by `upload_destination`, while Document Vault retrieves all owned active records — zero duplicate DB rows or S3 copies are created.

**Q5. How do the frontend and backend stay decoupled yet single-origin in deployment?**  
In local dev, Vite serves `:5173` and proxies `/api` to `:8000` (`vite.config.ts`). In Docker production (`/Dockerfile`), `npm run build` compiles React into `/app/frontend_dist`, and `app/main.py` mounts `/assets` + SPA HTML fallback excluding `/api*`, `/docs`, and `/openapi.json`. That gives single-origin cookies (`SameSite=Lax`) without a separate Nginx container if not desired.

**Q6. What is the difference between Stage 6 Document Analysis and Quick Sort on `DocumentAnalysis`?**  
Stage 6 (`POST /documents/{id}/analysis`) uses `AI_ANALYZER_API_KEY` (`gemini-2.5-flash`) to deep-extract structured subject tables or awards into `status`/`extracted_data`. Quick Sort writes to isolated `ai_sort_*`, `suggested_*`, and `confirmed_*` columns (`0026_ai_sort_analysis_isolation`) for batch classification and routing. Neither overwrites the other.

**Q7. Why build an in-browser Resume Studio (A4 canvas + `.docx` ZIP builder) instead of server-side PDF rendering?**  
Server-side Chromium/LaTeX adds heavy container bloat, slow latency, and SSRF surface when rendering user input. By building a calibrated `794x1123` A4 CSS print engine + pure TypeScript OpenXML STORE-mode `.docx` builder (`resumeExport.ts`), exports happen instantaneously client-side with zero server CPU cost — while `POST /resumes/{id}/generate-pdf` records export timestamps cleanly.

**Q8. Why does `Folio360FastAPI` wrap FastAPI and `VerifiedUvicornConfig` wrap Uvicorn (`app/server.py`)?**  
In production security audits, naive Uvicorn deployments often accidentally run ASGI2 adapters, trust wildcard `X-Forwarded-For: *` headers, or boot without lifespan hooks. `Folio360FastAPI` + `VerifiedUvicornConfig` assert ASGI3, `lifespan="on"`, exact CIDR/IP `TRUSTED_PROXY_IPS`, and Redis-backed rate limiting when multi-worker mode is active, failing closed on misconfiguration.

**Q9. How does frontend state stay synchronized across Workspace tabs during background mass uploads?**  
`AiSortNotificationContext` wraps the entire `<Outlet>` inside `WorkspaceLayout` and runs upload + scan polling + job polling globally. Whenever jobs progress or finish, it increments `batchVersion` and invokes `onDashboardRefresh()`. `documentsService` mutations also dispatch a custom `'folio360:dashboard-invalidate'` DOM event so Overview, Vault, Education, Certificates, and Experience update consistently.

**Q10. How did you handle mobile responsiveness without rewriting a separate mobile app?**  
We implemented `useIsMobileViewport()` (`max-width: 1023px`) to swap the desktop sidebar for a 5-tab mobile bottom quick-navigation bar + slide-over 10-section drawer, converted modals (`DocumentUploadModal`, `DocumentDetailsModal`) into thumb-friendly `92dvh` mobile bottom sheets, switched filter rows to scroll strips (`.f360-scroll-x`), pinned Upload/Progress above Vault selection on mobile Quick Sort, and forced `16px` touch input fonts to stop iOS Safari focus zoom.

**Q11. Why does the Explore / Public Profile fetch start before authentication finishes?**  
Verified in `stage2aPerformance.test.tsx`, `PublicProfilePage` immediately triggers `GET /api/v1/public/profiles/{slug}` while `AuthContext` is still restoring sessions (`isInitializing`) so visitors don't wait for `/auth/refresh` waterfalls — and once auth settles, it reconciles `is_owner` controls cleanly without flashing a false 404 for owners previewing private profiles.

**Q12. How do you guarantee Resume AI does not invent degrees, jobs, or skills?**  
`resume_ai_service.py` calls `gather_user_resume_context()` from PostgreSQL, only passes structured verified/owned database items into prompts, and reconstructs final `ResumeContentPayload` strictly by authorized item IDs from the DB (`allowed_ids`). In `suggest_skills`, undocumented inferred skills are separated strictly into `inferred_skills` vs `documented_skills`.

**Q13. Why build a zero-dependency TypeScript QR generator (`qrGenerator.ts`) on the client?**  
Every public profile URL (`https://folio360.in/@slug`) and vCard payload is already known client-side. Computing the QR matrix purely in TypeScript outputs crisp SVG and downloadable PNG assets instantaneously with zero backend storage or network round-trips.

**Q14. What happens if React's `StrictMode` mounts twice or a user clicks away mid-search?**  
Our `AiSortPage` search debounces input cleanly and binds an `AbortController` to API calls via `signal` forwarding in `httpClient`. Unmounting aborts polling timers and in-flight requests cleanly (verified in `aiSortFlow.test.tsx`).

**Q15. What are the biggest architectural limitations today?**  
First, `GET /api/v1/profile/me/completeness` is still requested by `ProfilePage` despite completeness moving into `GET /analytics/dashboard` (returns 404 caught gracefully). Second, resume PDF binary generation relies on client print rather than server-rendered PDFs. Third, `mockAdapter.ts` only covers partial Stage 1/2 endpoints.

---

### Section B — AI/ML & Quick Sort (Q16–Q30)

**Q16. Why use BOTH a local ML classifier and Gemini instead of relying only on Gemini?**  
Relying solely on Gemini caused 8–10 second per-document latency, consumed excessive tokens on routine digital PDFs, and risked complete downtime when free-tier `HTTP 429` quotas hit. Our hybrid pipeline classifies clean digital and scanned documents locally (`local-hybrid-bge-minilm-v2.0.0`) with zero API calls when confident, reserving Gemini Vision (`<= 5` rotating keys) for low-confidence, ambiguous, or multi-modal visual edge cases.

**Q17. How do you prevent AI hallucinations in document classification and credential verification?**  
Two structural layers prevent hallucination from corrupting user data: (1) Gemini is constrained via `responseSchema` to our exact 26-class `document_type` enum and `temperature=0.0`, and invalid/missing values pass through deterministic `resolve_classification_routing()` falling back to `other_document` -> `document_vault`; (2) `is_verified` is hardcoded to `False` server-side in both `ai_sort_provider.py` and `ai_sort_service.py`, and Vault metadata never updates until the user clicks `POST /ai-sort/confirm`.

**Q18. How does TF-IDF work mathematically, and what role does it still play in v2?**  
TF-IDF computes normalized products of sublinear term frequency ($1 + \ln \text{count}(t, d)$) and smoothed inverse document frequency ($\ln((1+N)/(1+\text{df}(t))) + 1$). In our `local-hybrid-bge-minilm-v2.0.0` FeatureUnion, `word` TF-IDF (`min_df=2`, `(1,2)`-gram) has `lexical_weight = 0.0` so brittle n-gram surface tokens don't overfit synthetic phrasing — while `LocalQuickSortClassifier.predict()` still inspects `nonzero_features < 5` as a fast lexical OOD filter before trusting dense embeddings.

**Q19. Why Logistic Regression over PyTorch, LayoutLMv3, or Random Forests?**  
Multinomial Logistic Regression over compact dense embeddings (`384`-d BGE-Small + `20`-d MiniLM cross-encoder cluster similarities) trains in seconds, consumes `~300 KB` in `model.joblib`, avoids multi-GB PyTorch/CUDA runtime containers, produces smooth linear log-odds that calibrate reliably via Platt sigmoid scaling, and rejects out-of-distribution inputs cleanly when paired with centroid cosine gating (`>= 0.55`).

**Q20. Explain the 10-cluster Cross-Encoder (`FastEmbedCrossEncoderTransformer`) and why it bumped real-world accuracy so much.**  
Bi-encoders embed document and class separately, sometimes missing nuanced semantic differences like an *internship completion letter* vs *university degree*. Our cross-encoder (`Xenova/ms-marco-MiniLM-L-6-v2`) attends token-by-token across `document` + `10` carefully crafted semantic prototype queries (marksheet, transcript, degree, course cert, workshop cert, internship, employment, resume, report, invoice/OOD) and feeds both $\sigma(\text{clip}(s))$ and $\text{softmax}(s)$ (`20` features, weight `2.0`) into Logistic Regression. Jumping from BGE-only (`< 95%` real-world) to BGE+MiniLM cross-encoder raised real-world in-domain destination routing to **`95.83%` (`69/72`)**.

**Q21. Distinguish Model Probability, Calibrated Confidence, Prediction Margin, and Reliability.**  
Raw model probability is the linear estimator's softmax score; Calibrated Confidence (`top_prob`, `>= 0.55` high / `>= 0.374` medium) is the average of 3 `StratifiedGroupKFold` Platt sigmoid calibrators; Prediction Margin (`top_prob - second_prob`, `>= 0.08` high / `>= 0.04` medium) ensures there's a decisive gap over the runner-up class; and Reliability is empirical accuracy — in `v4_realworld_eval`, `high`-band destination precision was `100.0%` whereas raw 26-class subtype accuracy across all predictions was `69.44%`.

**Q22. Is the local classifier actually accurate on real-world documents vs. synthetic benchmarks?**  
Be completely honest: our *old* Phase 4.1/4.2 TF-IDF models scored `100%` on synthetic/public Phase 3 splits yet **failed (`49.35%–68.83%` dest acc, `0/32` resume recall)** on frozen Phase 4.3 real-world PDFs! That's why we added guardrails (`AI_SORT_LOCAL_ALLOWED_TYPES = ["project_report"]` when `is_production_sufficient=False`) and upgraded to `local-hybrid-bge-minilm-v2.0.0`. On a newly curated **disjoint 78-file real-world PDF & scan suite (`v4_realworld_eval`)**, `v2.0.0` achieved **`95.83%` (`69/72`)** in-domain destination accuracy (`100%` high-conf precision, `6/6` OOD rejection), though 26-class fine subtype accuracy (`69.44%`) and OCR scans (`87.50%`) remain lower than embedded digital PDFs (`98.21%`). *(Note: `v2.0.0` was not re-scored against the frozen Phase 4.3 directory — `phase4_3_realworld` is `null` in `v4_training_benchmark.json`.)*

**Q23. How did you prevent template/data leakage while training?**  
During Phase 3.5 audit, we caught reference strings (`SYN-<DOC>-<SPLIT>`) and split-specific watermarks leaking labels/splits, so Phase 3.5.1 replaced them with seeded opaque identifiers verified statistically (`Phase 3.5.2`). All cross-validation and calibration folds use `StratifiedGroupKFold` grouped by `source_group_id` so an issuer/template family or parent PDF + its OCR scan derivatives never split across train and validation/test, and `v4_realworld_eval` enforces 0 SHA-256 or group overlaps.

**Q24. How do you detect out-of-distribution (OOD) documents (like invoices or blank files)?**  
Four sequential checks: (1) Text length & token floor (`< 80` chars or `< 12` tokens -> `insufficient`); (2) Word TF-IDF vocabulary overlap (`nonzero_features < 5` -> `low`); (3) Minimum BGE centroid cosine similarity (`max centroid dot product < 0.55` -> `low`); and (4) Training class support (`< 3` -> `low`). In `v4_realworld_eval`, `6/6` (`100%`) RVL-CDIP invoices/forms were safely blocked from high-confidence portfolio routing.

**Q25. What happens when all 5 Gemini API keys hit HTTP 429 quota or fail?**  
`GeminiAiSortProvider` uses `_KeySlotHealthTracker` to fail-fast through Primary + Backup #1 + Backup Keys `[2..4]` (`60s` cooldown on `429`, `600s` on `401/403`, `20s` on `503`/timeout) without retry loops on exhausted keys. When all slots fail, `_GEMINI_COOLDOWN` activates globally (`60s` for `429`) so subsequent worker items skip network delays and enter `_finalize_fallback`: if `local_ml` (`v2.0.0`) yields a clean `high`/`medium` suggestion it serves `provider="local_ml"`; otherwise it saves `provider="manual_review"` preserving `document_title` + 600-char extracted text preview so the user can manually select Type/Category/Destination without stuck jobs.

**Q26. How do you optimize Gemini token usage & speed on multi-page PDFs?**  
`extract_pdf_pages_fast()` extracts text once with PyMuPDF without rasterizing images. If a page yields `>= 200` chars of embedded text (`ai_sort_service.py`), `render_pages_for_vision()` is skipped completely — only scanned, sparse, or cover pages get JPEG bytes uploaded. Up to 3 representative pages (`[1, 2, midpoint, last]`) are inspected incrementally, stopping early as soon as `confidence >= 0.70` and `needs_more_pages == False`.

**Q27. How does RapidOCR work in headless environments vs. Tesseract?**  
`_default_ocr_image_bytes()` initializes a thread-safe lazy `rapidocr_onnxruntime.RapidOCR` singleton that transposes EXIF, caps longest edges at `2200px` LANCZOS, and runs ONNX inference directly in Python (zero `tesseract.exe` binary required on Windows/cloud workers). If `ImportError` occurs, it seamlessly falls back to `pytesseract` + `tesseract` binary with `spread < 120` contrast enhancement.

**Q28. How do you protect local `.joblib` model artifacts from corruption or version skew?**  
Every load checks `QuickSortModelManifest` (`extra="forbid"`), validates `APP_CLASSIFIER_CONTRACT_VERSION ("1.0.0") >= min_app_version`, verifies `SHA-256(model.joblib) == manifest.artifact_sha256`, validates `predict_proba` & `classes_` against `ALL_PERSISTABLE_AI_SORT_DOCUMENT_TYPES`, and raises `LocalClassifierUnavailableError` safely on mismatch.

**Q29. Can AI Sort accidentally overwrite an already user-confirmed Vault category?**  
No. Job submission checks confirmed state and raises `409 ALREADY_CONFIRMED` unless `allow_reclassify=True`. Inside `confirm_ai_sort_results()`, changing previously confirmed fields raises `409 CONFIRMATION_CONFLICT` unless `allow_recategorize=True`. Notice also our UI clears stale cached results/drafts cleanly on reclassification (`aiSortFlow.test.tsx`).

**Q30. How do you test Gemini quota exhaustion without burning real free-tier quota?**  
Backend `test_phase45_quota_resilient_fallback.py` and frontend `aiSortFlow.test.tsx` inject controlled HTTP `429`/`503`/timeout provider mocks (`unittest.mock` / `vi.spyOn`) to assert exact backup key failover once, cooldown activation, zero retries on exhausted keys, `local_ml` offline routing, and `manual_review` confirmation persistence (`classification_confirmation_mode == "manual"`).

---

### Section C — Database & Backend (Q31–Q40)

**Q31. Explain your least-privilege PostgreSQL role architecture.**  
Compose `init-least-privilege.sh` provisions separate `migrator` (table/schema DDL owner used solely by `MIGRATION_DATABASE_URL` during Alembic runs) and `app` (DML-only `SELECT/INSERT/UPDATE/DELETE` role used by FastAPI and workers). Even if an API endpoint had a SQL vulnerability, the DB connection lacks `ALTER`/`DROP`/`CREATE` privileges.

**Q32. How do you avoid duplicate background jobs or race conditions across 3 AI Sort worker threads?**  
First, `process_next_ai_sort_item()` filters out any `document_id` currently `'processing'` in another item (`busy_doc_subq`). Second, claiming uses `ORDER BY created_at ASC, id ASC LIMIT 1 FOR UPDATE SKIP LOCKED`, immediately incrementing `attempt_count` (`claimed_attempt`) and committing `'processing'` state. Third, writes verify `item.status == "processing"` and `item.attempt_count == claimed_attempt` under `FOR UPDATE` (attempt fencing) before saving.

**Q33. Why enforce deterministic sorted locking in `confirm_ai_sort_results()`?**  
Batch confirmation updates multiple `(Document, DocumentAnalysis)` pairs in one transaction. Sorting `item_map` keys by `str(document_id)` before `SELECT ... FOR UPDATE` guarantees strict global lock ordering, preventing PostgreSQL deadlocks when two concurrent batch confirmations touch overlapping subsets.

**Q34. Why does `health/ready` use a dedicated `NullPool` engine with a `BoundedSemaphore(2)`?**  
If traffic spikes exhaust the main 15-connection runtime pool, liveness/readiness probes must still measure genuine Postgres reachability accurately without queueing 100 stuck health checks. Using `NullPool` + `BoundedSemaphore(2)` + `SET LOCAL statement_timeout = 1000` caps probe concurrency to 2 connections with a strict 1-second timeout.

**Q35. How did you reconcile your local Alembic migration chain when teammates pushed `0029`/`0030` concurrently?**  
Teammate's PR took `0029_share_link_token_cipher` and `0030_document_visibility`. We cleanly re-parented Quick Sort's taxonomy migration to `0031_taxonomy_destinations` (`down_revision = "0030_document_visibility"`), updated `test_migrations.py` & Phase 2 tests, verified a single linear head (`alembic heads -> 0031_taxonomy_destinations`), and reconciled `folio360_dev` cleanly (`stamp --purge 0028` -> `upgrade 0030` -> `stamp 0031`) with zero data loss (`34` documents intact).

**Q36. Why are `PortfolioViewDailyStat` and `PortfolioViewEvent` designed as two tables?**  
Storing unbounded raw view rows degrades read queries over time. Every qualified view updates the compacted daily rollup (`portfolio_view_daily_stats` unique `(owner_user_id, view_date)`) for 7d/14d/30d charts while pruning individual `portfolio_view_events` to the 10 most recent entries per owner (`prune_recent_portfolio_views`).

**Q37. How do you ensure external network calls never hold PostgreSQL row locks open?**  
In `oauth_service.py`, `ensure_no_open_db_transaction()` raises `OAuthTransactionGuardError` if called inside an open SQLAlchemy transaction before hitting Google/GitHub. In `ai_sort_service.py` and `replication_service.py`, the `"processing"` status + lock timestamp commits and closes the transaction before any B2/Tigris stream or Gemini HTTP request runs.

**Q38. Why use `CASCADE` on `education_documents`, `achievement_documents`, `experience_documents` vs `SET NULL` on `certificates.document_id`?**  
A link table row (`education_documents`) has no meaning without its underlying document, so cascading removal prevents dangling joins; whereas a `Certificate` record has standalone title/issuer/date fields that users expect to keep even if they purge an attached file (`SET NULL`), while deletion without `?force=true` warns via `409 DOCUMENT_IN_USE`.

**Q39. Explain `status_storage_consistency` CHECK constraint on `documents`.**  
PostgreSQL enforces at the schema level that a document cannot silently become readable without passing security validation: `'ready'` requires `storage_state IN ('trusted', 'pending_delete', 'deleted')`, and rejected/failed docs (`0027`) only allow `quarantine` or `deleted` — never `trusted`.

**Q40. Why does Pydantic v2 (`extra="forbid"`) appear on manifests, Gemini outputs, and config validators?**  
Silent extra keys in LLM JSON outputs, tampered manifest files, or misspelled `.env` variables cause subtle security bugs. `extra="forbid"` converts unexpected keys into explicit `422` / `LocalClassifierUnavailableError` failures.

---

### Section D — Security & Storage (Q41–Q50)

**Q41. How do you prevent one user from accessing another user's documents (IDOR)?**  
Every query in `document_service.py`, `ai_sort_service.py`, and `portfolio` services filters `Document.user_id == owner_user_id` (returning `404` on mismatch so document existence isn't leaked). Storage keys follow server-controlled `trusted/<user_id>/<doc_id>`, and local content signed tokens HMAC-bind exact `(document_id, disposition)`.

**Q42. How does the Document Vault protect against malicious PDF or polyglot file uploads?**  
Files read in `64 KiB` bounded streams (`<= 10 MiB`) undergo magic-byte checks + full parser validation (`_validate_pdf_structure`, `_validate_png_structure` CRC32, `_validate_jpeg_structure` framing), rejecting PDF active scripts (`/JavaScript`, `/JS`, `/Launch`, `/RichMedia`, `/SubmitForm`, `/ImportData`, `/EmbeddedFiles`) with `422 UNSAFE_DOCUMENT_CONTENT` *before* touching ClamAV `zINSTREAM` scanning in `quarantine/` and promotion to `trusted/`.

**Q43. Why are S3/B2/Tigris ETags never trusted as SHA-256 verification?**  
S3-compatible providers compute ETags as MD5 (single-part) or `<md5>-<parts>` (multipart), which is neither collision-resistant SHA-256 nor consistent across providers/chunk sizes. `storage_service.py` computes actual streaming `hashlib.sha256()` directly over chunks when saving, scanning, replicating to Tigris, and restoring B2.

**Q44. What happens if Backblaze B2 is temporarily unavailable or loses an object?**  
Because `resolve_document_storage()` intentionally avoids silent Tigris fallback for primary reads (preventing split-brain inconsistencies), B2 outages surface cleanly while all `completed` documents retain verified replicas in Tigris (`document_replicas`). Operators run `scripts/recover_from_tigris.py --document-id <id> --operator "<name>"` to verify the Tigris SHA-256, stream back into B2, re-verify SHA-256, and write an immutable `StorageRecoveryEvent`.

**Q45. Why store Access JWTs in memory instead of `localStorage`?**  
Any XSS vulnerability can dump `localStorage` cleanly across subdomains/extensions. Storing Access JWTs strictly inside JS closure memory (`tokenStore` in `http.ts`) keeps tokens invisible to storage APIs while pairing an `HttpOnly` refresh cookie + `X-CSRF-Token` (`f360_csrf`) + strict `Origin` header validation for seamless page refreshes.

**Q46. How does refresh token reuse detection work?**  
Every refresh rotation marks the old `RefreshSession` revoked (`replaced_by_session_id`) and mints a child sharing `family_id`. If an attacker replays the stolen previous refresh token, `refresh_session_token()` sees a revoked token hash, immediately revokes *every* session in that `family_id`, and rejects the request (`REFRESH_TOKEN_REUSE_DETECTED`).

**Q47. Why forbid email-only automatic account merging in OAuth?**  
If a victim has an unverified or local account and an attacker creates an external provider account with the same email (or vice versa), blind email matching enables pre-account-takeover. `oauth_service.py` matches strictly on `(provider, provider_user_id)` and checks existing collision emails safely without silently linking unauthenticated identities.

**Q48. Explain your AES-256-GCM AAD binding across OAuth PKCE, GitHub tokens, and Share Links.**  
Even if a ciphertext blob were swapped across rows in the database, `AESGCM.decrypt()` verifies Additional Authenticated Data (`f"{provider}:{state_hash}"`, `f"github_connection:{user_id}"`, or `f"share_link:{user_id}:{token_prefix}"`), causing cross-row or cross-user ciphertext tampering to fail authentication immediately.

**Q49. How do you protect Public Profiles & QR codes from leaking sensitive personal data?**  
`/api/v1/public/profiles/{slug}` and `PublicProfilePage.tsx` run dedicated sanitization & omission rules: `date_of_birth` and `interests` are never exposed, private contacts remain hidden unless toggled on, all academic CGPA/SGPA and marksheets are stripped (`filterEducationDocuments`), all external URLs pass `toSafeExternalUrl()`, and `robots`/referrer headers (`Referrer-Policy: no-referrer` on signed docs) protect downloads.

**Q50. Why keep soft-deleted documents and accounts for 30 days (`pending_delete`) instead of immediate `DELETE`?**  
Immediate deletion risks permanent data loss from user error and leaves orphaned objects across B2/Tigris if a worker fails mid-request. `pending_delete` locks out reads/previews/sharing immediately (`_assert_document_accessible`), retains Tigris backups cleanly for 30 days (`purge_after`), and ensures `app.worker` deletes *both* B2 and Tigris copies cleanly (`head_object.exists == False`) before deleting DB `Document` and deactivated `User` rows.

---

### Section E — Product, Scalability & Future Scope (Q51–Q60)

**Q51. How would you scale Folio360 to 50,000 concurrent students?**  
Four horizontal steps already anticipated in the config: (1) deploy stateless API replicas behind an ASGI proxy listed in `TRUSTED_PROXY_IPS` with Redis `rediss://` shared rate limiting (`RATE_LIMIT_BACKEND="redis"`); (2) scale `ai_sort_worker` and `storage_worker` pods independently (`FOR UPDATE SKIP LOCKED` already coordinates multi-worker claiming); (3) add a PostgreSQL read replica for heavy public `/@slug` & `/explore` reads; (4) cache public profile JSON responses briefly at edge CDN.

**Q52. Why move Quick Sort's ML embeddings onto FastEmbed ONNX (`BAAI/bge-small-en-v1.5`) instead of calling a HuggingFace inference endpoint?**  
External embedding APIs add extra network hops, per-call costs, and rate limits — shifting the bottleneck instead of fixing it! Local quantized ONNX FastEmbed sessions share process memory across requests inside `app.ai_sort_worker` with zero external latency or token spend.

**Q53. If local `BGE + MiniLM` already hits `95.83%` destination accuracy offline, why keep Gemini at all?**  
`95.83%` covers clean digital PDFs (`98.21%`) and readable English scans (`87.50%`), whereas blurry phone photos, rotated multi-column foreign transcripts, and completely unfamiliar visual templates need Multimodal Vision reasoning (`document_type` 26-class fine-grained accuracy locally is `69.44%`) and structured field extraction (`extracted_metadata`). Hybrid orchestration gives speed locally and depth visually.

**Q54. How could Folio360 add real cryptographic issuer verification in v2 without breaking existing schemas?**  
Notice `Certificate.verification_status` already models `'self_reported'`, `'link_provided'`, and `'issuer_verified'`, while Quick Sort enforces `is_verified=False`. In v2, we could integrate W3C Verifiable Credentials / OpenBadges 3.0 signatures or institutional webhook attestations updating `verification_status='issuer_verified'` strictly from verified public keys — never from LLM output.

**Q55. How is non-English or multilingual document support handled today?**  
Honest answer: our local training/evaluation corpus is overwhelmingly English (`v4_realworld_eval`), and Tesseract defaults to `tesseract-ocr-eng`. Non-English marksheets or certificates currently exhibit low confidence locally and rely on Gemini Vision + manual review; improving local multilingual routing requires multilingual FastEmbed models (e.g. `multilingual-e5`) + RapidOCR multilingual weights + labeled non-English samples.

**Q56. Why does Resume Studio allow inline editing + Undo/Redo directly on the preview canvas?**  
Students hate editing JSON-style forms blindly and exporting PDFs only to see line breaks spill onto Page 2. Real-time A4 sheet pagination (`794x1123`) paired with 40-step coalesced Undo/Redo history, `**bold**`/`*italic*` formatting, and debounced `PATCH` saves delivers a Canva/Google-Docs experience backed by relational structured JSON.

**Q57. How does Resume Quality Scoring avoid misleading "80/100" grades on empty drafts?**  
Our deterministic engine (`resumeQuality.ts`) strips template placeholders (`DEFAULT_SECTION_CONTENT` checks) before scoring and evaluates checks as `'not_evaluated'` rather than passing/failing blank sections — preventing empty resumes from showing fake high completeness badges (`Insufficient Content` tier, tested in `resumeQualityScoring.test.tsx`).

**Q58. How would you turn `ai_sort_jobs` into real-time WebSocket/SSE progress instead of polling?**  
Right now `AiSortPage` uses adaptive backoff polling (`2.5s` -> `5s` -> `8s` -> `15s`) and `AiSortNotificationContext` polls `1.0s` — simple, firewall-safe, and abortable. To upgrade, PostgreSQL `LISTEN/NOTIFY` triggered on job aggregate updates could stream Server-Sent Events (`GET /ai-sort/jobs/{id}/events`) with polling kept as fallback.

**Q59. What observability and operational metrics would you add next before general launch?**  
Currently we have sanitized structured logging (`SecurityFilter`), DB readiness probes, worker heartbeats, and `SecurityAuditEvent` / `StorageRecoveryEvent` tables. Next priorities are OpenTelemetry trace correlation across API -> Worker -> Gemini spans (`opentelemetry-api` is already in `requirements.txt`), Prometheus worker queue-depth & `local_ml` vs `gemini` vs `manual_review` counters, and live scheduled `recover_stale_scans()` sweepers.

**Q60. What single technical insight from building Folio360 should judges remember most?**  
**Never trust untrusted inputs — neither uploaded files nor AI predictions.** Uploaded files sit in `quarantine/` until SHA-256 + structural active-content blocking + ClamAV clear them into `trusted/` on B2 with Tigris replication; AI predictions route through group-isolated calibrated ML (`BGE+MiniLM`) with OOD cosine rejection and 5-key Gemini failover, yet stay permanently `Unverified` until the human owner confirms all three fields.

---

## Chapter 18 — Quick Revision Sheet

### 18.1 2-Minute Elevator Technical Pitch
> *"Folio360 is a privacy-first unified academic and professional identity platform. Students maintain structured records (education, projects synced with GitHub OAuth, skills, certificates, experiences), store private files in a malware-scanned Dual-Cloud Vault (Backblaze B2 primary + Tigris replica), compose live A4 resumes grounded in their saved data, and share selectively via custom `/@slug` profiles, client-side QR codes, or expiring AES-encrypted share links.*
>
> *Our standout engineering subsystem is **Quick Sort**: users drop up to 20 raw PDFs or images without choosing folders. A 3-thread background worker (`FOR UPDATE SKIP LOCKED`) extracts embedded PDF text (`PyMuPDF`) or runs CPU OCR (`RapidOCR ONNX`), classifies across 26 document types locally using a calibrated `BAAI/bge-small-en-v1.5` + `MiniLM-L6` Cross-Encoder + Logistic Regression pipeline (`95.83%` destination accuracy on 72 disjoint real-world docs with `100%` high-confidence precision and OOD cosine rejection), escalates only ambiguous/scanned edge cases across a 5-key failover Gemini pipeline, and gracefully degrades to offline local ML or manual review on total quota exhaustion — while strictly enforcing `is_verified = False` until explicit user confirmation."*

### 18.2 5-Minute Architectural Walkthrough
1. **Frontend (`React 19 + TypeScript + Tailwind v4`):** In-memory JWT (`tokenStore`) + `HttpOnly` refresh/CSRF double-submit; 17 service modules; lazy-loaded A4 Resume Studio + client `.docx`/QR generators; mobile bottom navigation bar + bottom-sheet modals.
2. **Backend (`FastAPI ASGI3 + SQLAlchemy + Postgres 17`):** `VerifiedUvicornConfig` + 5-layer security middleware stack; 33 tables across 32 linear Alembic migrations (`0031_taxonomy_destinations`); least-privilege split DB roles (`migrator` DDL vs `app` DML).
3. **Storage Pipeline (`B2 + Tigris + ClamAV`):** 64 KiB stream (`<=10 MiB`) -> magic-byte & active-PDF-script block -> `quarantine/` + SHA-256 -> ClamAV `zINSTREAM` -> `trusted/` promotion -> async `app.worker` replication to Tigris with read-back SHA-256 verification (never trusting S3 ETag alone) + 30-day soft-delete retention & Tigris-to-B2 DR script.
4. **Quick Sort Engine (`app.ai_sort_worker` + Local ML + Gemini):** Separates 26 `document_type`s, 6 `category` labels, and 4 `upload_destination`s. Adaptive page inspection (`>= 200`-char embedded text skips JPEG rendering), attempt fencing, `_KeySlotHealthTracker` 5-key rotation (`60s` 429 cooldown), and deterministic confirmation updates without duplicate database rows.

### 18.3 Cheat Sheet Tables

| Metric / Threshold | Verified Value | Where Defined |
|---|---|---|
| Active Local Model | `local-hybrid-bge-minilm-v2.0.0` (`299,975` B) | `app/ml_artifacts/quick_sort/active/manifest.json` |
| Feature Weights | `bge-small-en-v1.5` (1.0) + `MiniLM-L6` 10-cluster (2.0) + `word` TF-IDF (0.0 OOD) | `app/services/quick_sort_classifier.py` |
| Confidence & OOD Gates | `high >= 0.55`, `med >= 0.374`, `margin >= 0.08`, `cos >= 0.55`, `chars >= 80`, `tokens >= 12`, `tfidf_nz >= 5` | `active/manifest.json` & `quick_sort_classifier.py` |
| Disjoint Real-World Eval | `95.83%` (`69/72`) in-domain dest acc (`96.15%` / `78` total), `100%` high-conf & OOD safe | `v4_training_benchmark.json` |
| Preprocessor Cutoffs | Embedded/OCR min `40` chars; skip Gemini JPEG render if `>= 200` embedded chars; max `3` reqs/doc | `document_preprocessor.py` & `ai_sort_service.py` |
| Worker Pools | `ai_sort_worker`: `3` threads (`0.4s` poll); `storage_worker`: `1` thread (`5.0s` poll); `300s` stale lock | `ai_sort_worker.py`, `worker.py` |
| Storage Limits & TTL | `10 MiB` doc cap; `300s` presigned URL TTL; `30d` purge retention; `300s` OAuth re-auth window | `config.py`, `account_service.py` |
| Verification Counts | Backend unit: `684 passed, 1 skipped`; Frontend Vitest: `91/91` (`17` files); `tsc` + Vite build clean | Executed `pytest`, `vitest`, `tsc`, `vite build` |

### 18.4 Honest Limitations to Acknowledge Upfront
1. AI Sort **classifies and routes only** — it never certifies credential authenticity (`is_verified=False`).
2. Local ML fine-grained 26-class subtype accuracy on real-world docs is `69.44%` (with OCR at `87.50%`), making Gemini Vision & user 3-field review valuable for nuance.
3. Pre-existing `GET /api/v1/profile/me/completeness` returns `404` on `/workspace/profile` (caught cleanly by frontend dashboard fallback).
4. Live `clamd` EICAR scans and remote multi-worker Redis load were tested via mocks/unit suites rather than live multi-node stress testing in local Windows dev.

---

## Glossary & Primary Source Index

- **AAD (Additional Authenticated Data):** Unencrypted context bound into AES-256-GCM integrity tags (`app/core/security.py`, `sharing_service.py`).
- **Attempt Fencing:** Checking `item.status == 'processing' and item.attempt_count == claimed_attempt` under `FOR UPDATE` before committing worker output (`ai_sort_service.py`).
- **Bi-Encoder vs. Cross-Encoder:** Bi-encoder (`BGE-Small`) embeds a passage once into 384-d space (enabling centroid cosine OOD checks); Cross-encoder (`MiniLM-L6-v2`) scores query+document pairs jointly across 10 domain prototypes (`quick_sort_embeddings.py`).
- **ETag vs. SHA-256:** Provider S3 MD5/multipart metadata (`ETag`) vs. full-stream cryptographic `hashlib.sha256()` digest (`storage_service.py`).
- **`FOR UPDATE SKIP LOCKED`:** PostgreSQL non-blocking row claim lock allowing multi-worker queues without race conditions (`worker.py`, `ai_sort_worker.py`).
- **OOD (Out-of-Distribution):** Non-portfolio files (e.g., invoices, faxes, blank scans) rejected cleanly via length, TF-IDF nonzero, and centroid cosine thresholds.
- **Quarantine Promotion:** Moving scanned objects from `quarantine/<uid>/<did>` to `trusted/<uid>/<did>` only after validation and ClamAV approval (`document_service.py`).
- **Split DB Roles:** Separate DDL schema owner (`migrator`) vs. runtime DML (`app`) PostgreSQL credentials (`docker/postgres/init-least-privilege.sh`).

### Key Repository Files Referenced
- **Backend Entry & Security:** `backend/Folio360_backend/app/main.py`, `app/server.py`, `app/core/{config.py, security.py, crypto_keys.py, uri_policy.py, rate_limit.py, exceptions.py, logging.py, security_headers.py, http_caching.py, oauth_middleware.py}`, `app/api/deps/auth.py`.
- **Database & Migrations:** `backend/Folio360_backend/app/db/{base.py, session.py}`, `app/models/*.py` (20 files / 33 tables), `alembic/versions/0001..0031`.
- **Quick Sort, ML & AI:** `app/services/{document_taxonomy.py, document_preprocessor.py, quick_sort_embeddings.py, quick_sort_classifier.py, quick_sort_dataset.py, ai_sort_provider.py, ai_sort_service.py, ai_analyzer_provider.py, document_analysis_service.py, resume_ai_service.py, resume_document_extract_service.py}`, `app/ai_sort_worker.py`, `app/ml_artifacts/quick_sort/active/manifest.json`, `scripts/train_quick_sort_v2.py`.
- **Storage & Recovery:** `app/services/{storage_service.py, file_validation.py, malware_scanner.py, document_service.py, replication_service.py, storage_recovery_service.py}`, `app/worker.py`, `scripts/{migrate_local_to_b2.py, recover_from_tigris.py}`.
- **Frontend SPA:** `frontend/Folio360_frontend/index.html`, `src/{App.tsx, main.tsx}`, `src/app/{AuthContext.tsx, ProtectedRoute.tsx, profileCompletion.ts}`, `src/design/{tokens.css, theme.tsx, ThemeSync.tsx, strands/StrandCanvas.tsx, components/*}`, `src/layouts/{PublicLayout.tsx, WorkspaceLayout.tsx}`, `src/services/{http.ts, config.ts, api/*}`, `src/features/*`, `src/__tests__/*`.
- **Diagrams:** `docs/diagrams/01_system_architecture.{mmd,svg}` through `09_auth_oauth_sharing_flow.{mmd,svg}`.
