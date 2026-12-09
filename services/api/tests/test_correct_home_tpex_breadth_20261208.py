"""Tests for the date-scoped, append-only TPEx Home repair."""

from __future__ import annotations

from copy import deepcopy
from dataclasses import replace
from datetime import UTC, date, datetime
from decimal import Decimal

import pytest

from topicpilot_api import correct_home_tpex_breadth_20261208 as operation
from topicpilot_api.home_v2_publication import (
    _json_safe,
    empty_home_v2,
    normalize_home_publication_for_read,
)
from topicpilot_api.market_data.aggregate_contract import (
    TPEX_DAILY_AGGREGATE_ENDPOINT,
    TPEX_DAILY_AGGREGATE_SOURCE,
    MarketAggregateResult,
)

CLOSE = datetime(2026, 12, 8, 5, 30, tzinfo=UTC)
NOW = datetime(2026, 12, 9, 1, 0, tzinfo=UTC)


@pytest.fixture
def fact():
    return MarketAggregateResult(
        market="TWO",
        trading_date=operation.DAY,
        turnover=Decimal("1"),
        currency="TWD",
        turnover_unit="TWD",
        turnover_scale=0,
        eligible=900,
        observed=863,
        advancers=633,
        decliners=172,
        unchanged=58,
        unavailable=37,
        limit_up_count=None,
        limit_down_count=None,
        source=TPEX_DAILY_AGGREGATE_SOURCE,
        source_endpoint=TPEX_DAILY_AGGREGATE_ENDPOINT,
        lineage="official test fact; turnover must not be consumed",
        retrieved_at=NOW,
        as_of=CLOSE,
        data_status="AVAILABLE",
        status_reason=None,
        response_content_hash=operation.EXPECTED_HASH,
    )


@pytest.fixture
def original():
    result = _json_safe(empty_home_v2(CLOSE))
    result["asOf"] = "2026-12-08"
    result["publication"].update(
        state="PUBLISHED",
        tradingDate=result["asOf"],
        asOf=CLOSE.isoformat(),
        publishedAt=CLOSE.isoformat(),
        sourceDatasetId=operation.ORIGINAL_DATASET,
        sourceRunId=operation.ORIGINAL_RUN,
    )
    overview = result["marketOverview"]
    overview.update(
        dataDate=result["asOf"],
        updatedAt=CLOSE.isoformat(),
        dataStatus="PARTIAL",
        trackedStockCount=None,
        trackedTopicCount=107,
    )
    overview["marketHealth"] = {
        **dict.fromkeys(
            (
                "totalStocks",
                "observed",
                "breadthEligible",
                "advance",
                "decline",
                "flat",
                "net",
                "advancePct",
                "declinePct",
                "flatPct",
                "unavailable",
            )
        ),
        "market": "TPE+TWO",
        "status": "PARTIAL",
    }
    overview["breadth"] = [
        {
            "market": "TPE",
            "eligible": 1000,
            "observed": 990,
            "advance": 500,
            "decline": 400,
            "flat": 90,
            "unavailable": 10,
            "coverage": {"status": "AVAILABLE"},
            "asOf": CLOSE.isoformat(),
            "source": "TWSE",
        },
        {
            **dict.fromkeys(operation.COUNT_KEYS),
            "market": "TWO",
            "asOf": None,
            "coverage": {"status": "UNAVAILABLE", "reasonCode": "PROVIDER_REQUEST_FAILED"},
            "source": TPEX_DAILY_AGGREGATE_SOURCE,
        },
    ]
    result["dataQuality"]["status"] = "PARTIAL"
    return result


