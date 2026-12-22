"""Date-versioned score projection input for the separately approved v20 roles.

This module never infers roles or weights from prices. It uses the owner's
explicitly chosen uniform per-role baseline and the pinned pre-release inventory.
"""

from __future__ import annotations

import json
from collections import defaultdict
from datetime import timedelta
from decimal import Decimal
from hashlib import sha256
from uuid import NAMESPACE_URL, UUID, uuid5

from sqlalchemy import text

POLICY = {"REPRESENTATIVE": "1.50", "CORE": "1.00", "RELATED": None}


def canonical(value):
    return json.dumps(
        value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), default=str
    ).encode()


def digest(value):
    return sha256(canonical(value)).hexdigest()


def baseline_digest(projections, members):
    # JSON from the approved read-only inventory uses numbers; DB returns Decimal.
    norm = [
        dict(
            row,
            score_importance=str(Decimal(str(row["score_importance"])).quantize(Decimal("0.01"))),
        )
        for row in members
    ]
    return digest(
        {
            "projections": sorted([dict(row) for row in projections], key=lambda x: str(x["id"])),
            "members": sorted(norm, key=lambda x: (str(x["topic_id"]), str(x["instrument_id"]))),
        }
    )


BASE_SQL = (
    "SELECT p.id,p.topic_id,p.projection_version,p.effective_from,p.effe"
    "ctive_to,p.approval_state,p.lineage_hash,p.correction_sequence,p.su"
    "perseded_by_projection_id FROM topicpilot.topic_score_projections p "
    "WHERE p.effective_from <= :day AND (p.effective_to IS NULL OR "
    "p.effective_to >= :day) AND p.approval_state='APPROVED' AND "
    "p.superseded_by_projection_id IS NULL"
)
MEMBER_SQL = (
    "SELECT p.topic_id,m.instrument_id,m.score_importance,m.structural_r"
    "ole_authority_id,r.structural_role FROM "
    "topicpilot.topic_score_projection_members m JOIN "
    "topicpilot.topic_score_projections p ON p.id=m.projection_id JOIN "
    "topicpilot.instrument_topic_relations r ON "
    "r.id=m.structural_role_authority_id WHERE p.effective_from <= :day "
    "AND (p.effective_to IS NULL OR p.effective_to >= :day) AND "
    "p.approval_state='APPROVED' AND p.superseded_by_projection_id IS "
    "NULL"
)


def read_score_baseline(conn, day):
    projections = [dict(row) for row in conn.execute(text(BASE_SQL), {"day": day}).mappings()]
    members = [dict(row) for row in conn.execute(text(MEMBER_SQL), {"day": day}).mappings()]
    return projections, members


def validate_score_plan(raw, expected_sha, candidate, *, candidate_sha, role_sha, effective):
    if sha256(raw).hexdigest() != expected_sha:
        raise ValueError("SCORE_PLAN_HASH_MISMATCH")
    plan = json.loads(raw)
    if (
        plan.get("schema") != "topicpilot.v20-score-importance.v1"
        or plan.get("status") != "DESIGN_APPROVED_NOT_RELEASE_APPROVED"
        or plan.get("catalogSha256") != candidate_sha
        or plan.get("roleEvidenceSha256") != role_sha
        or plan.get("effectiveDate") != effective.isoformat()
        or plan.get("weights") != POLICY
    ):
        raise ValueError("SCORE_PLAN_SCOPE_OR_POLICY_MISMATCH")
    # Derivation is exact, including RELATED rows and leaves without score members.
    ids = {x["slug"]: x["topicId"] for x in candidate["topics"]}
    desired = {}
    for row in candidate["relations"]:
        key = (ids[row["topicSlug"]], row["market"], row["stockCode"])
        if key in desired or row["structuralRole"] not in POLICY:
            raise ValueError("SCORE_PLAN_CANDIDATE_INVALID")
        desired[key] = (row["structuralRole"], POLICY[row["structuralRole"]])
    actual = {}
    for row in plan["rows"]:
        key = (row["topicId"], row["market"], row["stockCode"])
        if key in actual:
            raise ValueError("SCORE_PLAN_DUPLICATE")
        actual[key] = (row["structuralRole"], row["scoreImportance"])
    if actual != desired:
        raise ValueError("SCORE_PLAN_EXACT_MEMBERSHIP_MISMATCH")
    if not isinstance(plan.get("baselineSha256"), str) or len(plan["baselineSha256"]) != 64:
        raise ValueError("SCORE_BASELINE_REQUIRED")
    return plan


