"""Offline stock-master batch preflight. This entry point cannot apply changes."""

from __future__ import annotations

import argparse
import csv
import io
import json
import re
from collections import Counter
from datetime import date
from hashlib import sha256
from pathlib import Path

SOURCE_ROOTS = {
    "TPE": (
        "https://openapi.twse.com.tw/v1/opendata/t187ap03_L",
        "https://isin.twse.com.tw/isin/C_public.jsp?strMode=2",
        {"上市", "上市臺灣創新板"},
    ),
    "TWO": (
        "https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap03_O",
        "https://isin.twse.com.tw/isin/C_public.jsp?strMode=4",
        {"上櫃"},
    ),
}


def review_stock_master(folder: Path, expected_manifest_sha: str) -> dict:
    """Check the exact reviewed bytes; not a current-state or approval check."""
    receipt, _, _ = _read_verified_master(folder, expected_manifest_sha)
    return receipt


def _read_verified_master(folder: Path, expected_manifest_sha: str) -> tuple[dict, list, date]:
    raw = (folder / "manifest.json").read_bytes()
    if sha256(raw).hexdigest() != expected_manifest_sha:
        raise ValueError("MANIFEST_DIGEST_MISMATCH")
    manifest = json.loads(raw)
    if (
        manifest["status"] != "REVIEW_ONLY_NO_PRODUCTION_WRITE"
        or manifest["releaseEffectiveDate"] is not None
    ):
        raise ValueError("EXPECTED_REVIEW_ONLY_PACKAGE")
    name = "stock-master-review.csv"
    payload = (folder / name).read_bytes()
    if sha256(payload).hexdigest() != manifest["files"][name]:
        raise ValueError("CSV_DIGEST_MISMATCH")
    reader = csv.DictReader(io.StringIO(payload.decode("utf-8-sig"), newline=""))
    fields = reader.fieldnames or []
    if len(set(fields)) != len(fields):
        raise ValueError("DUPLICATE_CSV_FIELDS")
    rows = list(reader)
    if len(rows) != manifest["stockMaster"]["rows"] or any(
        None in row or None in row.values() for row in rows
    ):
        raise ValueError("INVALID_CSV_SHAPE")
    reference = date.fromisoformat(manifest["referenceDate"])
    markets, codes, isins = Counter(), set(), set()
    for row in rows:
        market, code, isin = row["market"], row["code"], row["ISIN"]
        if (
            market not in SOURCE_ROOTS
            or not re.fullmatch(r"[0-9]{4,6}", code)
            or code in {"7974", "4945"}
            or code in codes
        ):
            raise ValueError("INVALID_OR_DUPLICATE_STOCK")
        if not re.fullmatch(r"[A-Z]{2}[A-Z0-9]{9}[0-9]", isin) or isin in isins:
            raise ValueError("INVALID_OR_DUPLICATE_ISIN")
        company, security, boards = SOURCE_ROOTS[market]
        if (
            (row["officialCompanySource"], row["officialSecuritySource"]) != (company, security)
            or row["board"] not in boards
            or not row["CFI"].startswith("ES")
            or row["proposedInstrumentType"] != "EQUITY"
            or not row["officialShortName"].strip()
            or row["disposition"] != "READY_FOR_REVIEW"
            or row["validFromPendingRelease"] != "NOT_SET"
            or row["sourceListingAsOf"].replace("/", "-") != reference.isoformat()
            or date.fromisoformat(row["marketListingDate"]) > reference
        ):
            raise ValueError("INVALID_SOURCE_OR_ELIGIBILITY")
        codes.add(code)
        isins.add(isin)
        markets[market] += 1
    if not rows or dict(markets) != manifest["stockMaster"]["marketCounts"]:
        raise ValueError("MARKET_COUNTS_MISMATCH")
    receipt = {
        "status": "OFFLINE_INPUT_VERIFIED",
        "marketCounts": dict(sorted(markets.items())),
        "rows": len(rows),
        "manifestSha256": expected_manifest_sha,
        "productionWriteAuthorized": False,
        "remainingChecks": [
            "EFFECTIVE_DATE",
            "FRESH_INSTRUMENT_AND_ISIN_INVENTORY",
            "EXACT_BATCH_APPROVAL",
        ],
    }
    return receipt, rows, reference


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    parser.add_argument("--expected-manifest-sha", required=True)
    args = parser.parse_args()
    print(json.dumps(review_stock_master(args.folder, args.expected_manifest_sha), sort_keys=True))


if __name__ == "__main__":
    main()
