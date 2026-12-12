"""Synthetic tests for the narrow, official-only Home late-market revision."""

from __future__ import annotations

import json
import os
from copy import deepcopy
from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from pathlib import Path
from types import SimpleNamespace

import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, delete, inspect, select, text
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session

from topicpilot_api import home_market_enrichment as operation
from topicpilot_api import home_read_model
from topicpilot_api import home_v2_publication as reader
from topicpilot_api.database import get_db
from topicpilot_api.live.config import LiveRuntimeConfig
from topicpilot_api.live.post_close import PostCloseUpdater
from topicpilot_api.main import create_app
from topicpilot_api.market_data.aggregate_contract import (
    TPEX_DAILY_AGGREGATE_ENDPOINT,
    TPEX_DAILY_AGGREGATE_SOURCE,
    TWSE_DAILY_AGGREGATE_SOURCE,
    parse_tpex_market_aggregate,
)
from topicpilot_api.market_data.index_contract import parse_tpex_market_index
from topicpilot_api.market_data.institutional_flow_contract import (
    INSTITUTIONAL_FLOW_ADAPTER_VERSION,
    MarketInstitutionalFlowResult,
    persist_market_institutional_flows,
)

DAY = date(2037, 11, 13)
CLOSE = datetime(2037, 11, 13, 6, tzinfo=UTC)
LATER = CLOSE + timedelta(hours=4)


@pytest.fixture
def index_fact():
    return parse_tpex_market_index(
        [
            {
                "Date": DAY.strftime("%Y%m%d"),
                "Open": "101",
                "High": "105",
                "Low": "99",
                "Close": "104",
                "Change": "4",
            }
        ],
        retrieved_at=LATER,
        as_of=CLOSE,
        target_date=DAY,
    )


@pytest.fixture
def original():
    value = reader._json_safe(reader.empty_home_v2(CLOSE))
    value["asOf"] = DAY.isoformat()
    value["publication"].update(
        state="PUBLISHED",
        tradingDate=DAY.isoformat(),
        publishedAt=CLOSE.isoformat(),
        sourceRunId="synthetic-enrichment-run",
        sourceDatasetId="synthetic-late-market-base",
    )
    overview = value["marketOverview"]
    overview.update(
        dataDate=DAY.isoformat(),
        updatedAt=CLOSE.isoformat(),
        dataStatus="PARTIAL",
        trackedStockCount=None,
        institutionFlows=None,
    )
    overview["indices"] = [
        dict(
            market="TPE",
            indexCode="TWSE:TAIEX",
            indexName="Synthetic TPE",
            tradingDate=DAY.isoformat(),
            session="CLOSE",
            value=150,
            open=148,
            high=156,
            low=144,
            previousClose=148,
            change=2,
            changePct=1.35,
            asOf=CLOSE.isoformat(),
            status="AVAILABLE",
        ),
        dict(
            market="TWO",
            indexCode="TPEX:TPEx",
            indexName="Synthetic TWO",
            session="CLOSE",
            tradingDate=None,
            value=None,
            open=None,
            high=None,
            low=None,
            previousClose=None,
            change=None,
            changePct=None,
            asOf=CLOSE.isoformat(),
            status="UNAVAILABLE",
            reasonCode="PROVIDER_REQUEST_FAILED",
        ),
    ]
    return value


def test_plan_keeps_other_fields_and_is_idempotent(original, index_fact):
    start = deepcopy(original)
    changed, index, status = operation._plan(original, DAY, index_fact, None)
    assert original == start
    assert index is not None
    assert status == {
        "indexReady": True,
        "flowsReady": False,
        "indexChanged": True,
        "flowsChanged": False,
    }
    assert changed["marketOverview"]["indices"][0] == original["marketOverview"]["indices"][0]
    assert changed["marketOverview"]["indices"][1]["value"] == 104
    assert changed["marketOverview"]["institutionFlows"] is None
    assert changed["marketOverview"]["trackedStockCount"] is None
    assert changed["dailyFocus"] == original["dailyFocus"]
    kept, typed, repeat = operation._plan(changed, DAY, index_fact, None)
    assert kept == changed and typed is None and not repeat["indexChanged"]


