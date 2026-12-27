"""Keeping a due time across days, especially where the clocks change."""

from datetime import date, datetime
from zoneinfo import ZoneInfo

import pytest

from app.services.today import same_time_on


@pytest.mark.parametrize(
    ("zone", "start", "day", "expected"),
    [
        # Spring forward: the same wall time, 23 hours later.
        ("America/Chicago", "2027-03-13T09:00-06:00", "2027-03-14", "2027-03-14T09:00-05:00"),
        # Fall back: the same wall time, 25 hours later.
        ("America/Chicago", "2027-11-06T09:00-05:00", "2027-11-07", "2027-11-07T09:00-06:00"),
        # 02:30 is skipped, so it is read an hour later.
        ("America/Chicago", "2027-03-13T02:30-06:00", "2027-03-14", "2027-03-14T03:30-05:00"),
        # 01:30 happens twice; the first one is meant.
        ("America/Chicago", "2027-11-06T01:30-05:00", "2027-11-07", "2027-11-07T01:30-05:00"),
        # ... also when the starting time was itself a second occurrence.
        ("America/Chicago", "2026-11-01T01:30-06:00", "2027-11-07", "2027-11-07T01:30-05:00"),
        # A date without a time stays 23:59.
        ("America/Chicago", "2027-03-13T23:59-06:00", "2027-03-14", "2027-03-14T23:59-05:00"),
        # Nuuk skips 23:00 to midnight, so later would be the wrong day.
        ("America/Nuuk", "2027-03-26T23:59-02:00", "2027-03-27", "2027-03-27T22:59-02:00"),
    ],
)
def test_same_time_on(zone: str, start: str, day: str, expected: str) -> None:
    moved = same_time_on(datetime.fromisoformat(start), date.fromisoformat(day), ZoneInfo(zone))

    assert moved == datetime.fromisoformat(expected)
