"""Isolated topic cutover core, separate from the protected execution entry point."""

from __future__ import annotations

import json
from contextlib import nullcontext
from datetime import date, timedelta
from hashlib import sha256
from pathlib import Path
from uuid import NAMESPACE_URL, UUID, uuid5

from sqlalchemy import text

from .topic_catalog_release_plan import (
    _STATEMENTS,
    _day,
    _effective,
    plan_release,
)

APPROVABLE = {"NEW_RELATION_NEEDS_FORMAL_APPROVAL", "CHANGED_RELATION_NEEDS_FORMAL_APPROVAL"}
EXCLUDED_MARKET_CODES = frozenset({"7974", "4945"})
DATED_STOCK_EXCLUSIONS = {"2314": date(2026, 12, 21)}


def excluded_market_codes(effective: date) -> frozenset[str]:
    return EXCLUDED_MARKET_CODES | frozenset(
        code for code, first in DATED_STOCK_EXCLUSIONS.items() if effective >= first
    )


def _stable(kind, *tokens):
    return uuid5(
        NAMESPACE_URL, ":".join(("topicpilot.catalog-cutover.v1", kind, *map(str, tokens)))
    )


def build_cutover(candidate: dict, inventory: dict, effective: date, release_tag: str) -> dict:
    """Produce identity-bound inserts and version boundaries, leaving other rows alone."""
    preliminary = plan_release(
        candidate, inventory, effective, excluded_codes=excluded_market_codes(effective)
    )
    if preliminary["blockers"].keys() - APPROVABLE:
        raise ValueError("CATALOG_PREFLIGHT_BLOCKED")
    markets = {str(x["id"]): x["code"] for x in inventory["markets"]}
    instruments = {
        (markets[str(row["market_id"])], row["instrument_code"]): str(row["id"])
        for row in inventory["instruments"]
    }
    topics = {str(row["id"]): row for row in inventory["topics"]}
    parent_now = {
        str(row["child_topic_id"]): row
        for row in inventory["topic_hierarchy"]
        if row["relationship_type"] == "PARENT" and _effective(row, effective)
    }
    member_now = {
        (str(row["topic_id"]), str(row["instrument_id"])): row
        for row in inventory["instrument_topic_relations"]
        if _effective(row, effective)
    }
    ids = {item["slug"]: str(UUID(item["topicId"])) for item in candidate["topics"]}
    labels, member_keys, topic_add, parent_add, member_add = [], [], [], [], []
    parent_close, member_close = [], []
    preserved_roles = 0
    for item in candidate["topics"]:
        tid = ids[item["slug"]]
        parent = ids.get(item["parentSlug"])
        labels.append(
            {
                "topic_id": tid,
                "slug": item["slug"],
                "name": item["name"],
                "parent_id": parent,
            }
        )
        current = topics.get(tid)
        if current is None:
            topic_add.append(
                {
                    "id": UUID(tid),
                    "slug": item["slug"],
                    "name": item["name"],
                    "version": release_tag,
                    "effective": effective,
                }
            )
        elif current["status"] != "ENABLED":
            raise ValueError("TOPIC_NOT_ENABLED")
        old_parent = parent_now.get(tid)
        if (str(old_parent["parent_topic_id"]) if old_parent else None) != parent:
            if old_parent:
                if _day(old_parent["valid_from"]) >= effective:
                    raise ValueError("PARENT_SAME_DAY_REPLACEMENT_BLOCKED")
                parent_close.append(UUID(str(old_parent["id"])))
            if parent is not None:
                parent_add.append(
                    {
                        "id": _stable("parent", release_tag, tid),
                        "parent": UUID(parent),
                        "child": UUID(tid),
                        "version": release_tag,
                        "effective": effective,
                    }
                )

    for item in candidate["relations"]:
        tid = ids[item["topicSlug"]]
        iid = instruments[item["market"], item["stockCode"]]
        kind = item["relationType"]
        role = item.get("structuralRole")
        member_keys.append((tid, iid, kind))
        current = member_now.get((tid, iid))
        if current:
            if current["approval_state"] not in {None, "APPROVED"}:
                raise ValueError("EXISTING_RELATION_NOT_APPROVED")
            if current["structural_role"] != role:
                preserved_roles += 1
            role = current["structural_role"]
            if current["relation_type"] == kind:
                continue
            if _day(current["valid_from"]) >= effective:
                raise ValueError("RELATION_SAME_DAY_REPLACEMENT_BLOCKED")
            member_close.append(UUID(str(current["id"])))
        member_add.append(
            {
                "id": _stable("member", release_tag, tid, iid),
                "instrument": UUID(iid),
                "topic": UUID(tid),
                "kind": kind,
                "role": role,
                "version": release_tag,
                "effective": effective,
            }
        )
    return {
        "inventorySha256": preliminary["inventorySha256"],
        "topics": topic_add,
        "parentAdds": parent_add,
        "relationAdds": member_add,
        "parentCloses": parent_close,
        "relationCloses": member_close,
        "preservedExistingRoles": preserved_roles,
        "scope": {
            "effective_from": effective.isoformat(),
            "labels": labels,
            "memberships": member_keys,
        },
    }


