<div align="center">

# Folio360

### Unified Digital Career Portfolio, Private Document Vault & Hybrid AI Document Platform

[![React](https://img.shields.io/badge/React-19-149ECA?style=flat-square&logo=react&logoColor=white)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-Strict-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Vite](https://img.shields.io/badge/Vite-8-646CFF?style=flat-square&logo=vite&logoColor=white)](https://vite.dev/)
[![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-v4-06B6D4?style=flat-square&logo=tailwindcss&logoColor=white)](https://tailwindcss.com/)
[![FastAPI](https://img.shields.io/badge/FastAPI-ASGI3-009688?style=flat-square&logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-17-4169E1?style=flat-square&logo=postgresql&logoColor=white)](https://www.postgresql.org/)
[![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?style=flat-square&logo=docker&logoColor=white)](https://www.docker.com/)

Folio360 brings structured academic and career records, private-by-default document storage, local-first hybrid AI document sorting, A4 resume authoring, and revocable sharing together on a single canonical source of truth.

[Features](#feature-showcase) · [Architecture](#architecture) · [Tech Stack](#technology-stack) · [Documentation](#project-documentation) · [Getting Started](#getting-started) · [Repository](#repository-navigation)

</div>

---

## Introduction

Students, graduates, and early-career builders routinely scatter verifiable evidence across university portals, course platforms, GitHub repositories, email threads, and disconnected word processors. Sharing a tailored subset with recruiters or faculty typically means manual file renaming, duplicate data entry, and sending static attachments that cannot be revoked.

**Folio360** solves this by decoupling **structured portfolio records**, **canonical document storage**, **AI classification suggestions**, and **consent-first sharing**:

- **Single Canonical Record:** Every uploaded document is stored once and surfaced across **Document Vault**, **Education**, **Certificates**, or **Experience** via explicit `upload_destination` routing—never duplicated in database tables or object storage.
- **AI Assists, Users Confirm:** Local ML and Gemini Vision never mark credentials as issuer-verified (`is_verified` remains `False`). Classification predictions always require explicit human review and confirmation.
- **Private by Default:** Files enter `quarantine/`, pass magic-byte/structural checks and malware scanning before reaching `trusted/`, and stay private unless explicitly shared or published.

---

## Feature Showcase

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>1. Identity &amp; Account Security</h3>
      <p>Sign in with email/password or Google and GitHub accounts while managing active sessions and account lifecycle controls. Backed by Argon2id hashing, Google OIDC (JWKS) &amp; GitHub OAuth (PKCE), single-use family refresh-token rotation, security audit logs, JSON export, and a durable soft-to-hard purge queue.</p>
    </td>
    <td width="50%" valign="top">
      <h3>2. Structured Portfolio Workspace</h3>
      <p>Organize education, projects, skills, certificates, achievements, and work experience in one unified workspace with responsive mobile navigation. Includes a guided onboarding wizard, GitHub OAuth repository import, project image galleries, and skill gap analysis.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>3. Private-by-Default Document Vault</h3>
      <p>Upload, preview, and organize sensitive academic and career files with strict privacy and integrity protections. Enforces bounded uploads (up to 10 MiB), magic-byte &amp; PDF active-content checks, ClamAV <code>zINSTREAM</code> scanning, <code>quarantine/</code> to <code>trusted/</code> promotion, Backblaze B2 primary storage with Tigris async replication, signed URLs, and 30-day soft-delete retention.</p>
    </td>
    <td width="50%" valign="top">
      <h3>4. Folio360 Quick Sort (Hybrid AI)</h3>
      <p>Batch-upload documents and receive automatic type, Vault category, and destination suggestions without manual pre-sorting. Uses local-first hybrid AI classification (FastEmbed + scikit-learn with PyMuPDF/RapidOCR), Gemini Vision fallback with multi-key failover, and a 26-class taxonomy separating <code>document_type</code>, <code>category</code>, and <code>upload_destination</code>.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>5. Resume Studio (6 A4 Templates)</h3>
      <p>Build and tailor resumes directly from your portfolio and Vault records, then export print-ready PDFs or Word files. Features six live-editable A4 HTML templates, deterministic 100-point quality scoring, AI writing assist and job-description matching, document extraction, and pure-TypeScript <code>.docx</code> generation.</p>
    </td>
    <td width="50%" valign="top">
      <h3>6. Public Profiles, QR &amp; Share Links</h3>
      <p>Share either a public portfolio URL or time-limited private bundles tailored to specific reviewers. Supports privacy-scrubbed <code>/@slug</code> profiles (omitting DOB, private contacts, CGPA, and marksheets), client-side QR PNG/SVG generation, filtered view analytics, and AES-256-GCM revocable share links (<code>/shared/:token</code>).</p>
    </td>
  </tr>
</table>

---

## Architecture

Folio360 runs as a decoupled three-runtime system backed by **PostgreSQL 17**, **Backblaze B2**, and **Tigris S3**, with isolated background workers coordinated via `FOR UPDATE SKIP LOCKED`:

```mermaid
flowchart LR
  SPA["React 19 SPA<br/>(Vite + Tailwind v4)"] -->|"HTTPS + JWT / Cookie"| API["FastAPI ASGI3 API<br/>(17 Routers + Security MW)"]

  API --> PG[("PostgreSQL 17<br/>(Alembic)")]
  API --> B2[("Backblaze B2<br/>(quarantine/ → trusted/)")]
  API -.->|"Optional Profile"| Infra["ClamAV & Redis"]

  PG --> SW["Storage Worker<br/>(app.worker)"]
  SW --> B2
  SW --> Tigris[("Tigris S3<br/>(Async Replica)")]

  PG --> AW["AI Sort Worker<br/>(app.ai_sort_worker)"]
  B2 --> AW
  AW --> Local["PyMuPDF / RapidOCR<br/>+ Local Hybrid ML"]
  Local -.->|"Low Confidence / OOD"| Gemini["Gemini API<br/>(Fallback + Stage 6 + Resume)"]
  API -->|"Stage 6 & Resume AI"| Gemini
```

---

## Technology Stack

| Layer | Technologies |
|---|---|
| **Frontend** | React 19, TypeScript, Vite, Tailwind CSS v4, React Router DOM, `pdfjs-dist`, Lucide React, Vitest |
| **Backend** | Python, FastAPI (ASGI3), Uvicorn, Pydantic v2, SQLAlchemy 2.0, `psycopg`, Argon2id (`argon2-cffi`), PyJWT, `cryptography`, HTTPX |
| **Database** | PostgreSQL 17 (split least-privilege `migrator` DDL and `app` DML roles), Alembic |
| **Infrastructure & Storage** | Docker & Docker Compose, Backblaze B2 (`boto3` S3v4), Tigris S3, ClamAV, Redis |
| **AI & Document Processing** | Google Gemini API, FastEmbed (`BAAI/bge-small-en-v1.5`, `ms-marco-MiniLM-L-6-v2`), scikit-learn, RapidOCR ONNX, PyMuPDF, Pillow |

---

## Project Documentation

Reverse-engineered technical documentation and architecture diagrams (`20` files total: Markdown handbook, PDF handbook, and `9` Mermaid/SVG diagram pairs) are available on the `source-code` branch:

- **Technical Handbook (Markdown):** [Folio360_Complete_Technical_Handbook.md](https://github.com/tousif-p16/Folio360/blob/source-code/docs/Folio360_Complete_Technical_Handbook.md)
- **Technical Handbook (PDF):** [Folio360_Complete_Technical_Handbook.pdf](https://github.com/tousif-p16/Folio360/blob/source-code/docs/Folio360_Complete_Technical_Handbook.pdf)
- **Architecture & Flow Diagrams (`docs/diagrams`):** [9 Mermaid & SVG Diagram Pairs](https://github.com/tousif-p16/Folio360/tree/source-code/docs/diagrams)

---

## Getting Started

### 1. Prerequisites
- **Docker** and **Docker Compose** (or Python 3.12+/3.13 + Node.js 22+ for local split-process development)

### 2. Environment Configuration

Copy the backend environment template before starting the stack:

```bash
cp backend/Folio360_backend/.env.example backend/Folio360_backend/.env
```

- **Required configuration (`backend/Folio360_backend/.env`):** Set your signing secrets (`JWT_SECRET_KEY`, `DOCUMENT_SIGNING_SECRET`, `OAUTH_PKCE_ENCRYPTION_KEY`), database settings, and object storage / Gemini API credentials as needed for the features you run.
- **Standalone frontend dev only:** Copy `frontend/Folio360_frontend/.env.example` to `frontend/Folio360_frontend/.env`.

### 3. Run with Docker Compose

Start the **core stack** (`db` PostgreSQL 17, `migrator`, unified `web` API + SPA on port `8000`, `storage_worker`, and `ai_sort_worker`):

```bash
docker compose up --build
```

Optional infrastructure services are gated behind Docker Compose profiles in [`docker-compose.yml`](docker-compose.yml):

```bash
# Optional: include ClamAV malware scanning daemon (clamd)
docker compose --profile security up --build

# Optional: include Redis for multi-worker rate limiting
docker compose --profile redis up --build
```

Once healthy, open `http://127.0.0.1:8000` (API readiness endpoint: `http://127.0.0.1:8000/api/v1/health/ready`).

---

## Repository Navigation

| Area | Path | Description |
|---|---|---|
| **Frontend SPA** | [`frontend/Folio360_frontend/`](frontend/Folio360_frontend) | React 19 + TypeScript + Vite SPA, A4 Resume Studio, QR & DOCX builders, Vitest suite |
| **Backend API & Workers** | [`backend/Folio360_backend/`](backend/Folio360_backend) | FastAPI ASGI3 server, 17 routers, Alembic migrations, `app.worker`, `app.ai_sort_worker`, ML & tests |
| **Unified Container Build** | [`Dockerfile`](Dockerfile) | Multi-stage Node 22 + Python 3.13 production image serving FastAPI + compiled React bundle |
| **Orchestration** | [`docker-compose.yml`](docker-compose.yml) | Core DB, migrator, web, storage/AI workers + optional `security` (ClamAV) & `redis` profiles |
| **Render Blueprint** | [`render.yaml`](render.yaml) | Multi-service deployment blueprint for web, workers, ClamAV, PostgreSQL, and Redis |
| **Technical Docs** | [`docs/` (`source-code` branch)](https://github.com/tousif-p16/Folio360/tree/source-code/docs) | Technical Handbook (Markdown & PDF) and 9 Mermaid/SVG architecture & flow diagram pairs |

---

<div align="center">

**Folio360** — *One canonical vault, structured academic and career records, local-first hybrid Quick Sort, and consent-first sharing.*

</div>
