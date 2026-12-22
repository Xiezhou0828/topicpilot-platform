"""Validate and append the exact reviewed v20 public projections transactionally."""

from __future__ import annotations

import hashlib
import json
import re
from datetime import date
from uuid import NAMESPACE_URL, UUID, uuid5

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import text

from .company_profile_v4.contract import CompanyResearchV4PublicResponse

PROTECTED_STOCKS = frozenset(
    [
        "1303",
        "1314",
        "1319",
        "2221",
        "2404",
        "2468",
        "3402",
        "5013",
        "5536",
        "6139",
        "6196",
        "6613",
        "6667",
        "6691",
        "6823",
        "6826",
        "6843",
        "6903",
        "6944",
        "8383",
        "8996",
    ]
)
PRIVATE_TEXT = re.compile(
    (
        "https?://|www\\.|\\S+@\\S+\\.|[A-Za-z]:[\\\\/]|/home/|/Users/|\\b(?:sourc"
        "eRegister|sourceEvidenceIds|evidenceId|evidenceRefs|sourceId|revie"
        "wer|api[_ -]?key|password|credential|bearer|authorizationEvidence|"
        "approvalEvidence|customerIdentity)\\b|內部備註|內部審核|不得公開|禁止公開|客戶機密|私有連結"
        "|\\b(?:SRC|EVIDENCE)[-_][\\w-]+\\b|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-"
        "9a-f]{12}|[<>]"
    ),
    re.I,
)


def canonical(value) -> bytes:
    return json.dumps(
        value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False
    ).encode()


def digest(value) -> str:
    return hashlib.sha256(canonical(value)).hexdigest()


def public_text_only(value) -> bool:
    if isinstance(value, dict):
        return all(
            not PRIVATE_TEXT.search(str(k)) and public_text_only(v) for k, v in value.items()
        )
    if isinstance(value, list):
        return all(public_text_only(v) for v in value)
    return not isinstance(value, str) or not PRIVATE_TEXT.search(value)


class TopicResearchSections(BaseModel):
    model_config = ConfigDict(extra="forbid")
    definition: list[str] = Field(default_factory=list)
    industryChain: list[str] = Field(default_factory=list)


class TopicResearchPublic(BaseModel):
    model_config = ConfigDict(extra="forbid")
    topicId: UUID
    slug: str
    name: str
    publicationStatus: str
    sections: TopicResearchSections


def validate_research_draft(
    raw: bytes, expected_sha: str, candidate_sha: str, candidate: dict
) -> list[dict]:
    """A valid draft is STILL unapproved; the encompassing workflow supplies approval."""
    if hashlib.sha256(raw).hexdigest() != expected_sha:
        raise ValueError("RESEARCH_DRAFT_DIGEST_MISMATCH")
    document = json.loads(raw)
    if (
        document.get("schema") != "topicpilot.v20-public-projection-draft.v1"
        or document.get("publicationAuthorized") is not False
        or document.get("visibility") != "PRIVATE_REVIEW_ONLY"
        or document.get("candidateFiles", {}).get("catalog-preview.json") != candidate_sha
    ):
        raise ValueError("RESEARCH_DRAFT_SCOPE_MISMATCH")
    stocks = {x["stockCode"]: x["market"] for x in candidate["relations"]}
    topics = {x["topicId"]: x for x in candidate["topics"]}
    seen = set()
    approved_rows = []
    for row in document["entries"]:
        kind, identity = row["kind"], row["id"]
        payload = row["payload"]
        if (
            (kind, identity) in seen
            or digest(payload) != row["payloadSha256"]
            or payload.get("publicationStatus") != "UNPUBLISHED"
        ):
            raise ValueError("RESEARCH_DRAFT_ROW_MISMATCH")
        if not re.fullmatch(r"[0-9a-f]{64}", row["sourceCandidateSha256"]):
            raise ValueError("RESEARCH_SOURCE_HASH_REQUIRED")
        seen.add((kind, identity))
        if kind == "stock":
            if (
                identity in PROTECTED_STOCKS
                or stocks.get(identity) != row.get("market")
                or payload.get("stockCode") != identity
                or not public_text_only(payload)
                or not re.fullmatch(r"[0-9a-f]{64}", row["sourcePackageSha256"])
            ):
                raise ValueError("RESEARCH_STOCK_DRAFT_INVALID")
            CompanyResearchV4PublicResponse.model_validate(payload)
            date.fromisoformat(payload["researchAsOf"])
        elif kind == "topic":
            topic = topics.get(identity)
            if (
                not topic
                or str(payload.get("topicId")) != identity
                or payload.get("slug") != topic["slug"]
                or payload.get("name") != topic["name"]
                or not public_text_only(payload.get("sections"))
            ):
                raise ValueError("RESEARCH_TOPIC_DRAFT_INVALID")
            TopicResearchPublic.model_validate(payload)
        else:
            raise ValueError("RESEARCH_KIND_INVALID")
        approved_rows.append(row)
    if {key for kind, key in seen if kind == "stock"} != set(stocks) - PROTECTED_STOCKS:
        raise ValueError("RESEARCH_STOCK_DRAFT_INCOMPLETE")
    if not any(kind == "topic" for kind, _ in seen):
        raise ValueError("RESEARCH_TOPIC_DRAFT_EMPTY")
    return approved_rows


