"""Append the one authorized Home correction for the 2026-12-08 TPEx breadth."""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
from copy import deepcopy
from datetime import UTC, date, datetime, timedelta
from urllib.request import Request, urlopen

from sqlalchemy import create_engine, inspect, select, text
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session

from topicpilot_api.home_v2_publication import (
    SECTION_KEYS,
    _hash,
    _json_safe,
    _read_formal_topic_signal_rows,
    _signal_history_with_authority,
    normalize_home_publication_for_read,
    read_latest_home_publication,
)
from topicpilot_api.market_data.aggregate_contract import (
    TPEX_DAILY_AGGREGATE_ENDPOINT,
    TPEX_DAILY_AGGREGATE_SOURCE,
    MarketAggregateResult,
    parse_tpex_market_aggregate,
)
from topicpilot_api.orm.home import HomeMarketFact, HomePublication, HomePublicationSection
from topicpilot_api.schemas import HomeResponse

DAY = date(2026, 12, 8)
MIGRATION = "0052_company_research_publications"
ORIGINAL_DATASET = (
    "home-input:2026-12-08:c08124080b65fbc51afb9f976fa2c39039e781022113a7f88ad8c689bb806ad2"
)
ORIGINAL_RUN = "41621f58-2d90-540d-a47c-27b1351ec984"
EXPECTED_HASH = "6b1ec9f468408c992783340df0d09f0fc2f6b177bef0413da0d4702eb2ee7ec4"
EXPECTED_COUNTS = (900, 863, 633, 172, 58, 37)
COUNT_KEYS = ("eligible", "observed", "advance", "decline", "flat", "unavailable")
CORRECTED_DATASET = f"home-correction:{DAY}:TWO:BREADTH:{EXPECTED_HASH}"
BROAD_ADVANCE = "BREADTH_BROAD_ADVANCE"
APPROVED_SIGNALS = frozenset(
    {
        "BREADTH_RED_INDEX_DISCONNECT",
        BROAD_ADVANCE,
        "BREADTH_DECLINERS_DOMINATE",
        "BREADTH_UPSIDE_EXPANSION",
        "BREADTH_DOWNSIDE_EXPANSION",
    }
)
EXPECTED_HEADLINE = "雙盤分家"


def require(condition, code):
    if not condition:
        raise ValueError(code)


def validate_fact(fact: MarketAggregateResult) -> None:
    require(
        fact.market == "TWO"
        and fact.trading_date == DAY
        and fact.data_status == "AVAILABLE"
        and fact.source == TPEX_DAILY_AGGREGATE_SOURCE
        and fact.source_endpoint == TPEX_DAILY_AGGREGATE_ENDPOINT
        and fact.response_content_hash == EXPECTED_HASH
        and (
            fact.eligible,
            fact.observed,
            fact.advancers,
            fact.decliners,
            fact.unchanged,
            fact.unavailable,
        )
        == EXPECTED_COUNTS,
        "TPEX_OFFICIAL_EVIDENCE_MISMATCH",
    )


def fetch_fact() -> MarketAggregateResult:
    endpoint = f"{TPEX_DAILY_AGGREGATE_ENDPOINT}?date=2026/12/08&response=json"
    request = Request(endpoint, headers={"User-Agent": "TopicPilot/1.0"})
    with urlopen(request, timeout=30) as response:
        require(
            response.geturl().split("?")[0] == TPEX_DAILY_AGGREGATE_ENDPOINT,
            "TPEX_UNEXPECTED_REDIRECT",
        )
        raw = response.read(8_000_001)
    require(len(raw) <= 8_000_000, "TPEX_RESPONSE_TOO_LARGE")
    fact = parse_tpex_market_aggregate(
        json.loads(raw),
        retrieved_at=datetime.now(UTC),
        as_of=datetime(2026, 12, 8, 5, 30, tzinfo=UTC),
    )
    validate_fact(fact)
    return fact


