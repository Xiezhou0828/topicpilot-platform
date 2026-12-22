import json
from hashlib import sha256
from uuid import UUID

import pytest
import test_topic_catalog_release_plan as planner_cases
from test_topic_catalog_release_plan import CUT, NEW_TOPIC, TOPIC

from topicpilot_api.topic_catalog import TopicCatalogUnavailable
from topicpilot_api.topic_catalog_cutover import build_cutover
from topicpilot_api.topic_catalog_cutover_config import configured_scope

inputs = planner_cases.inputs


def prepare(inputs):
    c, i = inputs
    for topic in i["topics"]:
        topic["status"] = "ENABLED"
    for index, rel in enumerate(i["instrument_topic_relations"]):
        rel["id"] = str(UUID(int=30 + index))
    return c, i


def test_topics_and_relations_only_touch_the_sealed_scope(inputs):
    c, i = prepare(inputs)
    c["relations"][0]["structuralRole"] = "REPRESENTATIVE"
    changes = build_cutover(c, i, CUT, "fixture")
    assert [str(row["id"]) for row in changes["topics"]] == [NEW_TOPIC]
    assert [str(row["topic"]) for row in changes["relationAdds"]] == [NEW_TOPIC]
    assert not changes["relationCloses"]
    assert changes["preservedExistingRoles"] == 1
    assert [row[0] for row in changes["scope"]["memberships"]] == [TOPIC, NEW_TOPIC]


def test_promoted_membership_versions_old_without_reclassifying_role(inputs):
    c, i = prepare(inputs)
    i["instrument_topic_relations"][0]["relation_type"] = "SECONDARY"
    c["relations"][0]["structuralRole"] = "REPRESENTATIVE"
    changes = build_cutover(c, i, CUT, "fixture")
    assert changes["relationCloses"] == [UUID(int=30)]
    promoted = changes["relationAdds"][0]
    assert promoted["kind"] == "PRIMARY"
    assert promoted["role"] == "CORE"


def test_refuses_primary_demotion(inputs):
    c, i = prepare(inputs)
    c["relations"][0]["relationType"] = "SECONDARY"
    with pytest.raises(ValueError, match="CATALOG_PREFLIGHT_BLOCKED"):
        build_cutover(c, i, CUT, "fixture")


def test_refuses_same_day_competing_version(inputs):
    c, i = prepare(inputs)
    i["instrument_topic_relations"][0]["relation_type"] = "SECONDARY"
    i["instrument_topic_relations"][0]["valid_from"] = CUT
    with pytest.raises(ValueError, match="RELATION_SAME_DAY_REPLACEMENT_BLOCKED"):
        build_cutover(c, i, CUT, "fixture")


def test_config_preserves_default_and_verifies_scope_digest(inputs, tmp_path, monkeypatch):
    c, i = prepare(inputs)
    monkeypatch.delenv("TOPICPILOT_CATALOG_SCOPE_FILE", raising=False)
    monkeypatch.delenv("TOPICPILOT_CATALOG_SCOPE_SHA256", raising=False)
    assert configured_scope() is None
    package = tmp_path / "scope.json"
    raw = json.dumps(build_cutover(c, i, CUT, "fixture")["scope"]).encode()
    package.write_bytes(raw)
    monkeypatch.setenv("TOPICPILOT_CATALOG_SCOPE_FILE", str(package))
    with pytest.raises(TopicCatalogUnavailable):
        configured_scope()
    monkeypatch.setenv("TOPICPILOT_CATALOG_SCOPE_SHA256", sha256(raw).hexdigest())
    scope = configured_scope()
    assert scope.select(CUT)
    assert not scope.select(CUT.replace(day=2))
    assert len(scope.memberships) == 2


def test_delisting_boundary_for_2314_preserves_previous_day():
    from datetime import date

    from topicpilot_api.topic_catalog_cutover import excluded_market_codes

    assert "2314" not in excluded_market_codes(date(2026, 12, 20))
    assert "2314" in excluded_market_codes(date(2026, 12, 21))