def test_append_payload_exclusively_corrects_scoped_counts(original, fact):
    snapshot = deepcopy(original)
    corrected = operation.build_correction(original, fact, NOW)
    assert original == snapshot
    overview = corrected["marketOverview"]
    assert overview["breadth"][0] == original["marketOverview"]["breadth"][0]
    tpex = overview["breadth"][1]
    assert tuple(tpex[key] for key in operation.COUNT_KEYS) == operation.EXPECTED_COUNTS
    assert tpex["coverage"]["correction"]["responseContentHash"] == operation.EXPECTED_HASH
    assert overview["trackedStockCount"] == 1900
    health = overview["marketHealth"]
    assert (health["status"], health["observed"], health["breadthEligible"], health["net"]) == (
        "AVAILABLE",
        1853,
        1853,
        561,
    )
    assert health["advancePct"] == round(1133 / 1853 * 100, 4)
    for key in ("dataStatus", "trackedTopicCount", "indices", "turnover", "distribution", "limits"):
        assert overview.get(key) == original["marketOverview"].get(key)
    for key in (
        "dailyFocus",
        "mainTopics",
        "marketPulse",
        "heatingTopics",
        "coolingTopics",
        "sectionStatuses",
    ):
        assert corrected[key] == original[key]
    assert corrected["dataQuality"]["status"] == "PARTIAL"
    assert corrected["publication"]["sourceDatasetId"] == operation.CORRECTED_DATASET
    marker = corrected["publication"]["lineage"]["homeBreadthCorrection"]
    assert marker["supersedesSourceDatasetId"] == operation.ORIGINAL_DATASET
    assert marker["sourceDatasetId"] == operation.CORRECTED_DATASET
    assert (marker["tradingDate"], marker["market"], marker["factType"]) == (
        "2026-12-08",
        "TWO",
        "BREADTH",
    )


@pytest.mark.parametrize(
    "change",
    [
        {"trading_date": date(2026, 12, 9)},
        {"market": "TPE"},
        {"response_content_hash": "0" * 64},
        {"advancers": 634},
    ],
)
def test_reject_wrong_official_evidence(fact, change):
    with pytest.raises(ValueError, match="TPEX_OFFICIAL_EVIDENCE_MISMATCH"):
        operation.validate_fact(replace(fact, **change))


def test_reject_wrong_parent_and_nonmissing_value(original, fact):
    original["publication"]["sourceRunId"] = "unapproved"
    with pytest.raises(ValueError, match="HOME_ORIGINAL_IDENTITY_MISMATCH"):
        operation.build_correction(original, fact, NOW)
    original["publication"]["sourceRunId"] = operation.ORIGINAL_RUN
    original["marketOverview"]["breadth"][1]["observed"] = 0
    with pytest.raises(ValueError, match="HOME_ORIGINAL_BREADTH_MISMATCH"):
        operation.build_correction(original, fact, NOW)


def test_daily_focus_scope_detected_by_real_normalizer(monkeypatch, original, fact):
    corrected = operation.build_correction(original, fact, NOW)
    monkeypatch.setattr(
        operation,
        "read_latest_home_publication",
        lambda *_args, **_kwargs: normalize_home_publication_for_read(original),
    )
    monkeypatch.setattr(operation, "_read_formal_topic_signal_rows", lambda *_args: [])
    monkeypatch.setattr(operation, "_signal_history_with_authority", lambda *_args, **_kwargs: [])

    class SessionDouble:
        def in_transaction(self):
            return True

    class CorrectedOnlySchema:
        @staticmethod
        def model_validate(payload):
            # This validation would reject the deployed partial parent on an
            # older checkout. The parent must never be passed through it.
            assert payload["marketOverview"]["trackedStockCount"] is not None

    monkeypatch.setattr(operation, "HomeResponse", CorrectedOnlySchema)
    assert operation.daily_focus_diff(SessionDouble(), corrected)["dailyFocusChanged"] is True


@pytest.mark.parametrize(
    "args",
    [
        ["--apply"],
        ["--confirm-production-2026-12-08-tpex-breadth"],
        ["--apply", "--confirm-production-2026-12-08-tpex-breadth"],
        ["--expected-sha", "dcc5fc32"],
        ["--date", "2026-12-09"],
    ],
)
def test_cli_rejects_unapproved_invocations_before_provider_or_db(monkeypatch, args):
    monkeypatch.delenv("TOPICPILOT_HOME_TPEX_CORRECTION_SCOPE", raising=False)
    monkeypatch.setattr(operation, "fetch_fact", lambda: pytest.fail("must not fetch"))
    with pytest.raises(SystemExit) as exc:
        operation.main(args)
    assert exc.value.code == 2