def role_evidence(
    candidate: dict, raw: bytes, candidate_sha: str, effective: date, evidence_sha: str
) -> dict:
    """Validate an exact-scope evidence packet, not an approval by itself."""
    import re

    if sha256(raw).hexdigest() != evidence_sha:
        raise ValueError("ROLE_EVIDENCE_DIGEST_MISMATCH")
    packet = json.loads(raw.decode("utf-8-sig"))
    if (
        packet.get("schema") != "topicpilot.v20-role-evidence.v1"
        or packet.get("candidateSha256") != candidate_sha
        or packet.get("effectiveDate") != effective.isoformat()
    ):
        raise ValueError("ROLE_EVIDENCE_SCOPE_MISMATCH")
    sources = packet.get("sources", {})
    if (
        not isinstance(sources, dict)
        or not sources
        or not all(
            isinstance(k, str)
            and k.strip() == k
            and k
            and isinstance(v, str)
            and re.fullmatch(r"[0-9a-f]{64}", v)
            for k, v in sources.items()
        )
    ):
        raise ValueError("ROLE_EVIDENCE_SOURCE_REQUIRED")
    ids = {row["slug"]: str(UUID(row["topicId"])) for row in candidate["topics"]}
    expected = {
        (row["market"], row["stockCode"], ids[row["topicSlug"]]): (
            row["relationType"],
            row["structuralRole"],
        )
        for row in candidate["relations"]
    }
    actual = {}
    for row in packet.get("rows", []):
        key = (row["market"], row["stockCode"], str(UUID(row["topicId"])))
        refs = row.get("sourceIds")
        role = row.get("structuralRole")
        if (
            key in actual
            or key not in expected
            or role not in {"CORE", "REPRESENTATIVE", "RELATED"}
            or expected[key] != (row.get("relationType"), role)
            or not isinstance(refs, list)
            or not refs
            or not all(isinstance(x, str) and x in sources for x in refs)
            or len(set(refs)) != len(refs)
        ):
            raise ValueError("ROLE_EVIDENCE_ROW_MISMATCH")
        actual[key] = tuple(sorted(refs))
    if actual.keys() != expected.keys() or len(expected) != len(candidate["relations"]):
        raise ValueError("ROLE_EVIDENCE_INCOMPLETE")
    return actual


def _role_fields(tag, evidence_sha, seal, row_id, tid, iid, kind, role, previous, source_ids):
    previous_id = UUID(str(previous["id"])) if previous else None
    sequence = (previous.get("correction_sequence") or 0) + 1 if previous else 0
    lineage = sha256(
        json.dumps(
            {
                "relationId": str(row_id),
                "topicId": tid,
                "instrumentId": iid,
                "relationType": kind,
                "role": role,
                "evidenceSha256": evidence_sha,
                "sourceIds": list(source_ids),
                "previousId": str(previous_id) if previous_id else None,
                "previousLineage": previous.get("lineage_hash") if previous else None,
                "sequence": sequence,
                "approvalSeal": seal,
            },
            sort_keys=True,
            separators=(",", ":"),
        ).encode()
    ).hexdigest()
    return dict(
        authority_version="v20-" + seal[:36],
        source_artifact_id="v20-role-evidence:" + evidence_sha,
        source_artifact_hash=evidence_sha,
        approval_reference="catalog-approval:" + seal,
        correction_sequence=sequence,
        supersedes_authority_id=previous_id,
        lineage_hash=lineage,
    )


