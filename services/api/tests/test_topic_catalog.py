from __future__ import annotations

import json
from datetime import date, datetime
from time import perf_counter

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.exc import SQLAlchemyError

from topicpilot_api.database import get_db
from topicpilot_api.main import create_app
from topicpilot_api.topic_catalog import (
    FORMAL_CURRENT_SNAPSHOT_ROWS_SQL,
    FORMAL_MAPPING_EARLIEST_DATE,
    MAX_HISTORY_DAYS,
    TopicCatalogUnavailable,
    read_formal_snapshot_history,
    read_topic_minimum,
    read_topic_minimum_page,
)
from topicpilot_api.topic_catalog_schemas import (
    TopicMinimumReadPage,
    TopicMinimumSummaryReadPage,
    TopicSnapshotHistoryReadPage,
)
from topicpilot_api.topic_catalog_scope import CatalogDisplayScope, CatalogLabel


class _Result:
    def __init__(self, rows: list[dict]) -> None:
        self.rows = rows

    def mappings(self) -> list[dict]:
        return self.rows


class _Session:
    def __init__(self, *, snapshot_rows: list[dict] | None = None) -> None:
        self.snapshot_rows = snapshot_rows
        self.executed: list[str] = []

    def execute(self, statement, params=None):
        sql = statement.text
        self.executed.append(sql)
        if "FROM topicpilot.topics t" in sql:
            rows = [
                {
                    "topic_id": "parent-id",
                    "slug": "energy",
                    "name": "Energy",
                    "status": "ACTIVE",
                    "dictionary_version": "topics.v1",
                },
                {
                    "topic_id": "leaf-id",
                    "slug": "solar",
                    "name": "Solar",
                    "status": "ACTIVE",
                    "dictionary_version": "topics.v1",
                },
            ]
            if params and params.get("slug") == "solar":
                rows = rows[1:]
            return _Result(rows)
        if "FROM topicpilot.topic_hierarchy h" in sql:
            return _Result(
                [
                    {
                        "parent_topic_id": "parent-id",
                        "parent_slug": "energy",
                        "parent_name": "Energy",
                        "child_topic_id": "leaf-id",
                        "child_slug": "solar",
                        "child_name": "Solar",
                        "relationship_type": "PARENT",
                        "hierarchy_version": "hierarchy.v1",
                        "valid_from": date(2026, 8, 7),
                        "valid_to": None,
                        "display_order": 1,
                    }
                ]
            )
        if "COUNT(*) AS member_count" in sql:
            return _Result(
                [
                    {
                        "topic_id": "leaf-id",
                        "member_count": 1,
                        "relation_version": "relations.v1",
                    }
                ]
            )
        if "FROM topicpilot.instrument_topic_relations r" in sql:
            return _Result(
                [
                    {
                        "topic_id": "leaf-id",
                        "instrument_id": "instrument-id",
                        "instrument_code": "2330",
                        "instrument_name": "Synthetic Instrument",
                        "market_code": "TPE",
                        "relation_type": "RELATED",
                        "relation_version": "relations.v1",
                        "valid_from": date(2026, 8, 7),
                        "valid_to": None,
                    }
                ]
            )
        if "FROM topicpilot.topic_snapshots s" in sql:
            if self.snapshot_rows is None:
                raise SQLAlchemyError("snapshot table unavailable")
            return _Result(self.snapshot_rows)
        raise AssertionError(f"unexpected query: {sql}")

    def scalar(self, statement, params=None):
        return len(self.snapshot_rows or [])


def _snapshot_row(topic_id: str = "leaf-id") -> dict:
    return {
        "snapshot_date": date(2026, 8, 13),
        "topic_id": topic_id,
        "topic_slug": "solar",
        "topic_name": "Solar",
        "topic_direction": "WARMING",
        "topic_score": None,
        "market_grade": None,
        "stock_count": 1,
        "observed_stock_count": 1,
        "coverage_pct": 100,
        "average_change": 1.25,
        "data_status": "COMPLETE",
        "score_status": "DEFERRED",
        "calculation_version": "topic-daily-state.v1",
        "as_of_at": datetime(2026, 8, 13, 8, 0),
        "generated_at": datetime(2026, 8, 13, 8, 0),
        "finalized_at": datetime(2026, 8, 13, 8, 0),
        "published_at": datetime(2026, 8, 13, 8, 0),
        "publication_mode": "FORMAL",
        "publication_state": "PUBLISHED",
        "membership_mode": "PIT_FORMAL",
        "generated_state": "GENERATED",
        "finality_state": "FINAL",
        "trading_day_state": "TRADING",
        "freshness_state": "AS_OF_TRADING_DATE",
        "snapshot_identity": "formal:solar:2026-08-13:hash",
        "correction_sequence": 0,
        "relation_version": "relations.v1",
        "mapping_effective_from": date(2026, 8, 7),
        "membership_snapshot_id": "membership:solar:2026-08-13",
        "membership_snapshot_hash": "membership-hash",
        "source_run_id": "run:2026-08-13",
        "source_artifact_id": "artifact:2026-08-13",
        "source_artifact_hash": "artifact-hash",
        "lineage_hash": "lineage-hash",
        "reference_registry_version": "tw-reference-v1",
        "mapping_policy_version": "topic-membership-pit.v1",
    }


