"""Plan a dated topic-catalog release without changing database state.

This planner is not a publisher and cannot turn candidate approval into formal
authority. The input inventory includes inactive, old and future versions.
"""

from __future__ import annotations

import hashlib
import json
from collections import Counter, defaultdict
from datetime import date
from typing import Any
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.engine import Engine

_MARKETS = frozenset({"TPE", "TWO"})
_TYPES = frozenset({"PRIMARY", "SECONDARY"})
_ROLES = frozenset({"CORE", "REPRESENTATIVE", "RELATED"})
_HISTORICAL_STATES = frozenset({"DEPRECATED", "REJECTED"})
_STATEMENTS = {
    "markets": "SELECT id, code, is_active, valid_from, valid_to FROM topicpilot.markets",
    "instruments": (
        "SELECT id, market_id, instrument_code, instrument_type, is_active, valid_from, "
        "valid_to FROM topicpilot.instruments"
    ),
    "topics": "SELECT id, slug, name, status, valid_from, valid_to FROM topicpilot.topics",
    "topic_hierarchy": (
        "SELECT id, child_topic_id, parent_topic_id, relationship_type, "
        "valid_from, valid_to FROM topicpilot.topic_hierarchy"
    ),
    "instrument_topic_relations": (
        "SELECT id, instrument_id, topic_id, relation_type, structural_role, approval_state, "
        "superseded_by_authority_id, supersedes_authority_id, authority_version, "
        "source_artifact_id, source_artifact_hash, approval_reference, correction_sequence, "
        "lineage_hash, relation_version, valid_from, valid_to "
        "FROM topicpilot.instrument_topic_relations"
    ),
}


class ReleasePlanError(ValueError):
    """Malformed, ambiguous or incomplete planning input."""


def read_catalog_inventory(engine: Engine) -> dict[str, list[dict[str, Any]]]:
    """Read one consistent inventory. No fallback to an alternate connection."""
    if engine.dialect.name != "postgresql":
        raise ReleasePlanError("PostgreSQL is required for the inventory")
    with (
        engine.connect().execution_options(isolation_level="REPEATABLE READ") as conn,
        conn.begin(),
    ):
        conn.exec_driver_sql("SET TRANSACTION READ ONLY")
        if conn.exec_driver_sql("SHOW transaction_read_only").scalar_one() != "on":
            raise ReleasePlanError("inventory requires a read-only transaction")
        return {
            key: [dict(row) for row in conn.execute(text(sql)).mappings()]
            for key, sql in _STATEMENTS.items()
        }


def _day(value: str | date | None) -> date | None:
    return date.fromisoformat(value) if isinstance(value, str) else value


def _effective(row: dict[str, Any], effective: date) -> bool:
    start, end = _day(row.get("valid_from")), _day(row.get("valid_to"))
    return (start is None or start <= effective) and (end is None or effective <= end)


def _future(row: dict[str, Any], effective: date) -> bool:
    start = _day(row.get("valid_from"))
    return start is not None and start > effective


def _uuid(raw: Any) -> str:
    try:
        return str(UUID(str(raw)))
    except ValueError as e:
        raise ReleasePlanError("invalid canonical UUID") from e


def _unique(rows, key):
    result = {}
    for row in rows:
        k = key(row)
        if k in result:
            raise ReleasePlanError("duplicate input key")
        result[k] = row
    return result


def _checked_name(raw: Any, limit: int) -> str:
    if not isinstance(raw, str) or not raw or raw != raw.strip() or len(raw) > limit:
        raise ReleasePlanError("invalid catalog label")
    return raw


def _fingerprint(rows: dict[str, list[dict[str, Any]]]) -> str:
    canonical = {
        k: sorted(json.dumps(row, default=str, sort_keys=True) for row in v)
        for k, v in rows.items()
    }
    return hashlib.sha256(json.dumps(canonical, sort_keys=True).encode("utf-8")).hexdigest()