def _authorized_members(candidate, inventory, effective, tag, evidence, evidence_sha, seal):
    """Version every approved scoped row; verify replay against exact authority."""
    markets = {str(x["id"]): x["code"] for x in inventory["markets"]}
    instruments = {
        (markets[str(x["market_id"])], x["instrument_code"]): str(x["id"])
        for x in inventory["instruments"]
    }
    ids = {x["slug"]: str(UUID(x["topicId"])) for x in candidate["topics"]}
    rows = inventory["instrument_topic_relations"]
    by_id = {str(x["id"]): x for x in rows}
    active = {
        (str(x["topic_id"]), str(x["instrument_id"])): x for x in rows if _effective(x, effective)
    }
    adds, closes, links = [], [], []
    for item in candidate["relations"]:
        tid = ids[item["topicSlug"]]
        iid = instruments[item["market"], item["stockCode"]]
        key = (item["market"], item["stockCode"], tid)
        kind, role = item["relationType"], item["structuralRole"]
        rid = _stable("member", tag, tid, iid)
        current = active.get((tid, iid))
        replay = current is not None and str(current["id"]) == str(rid)
        if replay:
            predecessor_id = current.get("supersedes_authority_id")
            previous = by_id.get(str(predecessor_id)) if predecessor_id else None
            if predecessor_id and (
                not previous
                or str(previous.get("superseded_by_authority_id")) != str(rid)
                or (str(previous["topic_id"]), str(previous["instrument_id"])) != (tid, iid)
                or _day(previous["valid_to"]) != effective - timedelta(days=1)
            ):
                raise ValueError("ROLE_AUTHORITY_PREDECESSOR_MISMATCH")
        else:
            previous = current
            if previous:
                if _day(previous["valid_from"]) >= effective:
                    raise ValueError("RELATION_SAME_DAY_REPLACEMENT_BLOCKED")
                if previous["approval_state"] not in {None, "APPROVED"} or previous.get(
                    "superseded_by_authority_id"
                ):
                    raise ValueError("EXISTING_RELATION_NOT_APPROVED")
        fields = _role_fields(
            tag, evidence_sha, seal, rid, tid, iid, kind, role, previous, evidence[key]
        )
        if replay:
            if (
                current["relation_type"] != kind
                or current["structural_role"] != role
                or current["approval_state"] != "APPROVED"
                or current.get("relation_version") != tag
                or _day(current["valid_from"]) != effective
                or any(str(current.get(k)) != str(v) for k, v in fields.items())
            ):
                raise ValueError("ROLE_AUTHORITY_READBACK_MISMATCH")
            continue
        if previous:
            closes.append(UUID(str(previous["id"])))
            links.append(dict(old=UUID(str(previous["id"])), new=rid))
        adds.append(
            dict(
                id=rid,
                instrument=UUID(iid),
                topic=UUID(tid),
                kind=kind,
                role=role,
                version=tag,
                effective=effective,
                **fields,
            )
        )
    return adds, closes, links


