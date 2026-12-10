from __future__ import annotations

from datetime import UTC, datetime

from fastapi.testclient import TestClient

from topicpilot_api import main
from topicpilot_api.database import get_db
from topicpilot_api.home_read_model import _empty_home
from topicpilot_api.main import create_app
from topicpilot_api.schemas import MarketFlowLegRead, MarketFlowWindowRead


def test_home_market_overview_data_status_is_the_backend_owned_closed_set() -> None:
    schema = create_app().openapi()["components"]["schemas"]["HomeMarketOverview"]["properties"][
        "dataStatus"
    ]

    assert schema == {
        "enum": ["AVAILABLE", "PARTIAL", "UNAVAILABLE"],
        "title": "Datastatus",
        "type": "string",
    }


def test_home_institutional_flow_unavailable_units_are_typed_nullable() -> None:
    leg = MarketFlowLegRead.model_validate(
        {
            "buy": None,
            "sell": None,
            "net": None,
            "value": None,
            "unit": None,
            "scale": None,
            "status": "UNAVAILABLE",
        }
    )
    window = MarketFlowWindowRead.model_validate(
        {
            "requiredSessions": 5,
            "observedSessions": 0,
            "complete": False,
            "foreignNet": None,
            "investmentTrustNet": None,
            "dealerNet": None,
            "totalNet": None,
            "unit": None,
            "scale": None,
        }
    )

    assert leg.unit is None
    assert leg.scale is None
    assert window.unit is None
    assert window.scale is None


def test_home_keeps_available_market_when_other_breadth_is_missing(monkeypatch) -> None:
    now = datetime(2026, 12, 8, 10, tzinfo=UTC)
    payload = _empty_home(now)
    overview = payload["marketOverview"]
    overview.update(dataStatus="PARTIAL", trackedStockCount=None)
    counts = ("eligible", "observed", "advance", "decline", "flat", "unavailable")
    overview["breadth"] = [
        {
            "market": "TPE",
            **dict(zip(counts, (10, 9, 4, 3, 2, 1), strict=True)),
            "coverage": {"status": "AVAILABLE"},
            "asOf": now,
            "source": "OFFICIAL_MARKET_AGGREGATE",
        },
        {
            "market": "TWO",
            **dict.fromkeys(counts),
            "coverage": {"status": "UNAVAILABLE"},
            "asOf": None,
            "source": "OFFICIAL_MARKET_AGGREGATE",
        },
    ]
    monkeypatch.setattr(main, "build_home_read_model", lambda _session: payload)
    app = create_app()
    app.dependency_overrides[get_db] = lambda: object()

    with TestClient(app) as client:
        response = client.get("/api/v2/home")

    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "no-store", response.text
    result = response.json()["marketOverview"]
    assert result["dataStatus"] == "PARTIAL"
    assert result["trackedStockCount"] is None
    assert result["breadth"][0]["observed"] == 9
    assert result["breadth"][0]["advance"] == 4
    assert result["breadth"][1]["coverage"]["status"] == "UNAVAILABLE"
    assert all(result["breadth"][1][key] is None for key in counts)