def append_research(
    conn, rows: list[dict], *, effective: date, release_seal: str, draft_sha: str
) -> dict:
    """Caller must verify protected target, locked catalog scope and exact batch approval.

    Uses append-only tables, preserving prior published research. Runs inside caller's transaction.
    """
    counts = {"stock": 0, "topic": 0, "replayed": 0}
    for row in rows:
        kind, identity = row["kind"], row["id"]
        payload = dict(row["payload"], publicationStatus="PUBLISHED")
        phash = digest(payload)
        # The source hash binds this exact approved projection (not all private raw fields).
        source_hash = digest(
            {
                "draftSha256": draft_sha,
                "sourceCandidateSha256": row["sourceCandidateSha256"],
                "payloadSha256": row["payloadSha256"],
            }
        )
        if kind == "stock":
            stock = (
                conn.execute(
                    text(

                            "SELECT i.id FROM topicpilot.instruments i JOIN "
                            "topicpilot.markets m ON m.id=i.market_id\n                "
                            "WHERE i.instrument_code=:code AND m.code=:market AND "
                            "i.is_active=true AND i.instrument_type='EQUITY'\n             "
                            "     AND (i.valid_from IS NULL OR i.valid_from <= "
                            ":effective) AND (i.valid_to IS NULL OR i.valid_to >= "
                            ":effective)"

                    ),
                    dict(code=identity, market=row["market"], effective=effective),
                )
                .scalars()
                .one()
            )
            # Scope is already locked by the encompassing release transaction.
            old = conn.execute(
                text(

                        "SELECT public_payload_sha256 FROM "
                        "topicpilot.company_research_publications WHERE "
                        "instrument_id=:id AND source_package_sha256=:source"

                ),
                dict(id=stock, source=source_hash),
            ).scalar_one_or_none()
            if old:
                if old != phash:
                    raise ValueError("RESEARCH_REPLAY_HASH_CONFLICT")
                counts["replayed"] += 1
                continue
            version = conn.execute(
                text(

                        "SELECT coalesce(max(publication_version),0) + 1 FROM "
                        "topicpilot.company_research_publications WHERE "
                        "instrument_id=:id"

                ),
                dict(id=stock),
            ).scalar_one()
            # A different existing publication is never replaced; future updates need an explicit
            # replace decision.
            if version != 1:
                raise ValueError("RESEARCH_EXISTING_PUBLICATION_REVIEW_REQUIRED")
            conn.execute(
                text(

                        "INSERT INTO topicpilot.company_research_publications\n          "
                        "      (id,instrument_id,market_code,instrument_code,publicatio"
                        "n_version,research_as_of,source_package_sha256,public_payload_"
                        "sha256,public_payload,published_by,effective_date)\n            "
                        "    VALUES (:id,:instrument,:market,:code,:version,:as_of,:sou"
                        "rce,:phash,CAST(:payload AS jsonb),:operator,:effective)"

                ),
                dict(
                    id=uuid5(NAMESPACE_URL, release_seal + ":stock:" + identity),
                    instrument=stock,
                    market=row["market"],
                    code=identity,
                    version=version,
                    as_of=date.fromisoformat(payload["researchAsOf"]),
                    source=source_hash,
                    phash=phash,
                    payload=canonical(payload).decode(),
                    operator="v20:" + release_seal,
                    effective=effective,
                ),
            )
        else:
            tid = UUID(identity)
            exists = conn.execute(
                text("SELECT id FROM topicpilot.topics WHERE id=:id AND status='ENABLED'"),
                dict(id=tid),
            ).scalar_one()
            if exists != tid:
                raise ValueError("RESEARCH_TOPIC_ID_MISMATCH")
            old = conn.execute(
                text(

                        "SELECT public_payload_sha256 FROM "
                        "topicpilot.topic_research_publications WHERE topic_id=:id "
                        "AND source_projection_sha256=:source"

                ),
                dict(id=tid, source=source_hash),
            ).scalar_one_or_none()
            if old:
                if old != phash:
                    raise ValueError("RESEARCH_REPLAY_HASH_CONFLICT")
                counts["replayed"] += 1
                continue
            conn.execute(
                text("""INSERT INTO topicpilot.topic_research_publications
                (id,topic_id,effective_date,source_projection_sha256,public_payload_sha256,public_payload,published_by)
                VALUES (:id,:topic,:effective,:source,:phash,CAST(:payload AS jsonb),:operator)"""),
                dict(
                    id=uuid5(NAMESPACE_URL, release_seal + ":topic:" + identity),
                    topic=tid,
                    effective=effective,
                    source=source_hash,
                    phash=phash,
                    payload=canonical(payload).decode(),
                    operator="v20:" + release_seal,
                ),
            )
        counts[kind] += 1
    return counts


def read_topic_research(session, *, topic_id: str, slug: str, as_of: date) -> dict | None:
    row = (
        session.execute(
            text(

                    "SELECT public_payload, public_payload_sha256 FROM "
                    "topicpilot.topic_research_publications\n        WHERE "
                    "topic_id=:id AND effective_date <= :as_of\n        ORDER BY "
                    "effective_date DESC LIMIT 1"

            ),
            dict(id=UUID(topic_id), as_of=as_of),
        )
        .mappings()
        .first()
    )
    if row is None:
        return None
    payload = row["public_payload"]
    if (
        digest(payload) != row["public_payload_sha256"]
        or payload.get("topicId") != topic_id
        or payload.get("slug") != slug
        or payload.get("publicationStatus") != "PUBLISHED"
        or not public_text_only(payload.get("sections"))
    ):
        return None
    try:
        return TopicResearchPublic.model_validate(payload).model_dump(mode="json")
    except (TypeError, ValueError):
        return None
