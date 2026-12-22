"""One caller-owned transaction for stock, classifications, roles and research.

No credentials or production entrypoint. The protected workflow must validate
its target and separately obtain the exact user approval before calling this.
"""

from __future__ import annotations

import json
from datetime import date
from hashlib import sha256
from pathlib import Path

from sqlalchemy import text

from .stock_master_batch_writer import apply_master_batch
from .topic_catalog_cutover import apply_cutover
from .topic_catalog_release_plan import _STATEMENTS, _fingerprint
from .v20_public_projection_release import append_research, validate_research_draft
from .v20_score_projection import append_score_projections, validate_score_plan


def joint_release_seal(
    *,
    master_sha,
    catalog_sha,
    role_sha,
    research_sha,
    score_sha,
    before_sha,
    after_master_sha,
    effective: date,
) -> str:
    return sha256(
        ": ".join(
            (
                master_sha,
                catalog_sha,
                role_sha,
                research_sha,
                score_sha,
                before_sha,
                after_master_sha,
                effective.isoformat(),
            )
        ).encode()
    ).hexdigest()


def _inventory(conn):
    return {
        name: [dict(row) for row in conn.execute(text(sql)).mappings()]
        for name, sql in _STATEMENTS.items()
    }


def apply_joint_release(
    engine,
    *,
    master_folder: Path,
    master_sha: str,
    catalog_file: Path,
    catalog_sha: str,
    role_file: Path,
    role_sha: str,
    research_file: Path,
    research_sha: str,
    score_file: Path,
    score_sha: str,
    before_sha: str,
    after_master_sha: str,
    effective: date,
    owner_confirmation: str,
    verify_connection,
):
    seal = joint_release_seal(
        master_sha=master_sha,
        catalog_sha=catalog_sha,
        role_sha=role_sha,
        research_sha=research_sha,
        score_sha=score_sha,
        before_sha=before_sha,
        after_master_sha=after_master_sha,
        effective=effective,
    )
    if owner_confirmation != f"APPLY JOINT V20 {seal}":
        raise ValueError("EXACT_JOINT_APPROVAL_REQUIRED")
    if engine.dialect.name != "postgresql" or not callable(verify_connection):
        raise ValueError("PROTECTED_POSTGRES_TARGET_REQUIRED")
    catalog_raw = catalog_file.read_bytes()
    if sha256(catalog_raw).hexdigest() != catalog_sha:
        raise ValueError("CATALOG_CANDIDATE_DIGEST_MISMATCH")
    candidate = json.loads(catalog_raw)
    research_rows = validate_research_draft(
        research_file.read_bytes(), research_sha, catalog_sha, candidate
    )
    score_plan = validate_score_plan(
        score_file.read_bytes(),
        score_sha,
        candidate,
        candidate_sha=catalog_sha,
        role_sha=role_sha,
        effective=effective,
    )
    with engine.connect().execution_options(isolation_level="READ COMMITTED") as conn, conn.begin():
        verify_connection(conn)
        conn.exec_driver_sql("SET LOCAL lock_timeout = '5s'")
        conn.exec_driver_sql("SET LOCAL statement_timeout = '30s'")
        conn.exec_driver_sql("LOCK TABLE topicpilot.markets IN SHARE MODE")
        conn.exec_driver_sql(

                "LOCK TABLE topicpilot.instruments, "
                "topicpilot.security_identities, topicpilot.topics, "
                "topicpilot.topic_hierarchy, topicpilot.instrument_topic_relatio"
                "ns, topicpilot.company_research_publications, "
                "topicpilot.topic_research_publications, "
                "topicpilot.topic_score_projections, "
                "topicpilot.topic_score_projection_members IN SHARE ROW "
                "EXCLUSIVE MODE"

        )
        if _fingerprint(_inventory(conn)) != before_sha:
            raise ValueError("JOINT_BASELINE_CHANGED")
        master = apply_master_batch(
            engine,
            master_folder,
            master_sha,
            effective,
            existing_connection=conn,
            verify_connection=verify_connection,
        )
        if _fingerprint(_inventory(conn)) != after_master_sha:
            raise ValueError("JOINT_STOCK_READBACK_MISMATCH")
        # The encompassing owner approval includes all of these pinned inner inputs.
        inner = sha256(
            f"{catalog_sha}:{after_master_sha}:{effective.isoformat()}:{role_sha}".encode()
        ).hexdigest()
        catalog = apply_cutover(
            engine,
            catalog_file,
            effective,
            candidate_sha=catalog_sha,
            inventory_sha=after_master_sha,
            role_evidence_file=role_file,
            role_evidence_sha=role_sha,
            owner_confirmation=f"APPLY TOPIC CATALOG {inner}",
            verify_connection=verify_connection,
            existing_connection=conn,
        )
        score = append_score_projections(
            conn,
            score_plan,
            scope=catalog["scope"],
            effective=effective,
            release_seal=seal,
            score_sha=score_sha,
        )
        research = append_research(
            conn, research_rows, effective=effective, release_seal=seal, draft_sha=research_sha
        )
        if sum(research.values()) != len(research_rows):
            raise ValueError("JOINT_RESEARCH_READBACK_MISMATCH")
        # Verify the exact stored public payloads before committing, not simply INSERT row counts.
        from .v20_public_projection_release import digest

        for row in research_rows:
            payload = dict(row["payload"], publicationStatus="PUBLISHED")
            source = digest(
                {
                    "draftSha256": research_sha,
                    "sourceCandidateSha256": row["sourceCandidateSha256"],
                    "payloadSha256": row["payloadSha256"],
                }
            )
            stmt = (
                (
                    "SELECT public_payload,public_payload_sha256,effective_date "
                    "FROM topicpilot.company_research_publications WHERE "
                    "instrument_code=:identity AND market_code=:market AND "
                    "source_package_sha256=:source"
                )
                if row["kind"] == "stock"
                else (
                    "SELECT public_payload,public_payload_sha256,effective_date "
                    "FROM topicpilot.topic_research_publications WHERE "
                    "topic_id=CAST(:identity AS uuid) AND "
                    "source_projection_sha256=:source"
                )
            )
            record = (
                conn.execute(
                    text(stmt), dict(identity=row["id"], market=row.get("market"), source=source)
                )
                .mappings()
                .one()
            )
            if (
                record["public_payload"] != payload
                or record["public_payload_sha256"] != digest(payload)
                or record["effective_date"] != effective
            ):
                raise ValueError("JOINT_RESEARCH_READBACK_MISMATCH")
        return dict(
            status="JOINT_TRANSACTION_VERIFIED",
            seal=seal,
            stockMaster=master,
            catalog=catalog,
            score=score,
            research=research,
        )