@pytest.mark.parametrize(
    "replacement",
    [
        {"trading_date": DAY - timedelta(days=1)},
        {"source_endpoint": "https://www.tpex.org.tw/www/private-unknown"},
        {"source_endpoint": "https://www.tpex.org.tw.example.com/openapi/v1/tpex_index"},
        {"market": "TPE"},
        {"high": None},
        {"change": Decimal("NaN")},
    ],
)
def test_index_only_repairs_from_same_day_complete_official_fact(original, index_fact, replacement):
    changed, typed, status = operation._plan(
        original,
        DAY,
        replace(index_fact, **replacement),
        None,
    )
    assert changed == original and typed is None and not status["indexReady"]


def test_guard_blocks_other_date_before_canonical_lookups(monkeypatch):
    monkeypatch.setattr(
        operation,
        "_latest_publication",
        lambda _: SimpleNamespace(trading_date=DAY + timedelta(days=1)),
    )
    result = operation.enrich_home_market_publication(object(), trading_date=DAY, apply=False)
    assert result["status"] == "BLOCKED"
    assert result["code"] == "HOME_LATE_DATA_NOT_LATEST_DATE"


def test_explicit_replay_does_not_use_ambient_writer_env(monkeypatch, capsys):
    monkeypatch.delenv("TOPICPILOT_PRODUCTION_READONLY_DATABASE_URL", raising=False)
    monkeypatch.setenv("DATABASE_URL", "never-read")
    assert operation.main(["--date", str(DAY)]) == 1
    assert "HOME_LATE_DATA_DB_URL_NOT_CONFIGURED" in capsys.readouterr().out


def test_explicit_replay_blocks_incomplete_approval(monkeypatch):
    monkeypatch.delenv("TOPICPILOT_HOME_LATE_DATA_SCOPE", raising=False)
    with pytest.raises(SystemExit, match="2"):
        operation.main(["--date", str(DAY), "--apply", "--confirm-date", str(DAY)])


def _synthetic_flow(market: str, multiplier: int) -> MarketInstitutionalFlowResult:
    provider, identity, endpoint = operation._FLOW_ORIGINS[market]
    d = Decimal(multiplier)
    return MarketInstitutionalFlowResult(
        market=market,
        trading_date=DAY,
        source_provider=provider,
        source_identity=identity,
        source_dataset="synthetic formal fixture",
        source_endpoint=endpoint,
        adapter_version=INSTITUTIONAL_FLOW_ADAPTER_VERSION,
        source_as_of=LATER,
        published_at=None,
        retrieved_at=LATER,
        unit="TWD",
        scale=0,
        foreign_buy=10 * d,
        foreign_sell=8 * d,
        foreign_net=2 * d,
        investment_trust_buy=3 * d,
        investment_trust_sell=2 * d,
        investment_trust_net=d,
        dealer_buy=2 * d,
        dealer_sell=3 * d,
        dealer_net=-d,
        total_buy=15 * d,
        total_sell=13 * d,
        total_net=2 * d,
        availability="AVAILABLE",
        freshness="CURRENT",
        status_reason=None,
        lineage="synthetic fixture only",
        lineage_hash="a" * 64,
        response_content_hash="b" * 64,
    )


