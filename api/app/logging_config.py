"""Stdlib logging setup shared by the API and (later) the worker."""

import logging

LOG_FORMAT = "%(asctime)s %(levelname)s %(name)s %(message)s"


def configure_logging(app_env: str) -> None:
    """Configure root logging; `app_env` is kept so non-local envs can diverge later."""
    level = logging.INFO
    logging.basicConfig(level=level, format=LOG_FORMAT, force=True)
    logging.getLogger(__name__).info("logging configured for env=%s", app_env)
