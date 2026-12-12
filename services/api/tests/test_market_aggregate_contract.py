from __future__ import annotations

import json
from datetime import UTC, date, datetime
from pathlib import Path
from urllib.error import HTTPError, URLError

import pytest

from topicpilot_api.market_data.aggregate_contract import (
    fetch_official_market_aggregates,
    parse_tpex_market_aggregate,
    parse_twse_market_aggregate,
)

FIXTURES = Path(__file__).parent / "fixtures" / "market_aggregate"
AS_OF = datetime(2026, 8, 21, 16, tzinfo=UTC)


def _fixture(name: str) -> object:
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))


def test_twse_official_aggregate_normalizes_turnover_breadth_and_limits():
    result = parse_twse_market_aggregate(
        _fixture("twse_mi_index_daily_valid.json"), retrieved_at=AS_OF, as_of=AS_OF
    )

    assert result.market == "TPE"
    assert result.trading_date == date(2026, 8, 21)
    assert result.turnover == 711182569693
    assert (result.advancers, result.decliners, result.unchanged) == (589, 381, 104)
    assert (result.limit_up_count, result.limit_down_count) == (14, 2)
    assert result.data_status == "AVAILABLE"


def test_tpex_official_daily_quotes_normalizes_stock_breadth_and_keeps_limits_null():
    result = parse_tpex_market_aggregate(
        _fixture("tpex_daily_quotes_valid.json"), retrieved_at=AS_OF, as_of=AS_OF
    )

    assert result.market == "TWO"
    assert result.turnover == 198448672072
    assert (result.advancers, result.decliners, result.unchanged) == (1, 1, 1)
    assert result.eligible == 5
    assert result.observed == 3
    assert result.limit_up_count is None
    assert result.limit_down_count is None
    assert result.status_reason == "TPEX_LIMIT_COUNTS_NOT_PUBLISHED_BY_DAILY_QUOTES"


def test_official_aggregate_fetch_fails_closed_per_market():
    def transport(url: str, timeout: float) -> bytes:
        if "twse.com.tw" in url:
            return json.dumps(
                _fixture("twse_mi_index_daily_valid.json"), ensure_ascii=False
            ).encode()
        return b"{}"

    results = fetch_official_market_aggregates(
        target_date=date(2026, 8, 21),
        retrieved_at=AS_OF,
        as_of=AS_OF,
        transport=transport,
    )

    assert results[0].data_status == "AVAILABLE"
    assert results[1].data_status == "UNAVAILABLE"
    assert results[1].status_reason == "INVALID_DATE"


def test_scheduled_aggregate_pass_leaves_tpex_pending_without_calling_provider():
    urls = []

    def transport(url, _):
        urls.append(url)
        return json.dumps(_fixture("twse_mi_index_daily_valid.json")).encode()

    listed, otc = fetch_official_market_aggregates(
        target_date=AS_OF.date(),
        retrieved_at=AS_OF,
        as_of=AS_OF,
        transport=transport,
        defer_tpex=True,
    )
    assert listed.data_status == "AVAILABLE"
    assert len(urls) == 1 and "twse.com.tw" in urls[0]
    assert otc.status_reason == "WAITING_TPEX_DAILY_AGGREGATE_WINDOW"
    assert otc.turnover is None and otc.observed is None


@pytest.mark.parametrize(
    ("exception", "expected", "status"),
    [
        (URLError(TimeoutError("do not log secret")), "timeout", None),
        (
            HTTPError("https://example.com/secret", 503, "do not log secret", None, None),
            "http_status",
            503,
        ),
        (URLError("do not log secret"), "network_error", None),
        (None, "parse_error", None),
    ],
)
def test_tpex_failure_diagnostics_do_not_expose_raw_provider_details(exception, expected, status):
    calls = []

    def transport(url, _):
        calls.append(url)
        if exception:
            raise exception
        return b"<html>not JSON</html>"

    (fact,) = fetch_official_market_aggregates(
        target_date=AS_OF.date(),
        retrieved_at=AS_OF,
        as_of=AS_OF,
        transport=transport,
        tpex_only=True,
    )
    assert len(calls) == 1 and "tpex.org.tw" in calls[0]
    assert fact.data_status == "UNAVAILABLE"
    assert fact.turnover is None and fact.advancers is None
    evidence = fact.provider_diagnostics
    assert evidence["errorClass"] == expected
    assert evidence["httpStatus"] == status
    assert evidence["elapsedMs"] >= 0 and evidence["attemptCount"] == 1
    assert "secret" not in str(evidence)


def test_tpex_delayed_fetch_rejects_official_wrong_date():
    from datetime import timedelta

    (fact,) = fetch_official_market_aggregates(
        target_date=AS_OF.date() + timedelta(days=1),
        retrieved_at=AS_OF,
        as_of=AS_OF,
        transport=lambda *_: json.dumps(_fixture("tpex_daily_quotes_valid.json")).encode(),
        tpex_only=True,
    )
    assert fact.status_reason == "PROVIDER_DATE_MISMATCH"
    assert fact.turnover is None and fact.observed is None
    assert fact.provider_diagnostics["errorClass"] == "provider_date"