def plan_release(
    candidate: dict[str, Any],
    inventory: dict[str, list[dict[str, Any]]],
    effective_date: date,
    *,
    excluded_codes: frozenset[str] = frozenset(),
) -> dict[str, Any]:
    """Compare the published scope and stable IDs without applying any change."""
    if inventory.keys() != _STATEMENTS.keys():
        raise ReleasePlanError("all five inventory datasets are required")

    topics = _unique(candidate["topics"], lambda r: _uuid(r["topicId"]))
    slugs = _unique(candidate["topics"], lambda r: _checked_name(r["slug"], 128))
    if not topics or not candidate["relations"]:
        raise ReleasePlanError("empty candidate scope")
    wanted_parents = {}
    for tid, item in topics.items():
        _checked_name(item["name"], 160)
        parent = item["parentSlug"]
        if item["status"] != "ENABLED":
            raise ReleasePlanError("candidate contains a non-enabled topic")
        if item["level"] == "PARENT" and parent is None:
            wanted_parents[tid] = None
        elif item["level"] == "LEAF" and parent in slugs and slugs[parent]["level"] == "PARENT":
            wanted_parents[tid] = _uuid(slugs[parent]["topicId"])
        else:
            raise ReleasePlanError("invalid parent / leaf pairing")

    def relation_key(r):
        if r["topicSlug"] not in slugs or slugs[r["topicSlug"]]["level"] != "LEAF":
            raise ReleasePlanError("membership must reference a candidate leaf")
        if (
            r["market"] not in _MARKETS
            or r["relationType"] not in _TYPES
            or not isinstance(r["stockCode"], str)
            or not r["stockCode"].strip()
            or r["stockCode"] != r["stockCode"].strip()
            or r["stockCode"] in excluded_codes
            or r.get("structuralRole") not in _ROLES | {None}
        ):
            raise ReleasePlanError("invalid or excluded membership")
        return r["market"], r["stockCode"], _uuid(slugs[r["topicSlug"]]["topicId"])

    desired = _unique(candidate["relations"], relation_key)
    stocks = {k[:2] for k in desired}
    if {k[:2] for k, v in desired.items() if v["relationType"] == "PRIMARY"} != stocks:
        raise ReleasePlanError("candidate stock missing PRIMARY")

    live_topics = _unique(inventory["topics"], lambda r: _uuid(r["id"]))
    slug_owners = _unique(inventory["topics"], lambda r: r["slug"])
    markets = _unique(inventory["markets"], lambda r: _uuid(r["id"]))
    instruments = _unique(inventory["instruments"], lambda r: _uuid(r["id"]))
    real_stocks = _unique(
        inventory["instruments"],
        lambda r: (markets[_uuid(r["market_id"])]["code"], r["instrument_code"]),
    )
    hierarchy = defaultdict(list)
    for row in inventory["topic_hierarchy"]:
        if row["relationship_type"] == "PARENT":
            hierarchy[_uuid(row["child_topic_id"])].append(row)
    relations = defaultdict(list)
    for row in inventory["instrument_topic_relations"]:
        inst = instruments[_uuid(row["instrument_id"])]
        m = markets[_uuid(inst["market_id"])]
        relations[(m["code"], inst["instrument_code"], _uuid(row["topic_id"]))].append(row)

    blockers = defaultdict(list)
    actions = Counter()
    for tid, t in topics.items():
        live = live_topics.get(tid)
        owner = slug_owners.get(t["slug"])
        if owner and _uuid(owner["id"]) != tid:
            blockers["SLUG_OWNED_BY_DIFFERENT_ID"].append(tid)
        if live is None:
            actions["insert_topic"] += 1
        elif live.get("status") in {"DISABLED", "RETIRED"} or not _effective(live, effective_date):
            blockers["INACTIVE_TOPIC_ID"].append(tid)
        elif (t["slug"], t["name"]) != (live["slug"], live["name"]):
            actions["version_display_label"] += 1
        current_parents = [r for r in hierarchy[tid] if _effective(r, effective_date)]
        if any(_future(r, effective_date) for r in hierarchy[tid]):
            blockers["FUTURE_PARENT_VERSION"].append(tid)
        if len(current_parents) > 1:
            blockers["OVERLAPPING_PARENT_VERSIONS"].append(tid)
        elif (
            _uuid(current_parents[0]["parent_topic_id"]) if current_parents else None
        ) != wanted_parents[tid]:
            actions["version_parent"] += 1

    for k in stocks:
        stock = real_stocks.get(k)
        if not stock:
            blockers["INSTRUMENT_NEEDS_MATCH"].append(k)
        else:
            m = markets[_uuid(stock["market_id"])]
            if (
                not stock["is_active"]
                or not m["is_active"]
                or stock.get("instrument_type") != "EQUITY"
                or not _effective(stock, effective_date)
                or not _effective(m, effective_date)
            ):
                blockers["INSTRUMENT_NOT_ELIGIBLE"].append(k)

    for k, wanted in desired.items():
        history = relations[k]
        live = [r for r in history if _effective(r, effective_date)]
        if any(_future(r, effective_date) for r in history):
            blockers["FUTURE_RELATION_VERSION"].append(k)
        if len(live) > 1:
            blockers["OVERLAPPING_RELATION_VERSIONS"].append(k)
            continue
        old = live[0] if live else None
        role, kind = wanted.get("structuralRole"), wanted["relationType"]
        if old is None:
            actions["insert_relation"] += 1
            blockers["NEW_RELATION_NEEDS_FORMAL_APPROVAL"].append(k)
            continue
        if old.get("superseded_by_authority_id") or old.get("approval_state") in _HISTORICAL_STATES:
            blockers["NON_CURRENT_RELATION_AUTHORITY"].append(k)
            continue
        if old["relation_type"] == "PRIMARY" and kind == "SECONDARY":
            blockers["PRIMARY_WOULD_BE_DEMOTED"].append(k)
        if old["relation_type"] == kind and old.get("structural_role") == role:
            actions["reuse_relation"] += 1
        else:
            actions["version_relation"] += 1
            blockers["CHANGED_RELATION_NEEDS_FORMAL_APPROVAL"].append(k)

    return {
        "status": "PLAN_ONLY",
        "formalApplyGo": False,
        "effectiveDate": effective_date.isoformat(),
        "inventorySha256": _fingerprint(inventory),
        "candidateCounts": {
            "topics": len(topics),
            "stocks": len(stocks),
            "relations": len(desired),
        },
        "actions": dict(sorted(actions.items())),
        "retainedOutsideScope": {
            "topics": len(live_topics.keys() - topics.keys()),
            "relations": sum(
                any(_effective(r, effective_date) for r in rows)
                for k, rows in relations.items()
                if k not in desired
            ),
        },
        "blockerCounts": {k: len(v) for k, v in sorted(blockers.items())},
        "blockers": {k: sorted(v) for k, v in sorted(blockers.items())},
    }
