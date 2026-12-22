import json
from datetime import date
from decimal import Decimal
from hashlib import sha256
from uuid import UUID

import pytest

from topicpilot_api.v20_score_projection import POLICY, baseline_digest, validate_score_plan


def fixture():
    candidate = {
        "topics": [{"slug": "leaf", "topicId": str(UUID(int=1))}],
        "relations": [
            {
                "topicSlug": "leaf",
                "market": "TPE",
                "stockCode": "2330",
                "structuralRole": "REPRESENTATIVE",
            },
            {
                "topicSlug": "leaf",
                "market": "TWO",
                "stockCode": "1234",
                "structuralRole": "RELATED",
            },
        ],
    }
    plan = {
        "schema": "topicpilot.v20-score-importance.v1",
        "status": "DESIGN_APPROVED_NOT_RELEASE_APPROVED",
        "catalogSha256": "a" * 64,
        "roleEvidenceSha256": "b" * 64,
        "effectiveDate": "2026-12-24",
        "baselineSha256": "c" * 64,
        "weights": dict(POLICY),
        "rows": [
            {
                "topicId": str(UUID(int=1)),
                "market": "TPE",
                "stockCode": "2330",
                "structuralRole": "REPRESENTATIVE",
                "scoreImportance": "1.50",
            },
            {
                "topicId": str(UUID(int=1)),
                "market": "TWO",
                "stockCode": "1234",
                "structuralRole": "RELATED",
                "scoreImportance": None,
            },
        ],
    }
    return candidate, plan


def verify(c, p):
    raw = json.dumps(p).encode()
    return validate_score_plan(
        raw,
        sha256(raw).hexdigest(),
        c,
        candidate_sha="a" * 64,
        role_sha="b" * 64,
        effective=date(2026, 12, 24),
    )


def test_owner_approved_baseline_exact_scope():
    c, p = fixture()
    assert verify(c, p) == p
    p["rows"][0]["scoreImportance"] = "1.75"
    with pytest.raises(ValueError, match="EXACT_MEMBERSHIP_MISMATCH"):
        verify(c, p)


def test_related_never_receives_weight_or_missing_scope():
    c, p = fixture()
    p["rows"][1]["scoreImportance"] = "1.00"
    with pytest.raises(ValueError, match="EXACT_MEMBERSHIP_MISMATCH"):
        verify(c, p)
    c, p = fixture()
    p["rows"].pop()
    with pytest.raises(ValueError, match="EXACT_MEMBERSHIP_MISMATCH"):
        verify(c, p)
    c, p = fixture()
    p["rows"].append(dict(p["rows"][0]))
    with pytest.raises(ValueError, match="DUPLICATE"):
        verify(c, p)


def test_policy_and_role_artifact_are_sealed():
    c, p = fixture()
    p["weights"]["CORE"] = "0.75"
    with pytest.raises(ValueError, match="SCOPE_OR_POLICY_MISMATCH"):
        verify(c, p)
    c, p = fixture()
    p["roleEvidenceSha256"] = "0" * 64
    with pytest.raises(ValueError, match="SCOPE_OR_POLICY_MISMATCH"):
        verify(c, p)


def test_old_inventory_json_and_sql_representation_match():
    p = [{"id": str(UUID(int=1)), "effective_from": "2026-12-22"}]
    a = [{"topic_id": str(UUID(int=1)), "instrument_id": str(UUID(int=2)), "score_importance": 1.5}]
    q = [{"id": UUID(int=1), "effective_from": date(2026, 12, 22)}]
    b = [
        {"topic_id": UUID(int=1), "instrument_id": UUID(int=2), "score_importance": Decimal("1.50")}
    ]
    assert baseline_digest(p, a) == baseline_digest(q, b)
    b[0]["score_importance"] = Decimal("1.75")
    assert baseline_digest(p, a) != baseline_digest(q, b)
