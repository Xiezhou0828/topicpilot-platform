"""Atomic stock-master batch core. No Production entry point or credential lookup."""

from __future__ import annotations

from collections import defaultdict
from contextlib import nullcontext
from datetime import date
from pathlib import Path
from uuid import NAMESPACE_URL, uuid5

from sqlalchemy import text
from sqlalchemy.engine import Engine

from .reference_data.bootstrap import canonical_instrument_id
from .stock_master_batch_preflight import _read_verified_master


class BatchConflict(ValueError):
    """Existing identities do not exactly match this batch."""


def _verify_existing(conn, expected):
    wanted_by_id = {row["id"]: row for row in expected}
    codes = [row["code"] for row in expected]
    isins = [row["isin"] for row in expected]
    stocks = (
        conn.execute(
            text("""
        SELECT id, market_id, instrument_code AS code, name, instrument_type,
               currency, is_active, valid_from, valid_to
        FROM topicpilot.instruments
        WHERE instrument_code = ANY(:codes) OR id = ANY(:ids)
    """),
            {"codes": codes, "ids": list(wanted_by_id)},
        )
        .mappings()
        .all()
    )
    aliases = (
        conn.execute(
            text("""
        SELECT id, instrument_id, market_id, identifier_value AS isin,
               resolution_status, valid_from, valid_to
        FROM topicpilot.security_identities
        WHERE identifier_namespace = 'ISIN'
          AND (identifier_value = ANY(:isins) OR instrument_id = ANY(:ids))
    """),
            {"isins": isins, "ids": list(wanted_by_id)},
        )
        .mappings()
        .all()
    )
    if not stocks and not aliases:
        return False
    if len(stocks) != len(expected) or len(aliases) != len(expected):
        raise BatchConflict("PARTIAL_BATCH_OR_IDENTITY_COLLISION")
    aliases_by_instrument = defaultdict(list)
    for alias in aliases:
        aliases_by_instrument[alias["instrument_id"]].append(alias)
    seen = set()
    for found in stocks:
        row = wanted_by_id.get(found["id"])
        if row is None or found["id"] in seen:
            raise BatchConflict("STOCK_CODE_OR_ID_COLLISION")
        seen.add(found["id"])
        if (
            any(found[key] != row[key] for key in ("code", "market_id", "name", "valid_from"))
            or found["valid_to"] is not None
            or not found["is_active"]
            or found["instrument_type"] != "EQUITY"
            or found["currency"] != "TWD"
        ):
            raise BatchConflict("EXISTING_STOCK_DIFFERS")
        own = aliases_by_instrument[found["id"]]
        if len(own) != 1:
            raise BatchConflict("ISIN_NOT_UNIQUE")
        alias = own[0]
        if (
            any(alias[key] != row[key] for key in ("isin", "market_id", "valid_from"))
            or alias["valid_to"] is not None
            or alias["resolution_status"] != "MAPPED"
        ):
            raise BatchConflict("EXISTING_ISIN_DIFFERS")
    return True


def apply_master_batch(
    engine: Engine,
    folder: Path,
    expected_manifest_sha: str,
    effective_date: date,
    *,
    verify_connection=None,
    existing_connection=None,
) -> dict:
    """Insert or verify a complete batch in one PostgreSQL transaction.

    Connecting this core to Production requires a separate protected entry point.
    Existing instruments, research publications and topic relations are not edited.
    """
    if engine.dialect.name != "postgresql":
        raise BatchConflict("POSTGRESQL_REQUIRED")
    receipt, rows, reference = _read_verified_master(folder, expected_manifest_sha)
    if effective_date < reference:
        raise BatchConflict("EFFECTIVE_DATE_PRECEDES_SOURCE")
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
        if verify_connection is not None:
            verify_connection(conn)
        conn.exec_driver_sql("SET LOCAL lock_timeout = '5s'")
        conn.exec_driver_sql("SET LOCAL statement_timeout = '30s'")
        conn.exec_driver_sql("LOCK TABLE topicpilot.markets IN SHARE MODE")
        conn.exec_driver_sql(
            "LOCK TABLE topicpilot.instruments, topicpilot.security_identities "
            "IN SHARE ROW EXCLUSIVE MODE"
        )
        markets = dict(
            conn.execute(
                text("""
            SELECT code, id FROM topicpilot.markets
            WHERE code = ANY(:codes) AND is_active
              AND (valid_from IS NULL OR valid_from <= :effective)
              AND (valid_to IS NULL OR valid_to >= :effective)
        """),
                {"codes": list(receipt["marketCounts"]), "effective": effective_date},
            ).all()
        )
        if markets.keys() != receipt["marketCounts"].keys():
            raise BatchConflict("MARKET_UNAVAILABLE")
        expected = [
            {
                "id": canonical_instrument_id(row["market"], row["code"]),
                "market_id": markets[row["market"]],
                "code": row["code"],
                "name": row["officialShortName"],
                "valid_from": effective_date,
                "isin": row["ISIN"],
            }
            for row in rows
        ]
        if _verify_existing(conn, expected):
            count = 0
        else:
            conn.execute(
                text("""
                INSERT INTO topicpilot.instruments
                  (id, market_id, instrument_code, name, instrument_type, currency, valid_from)
                VALUES (:id, :market_id, :code, :name, 'EQUITY', 'TWD', :valid_from)
            """),
                expected,
            )
            conn.execute(
                text("""
                INSERT INTO topicpilot.security_identities
                  (id, instrument_id, market_id, identifier_namespace,
                   identifier_value, resolution_status, valid_from)
                VALUES (:alias_id, :id, :market_id, 'ISIN', :isin, 'MAPPED', :valid_from)
            """),
                [
                    {
                        **row,
                        "alias_id": uuid5(
                            NAMESPACE_URL, f"topicpilot.isin.v1:{row['id']}:{row['isin']}"
                        ),
                    }
                    for row in expected
                ],
            )
            if not _verify_existing(conn, expected):
                raise BatchConflict("BATCH_READBACK_FAILED")
            count = len(expected)
        return {
            "status": "INSERTED" if count else "ALREADY_VERIFIED",
            "masterRows": count,
            "isinRows": count,
            "effectiveDate": effective_date.isoformat(),
            "manifestSha256": expected_manifest_sha,
        }
