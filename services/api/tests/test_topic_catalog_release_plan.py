from contextlib import nullcontext
from datetime import date
from types import SimpleNamespace
from uuid import UUID

import pytest

from topicpilot_api.topic_catalog_release_plan import (
    ReleasePlanError,
    plan_release,
    read_catalog_inventory,
)

CUT = date(2030, 1, 3)
STOCK = str(UUID(int=1))
MARKET = str(UUID(int=2))
PARENT = str(UUID(int=3))
TOPIC = str(UUID(int=4))
NEW_TOPIC = str(UUID(int=5))
OTHER = str(UUID(int=6))


@pytest.fixture
def inputs():
    def topic(i, slug, level, parent):
        return dict(
            topicId=i,
            slug=slug,
            name=slug,
            level=level,
            parentSlug=parent,
            status="ENABLED",
        )

    def relation(slug):
        return dict(
            stockCode="2330",
            market="TPE",
            topicSlug=slug,
            relationType="PRIMARY",
            structuralRole="CORE",
            approvalState="APPROVED",
        )

    def row(tid):
        return dict(
            topic_id=tid,
            instrument_id=STOCK,
            relation_type="PRIMARY",
            structural_role="CORE",
            approval_state="APPROVED",
            valid_from="2026-01-01",
        )

    candidate = {
        "topics": [
            topic(PARENT, "半導體", "PARENT", None),
            topic(TOPIC, "晶圓代工", "LEAF", "半導體"),
            topic(NEW_TOPIC, "先進製程", "LEAF", "半導體"),
        ],
        "relations": [relation("晶圓代工"), relation("先進製程")],
    }
    inventory = {
        "markets": [dict(id=MARKET, code="TPE", is_active=True)],
        "instruments": [
            dict(
                id=STOCK,
                market_id=MARKET,
                instrument_code="2330",
                instrument_type="EQUITY",
                is_active=True,
            )
        ],
        "topics": [
            dict(id=PARENT, slug="半導體", name="半導體"),
            dict(id=TOPIC, slug="晶圓代工", name="晶圓代工"),
            dict(id=OTHER, slug="原有題材", name="原有題材"),
        ],
        "topic_hierarchy": [
            dict(child_topic_id=TOPIC, parent_topic_id=PARENT, relationship_type="PARENT"),
        ],
        "instrument_topic_relations": [row(TOPIC), row(OTHER)],
    }
    return candidate, inventory


def test_builds_non_writing_plan_with_multi_primary_and_retains_other_links(inputs):
    c, i = inputs
    plan = plan_release(c, i, CUT)
    assert plan["candidateCounts"] == {"topics": 3, "stocks": 1, "relations": 2}
    assert plan["retainedOutsideScope"] == {"topics": 1, "relations": 1}
    assert plan["actions"] == {
        "insert_relation": 1,
        "insert_topic": 1,
        "reuse_relation": 1,
        "version_parent": 1,
    }
    assert plan["blockerCounts"] == {"NEW_RELATION_NEEDS_FORMAL_APPROVAL": 1}
    assert plan["formalApplyGo"] is False
    assert plan_release(c, {k: list(reversed(v)) for k, v in i.items()}, CUT) == plan


def test_no_complete_inventory_no_plan(inputs):
    c, i = inputs
    del i["instrument_topic_relations"]
    with pytest.raises(ReleasePlanError, match="five inventory"):
        plan_release(c, i, CUT)


def test_primary_required_and_holdings_not_importable(inputs):
    c, i = inputs
    with pytest.raises(ReleasePlanError, match="excluded"):
        plan_release(c, i, CUT, excluded_codes=frozenset({"2330"}))
    for row in c["relations"]:
        row["relationType"] = "SECONDARY"
    with pytest.raises(ReleasePlanError, match="missing PRIMARY"):
        plan_release(c, i, CUT)


def test_plans_rename_without_taking_historical_slug(inputs):
    c, i = inputs
    i["topics"][1]["slug"] = "舊網址"
    p = plan_release(c, i, CUT)
    assert p["actions"]["version_display_label"] == 1
    assert i["topics"][1]["slug"] == "舊網址"
    i["topics"][2]["slug"] = "晶圓代工"
    i["topics"][2]["valid_to"] = "2027-01-01"
    p = plan_release(c, i, CUT)
    assert p["blockers"]["SLUG_OWNED_BY_DIFFERENT_ID"] == [TOPIC]


def test_future_relation_and_approved_primary_demote_block(inputs):
    c, i = inputs
    c["relations"][0]["relationType"] = "SECONDARY"
    i["instrument_topic_relations"].append(
        {**i["instrument_topic_relations"][0], "valid_from": "2030-01-04"}
    )
    p = plan_release(c, i, CUT)
    for k in (
        "FUTURE_RELATION_VERSION",
        "PRIMARY_WOULD_BE_DEMOTED",
        "CHANGED_RELATION_NEEDS_FORMAL_APPROVAL",
    ):
        assert p["blockers"][k] == [("TPE", "2330", TOPIC)]


def test_current_overlap_even_unapproved_and_inactive_equity_blocks(inputs):
    c, i = inputs
    i["instruments"][0]["is_active"] = False
    i["instrument_topic_relations"].append(
        {**i["instrument_topic_relations"][0], "approval_state": "REJECTED"}
    )
    p = plan_release(c, i, CUT)
    assert p["blockerCounts"]["OVERLAPPING_RELATION_VERSIONS"] == 1
    assert p["blockers"]["INSTRUMENT_NOT_ELIGIBLE"] == [("TPE", "2330")]


def test_stock_market_mismatch_is_not_a_match(inputs):
    c, i = inputs
    i["markets"][0]["code"] = "TWO"
    p = plan_release(c, i, CUT)
    assert p["blockers"]["INSTRUMENT_NEEDS_MATCH"] == [("TPE", "2330")]


class _Conn:
    def __init__(self, read_only):
        self.calls = []
        self.read_only = read_only

    def execution_options(self, *, isolation_level):
        self.calls.append(isolation_level)
        return nullcontext(self)

    def begin(self):
        self.calls.append("begin")
        return nullcontext()

    def exec_driver_sql(self, sql):
        self.calls.append(sql)
        return SimpleNamespace(scalar_one=lambda: self.read_only)

    def execute(self, sql):
        self.calls.append(str(sql))
        return SimpleNamespace(mappings=lambda: [])


@pytest.mark.parametrize("readonly", ["off", "on"])
def test_snapshot_reader_requires_read_only_and_reports_no_credentials(readonly):
    conn = _Conn(readonly)
    engine = SimpleNamespace(dialect=SimpleNamespace(name="postgresql"), connect=lambda: conn)
    if readonly == "on":
        assert len(read_catalog_inventory(engine)) == 5
        assert len(conn.calls[4:]) == 5
        assert all(s.startswith("SELECT ") for s in conn.calls[4:])
    else:
        with pytest.raises(ReleasePlanError, match="read-only transaction"):
            read_catalog_inventory(engine)
        assert len(conn.calls) == 4
    assert conn.calls[:4] == [
        "REPEATABLE READ",
        "begin",
        "SET TRANSACTION READ ONLY",
        "SHOW transaction_read_only",
    ]
