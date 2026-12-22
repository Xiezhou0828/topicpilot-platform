import json
from datetime import UTC, date, datetime

import pytest
from test_stock_master_batch_preflight import bundle

from topicpilot_api.stock_master_batch_release import apply_sealed_plan, release_plan

NOW = datetime(2099, 1, 4, 4, tzinfo=UTC)
REV = "a" * 40
EFFECTIVE = date(2099, 1, 5)


def receipt(tmp_path, *, overwrite=None):
    pin = bundle(tmp_path)
    file = tmp_path / "readback.json"
    result = {
        "manifestSha256": pin,
        "asOf": NOW.isoformat(),
        "readOnly": True,
        "schemaHeads": ["0052_company_research_publications"],
        "expectedRows": 1,
        "observedRows": 1,
        "marketMissing": 0,
        "occupiedCodes": 0,
        "occupiedIds": 0,
        "occupiedIsins": 0,
        "conflicts": 0,
    }
    result.update(overwrite or {})
    file.write_text(json.dumps(result), encoding="utf-8")
    return pin, file


def test_bound_deterministic_receipt_is_not_approval(tmp_path):
    pin, file = receipt(tmp_path)
    result = release_plan(tmp_path, pin, file, EFFECTIVE, REV, now=NOW)
    assert result["productionWriteAuthorized"] is False
    assert result["requiredOwnerConfirmation"].endswith(result["planSha256"])
    assert result == release_plan(tmp_path, pin, file, EFFECTIVE, REV, now=NOW)
    assert (
        result["planSha256"]
        != release_plan(tmp_path, pin, file, EFFECTIVE, "b" * 40, now=NOW)["planSha256"]
    )


@pytest.mark.parametrize(
    "override",
    [
        {"occupiedIsins": 1},
        {"readOnly": False},
        {"observedRows": 0},
        {"manifestSha256": "a" * 64},
        {"schemaHeads": ["other"]},
    ],
)
def test_readback_fails_closed(tmp_path, override):
    pin, file = receipt(tmp_path, overwrite=override)
    with pytest.raises(ValueError, match="NOT_ELIGIBLE"):
        release_plan(tmp_path, pin, file, EFFECTIVE, REV, now=NOW)


def test_previous_taipei_date_is_stale(tmp_path):
    pin, file = receipt(tmp_path, overwrite={"asOf": "2099-01-03T15:59:59+00:00"})
    with pytest.raises(ValueError, match="CURRENT_TAIPEI_DATE"):
        release_plan(tmp_path, pin, file, EFFECTIVE, REV, now=NOW)


def test_cannot_backdate(tmp_path):
    pin, file = receipt(tmp_path)
    with pytest.raises(ValueError, match="CANNOT_BACKDATE"):
        release_plan(tmp_path, pin, file, date(2099, 1, 3), REV, now=NOW)


def test_sealed_apply_does_not_connect_on_revision_or_confirmation_mismatch(tmp_path):
    pin, file = receipt(tmp_path)
    plan = release_plan(tmp_path, pin, file, EFFECTIVE, REV, now=NOW)
    with pytest.raises(ValueError, match="EXACT_OWNER_CONFIRMATION_REQUIRED"):
        apply_sealed_plan(
            None, tmp_path, file, plan, checked_out_revision=REV, owner_confirmation="yes", now=NOW
        )
    with pytest.raises(ValueError, match="SEALED_PLAN_MISMATCH"):
        apply_sealed_plan(
            None,
            tmp_path,
            file,
            plan,
            checked_out_revision="b" * 40,
            owner_confirmation=plan["requiredOwnerConfirmation"],
            now=NOW,
        )