def apply_cutover(
    engine,
    candidate_file: Path,
    effective: date,
    *,
    candidate_sha: str,
    inventory_sha: str,
    role_evidence_file: Path,
    role_evidence_sha: str,
    owner_confirmation: str,
    verify_connection,
    existing_connection=None,
) -> dict:
    """Apply one sealed candidate transaction; deployment and role grants are external."""
    raw = candidate_file.read_bytes()
    if sha256(raw).hexdigest() != candidate_sha:
        raise ValueError("CATALOG_CANDIDATE_DIGEST_MISMATCH")
    seal = sha256(
        f"{candidate_sha}:{inventory_sha}:{effective.isoformat()}:{role_evidence_sha}".encode()
    ).hexdigest()
    if owner_confirmation != f"APPLY TOPIC CATALOG {seal}":
        raise ValueError("EXACT_CATALOG_APPROVAL_REQUIRED")
    if engine.dialect.name != "postgresql" or not callable(verify_connection):
        raise ValueError("PROTECTED_POSTGRES_TARGET_REQUIRED")
    candidate = json.loads(raw.decode("utf-8-sig"))
    evidence = role_evidence(
        candidate, role_evidence_file.read_bytes(), candidate_sha, effective, role_evidence_sha
    )
    previous = effective - timedelta(days=1)
    tag = "catalog-" + seal[:40]
    if existing_connection is not None and (
        existing_connection.engine is not engine or not existing_connection.in_transaction()
    ):
        raise ValueError("CALLER_TRANSACTION_REQUIRED")
    connection_context = (
        engine.connect().execution_options(isolation_level="READ COMMITTED")
        if existing_connection is None
        else nullcontext(existing_connection)
    )
    with connection_context as conn, conn.begin() if existing_connection is None else nullcontext():
        conn.exec_driver_sql("SET LOCAL lock_timeout = '5s'")
        conn.exec_driver_sql("SET LOCAL statement_timeout = '30s'")
        verify_connection(conn)
        conn.exec_driver_sql("LOCK TABLE topicpilot.markets, topicpilot.instruments IN SHARE MODE")
        conn.exec_driver_sql(
            "LOCK TABLE topicpilot.topics, topicpilot.topic_hierarchy, "
            "topicpilot.instrument_topic_relations IN SHARE ROW EXCLUSIVE MODE"
        )
        inventory = {
            key: [dict(row) for row in conn.execute(text(sql)).mappings()]
            for key, sql in _STATEMENTS.items()
        }
        changes = build_cutover(candidate, inventory, effective, tag)
        changes["relationAdds"], changes["relationCloses"], links = _authorized_members(
            candidate, inventory, effective, tag, evidence, role_evidence_sha, seal
        )
        if changes["inventorySha256"] != inventory_sha:
            raise ValueError("CATALOG_INVENTORY_CHANGED")
        for table, key in (
            ("topic_hierarchy", "parentCloses"),
            ("instrument_topic_relations", "relationCloses"),
        ):
            if changes[key]:
                updated = conn.execute(
                    text(
                        f"UPDATE topicpilot.{table} SET valid_to = :previous "
                        "WHERE id = ANY(:ids) AND valid_from < :effective "
                        "AND (valid_to IS NULL OR valid_to >= :effective) RETURNING id"
                    ),
                    {"previous": previous, "ids": changes[key], "effective": effective},
                ).scalars()
                if set(updated) != set(changes[key]):
                    raise ValueError("CATALOG_HISTORY_CLOSE_MISMATCH")
        statements = {
            "topics": """INSERT INTO topicpilot.topics
                (id, slug, name, status, dictionary_version, valid_from)
                VALUES (:id, :slug, :name, 'ENABLED', :version, :effective)""",
            "parentAdds": """INSERT INTO topicpilot.topic_hierarchy
                (id, parent_topic_id, child_topic_id, hierarchy_version, valid_from)
                VALUES (:id, :parent, :child, :version, :effective)""",
            "relationAdds": """INSERT INTO topicpilot.instrument_topic_relations
                (id, instrument_id, topic_id, relation_type, structural_role,
                 relation_version, approval_state, valid_from, authority_version,
                 source_artifact_id, source_artifact_hash, approval_reference,
                 correction_sequence, supersedes_authority_id, lineage_hash)
                VALUES (:id, :instrument, :topic, :kind, :role, :version,
                        'APPROVED', :effective, :authority_version, :source_artifact_id,
                        :source_artifact_hash, :approval_reference, :correction_sequence,
                        :supersedes_authority_id, :lineage_hash)""",
        }
        for key, statement in statements.items():
            if changes[key]:
                conn.execute(text(statement), changes[key])
        for link in links:
            result = conn.execute(
                text("""UPDATE topicpilot.instrument_topic_relations
                SET superseded_by_authority_id = :new
                WHERE id = :old AND superseded_by_authority_id IS NULL RETURNING id"""),
                link,
            )
            if result.scalar_one_or_none() != link["old"]:
                raise ValueError("ROLE_AUTHORITY_LINK_MISMATCH")
        after = {
            key: [dict(row) for row in conn.execute(text(sql)).mappings()]
            for key, sql in _STATEMENTS.items()
        }
        replay = build_cutover(candidate, after, effective, tag)
        replay["relationAdds"], replay["relationCloses"], replay_links = _authorized_members(
            candidate, after, effective, tag, evidence, role_evidence_sha, seal
        )
        if replay_links:
            raise ValueError("ROLE_AUTHORITY_READBACK_MISMATCH")
        if (
            any(
                replay[key]
                for key in (
                    "topics",
                    "parentAdds",
                    "relationAdds",
                    "parentCloses",
                    "relationCloses",
                )
            )
            or replay["scope"] != changes["scope"]
        ):
            raise ValueError("CATALOG_TRANSACTION_READBACK_MISMATCH")
        return {
            "status": "CATALOG_TRANSACTION_VERIFIED",
            "scope": changes["scope"],
            "topicsInserted": len(changes["topics"]),
            "relationsInserted": len(changes["relationAdds"]),
            "roleEvidenceSha256": role_evidence_sha,
            "roleAuthoritiesVerified": len(changes["scope"]["memberships"]),
        }