def test_cli_does_not_fall_back_to_ambient_db_url(monkeypatch, capsys):
    monkeypatch.setenv("DATABASE_URL", "postgresql://ambient:secret@invalid/database")
    monkeypatch.delenv("TOPICPILOT_HOME_TPEX_DB_URL", raising=False)
    monkeypatch.setattr(operation, "fetch_fact", lambda: pytest.fail("must not fetch"))
    assert operation.main([]) == 1
    output = capsys.readouterr().out
    assert "HOME_CORRECTION_DB_URL_NOT_CONFIGURED" in output
    assert "secret" not in output


def test_apply_hard_blocks_on_daily_focus_drift_before_any_insert(monkeypatch, original, fact):
    from types import SimpleNamespace

    published = SimpleNamespace(
        id="parent",
        published_at=CLOSE,
        payload=original,
        source_dataset_id=operation.ORIGINAL_DATASET,
        publication_state="PUBLISHED",
    )
    sections = [SimpleNamespace(section_key=key) for key in operation.SECTION_KEYS]
    failed_fact = SimpleNamespace(
        market="TWO",
        fact_type="BREADTH",
        publication_state="UNAVAILABLE",
        coverage={"reasonCode": "PROVIDER_REQUEST_FAILED"},
        trading_date=operation.DAY,
    )
    answers = iter([[operation.MIGRATION], None, published, published, sections, [failed_fact]])

    class WriterDouble:
        def __init__(self):
            self.executed = []

        def execute(self, stmt):
            self.executed.append(str(stmt))

        def scalars(self, _stmt):
            answer = next(answers)
            return SimpleNamespace(
                all=lambda: answer, one_or_none=lambda: answer, one=lambda: answer
            )

        def add(self, _record):
            pytest.fail("scope drift must block before writes")

    monkeypatch.setattr(operation, "daily_focus_diff", lambda *_: {"dailyFocusChanged": True})
    db = WriterDouble()
    result = operation.run(db, fact, apply=True)
    assert (result["status"], result["code"]) == ("BLOCKED", "HOME_DAILY_FOCUS_SCOPE_CHANGE")
    assert any("SHARE ROW EXCLUSIVE" in stmt for stmt in db.executed)


@pytest.fixture
def authorized_daily_focus():
    def signal(signal_id, status, summary):
        return {
            "signalId": signal_id,
            "signalStatus": status,
            "isActive": status == "ACTIVE",
            "summary": summary,
        }

    def payload(rows):
        return {
            "headline": operation.EXPECTED_HEADLINE,
            "signals": rows,
            "bullets": [row["summary"] for row in rows if row["isActive"]][:4],
        }

    nonbreadth = signal("MARKET_DUAL_SPLIT", "ACTIVE", "Original market bullet")
    topic = signal("TOPIC_EXPANSION", "ACTIVE", "Original topic bullet")
    allowed = [
        "BREADTH_RED_INDEX_DISCONNECT",
        operation.BROAD_ADVANCE,
        "BREADTH_DECLINERS_DOMINATE",
    ]
    original = payload([nonbreadth, *[signal(k, "NOT_EVALUABLE", "") for k in allowed], topic])
    updated = payload(
        [
            nonbreadth,
            signal(allowed[0], "INACTIVE", ""),
            signal(allowed[1], "ACTIVE", "Broad advance"),
            signal(allowed[2], "INACTIVE", ""),
            topic,
        ]
    )
    return deepcopy(original), deepcopy(updated)