def test_minimum_catalog_keeps_identity_when_formal_snapshot_authority_is_unavailable():
    session = _Session()
    page = read_topic_minimum_page(session, as_of=date(2026, 8, 31), limit=10)
    TopicMinimumReadPage.model_validate(page)

    assert page["total"] == 2
    parent, leaf = page["items"]
    assert parent["kind"] == "PARENT"
    assert parent["members"] == []
    assert parent["currentFormalSnapshot"]["availability"]["state"] == "NOT_APPLICABLE"
    assert leaf["kind"] == "LEAF"
    assert leaf["members"][0]["code"] == "2330"
    assert leaf["currentFormalSnapshot"]["availability"]["state"] == "UNAVAILABLE"
    assert (
        leaf["currentFormalSnapshot"]["availability"]["reasonCode"]
        == "FORMAL_SNAPSHOT_AUTHORITY_UNAVAILABLE"
    )


def test_formal_snapshot_is_consumed_only_after_pit_finality_and_lineage_checks():
    session = _Session(snapshot_rows=[_snapshot_row()])
    page = read_topic_minimum_page(session, as_of=date(2026, 8, 31), limit=10)
    leaf = page["items"][1]

    current = leaf["currentFormalSnapshot"]
    assert current["availability"]["state"] == "AVAILABLE"
    assert current["snapshot"]["publication"]["membershipMode"] == "PIT_FORMAL"
    assert current["snapshot"]["publication"]["finalityState"] == "FINAL"
    assert current["snapshot"]["source"]["lineageHash"] == "lineage-hash"
    TopicMinimumReadPage.model_validate(page)


def test_summary_catalog_uses_member_counts_and_compact_formal_snapshot():
    session = _Session(snapshot_rows=[_snapshot_row()])
    page = read_topic_minimum_page(session, as_of=date(2026, 8, 31), limit=10, view="summary")
    TopicMinimumSummaryReadPage.model_validate(page)

    parent, leaf = page["items"]
    assert len(session.executed) == 4
    assert parent["memberCount"] is None
    assert leaf["memberCount"] == 1
    assert "members" not in leaf
    assert leaf["currentFormalSnapshot"]["availability"]["state"] == "AVAILABLE"
    snapshot = leaf["currentFormalSnapshot"]["snapshot"]
    assert snapshot["scoreStatus"] == "DEFERRED"
    assert snapshot["topicScore"] is None
    assert "source" not in snapshot
    assert "publication" not in snapshot


def test_summary_catalog_keeps_snapshot_authority_fail_closed():
    page = read_topic_minimum_page(_Session(), as_of=date(2026, 8, 31), limit=10, view="summary")
    TopicMinimumSummaryReadPage.model_validate(page)

    leaf = page["items"][1]
    assert leaf["memberCount"] == 1
    assert leaf["currentFormalSnapshot"]["availability"]["state"] == "UNAVAILABLE"
    assert (
        leaf["currentFormalSnapshot"]["availability"]["reasonCode"]
        == "FORMAL_SNAPSHOT_AUTHORITY_UNAVAILABLE"
    )


