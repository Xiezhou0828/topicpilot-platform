"""Append a narrow Home revision from same-session official late market facts."""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
from collections.abc import Mapping
from copy import deepcopy
from datetime import UTC, date, datetime, timedelta
from typing import Any
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

from sqlalchemy import create_engine, inspect, select, text
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session

from topicpilot_api.home_v2_publication import (
    SECTION_KEYS,
    _as_date,
    _hash,
    _index_fact_input,
    _json_safe,
    _market_index_payload,
    _read_home_institutional_flow,
    latest_canonical_trading_date,
)
from topicpilot_api.market_data.index_contract import (
    TPEX_DAILY_INDEX_ENDPOINT,
    TPEX_MARKET_AGGREGATE_SOURCE_IDENTITY,
    TPEX_MARKET_INDEX_ENDPOINT,
    TPEX_MARKET_INDEX_IDENTITY,
    IndexDataStatus,
    MarketIndexResult,
    fetch_official_tpex_index,
)
from topicpilot_api.market_data.institutional_flow_contract import (
    TPEX_INSTITUTIONAL_FLOW_ENDPOINT,
    TWSE_INSTITUTIONAL_FLOW_ENDPOINT,
    MarketInstitutionalFlowResult,
    fetch_official_market_institutional_flows,
    persist_market_institutional_flows,
)
from topicpilot_api.orm.home import HomeMarketFact, HomePublication, HomePublicationSection
from topicpilot_api.schemas import HomeInstitutionalFlow, HomeMarketIndex

_ACTIVE_STATES = ("PUBLISHED", "UNAVAILABLE")
_FLOW_ORIGINS = {
    "TPE": ("TWSE", "TWSE_BFI82U", TWSE_INSTITUTIONAL_FLOW_ENDPOINT),
    "TWO": ("TPEX", "TPEX_INSTI_SUMMARY", TPEX_INSTITUTIONAL_FLOW_ENDPOINT),
}


def _official_index(fact: MarketIndexResult | None, day: date) -> bool:
    if (
        not isinstance(fact, MarketIndexResult)
        or fact.market != "TWO"
        or fact.source_provider != "TPEx"
        or fact.source_identity != TPEX_MARKET_AGGREGATE_SOURCE_IDENTITY
        or fact.index_identity != TPEX_MARKET_INDEX_IDENTITY
        or fact.trading_date != day
        or fact.data_status != IndexDataStatus.AVAILABLE
        or fact.status_reason is not None
    ):
        return False
    for endpoint in fact.source_endpoint.split(";"):
        parsed = urlsplit(endpoint)
        if parsed._replace(query="", fragment="").geturl() not in {
            TPEX_MARKET_INDEX_ENDPOINT,
            TPEX_DAILY_INDEX_ENDPOINT,
        }:
            return False
    numbers = (fact.value, fact.open, fact.high, fact.low, fact.change)
    return all(value is not None and value.is_finite() for value in numbers)


def _complete_index(item: object, day: date) -> bool:
    return (
        isinstance(item, Mapping)
        and item.get("market") == "TWO"
        and item.get("indexCode") == TPEX_MARKET_INDEX_IDENTITY
        and _as_date(item.get("tradingDate")) == day
        and item.get("status") == "AVAILABLE"
        and all(item.get(key) is not None for key in ("open", "high", "low", "value", "change"))
    )


