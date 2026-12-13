# Production image for the FastAPI service; host-agnostic (home server now, Fly.io later).

FROM ghcr.io/astral-sh/uv:python3.12-bookworm-slim AS builder
# Same Python as the runtime image, never downloaded; copy (not hardlink) so the venv is portable.
ENV UV_PYTHON_DOWNLOADS=never UV_LINK_MODE=copy UV_COMPILE_BYTECODE=1
# /app in both stages so the venv's absolute paths stay valid after COPY.
WORKDIR /app
# Deps first: this layer is cached until pyproject.toml or uv.lock change.
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project
COPY app/ ./app/
RUN uv sync --frozen --no-dev

FROM python:3.12-slim-bookworm
ENV PATH="/app/.venv/bin:$PATH" PYTHONUNBUFFERED=1
RUN useradd --system --uid 10001 --no-create-home app
WORKDIR /app
COPY --from=builder /app/.venv /app/.venv
COPY app/ ./app/
USER app
EXPOSE 8000
# /health checks the DB with a 2 s timeout (worst case ~4 s), so allow 5 s in urlopen and 6 s overall.
HEALTHCHECK --interval=30s --timeout=6s --start-period=10s --retries=3 \
  CMD ["python", "-c", "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=5).status == 200 else 1)"]
# --forwarded-allow-ips "*": requests arrive via the Funnel proxy; the port is bound to localhost only.
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers", "--forwarded-allow-ips", "*"]