@pytest.mark.postgres
def test_replay_pg_commits_revision_and_real_home_api_reads_both_cards(
    monkeypatch,
    original,
    index_fact,
):
    db_url = os.getenv("TEST_DATABASE_URL")
    if db_url is None or make_url(db_url).database != "tp_home_late_test":
        pytest.skip("requires explicitly selected disposable late-market sandbox")
    url = make_url(db_url)
    assert (url.drivername, url.host, url.port, url.database, url.username) == (
        "postgresql+psycopg",
        "127.0.0.1",
        32457,
        "tp_home_late_test",
        "tp_test",
    )
    assert not url.query
    engine = create_engine(url, isolation_level="READ COMMITTED", hide_parameters=True)
    publication, section, fact = (
        operation.HomePublication,
        operation.HomePublicationSection,
        operation.HomeMarketFact,
    )
    monkeypatch.setattr(home_read_model, "latest_canonical_trading_date", lambda _: DAY)
    monkeypatch.setattr(operation, "latest_canonical_trading_date", lambda _: DAY)
    monkeypatch.setattr(reader, "_read_formal_topic_signal_rows", lambda *_: [])
    monkeypatch.setattr(reader, "_signal_history_with_authority", lambda *_, **__: [])
    monkeypatch.setattr(reader, "_read_previous_session_turnover", lambda *_: None)
    monkeypatch.setattr(reader, "_breadth", lambda *_: ([], None, []))

    def db():
        with Session(engine) as session:
            yield session

    app = create_app()
    app.dependency_overrides[get_db] = db
    source = "synthetic-enrichment-run"
    criteria = publication.source_run_id == source
    try:
        with engine.begin() as conn:
            assert conn.scalar(text("SELECT current_database()")) == "tp_home_late_test"
            assert conn.scalar(text("SELECT current_user")) == "tp_test"
            conn.execute(text("CREATE SCHEMA IF NOT EXISTS topicpilot"))
            publication.metadata.create_all(
                conn,
                tables=[publication.__table__, section.__table__, fact.__table__],
            )
            if not inspect(conn).has_table("market_institutional_flow_daily", schema="topicpilot"):
                import runpy

                path = Path(__file__).resolve().parents[1] / "alembic" / "versions"
                migration = runpy.run_path(
                    str(path / "0041_task_fund_a_market_flow_formal_capability.py"),
                )
                with Operations.context(MigrationContext.configure(conn)):
                    migration["upgrade"]()
            conn.execute(delete(publication).where(criteria))
            conn.execute(
                text(
                    "DELETE FROM topicpilot.market_institutional_flow_daily WHERE trading_date=:d"
                ),
                {"d": DAY},
            )
        with Session(engine) as session, session.begin():
            parent = publication(
                trading_date=DAY,
                as_of_at=CLOSE,
                generated_at=CLOSE,
                published_at=CLOSE,
                publication_state="PUBLISHED",
                publication_version=original["publication"]["version"],
                source_run_id=source,
                source_dataset_id="synthetic-late-market-base",
                lineage_hash="synthetic-parent",
                payload=original,
                completeness=original["publication"]["completeness"],
            )
            session.add(parent)
            session.flush()
            parent_id = parent.id
            for key in operation.SECTION_KEYS:
                section_payload = original.get(key)
                if not isinstance(section_payload, dict):
                    section_payload = {"items": section_payload or []}
                session.add(
                    section(
                        section_key=key,
                        status="PARTIAL",
                        data_date=DAY,
                        publication_id=parent_id,
                        payload=section_payload,
                    )
                )
            for market, code, state in (
                ("TPE", "TWSE:TAIEX", "PUBLISHED"),
                ("TWO", "TPEX:TPEx", "UNAVAILABLE"),
            ):
                session.add(
                    fact(
                        publication_id=parent_id,
                        fact_type="INDEX",
                        market=market,
                        index_code=code,
                        trading_date=DAY,
                        source="synthetic",
                        lineage="synthetic",
                        publication_state=state,
                        reason_code=("PROVIDER_REQUEST_FAILED" if state == "UNAVAILABLE" else None),
                    )
                )
            # One canonical feed is insufficient, even with complete official prior-day data.
            persist_market_institutional_flows(
                session,
                (_synthetic_flow("TPE", 1),),
                ingested_at=LATER,
            )
        with TestClient(app) as client:
            before = client.get("/api/v2/home")
            assert before.status_code == 200, before.text
            assert before.headers["Cache-Control"] == "no-store"
            overview = before.json()["marketOverview"]
            assert overview["institutionFlows"] is None
            assert overview["indices"][1]["status"] == "UNAVAILABLE"
            supply = (_synthetic_flow("TPE", 1), _synthetic_flow("TWO", 2))
            with Session(engine) as session, session.begin():
                session.execute(text("SET TRANSACTION READ ONLY"))
                dry = operation._replay(
                    session,
                    DAY,
                    index=index_fact,
                    official_flows=supply,
                    now=LATER,
                    apply=False,
                )
                assert dry["status"] == "DRY_RUN" and dry["indexReady"]
                assert not dry["canonicalFlowsReady"]
                assert dry["officialFlowsReady"]
            with Session(engine) as session, session.begin():
                outcome = operation._replay(
                    session,
                    DAY,
                    index=index_fact,
                    official_flows=supply,
                    now=LATER,
                    apply=True,
                )
                assert outcome["status"] == "UPDATED"
                assert outcome["indexReady"] and outcome["flowsReady"]
            # The API reads a different transaction; starts from the durable revision.
            after = client.get("/api/v2/home")
            assert after.status_code == 200, after.text
            overview = after.json()["marketOverview"]
            assert overview["indices"][1]["status"] == "AVAILABLE"
            assert overview["indices"][1]["value"] == 104
            assert overview["institutionFlows"]["status"] == "AVAILABLE"
            assert Decimal(overview["institutionFlows"]["aggregate"]["total"]["net"]) == 6
        with Session(engine) as session, session.begin():
            repeat = operation._replay(
                session,
                DAY,
                index=index_fact,
                official_flows=supply,
                now=LATER,
                apply=True,
            )
            assert repeat["status"] == "NO_CHANGE"
            assert repeat["publicationId"] == outcome["publicationId"]
            parent = session.get(publication, parent_id)
            assert parent.publication_state == "SUPERSEDED" and parent.payload == original
            latest = operation._latest_publication(session)
            assert latest.payload["dailyFocus"] == original["dailyFocus"]
            assert latest.payload["marketOverview"]["trackedStockCount"] is None
            assert latest.payload["marketOverview"]["institutionFlows"]["status"] == "AVAILABLE"
            assert len(session.scalars(select(publication).where(criteria)).all()) == 2
    finally:
        with engine.begin() as conn:
            if inspect(conn).has_table("home_publications", schema="topicpilot"):
                conn.execute(delete(publication).where(criteria))
            if inspect(conn).has_table("market_institutional_flow_daily", schema="topicpilot"):
                conn.execute(
                    text(
                        "DELETE FROM topicpilot.market_institutional_flow_daily "
                        "WHERE trading_date=:d"
                    ),
                    {"d": DAY},
                )
        engine.dispose()