def append_score_projections(conn, plan, *, scope, effective, release_seal, score_sha):
    """Must run inside the already sealed joint transaction after role versions exist."""
    if not conn.in_transaction():
        raise ValueError("CALLER_TRANSACTION_REQUIRED")
    previous = effective - timedelta(days=1)
    old, old_members = read_score_baseline(conn, previous)
    if baseline_digest(old, old_members) != plan["baselineSha256"]:
        raise ValueError("SCORE_BASELINE_CHANGED")
    prior = {str(x["topic_id"]): x for x in old}
    if len(prior) != len(old):
        raise ValueError("SCORE_BASELINE_OVERLAP")
    old_importance = {(str(x["topic_id"]), str(x["instrument_id"])): x for x in old_members}
    if len(old_importance) != len(old_members):
        raise ValueError("SCORE_BASELINE_MEMBER_OVERLAP")
    expected = {(str(x[0]), str(x[1])) for x in scope["memberships"]}
    expected_roles = {
        (row["topicId"], row["market"], row["stockCode"]): (
            row["structuralRole"],
            row["scoreImportance"],
        )
        for row in plan["rows"]
    }
    roles = list(
        conn.execute(
            text(

                    "SELECT r.id,r.topic_id,r.instrument_id,r.structural_role,r.auth"
                    "ority_version,r.source_artifact_hash,r.lineage_hash,m.code AS "
                    "market,i.instrument_code AS stock_code\n      FROM "
                    "topicpilot.instrument_topic_relations r JOIN "
                    "topicpilot.instruments i ON i.id=r.instrument_id JOIN "
                    "topicpilot.markets m ON m.id=i.market_id\n      WHERE "
                    "r.valid_from=:day AND r.approval_state='APPROVED' AND "
                    "r.superseded_by_authority_id IS NULL AND "
                    "r.source_artifact_hash=:role_sha"

            ),
            {"day": effective, "role_sha": plan["roleEvidenceSha256"]},
        ).mappings()
    )
    rolekeys = {(str(r["topic_id"]), str(r["instrument_id"])) for r in roles}
    if rolekeys != expected or len(roles) != len(expected):
        raise ValueError("SCORE_ROLE_READBACK_MISMATCH")
    groups = defaultdict(list)
    for row in roles:
        tid, sid = str(row["topic_id"]), str(row["instrument_id"])
        role, importance = expected_roles[(tid, row["market"], row["stock_code"])]
        if (
            role != row["structural_role"]
            or not row["authority_version"]
            or not row["lineage_hash"]
        ):
            raise ValueError("SCORE_ROLE_AUTHORITY_MISMATCH")
        if importance is not None:
            old_row = old_importance.get((tid, sid))
            if (
                old_row
                and old_row["structural_role"] == role
                and Decimal(str(old_row["score_importance"])) != Decimal(importance)
            ):
                raise ValueError("SCORE_EXISTING_APPROVED_WEIGHT_WOULD_CHANGE")
            groups[tid].append((row, importance))
    all_leaves = {x["topic_id"] for x in scope["labels"] if x["parent_id"] is not None}
    no_score = all_leaves - groups.keys()
    if set(groups) - all_leaves:
        raise ValueError("SCORE_PARENT_NOT_ELIGIBLE")
    version = "v20-score-" + score_sha[:32]
    count = 0
    for tid in sorted(all_leaves):
        old_row = prior.get(tid)
        if old_row:
            if old_row["effective_from"] >= effective:
                raise ValueError("SCORE_SAME_DAY_REPLACEMENT_BLOCKED")
            changed = conn.execute(
                text(

                        "UPDATE topicpilot.topic_score_projections SET "
                        "effective_to=:previous WHERE id=:id AND effective_to IS NOT "
                        "DISTINCT FROM :old_end AND superseded_by_projection_id IS "
                        "NULL"

                ),
                dict(previous=previous, id=old_row["id"], old_end=old_row["effective_to"]),
            )
            if changed.rowcount != 1:
                raise ValueError("SCORE_PREDECESSOR_CHANGED")
        if tid in no_score:
            continue
        entries = sorted(groups[tid], key=lambda x: str(x[0]["instrument_id"]))
        spec = [
            {
                "instrumentId": str(row["instrument_id"]),
                "roleAuthorityId": str(row["id"]),
                "importance": weight,
                "roleLineage": row["lineage_hash"],
            }
            for row, weight in entries
        ]
        role_versions = {row["authority_version"] for row, _ in entries}
        if len(role_versions) != 1:
            raise ValueError("SCORE_MIXED_ROLE_VERSIONS")
        proj_id = uuid5(NAMESPACE_URL, f"v20-score:{release_seal}:{tid}")
        lineage = {
            "scorePlanSha256": score_sha,
            "catalogSha256": plan["catalogSha256"],
            "roleEvidenceSha256": plan["roleEvidenceSha256"],
            "effectiveDate": effective.isoformat(),
            "policy": POLICY,
            "previousProjectionId": str(old_row["id"]) if old_row else None,
            "previousLineage": old_row["lineage_hash"] if old_row else None,
            "members": spec,
        }
        conn.execute(
            text(

                    "INSERT INTO topicpilot.topic_score_projections "
                    "(id,topic_id,projection_id,projection_version,effective_from,ap"
                    "proval_state,approval_reference,source_structural_role_authorit"
                    "y_id,source_structural_role_authority_version,projection_lineag"
                    "e,lineage_hash,correction_sequence,supersedes_projection_id)\n   "
                    "        VALUES (:id,:topic,:name,:version,:day,'APPROVED',:appr"
                    "oval,:source,:rv,CAST(:lineage AS jsonb),:hash,:seq,:prior)"

            ),
            dict(
                id=proj_id,
                topic=UUID(tid),
                name="v20-score:" + str(proj_id),
                version=version,
                day=effective,
                approval="v20-release:" + release_seal,
                source="v20-role-evidence:" + plan["roleEvidenceSha256"],
                rv=next(iter(role_versions)),
                lineage=canonical(lineage).decode(),
                hash=digest(lineage),
                seq=old_row["correction_sequence"] + 1 if old_row else 0,
                prior=old_row["id"] if old_row else None,
            ),
        )
        if old_row:
            conn.execute(
                text(

                        "UPDATE topicpilot.topic_score_projections SET "
                        "superseded_by_projection_id=:new,supersession_reason='V20_OW"
                        "NER_APPROVED_NEW_AUTHORITY' WHERE id=:old"

                ),
                dict(new=proj_id, old=old_row["id"]),
            )
        conn.execute(
            text(

                    "INSERT INTO topicpilot.topic_score_projection_members "
                    "(id,projection_id,instrument_id,structural_role_authority_id,s"
                    "tructural_role_authority_version,score_importance,member_linea"
                    "ge) VALUES (:id,:projection,:instrument,:role_id,:role_version"
                    ",:weight,CAST(:lineage AS jsonb))"

            ),
            [
                dict(
                    id=uuid5(proj_id, str(row["instrument_id"])),
                    projection=proj_id,
                    instrument=row["instrument_id"],
                    role_id=row["id"],
                    role_version=row["authority_version"],
                    weight=Decimal(weight),
                    lineage=canonical(
                        {"scorePlanSha256": score_sha, "roleLineage": row["lineage_hash"]}
                    ).decode(),
                )
                for row, weight in entries
            ],
        )
        count += len(entries)
    # Verify exact persisted member IDs, importance and role versions, not row counts alone.
    got = (
        conn.execute(
            text(

                    "SELECT p.topic_id,m.instrument_id,m.score_importance,m.structu"
                    "ral_role_authority_id,m.structural_role_authority_version FROM "
                    "topicpilot.topic_score_projections p JOIN "
                    "topicpilot.topic_score_projection_members m ON "
                    "m.projection_id=p.id WHERE p.effective_from=:day AND "
                    "p.projection_version=:version AND p.approval_state='APPROVED'"

            ),
            dict(day=effective, version=version),
        )
        .mappings()
        .all()
    )
    want = {
        (tid, str(row["instrument_id"]), Decimal(weight), str(row["id"]), row["authority_version"])
        for tid, entries in groups.items()
        for row, weight in entries
    }
    observed = {
        (
            str(x["topic_id"]),
            str(x["instrument_id"]),
            x["score_importance"],
            str(x["structural_role_authority_id"]),
            x["structural_role_authority_version"],
        )
        for x in got
    }
    if observed != want or len(got) != count:
        raise ValueError("SCORE_PROJECTION_READBACK_MISMATCH")
    return {
        "projections": len(groups),
        "members": count,
        "noScoreLeafIds": sorted(no_score),
        "version": version,
    }
