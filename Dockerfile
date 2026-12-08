# ==============================================================================
# Folio360 — Unified Full-Stack Multi-Stage Dockerfile (Frontend + Backend)
# ==============================================================================

# Stage 1: Build the React / Vite frontend
FROM node:22-alpine AS frontend-builder

WORKDIR /frontend

COPY frontend/Folio360_frontend/package.json frontend/Folio360_frontend/package-lock.json ./
RUN npm ci

COPY frontend/Folio360_frontend/ ./

ARG VITE_USE_MOCKS=false
ARG VITE_API_BASE_URL=/api/v1
ARG VITE_PUBLIC_BASE_URL=https://folio360.in
ENV VITE_USE_MOCKS=${VITE_USE_MOCKS} \
    VITE_API_BASE_URL=${VITE_API_BASE_URL} \
    VITE_PUBLIC_BASE_URL=${VITE_PUBLIC_BASE_URL}

RUN npm run build

# Stage 2: FastAPI backend serving API + compiled React SPA
FROM python:3.13-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    FRONTEND_DIST_DIR=/app/frontend_dist

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    tesseract-ocr \
    tesseract-ocr-eng \
    && rm -rf /var/lib/apt/lists/*

COPY backend/Folio360_backend/requirements.txt ./
RUN --mount=type=cache,target=/root/.cache/pip \
    pip install --timeout=30 --retries=5 -r requirements.txt

RUN adduser --disabled-password --gecos "" --uid 1000 appuser \
    && mkdir -p /tmp/folio360_documents \
    && chown -R appuser:appuser /tmp/folio360_documents

COPY --chown=appuser:appuser backend/Folio360_backend/alembic.ini backend/Folio360_backend/pytest.ini ./
COPY --chown=appuser:appuser backend/Folio360_backend/alembic ./alembic
COPY --chown=appuser:appuser backend/Folio360_backend/app ./app
COPY --chown=appuser:appuser backend/Folio360_backend/scripts ./scripts
COPY --from=frontend-builder --chown=appuser:appuser /frontend/dist /app/frontend_dist

USER appuser

EXPOSE 8000

CMD ["python", "-m", "app.server", "--host", "0.0.0.0", "--port", "8000"]
