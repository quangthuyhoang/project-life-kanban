"""Write the API's OpenAPI schema to api/openapi.json without starting a server.

Run from api/: `uv run python -m scripts.export_openapi`.
"""

import json
from pathlib import Path

from app.main import create_app

OUTPUT_PATH = Path(__file__).resolve().parent.parent / "openapi.json"


def main() -> None:
    """Dump a stable, diff-friendly schema.

    app.openapi() builds the schema even when the /openapi.json route is disabled
    (APP_ENV != local), so the result does not depend on the environment.
    """
    schema = create_app().openapi()
    text = json.dumps(schema, indent=2, sort_keys=True) + "\n"
    OUTPUT_PATH.write_text(text, encoding="utf-8")


if __name__ == "__main__":
    main()
