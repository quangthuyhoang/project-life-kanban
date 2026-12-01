# Life Kanban API

FastAPI backend. All writes go through `app/services/`; see `docs/ARCHITECTURE.md` §11.

```bash
cp .env.example .env                           # then adjust values
uv sync                                        # install deps (fetches Python 3.12)
uv run uvicorn app.main:app --reload           # http://127.0.0.1:8000/health
uv run pytest                                  # tests
uv run ruff check . && uv run ruff format --check . && uv run pyright
```

`/docs` is only served when `APP_ENV=local`.
