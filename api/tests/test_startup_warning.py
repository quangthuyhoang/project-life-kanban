"""Tests for the startup warning about a loopback SUPABASE_URL outside local."""

import logging

import pytest

from app.config import Settings
from app.main import create_app, warn_if_loopback_supabase


def settings_for(app_env: str, supabase_url: str) -> Settings:
    return Settings.model_validate({"app_env": app_env, "supabase_url": supabase_url})


@pytest.mark.parametrize(
    "url", ["http://127.0.0.1:54321", "http://localhost:54321", "http://[::1]:54321"]
)
def test_warns_when_deployed_env_points_at_loopback_supabase(
    url: str, caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.WARNING, logger="app.main"):
        warn_if_loopback_supabase(settings_for("home", url))
    assert "tokens from the cloud project will be rejected" in caplog.text


@pytest.mark.parametrize(
    ("app_env", "url"),
    [("local", "http://127.0.0.1:54321"), ("home", "https://abc.supabase.co")],
)
def test_no_warning_for_local_env_or_cloud_url(
    app_env: str, url: str, caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.WARNING, logger="app.main"):
        warn_if_loopback_supabase(settings_for(app_env, url))
    assert caplog.text == ""


async def test_lifespan_startup_logs_the_warning(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    monkeypatch.setenv("APP_ENV", "home")
    monkeypatch.setenv("SUPABASE_URL", "http://127.0.0.1:54321")
    app = create_app()
    logging.getLogger().addHandler(caplog.handler)  # create_app() reset root logging
    caplog.set_level(logging.WARNING, logger="app.main")
    async with app.router.lifespan_context(app):
        pass
    assert "tokens from the cloud project will be rejected" in caplog.text