def test_allow_only_known_breadth_scope_and_derived_bullet(authorized_daily_focus):
    before, after = authorized_daily_focus
    diff = operation.evaluate_daily_focus_scope(before, after)
    assert diff["dailyFocusScopeAllowed"]
    assert not diff["dailyFocusHeadlineChanged"]
    assert diff["dailyFocusActiveAfter"] == [
        "MARKET_DUAL_SPLIT",
        operation.BROAD_ADVANCE,
        "TOPIC_EXPANSION",
    ]


@pytest.mark.parametrize("unexpected", ["topic", "headline", "bullet", "additional_active"])
def test_allowlist_blocks_any_other_public_change(authorized_daily_focus, unexpected):
    before, after = authorized_daily_focus
    if unexpected == "topic":
        after["signals"][-1]["evidence"] = "changed unrelated formal topic evidence"
    elif unexpected == "headline":
        after["headline"] = "changed headline"
    elif unexpected == "additional_active":
        after["signals"][1].update(isActive=True, signalStatus="ACTIVE")
    else:
        after["bullets"].append("unexpected independent bullet")
    assert not operation.evaluate_daily_focus_scope(before, after)["dailyFocusScopeAllowed"]


def test_apply_rejects_a_later_published_envelope_before_reading_base(fact):
    from types import SimpleNamespace

    answers = iter([[operation.MIGRATION], "subsequent record"])

    class WriterDouble:
        def execute(self, _stmt):
            pass

        def scalars(self, _stmt):
            answer = next(answers)
            return SimpleNamespace(all=lambda: answer, one_or_none=lambda: answer)

    with pytest.raises(ValueError, match="HOME_CORRECTION_LATER_DATE_ALREADY_PUBLISHED"):
        operation.run(WriterDouble(), fact, apply=True)