@pytest.fixture
def aggregate_fact():
    path = Path(__file__).parent / "fixtures/market_aggregate/tpex_daily_quotes_valid.json"
    data = json.loads(path.read_text(encoding="utf-8"))
    data["date"] = DAY.strftime("%Y%m%d")
    return parse_tpex_market_aggregate(data, retrieved_at=LATER, as_of=LATER)


@pytest.fixture
def pending_aggregate(original):
    ov = original["marketOverview"]
    ov["breadth"] = [
        {
            "market": "TPE",
            "source": TWSE_DAILY_AGGREGATE_SOURCE,
            "eligible": 10,
            "observed": 10,
            "advance": 5,
            "decline": 3,
            "flat": 2,
            "unavailable": 0,
            "coverage": {"status": "AVAILABLE"},
            "asOf": CLOSE.isoformat(),
        },
        {
            "market": "TWO",
            "source": TPEX_DAILY_AGGREGATE_SOURCE,
            **dict.fromkeys(operation._COUNTS),
            "coverage": {"status": "UNAVAILABLE", "endpoint": TPEX_DAILY_AGGREGATE_ENDPOINT},
            "asOf": CLOSE.isoformat(),
        },
    ]
    ov["turnover"] = [
        {
            "market": market,
            "tradingDate": DAY.isoformat() if market == "TPE" else None,
            "session": "CLOSE",
            "value": 100 if market == "TPE" else None,
            "status": "AVAILABLE" if market == "TPE" else "UNAVAILABLE",
            "currency": "TWD",
            "unit": "TWD",
            "scale": 0,
            "asOf": CLOSE.isoformat(),
            "source": source,
        }
        for market, source in (
            ("TPE", TWSE_DAILY_AGGREGATE_SOURCE),
            ("TWO", TPEX_DAILY_AGGREGATE_SOURCE),
        )
    ]
    return original