def build_correction(original: dict, fact: MarketAggregateResult, published_at: datetime) -> dict:
    validate_fact(fact)
    result = deepcopy(original)
    pub = result["publication"]
    overview = result["marketOverview"]
    require(
        result["asOf"] == DAY.isoformat()
        and pub["tradingDate"] == DAY.isoformat()
        and pub["sourceDatasetId"] == ORIGINAL_DATASET
        and pub["sourceRunId"] == ORIGINAL_RUN
        and pub["state"] == "PUBLISHED"
        and overview["dataDate"] == DAY.isoformat(),
        "HOME_ORIGINAL_IDENTITY_MISMATCH",
    )
    breadth = overview["breadth"]
    require(
        len(breadth) == 2 and {row["market"] for row in breadth} == {"TPE", "TWO"},
        "HOME_BREADTH_UNIVERSE_MISMATCH",
    )
    tpe = next(row for row in breadth if row["market"] == "TPE")
    tpex = next(row for row in breadth if row["market"] == "TWO")
    coverage = tpex["coverage"]
    health = overview["marketHealth"]
    require(
        all(key in tpex and tpex[key] is None for key in COUNT_KEYS)
        and coverage.get("status") == "UNAVAILABLE"
        and coverage.get("reasonCode") == "PROVIDER_REQUEST_FAILED"
        and overview["trackedStockCount"] is None
        and all(
            health[key] is None
            for key in (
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
        )
        and tpe["coverage"]["status"] == "AVAILABLE"
        and all(type(tpe[key]) is int and tpe[key] >= 0 for key in COUNT_KEYS),
        "HOME_ORIGINAL_BREADTH_MISMATCH",
    )
    counts = dict(zip(COUNT_KEYS, EXPECTED_COUNTS, strict=True))
    totals = {key: tpe[key] + counts[key] for key in COUNT_KEYS}
    denominator = totals["advance"] + totals["decline"] + totals["flat"]
    require(denominator > 0, "HOME_CORRECTION_ZERO_DENOMINATOR")
    overview["trackedStockCount"] = totals["eligible"]
    health.update(
        {
            "status": "AVAILABLE",
            "totalStocks": totals["eligible"],
            "observed": totals["observed"],
            "breadthEligible": denominator,
            "advance": totals["advance"],
            "decline": totals["decline"],
            "flat": totals["flat"],
            "net": totals["advance"] - totals["decline"],
            "advancePct": round(totals["advance"] / denominator * 100, 4),
            "declinePct": round(totals["decline"] / denominator * 100, 4),
            "flatPct": round(totals["flat"] / denominator * 100, 4),
            "unavailable": totals["unavailable"],
        }
    )
    tpex.update(counts, asOf=fact.as_of.isoformat(), source=fact.source)
    coverage.update(
        {
            "eligible": fact.eligible,
            "observed": fact.observed,
            "authority": fact.source,
            "endpoint": fact.source_endpoint,
            "status": "AVAILABLE",
            "reasonCode": None,
            "correction": {
                "originalSourceDatasetId": ORIGINAL_DATASET,
                "originalSourceRunId": ORIGINAL_RUN,
                "originalReasonCode": "PROVIDER_REQUEST_FAILED",
                "tradingDate": DAY.isoformat(),
                "responseContentHash": EXPECTED_HASH,
                "retrievedAt": fact.retrieved_at.isoformat(),
            },
        }
    )
    timestamp = published_at.isoformat()
    pub.update(sourceDatasetId=CORRECTED_DATASET, generatedAt=timestamp, publishedAt=timestamp)
    pub["lineage"]["homeBreadthCorrection"] = {
        "tradingDate": DAY.isoformat(),
        "market": "TWO",
        "factType": "BREADTH",
        "supersedesSourceDatasetId": ORIGINAL_DATASET,
        "supersedesSourceRunId": ORIGINAL_RUN,
        "responseContentHash": EXPECTED_HASH,
        "sourceDatasetId": CORRECTED_DATASET,
    }
    result["generatedAt"] = timestamp
    # Canonical quote-coverage evidence is independent of official breadth; never
    # upgrade the overall marketOverview/dataQuality status using this input alone.
    result["dataQuality"]["notes"].append(
        "2026-12-08 上櫃官方廣度已補正。不改變個股報價覆蓋、成交額、指數或題材資料。"
    )
    HomeResponse.model_validate(normalize_home_publication_for_read(result))
    return result


def copied_columns(row, *excluded):
    skip = {"id", "publication_id", "created_at", "updated_at", *excluded}
    return {
        column.key: deepcopy(getattr(row, column.key))
        for column in inspect(type(row)).column_attrs
        if column.key not in skip
    }


def verify_readback(session, corrected: dict) -> str:
    payload = read_latest_home_publication(session, trading_date=DAY)
    require(
        payload is not None
        and session.in_transaction()
        and payload["publication"]["sourceDatasetId"] == CORRECTED_DATASET,
        "HOME_CORRECTION_READBACK_IDENTITY_MISMATCH",
    )
    HomeResponse.model_validate(payload)
    actual = payload["marketOverview"]
    expected = corrected["marketOverview"]
    for key in (
        "breadth",
        "marketHealth",
        "trackedStockCount",
        "distribution",
        "indices",
        "limits",
    ):
        require(
            _json_safe(actual.get(key)) == _json_safe(expected.get(key)),
            f"HOME_CORRECTION_READBACK_{key}_MISMATCH",
        )

    return _hash(payload["dailyFocus"])


def daily_focus_diff(session, corrected: dict) -> dict:
    original_public = read_latest_home_publication(session, trading_date=DAY)
    require(
        original_public is not None and session.in_transaction(),
        "HOME_CORRECTION_BASELINE_READBACK_FAILED",
    )
    # The production parent legitimately has null breadth counts even if this
    # maintenance checkout's schema predates that deployed compatibility fix.
    # Validate the corrected response instead; the parent identity, exact null
    # signature and protected-shape checks must still match independently.
    require(
        original_public["publication"]["sourceDatasetId"] == ORIGINAL_DATASET,
        "HOME_CORRECTION_BASELINE_READBACK_CHANGED",
    )
    # Keep lazy read enrichments fixed. Only the scoped market breadth deltas
    # should affect the same normalization engine, history and authority rows.
    preview = deepcopy(original_public)
    for key in ("breadth", "marketHealth", "trackedStockCount"):
        preview["marketOverview"][key] = corrected["marketOverview"][key]
    rows = _read_formal_topic_signal_rows(session, DAY)
    history = _signal_history_with_authority(session, trading_date=DAY, topic_rows=rows)
    before = original_public["dailyFocus"]
    after = normalize_home_publication_for_read(preview, history=history, topic_observations=rows)[
        "dailyFocus"
    ]

    return evaluate_daily_focus_scope(before, after)


def evaluate_daily_focus_scope(before: dict, after: dict) -> dict:
    before_rows = before.get("signals", [])
    after_rows = after.get("signals", [])
    before_signals = {item["signalId"]: _json_safe(item) for item in before_rows}
    after_signals = {item["signalId"]: _json_safe(item) for item in after_rows}
    changed_ids = {
        signal_id
        for signal_id in set(before_signals) | set(after_signals)
        if before_signals.get(signal_id) != after_signals.get(signal_id)
    }
    before_active = [item["signalId"] for item in before_rows if item["isActive"]]
    after_active = [item["signalId"] for item in after_rows if item["isActive"]]
    headline_change = before.get("headline") != after.get("headline")
    payload_fields = {"headline", "bullets", "signals"}
    metadata_same = _json_safe({k: v for k, v in before.items() if k not in payload_fields}) == (
        _json_safe({k: v for k, v in after.items() if k not in payload_fields})
    )
    approved_status_transitions = {
        "BREADTH_RED_INDEX_DISCONNECT": "INACTIVE",
        BROAD_ADVANCE: "ACTIVE",
        "BREADTH_DECLINERS_DOMINATE": "INACTIVE",
    }
    broad_summary = after_signals.get(BROAD_ADVANCE, {}).get("summary")
    preserved_bullets = [bullet for bullet in after.get("bullets", []) if bullet != broad_summary]
    approved = (
        set(approved_status_transitions) <= changed_ids <= APPROVED_SIGNALS
        and list(before_signals) == list(after_signals)
        and len(before_signals) == len(before_rows) == len(after_rows)
        and not headline_change
        and before.get("headline") == EXPECTED_HEADLINE
        and metadata_same
        and isinstance(broad_summary, str)
        and after.get("bullets", []).count(broad_summary) == 1
        and preserved_bullets == before.get("bullets")
        and BROAD_ADVANCE not in before_active
        and BROAD_ADVANCE in after_active
        and [signal for signal in after_active if signal != BROAD_ADVANCE] == before_active
        and all(
            before_signals[key]["signalStatus"] == "NOT_EVALUABLE"
            and after_signals[key]["signalStatus"] == status
            for key, status in approved_status_transitions.items()
        )
        and before.get("bullets")
        == [item["summary"] for item in before_rows if item["isActive"]][:4]
        and after.get("bullets") == [item["summary"] for item in after_rows if item["isActive"]][:4]
    )
    return {
        "dailyFocusChanged": _json_safe(before) != _json_safe(after),
        "dailyFocusScopeAllowed": approved,
        "dailyFocusHeadlineChanged": headline_change,
        "dailyFocusActiveBefore": before_active,
        "dailyFocusActiveAfter": after_active,
        "dailyFocusChangedSignalIds": sorted(changed_ids),
        "dailyFocusHash": _hash(after),
    }


def run(session, fact: MarketAggregateResult, *, apply: bool) -> dict:
    validate_fact(fact)
    if not apply:
        session.execute(text("SET TRANSACTION READ ONLY"))
    session.execute(text("SET LOCAL lock_timeout = '5s'"))
    session.execute(text("SET LOCAL statement_timeout = '30s'"))
    heads = session.scalars(text("SELECT version_num FROM public.alembic_version")).all()
    require(heads == [MIGRATION], "HOME_CORRECTION_MIGRATION_MISMATCH")
    if apply:
        # All normal Home writers take RowExclusiveLock on insert. Serialize
        # compare-and-swap and no-op across correction/normal inserts; reads continue.
        session.execute(text("LOCK TABLE topicpilot.home_publications IN SHARE ROW EXCLUSIVE MODE"))
    newer = session.scalars(
        select(HomePublication.id)
        .where(
            HomePublication.trading_date > DAY,
            HomePublication.publication_state.in_(("PUBLISHED", "UNAVAILABLE")),
        )
        .limit(1)
    ).one_or_none()
    require(newer is None, "HOME_CORRECTION_LATER_DATE_ALREADY_PUBLISHED")
    day = select(HomePublication).where(HomePublication.trading_date == DAY)
    original = session.scalars(
        day.where(
            HomePublication.source_dataset_id == ORIGINAL_DATASET,
            HomePublication.source_run_id == ORIGINAL_RUN,
            HomePublication.publication_state.in_(("PUBLISHED", "SUPERSEDED")),
        )
    ).one_or_none()
    require(original is not None, "HOME_ORIGINAL_PUBLICATION_NOT_FOUND")
    latest = session.scalars(
        day.where(HomePublication.publication_state.in_(("PUBLISHED", "UNAVAILABLE")))
        .order_by(
            HomePublication.published_at.desc().nulls_last(),
            HomePublication.generated_at.desc(),
            HomePublication.id.desc(),
        )
        .limit(1)
    ).one()
    require(original.published_at is not None, "HOME_ORIGINAL_PUBLICATION_NOT_DATED")
    stamp = max(datetime.now(UTC), original.published_at + timedelta(microseconds=1))
    corrected = build_correction(original.payload, fact, stamp)
    result = {
        "tradingDate": DAY.isoformat(),
        "market": "TWO",
        "sourceDatasetId": CORRECTED_DATASET,
        "originalPublicationId": str(original.id),
        "originalPublicationState": original.publication_state,
        "plannedOriginalPublicationState": "SUPERSEDED",
    }
    if latest.source_dataset_id == CORRECTED_DATASET:
        require(
            latest.publication_state == "PUBLISHED"
            and original.publication_state == "SUPERSEDED"
            and latest.source_run_id == ORIGINAL_RUN
            and latest.publication_version == original.publication_version,
            "HOME_CORRECTION_EXISTING_PUBLICATION_MISMATCH",
        )
        previous = latest.payload
        # The provider retrieval timestamp and publication clock differ by run.
        comparable = deepcopy(corrected)
        comparable["generatedAt"] = previous["generatedAt"]
        pub = comparable["publication"]
        for key in ("generatedAt", "publishedAt"):
            pub[key] = previous["publication"][key]
        old_prov = next(
            item for item in previous["marketOverview"]["breadth"] if item["market"] == "TWO"
        )
        new_prov = next(
            item for item in comparable["marketOverview"]["breadth"] if item["market"] == "TWO"
        )
        new_prov["coverage"]["correction"]["retrievedAt"] = old_prov["coverage"]["correction"][
            "retrievedAt"
        ]
        require(comparable == previous, "HOME_CORRECTION_EXISTING_PAYLOAD_MISMATCH")
        digest = verify_readback(session, previous)
        return {
            **result,
            "status": "IDEMPOTENT",
            "publicationId": str(latest.id),
            "dailyFocusHash": digest,
        }
    require(
        latest.id == original.id and original.publication_state == "PUBLISHED",
        "HOME_ORIGINAL_NOT_LATEST_FOR_TARGET_DATE",
    )
    sections = session.scalars(
        select(HomePublicationSection).where(HomePublicationSection.publication_id == original.id)
    ).all()
    facts = session.scalars(
        select(HomeMarketFact).where(HomeMarketFact.publication_id == original.id)
    ).all()
    require(
        len(sections) == len(SECTION_KEYS)
        and {item.section_key for item in sections} == set(SECTION_KEYS),
        "HOME_ORIGINAL_SECTIONS_MISMATCH",
    )
    breadth_fact = [item for item in facts if item.fact_type == "BREADTH" and item.market == "TWO"]
    require(
        len(breadth_fact) == 1
        and breadth_fact[0].publication_state == "UNAVAILABLE"
        and breadth_fact[0].coverage["reasonCode"] == "PROVIDER_REQUEST_FAILED"
        and all(item.trading_date == DAY for item in facts),
        "HOME_ORIGINAL_MARKET_FACTS_MISMATCH",
    )
    diff = daily_focus_diff(session, corrected)
    result.update(diff, trackedStockCount=corrected["marketOverview"]["trackedStockCount"])
    if not diff.get("dailyFocusScopeAllowed"):
        return {**result, "status": "BLOCKED", "code": "HOME_DAILY_FOCUS_SCOPE_CHANGE"}
    if not apply:
        return {**result, "status": "DRY_RUN"}
    record = copied_columns(original)
    record.update(
        generated_at=stamp,
        published_at=stamp,
        source_dataset_id=CORRECTED_DATASET,
        lineage_hash=_hash({"parent": original.lineage_hash, "sourceDatasetId": CORRECTED_DATASET}),
        completeness=corrected["publication"]["completeness"],
        payload=corrected,
    )
    publication = HomePublication(**record)
    session.add(publication)
    session.flush()
    for section in sections:
        values = copied_columns(section)
        if section.section_key == "marketOverview":
            values["payload"] = corrected["marketOverview"]
        session.add(HomePublicationSection(publication_id=publication.id, **values))
    for source in facts:
        values = copied_columns(source)
        if source.id == breadth_fact[0].id:
            tpex = next(
                item for item in corrected["marketOverview"]["breadth"] if item["market"] == "TWO"
            )
            values.update(
                as_of_at=fact.as_of,
                source=fact.source,
                lineage=fact.lineage,
                publication_state="PUBLISHED",
                reason_code=None,
                coverage=tpex["coverage"],
            )
        session.add(HomeMarketFact(publication_id=publication.id, **values))
    session.flush()
    # Use a single-column CAS, not an ORM UPDATE that also bumps updated_at.
    # The lock protects against concurrent Home inserts and state transitions.
    superseded_id = session.scalar(
        text(
            """
            UPDATE topicpilot.home_publications
            SET publication_state = 'SUPERSEDED'
            WHERE id = :id
              AND trading_date = :day
              AND source_dataset_id = :dataset
              AND source_run_id = :run
              AND publication_state = 'PUBLISHED'
            RETURNING id
            """
        ),
        {"id": original.id, "day": DAY, "dataset": ORIGINAL_DATASET, "run": ORIGINAL_RUN},
    )
    require(superseded_id == original.id, "HOME_ORIGINAL_SUPERSESSION_CAS_MISMATCH")
    session.expire(original, ["publication_state"])
    require(
        original.publication_state == "SUPERSEDED", "HOME_ORIGINAL_SUPERSESSION_READBACK_FAILED"
    )
    require(
        verify_readback(session, corrected) == diff["dailyFocusHash"],
        "HOME_CORRECTION_DAILY_FOCUS_POST_INSERT_MISMATCH",
    )
    return {
        **result,
        "status": "APPLIED",
        "publicationId": str(publication.id),
        "originalPublicationState": "SUPERSEDED",
    }


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--expected-sha")
    parser.add_argument(
        "--apply", action="store_true", help="Append the approved production correction"
    )
    parser.add_argument("--confirm-production-2026-12-08-tpex-breadth", action="store_true")
    args = parser.parse_args(argv)
    if args.apply != args.confirm_production_2026_12_08_tpex_breadth:
        parser.error("apply requires both the apply and exact production confirmation flags")
    if (
        args.apply
        and os.environ.get("TOPICPILOT_HOME_TPEX_CORRECTION_SCOPE") != "2026-12-08:TWO:BREADTH"
    ):
        parser.error("apply requires the exact workflow authorization scope")
    if args.expected_sha is not None and not re.fullmatch(r"[0-9a-f]{40}", args.expected_sha):
        parser.error("--expected-sha must be a full lowercase 40-character Git SHA")
    if args.apply and args.expected_sha is None:
        parser.error("apply requires --expected-sha")
    try:
        if args.expected_sha is not None:
            checkout_sha = subprocess.check_output(
                ["git", "rev-parse", "HEAD"], text=True, timeout=10
            ).strip()
            require(checkout_sha == args.expected_sha, "HOME_CORRECTION_CHECKOUT_SHA_MISMATCH")
        db_url = os.environ.get("TOPICPILOT_HOME_TPEX_DB_URL")
        require(db_url, "HOME_CORRECTION_DB_URL_NOT_CONFIGURED")
        url = make_url(db_url)
        require(url.get_backend_name() == "postgresql", "HOME_CORRECTION_POSTGRES_REQUIRED")
        if url.drivername == "postgresql":
            url = url.set(drivername="postgresql+psycopg")
        fact = fetch_fact()
        engine = create_engine(
            url, pool_pre_ping=True, hide_parameters=True, isolation_level="READ COMMITTED"
        )
        try:
            with Session(engine) as session, session.begin():
                result = run(session, fact, apply=args.apply)
            if result["status"] == "APPLIED":
                try:
                    with Session(engine) as session, session.begin():
                        evidence = run(session, fact, apply=False)
                        require(
                            evidence["status"] == "IDEMPOTENT"
                            and evidence["publicationId"] == result["publicationId"]
                            and evidence["dailyFocusHash"] == result["dailyFocusHash"],
                            "HOME_CORRECTION_SECOND_TRANSACTION_READBACK_FAILED",
                        )
                    result["postCommitReadback"] = "VERIFIED"
                except Exception:
                    result.update(status="APPLIED_READBACK_FAILED", postCommitReadback="FAILED")
        finally:
            engine.dispose()
        print(json.dumps(result, sort_keys=True))
        return 1 if result["status"] in {"BLOCKED", "APPLIED_READBACK_FAILED"} else 0
    except Exception as exc:
        # Never print connection details, provider payloads, or ORM parameters.
        safe_code = re.fullmatch(r"(HOME|TPEX)_[A-Z_a-z0-9]+", str(exc))
        code = str(exc) if isinstance(exc, ValueError) and safe_code else type(exc).__name__
        print(json.dumps({"status": "BLOCKED", "code": code}, sort_keys=True))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