@pytest.mark.postgres
def test_disposable_postgres_atomic_apply_and_rollback(monkeypatch, original, fact):
    import os
    from concurrent.futures import ThreadPoolExecutor

    from sqlalchemy import create_engine, delete, func, inspect, select, text
    from sqlalchemy.engine import make_url
    from sqlalchemy.orm import Session

    from topicpilot_api import home_v2_publication as reader

    db_url = os.environ.get("TOPICPILOT_CORRECTION_SANDBOX_URL")
    if db_url is None:
        pytest.skip("requires explicit TopicPilot correction sandbox URL")
    url = make_url(db_url)
    assert (url.drivername, url.host, url.port, url.database, url.username) == (
        "postgresql+psycopg",
        "127.0.0.1",
        54892,
        "topicpilot_sandbox",
        "tp_test",
    )
    assert not url.query, "sandbox URL must not redirect to another host"
    engine = create_engine(url, isolation_level="READ COMMITTED", hide_parameters=True)
    publication, section, market_fact = (
        operation.HomePublication,
        operation.HomePublicationSection,
        operation.HomeMarketFact,
    )
    for name, implementation in (
        ("_read_formal_topic_signal_rows", lambda *_: []),
        ("_read_home_institutional_flow", lambda *_: None),
        ("_read_previous_session_turnover", lambda *_: None),
    ):
        monkeypatch.setattr(reader, name, implementation)
        if hasattr(operation, name):
            monkeypatch.setattr(operation, name, implementation)
    monkeypatch.setattr(reader, "_breadth", lambda *_: ([], None, []))
    # Keep the actual date-scoped public reader and signal normalizer.
    # Skip only their source-table enrichments not needed by this synthetic model.
    monkeypatch.setattr(reader, "_signal_history_with_authority", lambda *_, **_kw: [])
    monkeypatch.setattr(operation, "_signal_history_with_authority", lambda *_, **_kw: [])
    overview = original["marketOverview"]
    tpe = overview["breadth"][0]
    for item in overview["breadth"]:
        item["coverage"]["universeLabel"] = "synthetic formal market universe"
    tpe.update(eligible=1087, observed=1073, advance=795, decline=214, flat=64, unavailable=14)
    overview["indices"] = [
        {
            "market": code,
            "indexCode": code,
            "indexName": code,
            "tradingDate": "2026-12-08",
            "value": 101.25,
            "previousClose": 100,
            "change": rate,
            "changePct": rate,
            "asOf": CLOSE.isoformat(),
            "status": "AVAILABLE",
        }
        for code, rate in (("TPE", 0.06), ("TWO", 1.25))
    ]
    overview["distribution"] = {
        "market": "TPE+TWO",
        "status": "PARTIAL",
        "eligible": 3,
        "excluded": 1,
        "buckets": [],
        "coverage": {"synthetic": True},
        "asOf": CLOSE.isoformat(),
        "source": "synthetic",
    }
    overview["turnover"] = [
        {
            "market": code,
            "tradingDate": "2026-12-08",
            "value": value,
            "currency": "TWD",
            "unit": "TWD",
            "scale": 0,
            "asOf": CLOSE.isoformat(),
            "status": "AVAILABLE" if value else "UNAVAILABLE",
        }
        for code, value in (("TPE", 123456.0), ("TWO", None))
    ]

    older = "synthetic-pg-integration-older"
    later = "synthetic-pg-integration-later"
    test_ids = [older, later, operation.ORIGINAL_DATASET, operation.CORRECTED_DATASET]

    def record(target, dataset, payload, state="PUBLISHED"):
        return publication(
            trading_date=target,
            as_of_at=CLOSE,
            generated_at=CLOSE,
            published_at=CLOSE,
            publication_state=state,
            publication_version=original["publication"]["version"],
            source_run_id=operation.ORIGINAL_RUN,
            source_dataset_id=dataset,
            lineage_hash="synthetic",
            completeness=payload["publication"]["completeness"],
            payload=payload,
        )

    def snapshot():
        with Session(engine) as session:
            return tuple(
                session.scalar(select(func.count()).select_from(model))
                for model in (publication, section, market_fact)
            )

    try:
        with engine.begin() as db:
            assert db.scalar(text("SELECT current_database()")) == "topicpilot_sandbox"
            assert db.scalar(text("SELECT current_user")) == "tp_test"
            db.execute(text("CREATE SCHEMA IF NOT EXISTS topicpilot"))
            publication.metadata.create_all(
                db, tables=[publication.__table__, section.__table__, market_fact.__table__]
            )
            db.execute(
                text(
                    "CREATE TABLE IF NOT EXISTS public.alembic_version "
                    "(version_num varchar(255) primary key)"
                )
            )
            db.execute(
                text(
                    "INSERT INTO public.alembic_version VALUES (:revision) ON CONFLICT DO NOTHING"
                ),
                {"revision": operation.MIGRATION},
            )
            assert db.execute(
                text("SELECT version_num FROM public.alembic_version")
            ).scalars().all() == [
                operation.MIGRATION,
            ]
            # Cleanup is restricted to the four fixed synthetic test identities.
            db.execute(delete(publication).where(publication.source_dataset_id.in_(test_ids)))
        with Session(engine) as session, session.begin():
            parent = record(operation.DAY, operation.ORIGINAL_DATASET, original)
            session.add_all([parent, record(date(2026, 12, 7), older, original)])
            session.flush()
            parent_id = parent.id
            parent_metadata = operation.copied_columns(parent)
            parent_updated_at = parent.updated_at
            for key in operation.SECTION_KEYS:
                session.add(
                    section(
                        publication_id=parent_id,
                        section_key=key,
                        status="PARTIAL",
                        data_date=operation.DAY,
                        as_of_at=CLOSE,
                        source="synthetic",
                        payload=overview if key == "marketOverview" else {"items": []},
                    )
                )
            for row in overview["breadth"]:
                session.add(
                    market_fact(
                        publication_id=parent_id,
                        fact_type="BREADTH",
                        market=row["market"],
                        trading_date=operation.DAY,
                        session="CLOSE",
                        as_of_at=CLOSE,
                        source="synthetic",
                        lineage="synthetic",
                        publication_state="PUBLISHED" if row["observed"] else "UNAVAILABLE",
                        reason_code=None if row["observed"] else "NO_FORMAL_MARKET_BREADTH",
                        coverage=row["coverage"],
                    )
                )

        initial = snapshot()
        assert initial == (2, len(operation.SECTION_KEYS), 2)
        with Session(engine) as session, session.begin():
            dry = operation.run(session, fact, apply=False)
            assert session.scalar(text("SHOW transaction_read_only")) == "on"
        assert dry["status"] == "DRY_RUN"
        assert dry["originalPublicationState"] == "PUBLISHED"
        assert dry["plannedOriginalPublicationState"] == "SUPERSEDED"
        assert dry["trackedStockCount"] == 1987 and dry["dailyFocusScopeAllowed"]
        assert snapshot() == initial

        readback = operation.verify_readback

        def fail_revalidation(*_args):
            raise ValueError("synthetic forced final verification failure")

        with monkeypatch.context() as scoped:
            scoped.setattr(operation, "verify_readback", fail_revalidation)
            with (
                pytest.raises(ValueError, match="synthetic forced final verification failure"),
                Session(engine) as session,
                session.begin(),
            ):
                operation.run(session, fact, apply=True)
        assert operation.verify_readback is readback
        assert snapshot() == initial
        with Session(engine) as session:
            assert session.get(publication, parent_id).publication_state == "PUBLISHED"

        def run_writer():
            with Session(engine) as session, session.begin():
                return operation.run(session, fact, apply=True)

        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda _: run_writer(), range(2)))
        assert {result["status"] for result in results} == {"APPLIED", "IDEMPOTENT"}
        assert len({result["publicationId"] for result in results}) == 1
        assert len({result["dailyFocusHash"] for result in results}) == 1
        assert snapshot() == (3, 2 * len(operation.SECTION_KEYS), 4)

        with Session(engine) as session, session.begin():
            archived = session.get(publication, parent_id)
            assert archived.payload == original
            assert archived.publication_state == "SUPERSEDED"
            assert archived.updated_at == parent_updated_at
            assert operation.copied_columns(archived) == {
                **parent_metadata,
                "publication_state": "SUPERSEDED",
            }
            active_history = reader._read_signal_home_history(session, date(2026, 12, 9))
            assert [item["tradingDate"] for item in active_history] == [
                operation.DAY,
                date(2026, 12, 7),
            ]
            assert active_history[0]["marketOverview"]["trackedStockCount"] == 1987
            public = reader.read_latest_home_publication(session, trading_date=operation.DAY)
            assert public["publication"]["sourceDatasetId"] == operation.CORRECTED_DATASET
            assert public["marketOverview"]["breadth"][0] == overview["breadth"][0] | {
                "coverage": {
                    **overview["breadth"][0]["coverage"],
                    "universeLabel": public["marketOverview"]["breadth"][0]["coverage"][
                        "universeLabel"
                    ],
                }
            }
            for key in ("indices", "turnover", "distribution"):
                assert public["marketOverview"][key] == overview[key]
            assert public["dailyFocus"]["headline"] == operation.EXPECTED_HEADLINE
            assert (
                public["dailyFocus"]["signals"] and public["mainTopics"] == original["mainTopics"]
            )
            assert operation.run(session, fact, apply=True)["status"] == "IDEMPOTENT"

        with Session(engine) as session, session.begin():
            session.add(record(date(2026, 12, 9), later, original, state="UNAVAILABLE"))
        with (
            pytest.raises(ValueError, match="HOME_CORRECTION_LATER_DATE_ALREADY_PUBLISHED"),
            Session(engine) as session,
            session.begin(),
        ):
            operation.run(session, fact, apply=True)
        assert snapshot() == (4, 2 * len(operation.SECTION_KEYS), 4)
    finally:
        with engine.begin() as db:
            assert db.scalar(text("SELECT current_database()")) == "topicpilot_sandbox"
            if inspect(db).has_table("home_publications", schema="topicpilot"):
                db.execute(delete(publication).where(publication.source_dataset_id.in_(test_ids)))
        engine.dispose()
