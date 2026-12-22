import csv
import io
import json
from hashlib import sha256

import pytest

from topicpilot_api.stock_master_batch_preflight import review_stock_master


def bundle(tmp_path, **overrides):
    row = {
        "market": "TPE",
        "code": "9999",
        "ISIN": "KY0000000001",
        "officialCompanySource": "https://openapi.twse.com.tw/v1/opendata/t187ap03_L",
        "officialSecuritySource": "https://isin.twse.com.tw/isin/C_public.jsp?strMode=2",
        "board": "上市",
        "CFI": "ESXXXX",
        "officialShortName": "Synthetic Fixture",
        "proposedInstrumentType": "EQUITY",
        "disposition": "READY_FOR_REVIEW",
        "validFromPendingRelease": "NOT_SET",
        "sourceListingAsOf": "2099/01/04",
        "marketListingDate": "2099-01-03",
    }
    row.update(overrides)
    buf = io.StringIO()
    writer = csv.DictWriter(buf, fieldnames=list(row))
    writer.writeheader()
    writer.writerow(row)
    data = buf.getvalue().encode()
    csv_file = tmp_path / "stock-master-review.csv"
    csv_file.write_bytes(data)
    manifest = json.dumps(
        {
            "status": "REVIEW_ONLY_NO_PRODUCTION_WRITE",
            "releaseEffectiveDate": None,
            "referenceDate": "2099-01-04",
            "stockMaster": {"rows": 1, "marketCounts": {"TPE": 1}},
            "files": {csv_file.name: sha256(data).hexdigest()},
        }
    ).encode()
    (tmp_path / "manifest.json").write_bytes(manifest)
    return sha256(manifest).hexdigest()


def test_offline_receipt_is_not_approval(tmp_path):
    result = review_stock_master(tmp_path, bundle(tmp_path))
    assert result["rows"] == 1
    assert result["productionWriteAuthorized"] is False
    assert "FRESH_INSTRUMENT_AND_ISIN_INVENTORY" in result["remainingChecks"]


def test_wrong_manifest_digest_is_rejected(tmp_path):
    bundle(tmp_path)
    with pytest.raises(ValueError, match="MANIFEST_DIGEST_MISMATCH"):
        review_stock_master(tmp_path, "0" * 64)


def test_changed_csv_is_rejected(tmp_path):
    pin = bundle(tmp_path)
    (tmp_path / "stock-master-review.csv").write_bytes(b"changed")
    with pytest.raises(ValueError, match="CSV_DIGEST_MISMATCH"):
        review_stock_master(tmp_path, pin)


@pytest.mark.parametrize(
    "overrides, reason",
    [
        ({"board": "興櫃"}, "INVALID_SOURCE_OR_ELIGIBILITY"),
        ({"code": "7974"}, "INVALID_OR_DUPLICATE_STOCK"),
        ({"marketListingDate": "2099-01-05"}, "INVALID_SOURCE_OR_ELIGIBILITY"),
        ({"validFromPendingRelease": "2099-01-04"}, "INVALID_SOURCE_OR_ELIGIBILITY"),
        ({"officialSecuritySource": "https://example.com"}, "INVALID_SOURCE_OR_ELIGIBILITY"),
    ],
)
def test_rejects_ineligible_rows(tmp_path, overrides, reason):
    with pytest.raises(ValueError, match=reason):
        review_stock_master(tmp_path, bundle(tmp_path, **overrides))