def _role_packet(c, effective=CUT):
    ids = {t["slug"]: t["topicId"] for t in c["topics"]}
    pin = sha256(json.dumps(c, sort_keys=True).encode()).hexdigest()
    packet = dict(
        schema="topicpilot.v20-role-evidence.v1",
        candidateSha256=pin,
        effectiveDate=effective.isoformat(),
        sources={"test-only": "a" * 64},
        rows=[
            dict(
                market=x["market"],
                stockCode=x["stockCode"],
                topicId=ids[x["topicSlug"]],
                structuralRole=x["structuralRole"],
                relationType=x["relationType"],
                sourceIds=["test-only"],
            )
            for x in c["relations"]
        ],
    )
    raw = json.dumps(packet).encode()
    return pin, packet, raw, sha256(raw).hexdigest()


def test_role_packet_is_exact_and_not_an_approval(inputs):
    from topicpilot_api.topic_catalog_cutover import role_evidence

    c, _ = prepare(inputs)
    pin, packet, raw, digest = _role_packet(c)
    assert len(role_evidence(c, raw, pin, CUT, digest)) == 2
    with pytest.raises(ValueError, match="DIGEST_MISMATCH"):
        role_evidence(c, raw + b" ", pin, CUT, digest)
    packet["rows"].pop()
    raw = json.dumps(packet).encode()
    with pytest.raises(ValueError, match="INCOMPLETE"):
        role_evidence(c, raw, pin, CUT, sha256(raw).hexdigest())
    _, packet, _, _ = _role_packet(c)
    packet["rows"][0]["structuralRole"] = "RELATED"
    raw = json.dumps(packet).encode()
    with pytest.raises(ValueError, match="ROW_MISMATCH"):
        role_evidence(c, raw, pin, CUT, sha256(raw).hexdigest())
    _, packet, _, _ = _role_packet(c)
    packet["rows"][0]["sourceIds"] = ["not-in-packet"]
    raw = json.dumps(packet).encode()
    with pytest.raises(ValueError, match="ROW_MISMATCH"):
        role_evidence(c, raw, pin, CUT, sha256(raw).hexdigest())


def test_sealed_authorized_versions_preserve_history_and_check_replay(inputs):
    from datetime import timedelta

    from topicpilot_api.topic_catalog_cutover import _authorized_members, role_evidence

    c, i = prepare(inputs)
    old = i["instrument_topic_relations"][0]
    old.update(approval_state=None, structural_role=None, correction_sequence=0)
    c["relations"][0]["structuralRole"] = "REPRESENTATIVE"
    pin, _, raw, digest = _role_packet(c)
    evidence = role_evidence(c, raw, pin, CUT, digest)
    adds, closes, links = _authorized_members(c, i, CUT, "TEST", evidence, digest, "b" * 64)
    assert len(adds) == 2 and closes == [UUID(int=30)] and len(links) == 1
    assert old["structural_role"] is None and old["approval_state"] is None
    first = next(x for x in adds if str(x["topic"]) == TOPIC)
    assert first["role"] == "REPRESENTATIVE" and first["supersedes_authority_id"] == UUID(int=30)
    assert first["correction_sequence"] == 1 and first["source_artifact_hash"] == digest
    assert len("FORMAL_ROLE_AUTHORITY:" + first["authority_version"]) <= 64
    old["valid_to"] = CUT - timedelta(days=1)
    old["superseded_by_authority_id"] = first["id"]
    for add in adds:
        i["instrument_topic_relations"].append(
            dict(
                id=add["id"],
                instrument_id=add["instrument"],
                topic_id=add["topic"],
                relation_type=add["kind"],
                structural_role=add["role"],
                approval_state="APPROVED",
                relation_version=add["version"],
                valid_from=CUT,
                **{
                    k: add[k]
                    for k in (
                        "authority_version",
                        "source_artifact_id",
                        "source_artifact_hash",
                        "approval_reference",
                        "correction_sequence",
                        "supersedes_authority_id",
                        "lineage_hash",
                    )
                },
            )
        )
    assert _authorized_members(c, i, CUT, "TEST", evidence, digest, "b" * 64) == ([], [], [])
    i["instrument_topic_relations"][-1]["lineage_hash"] = "tampered"
    with pytest.raises(ValueError, match="READBACK_MISMATCH"):
        _authorized_members(c, i, CUT, "TEST", evidence, digest, "b" * 64)