def _complete_flows(value: object, day: date) -> bool:
    if (
        not isinstance(value, Mapping)
        or value.get("status") != "AVAILABLE"
        or _as_date(value.get("asOfDate")) != day
    ):
        return False
    total, markets = value.get("aggregate"), value.get("markets")
    if (
        not isinstance(total, Mapping)
        or total.get("market") != "TPE+TWO"
        or _as_date(total.get("tradingDate")) != day
        or total.get("availability") != "AVAILABLE"
        or not isinstance(markets, list)
        or len(markets) != 2
    ):
        return False
    found = set()
    for item in markets:
        if not isinstance(item, Mapping) or not isinstance(item.get("current"), Mapping):
            return False
        market = item.get("market")
        current = item["current"]
        if (
            market not in _FLOW_ORIGINS
            or market in found
            or item.get("availability") != "AVAILABLE"
            or _as_date(item.get("asOfDate")) != day
            or current.get("market") != market
            or current.get("availability") != "AVAILABLE"
            or _as_date(current.get("tradingDate")) != day
            or (
                current.get("sourceProvider"),
                current.get("sourceIdentity"),
                current.get("sourceEndpoint"),
            )
            != _FLOW_ORIGINS[market]
        ):
            return False
        found.add(market)
    return all(
        isinstance(total.get(key), Mapping)
        and all(total[key].get(field) is not None for field in ("buy", "sell", "net"))
        for key in ("foreign", "investmentTrust", "dealer", "total")
    )


def _copy_columns(row) -> dict[str, Any]:
    excluded = {"id", "publication_id", "created_at", "updated_at"}
    return {
        column.key: deepcopy(getattr(row, column.key))
        for column in inspect(type(row)).column_attrs
        if column.key not in excluded
    }


def _lock_home(session: Session) -> None:
    session.execute(text("SET LOCAL lock_timeout = '5s'"))
    # A normal materializer INSERT takes ROW EXCLUSIVE. Reads can continue.
    session.execute(text("LOCK TABLE topicpilot.home_publications IN SHARE ROW EXCLUSIVE MODE"))


def _latest_publication(session: Session) -> HomePublication | None:
    return session.scalars(
        select(HomePublication)
        .where(HomePublication.publication_state.in_(_ACTIVE_STATES))
        .order_by(
            HomePublication.trading_date.desc(),
            HomePublication.published_at.desc().nulls_last(),
            HomePublication.generated_at.desc(),
            HomePublication.id.desc(),
        )
        .limit(1)
    ).one_or_none()


def _plan(
    previous: Mapping[str, Any],
    day: date,
    index_fact: MarketIndexResult | None,
    flow: Any,
) -> tuple[dict, dict | None, dict[str, Any]]:
    """Return the two-card change only; leave the caller's payload untouched."""
    changed = deepcopy(dict(previous))
    overview = changed.get("marketOverview")
    if not isinstance(overview, dict) or _as_date(overview.get("dataDate")) != day:
        raise ValueError("HOME_LATE_DATA_OVERVIEW_DATE_MISMATCH")
    indices = overview.get("indices")
    if not isinstance(indices, list):
        raise ValueError("HOME_LATE_DATA_INDEX_SHAPE_MISMATCH")
    positions = [
        i
        for i, item in enumerate(indices)
        if isinstance(item, Mapping) and item.get("market") == "TWO"
    ]
    if len(positions) != 1:
        raise ValueError("HOME_LATE_DATA_INDEX_SHAPE_MISMATCH")
    i = positions[0]
    existing = indices[i]
    typed_index = None
    # Do not replace an already available close. If it has partial OHLC, only
    # the provider retry path may furnish the missing fields before publication.
    if existing.get("status") == "UNAVAILABLE" and _official_index(index_fact, day):
        typed_index = _index_fact_input(index_fact)
        new_index = _market_index_payload(typed_index)
        HomeMarketIndex.model_validate(new_index)
        indices[i] = _json_safe(new_index)
    current_flow = overview.get("institutionFlows")
    flow_changed = not _complete_flows(current_flow, day) and _complete_flows(flow, day)
    if flow_changed:
        HomeInstitutionalFlow.model_validate(flow)
        overview["institutionFlows"] = _json_safe(flow)
    return (
        changed,
        typed_index,
        {
            "indexReady": _complete_index(indices[i], day),
            "flowsReady": _complete_flows(overview.get("institutionFlows"), day),
            "indexChanged": typed_index is not None,
            "flowsChanged": flow_changed,
        },
    )