def test_summary_catalog_payload_is_over_80_percent_smaller_for_large_page_fixture():
    as_of = date(2026, 12, 3)
    topics = [
        {
            "topic_id": f"topic-{index}",
            "slug": f"topic-{index}",
            "name": f"Synthetic Topic {index}",
            "status": "ACTIVE",
            "dictionary_version": "topics.v1",
        }
        for index in range(132)
    ]
    members = [
        {
            "topic_id": topic["topic_id"],
            "instrument_id": f"instrument-{index}-{member_index}",
            "instrument_code": f"{index:04d}{member_index:02d}",
            "instrument_name": f"Synthetic Instrument {index}-{member_index}",
            "market_code": "TPE",
            "relation_type": "RELATED",
            "relation_version": "relations.v1",
            "valid_from": date(2026, 8, 7),
            "valid_to": None,
        }
        for index, topic in enumerate(topics)
        for member_index in range(18)
    ]
    snapshots = []
    for topic in topics:
        row = _snapshot_row(topic["topic_id"])
        row.update(
            {
                "topic_slug": topic["slug"],
                "topic_name": topic["name"],
                "snapshot_date": as_of,
            }
        )
        snapshots.append(row)

    class _LargeSession:
        def __init__(self):
            self.executed = []

        def execute(self, statement, params=None):
            sql = statement.text
            self.executed.append(sql)
            if "FROM topicpilot.topics t" in sql:
                return _Result(topics)
            if "FROM topicpilot.topic_hierarchy h" in sql:
                return _Result([])
            if "COUNT(*) AS member_count" in sql:
                return _Result(
                    [
                        {
                            "topic_id": topic["topic_id"],
                            "member_count": 18,
                            "relation_version": "relations.v1",
                        }
                        for topic in topics
                    ]
                )
            if "FROM topicpilot.instrument_topic_relations r" in sql:
                return _Result(members)
            if "FROM topicpilot.topic_snapshots s" in sql:
                return _Result(snapshots)
            raise AssertionError(f"unexpected query: {sql}")

    def encoded_size(payload):
        return len(
            json.dumps(
                payload,
                ensure_ascii=False,
                separators=(",", ":"),
                default=lambda value: (
                    value.isoformat() if isinstance(value, (date, datetime)) else str(value)
                ),
            ).encode("utf-8")
        )

    full_session = _LargeSession()
    summary_session = _LargeSession()
    started = perf_counter()
    full = read_topic_minimum_page(full_session, as_of=as_of, limit=500)
    full_ms = (perf_counter() - started) * 1000
    started = perf_counter()
    summary = read_topic_minimum_page(summary_session, as_of=as_of, limit=500, view="summary")
    summary_ms = (perf_counter() - started) * 1000
    full_bytes = encoded_size(full)
    summary_bytes = encoded_size(summary)
    reduction = 1 - summary_bytes / full_bytes

    assert len(full_session.executed) == len(summary_session.executed) == 4
    assert reduction >= 0.8
    print(
        f"catalog fixture: full={full_bytes}B/{full_ms:.2f}ms, "
        f"summary={summary_bytes}B/{summary_ms:.2f}ms, reduction={reduction:.1%}, "
        f"SQL calls={len(summary_session.executed)}"
    )


def test_bounded_history_returns_only_formal_published_leaf_rows():
    session = _Session(snapshot_rows=[_snapshot_row()])
    result = read_formal_snapshot_history(
        session,
        "solar",
        as_of=date(2026, 8, 31),
        from_date=date(2026, 8, 7),
        to_date=date(2026, 8, 13),
        limit=10,
    )

    assert result["availability"]["state"] == "AVAILABLE"
    assert result["total"] == 1
    assert result["items"][0]["snapshotDate"] == date(2026, 8, 13)
    TopicSnapshotHistoryReadPage.model_validate(result)


def test_pre_boundary_history_is_unavailable_and_does_not_read_snapshot_rows():
    session = _Session(snapshot_rows=[_snapshot_row()])
    result = read_formal_snapshot_history(
        session,
        "solar",
        as_of=date(2026, 8, 31),
        from_date=date(2026, 8, 6),
        to_date=date(2026, 8, 13),
        limit=10,
    )

    assert result["items"] == []
    assert result["availability"]["state"] == "UNAVAILABLE"
    assert result["availability"]["reasonCode"] == "PRE_FORMAL_SNAPSHOT_BOUNDARY"
    assert not any(":from_date" in query for query in session.executed)


def test_history_window_is_bounded():
    assert MAX_HISTORY_DAYS == 366
    assert "PUBLISHED" in FORMAL_CURRENT_SNAPSHOT_ROWS_SQL.text
    assert "PIT_FORMAL" in FORMAL_CURRENT_SNAPSHOT_ROWS_SQL.text
    assert date(2026, 8, 7) == FORMAL_MAPPING_EARLIEST_DATE