@pytest.mark.parametrize(
    "wrong",
    [
        {"trading_date": DAY - timedelta(days=1)},
        {"turnover": Decimal("NaN")},
        {"observed": 0},
        {"source_endpoint": "https://example.com/dailyQuotes"},
    ],
)
def test_tpex_aggregate_rejects_incomplete_or_wrong_day_facts(
    pending_aggregate, aggregate_fact, wrong
):
    overview = pending_aggregate["marketOverview"]
    before = deepcopy(overview)
    assert operation._plan_tpex_aggregate(overview, DAY, replace(aggregate_fact, **wrong)) == (
        False,
        False,
    )
    assert overview == before


@pytest.mark.parametrize("listed_ready", [True, False])
def test_tpex_aggregate_changes_only_owned_fields(pending_aggregate, aggregate_fact, listed_ready):
    overview = pending_aggregate["marketOverview"]
    if not listed_ready:
        overview["turnover"][0]["status"] = "UNAVAILABLE"
        overview["breadth"][0]["coverage"]["status"] = "UNAVAILABLE"
    before = deepcopy(overview)
    assert operation._plan_tpex_aggregate(overview, DAY, aggregate_fact) == (True, True)
    assert overview["turnover"][1]["value"] == 198448672072
    assert overview["breadth"][1]["observed"] == 3
    assert len(overview["turnover"]) == (3 if listed_ready else 2)
    assert overview["trackedStockCount"] == (15 if listed_ready else None)
    for key in ("indices", "institutionFlows", "limits", "distribution", "dataStatus"):
        assert overview[key] == before[key]
    assert overview["breadth"][0] == before["breadth"][0]
    after = deepcopy(overview)
    assert operation._plan_tpex_aggregate(overview, DAY, aggregate_fact) == (True, False)
    assert overview == after