def enrich_home_market_publication(
    session: Session,
    *,
    trading_date: date,
    index_fact: MarketIndexResult | None = None,
    now: datetime | None = None,
    apply: bool = True,
) -> dict[str, Any]:
    """Revise the latest published session only; caller commits or rolls back.

    The preflight branch does not lock or write. Persisted Home sections and the
    original publication are kept with a narrow, traceable market revision.
    """
    if apply:
        _lock_home(session)
    current = _latest_publication(session)
    result: dict[str, Any] = {
        "tradingDate": trading_date.isoformat(),
        "indexReady": False,
        "flowsReady": False,
    }
    if current is None or current.trading_date != trading_date:
        return {**result, "status": "BLOCKED", "code": "HOME_LATE_DATA_NOT_LATEST_DATE"}
    if current.publication_state != "PUBLISHED" or current.published_at is None:
        return {**result, "status": "BLOCKED", "code": "HOME_LATE_DATA_NO_PUBLISHED_SNAPSHOT"}
    if latest_canonical_trading_date(session) != trading_date:
        return {**result, "status": "BLOCKED", "code": "HOME_LATE_DATA_CANONICAL_DATE_MISMATCH"}
    result["publicationId"] = str(current.id)
    result["sourceDatasetId"] = current.source_dataset_id
    result["sourceRunId"] = current.source_run_id
    stored_flows = (current.payload.get("marketOverview") or {}).get("institutionFlows")
    # The caller may already have written source facts in this transaction.
    # Propagate SQL errors to the transaction owner without dropping the lock.
    if _complete_flows(stored_flows, trading_date):
        canonical = None
    else:
        canonical = _read_home_institutional_flow(session, trading_date, strict=True)
    updated, typed_index, changes = _plan(current.payload, trading_date, index_fact, canonical)
    result.update(changes)
    if not (changes["indexChanged"] or changes["flowsChanged"]):
        return {**result, "status": "NO_CHANGE"}
    sections = session.scalars(
        select(HomePublicationSection).where(HomePublicationSection.publication_id == current.id)
    ).all()
    facts = session.scalars(
        select(HomeMarketFact).where(HomeMarketFact.publication_id == current.id)
    ).all()
    two = [fact for fact in facts if fact.fact_type == "INDEX" and fact.market == "TWO"]
    if (
        len(sections) != len(SECTION_KEYS)
        or {item.section_key for item in sections} != set(SECTION_KEYS)
        or any(item.trading_date != trading_date for item in facts)
        or (
            typed_index is not None
            and (
                len(two) != 1
                or two[0].index_code != TPEX_MARKET_INDEX_IDENTITY
                or two[0].publication_state != "UNAVAILABLE"
            )
        )
    ):
        return {**result, "status": "BLOCKED", "code": "HOME_LATE_DATA_TYPED_FACTS_MISMATCH"}
    if not apply:
        return {**result, "status": "PLANNED"}

    stamp = max(
        (now or datetime.now(UTC)).astimezone(UTC), current.published_at + timedelta(microseconds=1)
    )
    lineage = {
        "parentDatasetId": current.source_dataset_id,
        "parentLineageHash": current.lineage_hash,
        "tpexProviderProvenance": typed_index.get("providerProvenance") if typed_index else None,
        "institutionalFlow": canonical if changes["flowsChanged"] else None,
    }
    digest = _hash(lineage)
    dataset = f"home-late-market:{trading_date.isoformat()}:{digest}"
    updated["generatedAt"] = stamp
    envelope = updated["publication"]
    envelope.update(sourceDatasetId=dataset, generatedAt=stamp, publishedAt=stamp)
    envelope["lineage"] = {
        **(envelope.get("lineage") or {}),
        "lateMarketParent": current.source_dataset_id,
        "lateMarketLineageHash": digest,
    }
    updated = _json_safe(updated)
    values = _copy_columns(current)
    values.update(
        generated_at=stamp,
        published_at=stamp,
        source_dataset_id=dataset,
        lineage_hash=digest,
        payload=updated,
    )
    publication = HomePublication(**values)
    session.add(publication)
    session.flush()
    for section in sections:
        values = _copy_columns(section)
        if section.section_key == "marketOverview":
            values["payload"] = updated["marketOverview"]
        session.add(HomePublicationSection(publication_id=publication.id, **values))
    for fact in facts:
        values = _copy_columns(fact)
        if typed_index is not None and fact.id == two[0].id:
            values.update(
                value=typed_index["value"],
                previous_close=typed_index["previousClose"],
                change=typed_index["change"],
                change_pct=typed_index["changePct"],
                as_of_at=typed_index["asOf"],
                source=typed_index["source"],
                lineage=typed_index["lineage"],
                publication_state="PUBLISHED",
                reason_code=None,
                coverage=_json_safe(
                    {
                        "open": typed_index["open"],
                        "high": typed_index["high"],
                        "low": typed_index["low"],
                        "sourceDataset": typed_index["sourceDataset"],
                        "sourceEndpoint": typed_index["sourceEndpoint"],
                        "providerProvenance": typed_index["providerProvenance"],
                    }
                ),
            )
        session.add(HomeMarketFact(publication_id=publication.id, **values))
    session.flush()
    superseded = session.scalar(
        text("""
            UPDATE topicpilot.home_publications SET publication_state = 'SUPERSEDED'
            WHERE id = :id AND publication_state = 'PUBLISHED'
            RETURNING id
            """),
        {"id": current.id},
    )
    if superseded != current.id:
        raise ValueError("HOME_LATE_DATA_SUPERSESSION_MISMATCH")
    session.expire(current, ["publication_state"])
    verified = _latest_publication(session)
    if verified is None or verified.id != publication.id or verified.payload != updated:
        raise ValueError("HOME_LATE_DATA_READBACK_MISMATCH")
    return {
        **result,
        "status": "UPDATED",
        "publicationId": str(publication.id),
        "sourceDatasetId": dataset,
        "parentPublicationId": str(current.id),
    }