def test_openapi_documents_minimum_topic_contract():
    schema = create_app().openapi()
    paths = schema["paths"]
    assert {
        "/api/v2/topic-catalog",
        "/api/v2/topic-catalog/{slug}",
        "/api/v2/topic-catalog/{slug}/snapshot",
        "/api/v2/topic-catalog/{slug}/snapshots",
    } <= set(paths)
    snapshot_response = paths["/api/v2/topic-catalog/{slug}/snapshot"]["get"]["responses"]["200"]
    assert snapshot_response["content"]["application/json"]["schema"]["$ref"].endswith(
        "/TopicCurrentSnapshotRead"
    )
    assert "post" not in paths["/api/v2/topic-catalog"]
    catalog_get = paths["/api/v2/topic-catalog"]["get"]
    assert any(
        parameter["name"] == "view"
        and parameter["schema"]["default"] == "full"
        and parameter["schema"]["enum"] == ["full", "summary"]
        for parameter in catalog_get["parameters"]
    )
    assert "TopicMinimumReadPage" in schema["components"]["schemas"]
    assert "TopicMinimumSummaryReadPage" in schema["components"]["schemas"]
    catalog_response_schema = catalog_get["responses"]["200"]["content"]["application/json"][
        "schema"
    ]
    catalog_response_refs = {
        item["$ref"].rsplit("/", 1)[-1] for item in catalog_response_schema["anyOf"]
    }
    assert catalog_response_refs == {
        "TopicMinimumReadPage",
        "TopicMinimumSummaryReadPage",
    }
    topic_list = paths["/api/v2/topics"]["get"]
    assert any(
        parameter["name"] == "view" and parameter["schema"]["default"] == "full"
        for parameter in topic_list["parameters"]
    )
    assert "TopicReadModelPage" in schema["components"]["schemas"]
    assert "TopicReadModelSummaryPage" in schema["components"]["schemas"]
    topic_response_schema = topic_list["responses"]["200"]["content"]["application/json"]["schema"]
    topic_response_refs = {
        item["$ref"].rsplit("/", 1)[-1] for item in topic_response_schema["anyOf"]
    }
    assert topic_response_refs == {"TopicReadModelPage", "TopicReadModelSummaryPage"}


def test_minimum_api_routes_serialize_identity_and_parent_fail_closed_boundary():
    session = _Session()
    app = create_app()

    def override_db():
        yield session

    app.dependency_overrides[get_db] = override_db
    with TestClient(app) as client:
        catalog = client.get("/api/v2/topic-catalog", params={"asOf": "2026-08-31"})
        parent_snapshot = client.get("/api/v2/topic-catalog/energy/snapshot")

    assert catalog.status_code == 200
    assert catalog.json()["items"][1]["members"][0]["code"] == "2330"
    assert parent_snapshot.status_code == 200
    assert parent_snapshot.json()["availability"]["state"] == "NOT_APPLICABLE"


def test_catalog_display_scope_uses_materialized_rows_without_rewriting_history() -> None:
    session = _Session(snapshot_rows=[_snapshot_row()])
    effective = date(2026, 8, 15)
    scope = CatalogDisplayScope(
        effective,
        (
            CatalogLabel("parent-id", "energy", "Energy"),
            CatalogLabel("leaf-id", "new-solar", "New solar", "parent-id"),
        ),
        (("leaf-id", "instrument-id", "PRIMARY"),),
    )
    original_execute = session.execute

    def execute(statement, params=None):
        result = original_execute(statement, params)
        if "FROM topicpilot.instrument_topic_relations r" in statement.text:
            for row in result.rows:
                if "relation_type" in row:
                    row["relation_type"] = "PRIMARY"
        return result

    session.execute = execute

    historical = read_topic_minimum(session, "solar", as_of=date(2026, 8, 14), display_scope=scope)
    assert historical["slug"] == "solar"
    current = read_topic_minimum(session, "new-solar", as_of=effective, display_scope=scope)
    assert current["topicId"] == historical["topicId"]
    assert current["members"] == historical["members"]
    assert current["currentFormalSnapshot"]["snapshot"] is None
    full = read_topic_minimum_page(session, as_of=effective, display_scope=scope)
    assert full["items"][0]["hierarchy"]["children"][0]["slug"] == "new-solar"
    summary = read_topic_minimum_page(session, as_of=effective, view="summary", display_scope=scope)
    assert summary["total"] == full["total"] == 2
    assert summary["items"][1]["memberCount"] == 1
    assert summary["items"][1]["slug"] == "new-solar"


def test_missing_scope_is_not_silently_replaced_by_old_catalog() -> None:
    scope = CatalogDisplayScope(
        date(2026, 8, 14),
        (
            CatalogLabel("parent-id", "energy", "Energy"),
            CatalogLabel("leaf-id", "solar", "Solar", "parent-id"),
        ),
        (("leaf-id", "missing-instrument-id", "PRIMARY"),),
    )
    with pytest.raises(TopicCatalogUnavailable, match="Selected catalog version is incomplete"):
        read_topic_minimum_page(_Session(), as_of=date(2026, 8, 15), display_scope=scope)
