"""Seal a stock-master batch release packet; offline, with no publication mode."""

from __future__ import annotations

import argparse
import json
import re
from datetime import date, datetime
from hashlib import sha256
from pathlib import Path
from zoneinfo import ZoneInfo

from .stock_master_batch_preflight import _read_verified_master

NEEDED_READBACK_FIELDS = {
    "manifestSha256",
    "asOf",
    "readOnly",
    "schemaHeads",
    "expectedRows",
    "observedRows",
    "marketMissing",
    "occupiedCodes",
    "occupiedIds",
    "occupiedIsins",
    "conflicts",
}


def release_plan(
    folder: Path,
    manifest_sha: str,
    readback_file: Path,
    effective_date: date,
    source_revision: str,
    *,
    now: datetime,
) -> dict:
    """Bind a dated candidate to observed evidence; a plan is not apply approval."""
    if not re.fullmatch(r"[0-9a-f]{40}", source_revision):
        raise ValueError("FULL_SOURCE_REVISION_REQUIRED")
    if now.tzinfo is None:
        raise ValueError("AWARE_TIME_REQUIRED")
    summary, _, reference = _read_verified_master(folder, manifest_sha)
    raw = readback_file.read_bytes()
    receipt = json.loads(raw.decode("utf-8-sig"))
    if set(receipt) != NEEDED_READBACK_FIELDS:
        raise ValueError("UNEXPECTED_READBACK_SHAPE")
    as_of = datetime.fromisoformat(receipt["asOf"])
    tz = ZoneInfo("Asia/Taipei")
    if (
        as_of.tzinfo is None
        or as_of > now
        or as_of.astimezone(tz).date() != now.astimezone(tz).date()
    ):
        raise ValueError("READBACK_MUST_BE_FROM_CURRENT_TAIPEI_DATE")
    if effective_date < max(reference, now.astimezone(tz).date()):
        raise ValueError("EFFECTIVE_DATE_CANNOT_BACKDATE")
    if (
        receipt["manifestSha256"] != manifest_sha
        or receipt["readOnly"] is not True
        or receipt["schemaHeads"] != ["0052_company_research_publications"]
        or receipt["expectedRows"] != summary["rows"]
        or receipt["observedRows"] != summary["rows"]
        or any(
            type(receipt[key]) is not int or receipt[key] != 0
            for key in (
                "marketMissing",
                "occupiedCodes",
                "occupiedIds",
                "occupiedIsins",
                "conflicts",
            )
        )
    ):
        raise ValueError("READBACK_NOT_ELIGIBLE")
    payload = {
        "schemaVersion": "topicpilot-stock-master-batch-release.v1",
        "scope": "STOCK_MASTER_AND_ISIN_INSERT_ONLY",
        "sourceRevision": source_revision,
        "releaseEffectiveDate": effective_date.isoformat(),
        "manifestSha256": manifest_sha,
        "readbackSha256": sha256(raw).hexdigest(),
        "readbackAt": as_of.isoformat(),
        "schemaHead": receipt["schemaHeads"][0],
        "rows": summary["rows"],
        "marketCounts": summary["marketCounts"],
    }
    encoded = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    digest = sha256(encoded.encode("utf-8")).hexdigest()
    return {
        **payload,
        "planSha256": digest,
        "requiredOwnerConfirmation": f"APPLY STOCK MASTER {effective_date.isoformat()} {digest}",
        "productionWriteAuthorized": False,
    }


def apply_sealed_plan(
    engine,
    folder: Path,
    readback_file: Path,
    plan: dict,
    *,
    checked_out_revision: str,
    owner_confirmation: str,
    now: datetime,
    verify_connection=None,
) -> dict:
    """Application seam for a protected runner; not exposed as a CLI command."""
    from .stock_master_batch_writer import apply_master_batch

    proposed = release_plan(
        folder,
        plan["manifestSha256"],
        readback_file,
        date.fromisoformat(plan["releaseEffectiveDate"]),
        checked_out_revision,
        now=now,
    )
    if plan != proposed:
        raise ValueError("SEALED_PLAN_MISMATCH")
    if owner_confirmation != proposed["requiredOwnerConfirmation"]:
        raise ValueError("EXACT_OWNER_CONFIRMATION_REQUIRED")
    return apply_master_batch(
        engine,
        folder,
        proposed["manifestSha256"],
        date.fromisoformat(proposed["releaseEffectiveDate"]),
        verify_connection=verify_connection,
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--review-dir", type=Path, required=True)
    parser.add_argument("--manifest-sha", required=True)
    parser.add_argument("--readback", type=Path, required=True)
    parser.add_argument("--effective-date", type=date.fromisoformat, required=True)
    parser.add_argument("--source-revision", required=True)
    args = parser.parse_args()
    print(
        json.dumps(
            release_plan(
                args.review_dir,
                args.manifest_sha,
                args.readback,
                args.effective_date,
                args.source_revision,
                now=datetime.now(ZoneInfo("Asia/Taipei")),
            ),
            sort_keys=True,
        )
    )


if __name__ == "__main__":
    main()