@pytest.mark.postgres
def test_tpex_aggregate_revision_commits_before_public_api_reads_it(
    monkeypatch,
    pending_aggregate,
    aggregate_fact,
):
    db_url = os.getenv("TEST_TPEX_AGGREGATE_DATABASE_URL")
    if db_url is None or make_url(db_url).database != "tp_home_late_test":
        pytest.skip("requires explicitly selected disposable late-market sandbox")
    url = make_url(db_url)
    assert (url.drivername, url.host, url.port, url.username) == (
        "postgresql+psycopg",
        "127.0.0.1",
        32458,
        "tp_test",
    )
    assert not url.query
    engine = create_engine(url, hide_parameters=True)
    pub, section, fact = (
        operation.HomePublication,
        operation.HomePublicationSection,
        operation.HomeMarketFact,
    )
    base = pending_aggregate
    rid = "synthetic-tpex-aggregate"
    base["publication"]["sourceRunId"] = rid
    for module in (operation, home_read_model):
        monkeypatch.setattr(module, "latest_canonical_trading_date", lambda _: DAY)
    monkeypatch.setattr(reader, "_read_formal_topic_signal_rows", lambda *_: [])
    monkeypatch.setattr(reader, "_signal_history_with_authority", lambda *_, **__: [])
    monkeypatch.setattr(reader, "_read_previous_session_turnover", lambda *_: None)
    monkeypatch.setattr(reader, "_breadth", lambda *_: ([], None, []))
    monkeypatch.setattr(reader, "_read_home_institutional_flow", lambda *a, **kw: None)

    def db():
        with Session(engine) as session:
            yield session

    app = create_app()
    app.dependency_overrides[get_db] = db
    try:
        with engine.begin() as conn:
            assert conn.scalar(text("SELECT current_database()")) == "tp_home_late_test"
            assert conn.scalar(text("SELECT current_user")) == "tp_test"
            conn.execute(text("CREATE SCHEMA IF NOT EXISTS topicpilot"))
            pub.metadata.create_all(conn, tables=[pub.__table__, section.__table__, fact.__table__])
        with Session(engine) as session, session.begin():
            parent = pub(
                trading_date=DAY,
                as_of_at=CLOSE,
                generated_at=CLOSE,
                published_at=CLOSE,
                publication_state="PUBLISHED",
                publication_version=base["publication"]["version"],
                source_run_id=rid,
                source_dataset_id=base["publication"]["sourceDatasetId"],
                lineage_hash="synthetic-parent",
                payload=base,
                completeness={},
            )
            session.add(parent)
            session.flush()
            parent_id = parent.id
            for key in operation.SECTION_KEYS:
                item = base.get(key)
                session.add(
                    section(
                        publication_id=parent_id,
                        section_key=key,
                        status="PARTIAL",
                        data_date=DAY,
                        payload=item if isinstance(item, dict) else {"items": item or []},
                    )
                )
            for kind in ("BREADTH", "TURNOVER"):
                session.add(
                    fact(
                        publication_id=parent_id,
                        fact_type=kind,
                        market="TWO",
                        trading_date=DAY,
                        source=TPEX_DAILY_AGGREGATE_SOURCE,
                        lineage="synthetic",
                        publication_state="UNAVAILABLE",
                        reason_code="WAITING_TPEX_DAILY_AGGREGATE_WINDOW",
                    )
                )

        with TestClient(app) as client:
            before = client.get("/api/v2/home")
            assert before.status_code == 200, before.text
            assert before.json()["marketOverview"]["turnover"][1]["value"] is None
            attempts = []

            def fetch(**kwargs):
                assert kwargs["tpex_only"] and kwargs["target_date"] == DAY
                attempts.append(kwargs["as_of"])
                if len(attempts) == 1:
                    return (
                        replace(
                            aggregate_fact,
                            data_status="UNAVAILABLE",
                            turnover=None,
                            status_reason="PROVIDER_REQUEST_FAILED",
                        ),
                    )
                return (aggregate_fact,)

            monkeypatch.setattr(
                "topicpilot_api.live.post_close.fetch_official_market_aggregates", fetch
            )
            clock = [datetime.combine(DAY, datetime.min.time(), tzinfo=UTC) + timedelta(hours=9)]
            with Session(engine) as session:
                worker = PostCloseUpdater(session, LiveRuntimeConfig(), clock=lambda: clock[0])
                assert not worker.resume_tpex_daily_aggregate(DAY)
                assert not attempts
                clock[0] += timedelta(minutes=1)
                assert not worker.resume_tpex_daily_aggregate(DAY)
                assert len(attempts) == 1
                still_pending = client.get("/api/v2/home")
                assert still_pending.json()["marketOverview"]["turnover"][1]["value"] is None
                clock[0] += timedelta(minutes=5)
                assert worker.resume_tpex_daily_aggregate(DAY)
                assert worker.resume_tpex_daily_aggregate(DAY)
                assert len(attempts) == 2
            after = client.get("/api/v2/home")
            assert after.status_code == 200, after.text
            overview = after.json()["marketOverview"]
            assert overview["turnover"][1]["value"] == 198448672072
            assert overview["turnover"][2]["value"] == 198448672172
            assert overview["breadth"][1]["observed"] == 3
            assert overview["indices"] == before.json()["marketOverview"]["indices"]
            assert (
                overview["institutionFlows"] == before.json()["marketOverview"]["institutionFlows"]
            )
        with Session(engine) as session, session.begin():
            rep = operation.enrich_home_market_publication(
                session,
                trading_date=DAY,
                tpex_aggregate=aggregate_fact,
                now=LATER,
                check_tpex_aggregate=True,
            )
            assert rep["status"] == "NO_CHANGE"
            assert rep["publicationId"] != str(parent_id)
            assert session.get(pub, parent_id).payload == base
            assert session.get(pub, parent_id).publication_state == "SUPERSEDED"
            rows = session.scalars(
                select(fact).where(fact.publication_id == rep["publicationId"])
            ).all()
            assert {(row.market, row.fact_type, row.publication_state) for row in rows} == {
                ("TWO", "BREADTH", "PUBLISHED"),
                ("TWO", "TURNOVER", "PUBLISHED"),
                ("TOTAL", "TURNOVER", "PUBLISHED"),
            }
    finally:
        with engine.begin() as conn:
            conn.execute(delete(pub).where(pub.source_run_id == rid))
        engine.dispose()