def _official_transport(url: str, timeout: float) -> bytes:
    request = Request(url, headers={"User-Agent": "TopicPilot/2.0", "Accept": "application/json"})
    with urlopen(request, timeout=timeout) as response:
        return response.read()


def _replay(
    session: Session,
    day: date,
    *,
    apply: bool,
    now: datetime,
    index: MarketIndexResult | None,
    official_flows: tuple[MarketInstitutionalFlowResult, ...],
) -> dict[str, Any]:
    # Recheck under the same lock used by the publication writer, before any
    # canonical fact write. Provider requests happen outside this transaction.
    if apply:
        _lock_home(session)
    before = enrich_home_market_publication(
        session,
        trading_date=day,
        now=now,
        index_fact=index,
        apply=False,
    )
    if before["status"] == "BLOCKED":
        return before
    canonical = _read_home_institutional_flow(session, day, strict=True)
    supply_ready = (
        len(official_flows) == 2
        and {fact.market for fact in official_flows} == set(_FLOW_ORIGINS)
        and all(
            fact.trading_date == day
            and fact.availability == "AVAILABLE"
            and (fact.source_provider, fact.source_identity, fact.source_endpoint)
            == _FLOW_ORIGINS[fact.market]
            for fact in official_flows
        )
    )
    if not apply:
        return {
            **before,
            "status": "DRY_RUN",
            "officialIndexReady": _official_index(index, day),
            "officialFlowsReady": supply_ready,
            "canApply": before["indexReady"] and (before["flowsReady"] or supply_ready),
            "canonicalFlowsReady": _complete_flows(canonical, day),
        }
    if not before["indexReady"] or not (
        before["flowsReady"] or _complete_flows(canonical, day) or supply_ready
    ):
        return {**before, "status": "BLOCKED", "code": "HOME_LATE_DATA_OFFICIAL_FACTS_NOT_READY"}
    if not before["flowsReady"] and not _complete_flows(canonical, day):
        # Store only the missing verified official rows, never a failure row or
        # a replacement for an existing valid exchange observation.
        available = set(
            session.scalars(
                text("""
            SELECT market FROM topicpilot.market_institutional_flow_daily
            WHERE trading_date = :day AND availability = 'AVAILABLE'
                AND (
                    (market = 'TPE' AND source_identity = 'TWSE_BFI82U')
                    OR (market = 'TWO' AND source_identity = 'TPEX_INSTI_SUMMARY')
                )
            """),
                {"day": day},
            ).all()
        )
        persist_market_institutional_flows(
            session,
            tuple(fact for fact in official_flows if fact.market not in available),
            ingested_at=now,
        )
    result = enrich_home_market_publication(
        session,
        trading_date=day,
        now=now,
        index_fact=index,
        apply=True,
    )
    if (
        result["status"] not in {"UPDATED", "NO_CHANGE"}
        or not result["indexReady"]
        or not result["flowsReady"]
    ):
        raise ValueError("HOME_LATE_DATA_POST_WRITE_READBACK_FAILED")
    return result


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--date", required=True, type=date.fromisoformat)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--confirm-date", type=date.fromisoformat)
    parser.add_argument("--expected-sha")
    args = parser.parse_args(argv)
    if args.apply and (
        args.confirm_date != args.date
        or os.getenv("TOPICPILOT_HOME_LATE_DATA_SCOPE") != f"{args.date}:TWO_INDEX+INSTITUTIONAL"
        or not re.fullmatch(r"[0-9a-f]{40}", args.expected_sha or "")
    ):
        parser.error("apply needs matching --confirm-date, authorization scope and full SHA")
    if not args.apply and args.confirm_date:
        parser.error("--confirm-date is apply-only")
    try:
        if args.expected_sha:
            sha = subprocess.check_output(
                ["git", "rev-parse", "HEAD"],
                text=True,
                timeout=10,
            ).strip()
            dirty = subprocess.check_output(
                ["git", "status", "--porcelain=v1", "--untracked-files=all"],
                text=True,
                timeout=10,
            ).strip()
            if sha != args.expected_sha or (args.apply and dirty):
                raise ValueError("HOME_LATE_DATA_CHECKOUT_MISMATCH")
        env = (
            "TOPICPILOT_HOME_LATE_DATA_WRITE_DATABASE_URL"
            if args.apply
            else ("TOPICPILOT_PRODUCTION_READONLY_DATABASE_URL")
        )
        if not (db_url := os.getenv(env)):
            raise ValueError("HOME_LATE_DATA_DB_URL_NOT_CONFIGURED")
        url = make_url(db_url)
        if url.get_backend_name() != "postgresql":
            raise ValueError("HOME_LATE_DATA_POSTGRES_REQUIRED")
        if url.drivername == "postgresql":
            url = url.set(drivername="postgresql+psycopg")
        engine = create_engine(
            url,
            hide_parameters=True,
            pool_pre_ping=True,
            isolation_level="READ COMMITTED",
        )
        try:
            # Perform this read-only date guard before fetching feeds.
            with Session(engine) as session, session.begin():
                session.execute(text("SET TRANSACTION READ ONLY"))
                initial = _latest_publication(session)
                if (
                    initial is None
                    or initial.trading_date != args.date
                    or latest_canonical_trading_date(session) != args.date
                    or initial.publication_state != "PUBLISHED"
                    or initial.published_at is None
                ):
                    raise ValueError("HOME_LATE_DATA_NOT_LATEST_DATE")
            now = datetime.now(UTC)
            request = {
                "target_date": args.date,
                "retrieved_at": now,
                "as_of": now,
                "transport": _official_transport,
            }
            index = fetch_official_tpex_index(**request)
            flows = fetch_official_market_institutional_flows(**request)
            with Session(engine) as session, session.begin():
                if not args.apply:
                    session.execute(text("SET TRANSACTION READ ONLY"))
                session.execute(text("SET LOCAL statement_timeout = '30s'"))
                result = _replay(
                    session,
                    args.date,
                    apply=args.apply,
                    now=now,
                    index=index,
                    official_flows=flows,
                )
        finally:
            engine.dispose()
        print(json.dumps(result, sort_keys=True))
        return int(result["status"] == "BLOCKED")
    except Exception as exc:
        code = str(exc)
        if not isinstance(exc, ValueError) or not re.fullmatch(r"HOME_LATE_DATA_[A-Z_]+", code):
            code = type(exc).__name__
        print(json.dumps({"status": "BLOCKED", "code": code}, sort_keys=True))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
