# Root task runner: one set of commands for web/, api/ and supabase/.
# Run `make` to list targets. Some targets need folders that later Phase 0 tasks create.

.DEFAULT_GOAL := help
.PHONY: help setup dev-db stop-db dev-api dev-web lint typecheck test types home-up

help: ## List targets
	@grep -E '^[a-zA-Z_-]+:.*## ' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*## "}; {printf "  \033[36m%-10s\033[0m %s\n", $$1, $$2}'

setup: ## Install deps for web (npm ci) and api (uv sync)
	cd web && npm ci
	cd api && uv sync

dev-db: ## Start local Supabase
	supabase start

stop-db: ## Stop local Supabase
	supabase stop

dev-api: ## Run the API with reload on :8000
	cd api && uv run uvicorn app.main:app --reload --port 8000

dev-web: ## Run the web dev server
	cd web && npm run dev

lint: ## Lint web (eslint, prettier check) and api (ruff check + format check)
	cd web && npm run lint && npm run format:check
	cd api && uv run ruff check . && uv run ruff format --check .

typecheck: ## Typecheck web (vue-tsc) and api (pyright)
	cd web && npm run typecheck
	cd api && uv run pyright

test: ## Run web, api and database tests
	cd web && npm test -- --run
	cd api && uv run pytest
	supabase test db

types: ## Generate TypeScript types from OpenAPI and the DB schema
	./scripts/gen-types.sh

home-up: ## Start the API on the home server
	./scripts/home-up.sh
