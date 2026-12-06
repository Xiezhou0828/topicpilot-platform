import json
from datetime import date, timedelta
from time import perf_counter
from types import SimpleNamespace
from uuid import uuid4

from topicpilot_api.production_read_model import TOPIC_ROWS_SQL, read_topics
from topicpilot_api.schemas import TopicReadModelPage, TopicReadModelSummaryPage


class _Rows:
    def __init__(self, rows):
        self.rows = rows

    def mappings(self):
        return self.rows


class _Session:
    def __init__(self, rows, lifecycle_rows):
        self.rows = rows
        self.lifecycle_rows = lifecycle_rows
        self.statements = []
        self.rollback_count = 0

    def execute(self, statement, params=None):
        self.statements.append(statement)
        assert statement is TOPIC_ROWS_SQL
        return _Rows(self.rows)

    def scalars(self, statement):
        self.statements.append(statement)
        return self.lifecycle_rows

    def rollback(self):
        self.rollback_count += 1


def _topic_row(*, published_strength=True):
    return {
        "topic_id": uuid4(),
        "slug": "ai-pcb",
        "name": "AI PCB",
        "parent_name": "AI Hardware",
        "status": "ACTIVE",
        "snapshot_date": date(2026, 12, 3),
        # The legacy snapshot fields remain null when its score is deferred.
        "topic_score": None,
        "market_grade": None,
        "topic_direction": "WARMING",
        "stock_count": 12,
        "coverage_pct": 100.0,
        "observed_stock_count": 12,
        "formal_strength_components": (
            {
                "absolute": {"strength": 92.824172, "grade": "S"},
                "relative": {"strength": 83.841895, "grade": "A"},
                "formalDailyGrade": "S",
            }
            if published_strength
            else None
        ),
        "formal_strength_publication_status": "PUBLISHED" if published_strength else None,
        "publication_mode": "FORMAL",
        "membership_mode": "PIT_FORMAL",
        "publication_state": "PUBLISHED",
        "trading_day_state": "TRADING",
        "freshness_state": "AS_OF_TRADING_DATE",
        "membership_snapshot_id": "membership-id",
        "membership_snapshot_hash": "membership-hash",
        "relation_version": "relation-v1",
        "mapping_effective_from": date(2026, 8, 7),
        "snapshot_identity": "snapshot-identity",
        "correction_sequence": 0,
        "expected_count": 12,
        "eligible_count": 12,
        "no_trade_count": 0,
        "unknown_count": 0,
        "excluded_count": 0,
        "quality_flags": {},
        "reference_registry_version": "registry-v1",
        "mapping_policy_version": "mapping-v1",
        "source_run_id": "run-id",
        "source_artifact_id": "artifact-id",
        "source_artifact_hash": "artifact-hash",
        "lineage_hash": "lineage-hash",
    }


def test_summary_topic_page_batches_formal_lifecycle_and_keeps_deferred_nulls():
    row = _topic_row()
    lifecycle = SimpleNamespace(
        topic_id=row["topic_id"],
        final_stage="BASE",
        stage_trading_days=3,
        evaluation_date=date(2026, 12, 3),
        publication_status="PUBLISHED",
    )
    session = _Session([row], [lifecycle])

    page = read_topics(session, limit=500, offset=0, observation_dir=None, view="summary")
    TopicReadModelSummaryPage.model_validate(page)

    item = page["items"][0]
    assert len(session.statements) == 2  # one topic query + one batched Lifecycle query
    assert item["score"] is None
    assert item["grade"] is None
    assert item["ownerSeededV0"]["status"] == "AVAILABLE"
    assert item["ownerSeededV0"]["diagnosticOnly"] is False
    assert item["ownerSeededV0"]["absolute"]["grade"] == "S"
    assert item["ownerSeededV0"]["relative"]["grade"] == "A"
    assert item["lifecycle"] == {
        "currentStage": "BASE",
        "currentStageTradingDays": 3,
        "dataStatus": "FORMAL_AVAILABLE",
    }
    assert "history" not in item["lifecycle"]
    assert "forwardObservation" not in item


def test_topic_page_keeps_full_contract_and_fails_closed_when_formal_rows_are_absent():
    row = _topic_row(published_strength=False)
    session = _Session([row], [])

    page = read_topics(session, limit=500, offset=0, observation_dir=None)
    TopicReadModelPage.model_validate(page)

    item = page["items"][0]
    assert len(session.statements) == 2
    assert item["score"] is None
    assert item["grade"] is None
    assert item["ownerSeededV0"]["status"] == "WAITING_FOR_CANONICAL_ACTIVATION"
    assert item["ownerSeededV0"]["diagnosticOnly"] is True
    assert item["lifecycle"]["dataStatus"] == "NOT_AVAILABLE"
    assert item["lifecycle"]["history"] == []


def test_summary_topic_payload_is_over_80_percent_smaller_for_large_page_fixture():
    stage_cycle = ["BASE", "MAIN_RISE", "DECLINING", "BASE", "MAIN_RISE"]
    topic_rows = []
    lifecycle_rows = []
    for topic_index in range(107):
        topic = _topic_row()
        topic.update(
            {
                "slug": f"topic-{topic_index}",
                "name": f"Synthetic Topic {topic_index}",
            }
        )
        topic_rows.append(topic)
        for day_index in range(15):
            evaluation_date = date(2026, 11, 19) + timedelta(days=day_index)
            lifecycle_rows.append(
                SimpleNamespace(
                    topic_id=topic["topic_id"],
                    final_stage=stage_cycle[day_index % len(stage_cycle)],
                    evaluation_date=evaluation_date,
                    stage_entered_at=evaluation_date,
                    stage_trading_days=day_index + 1,
                    publication_status="PUBLISHED",
                    main_rise_segment=1,
                    segment_entry_date=evaluation_date,
                    segment_anchor_date=evaluation_date,
                    days_since_meaningful_expansion=day_index,
                    drawdown_from_peak_pct=1.25,
                    previous_stage=stage_cycle[(day_index - 1) % len(stage_cycle)],
                    candidate_stage=stage_cycle[day_index % len(stage_cycle)],
                    transition_decision="HOLD_FORMAL_GATE",
                    transition_reason="SYNTHETIC FIXTURE",
                    contract_version="topic-lifecycle.formal.v1",
                    calculation_version="topic-lifecycle.calc.v1",
                    evaluation_mode="FORMAL",
                    as_of_at=None,
                    policy_version="topic-lifecycle-policy.v1",
                    leadership_evidence={"detail": "L" * 320},
                    diffusion_evidence={"detail": "D" * 320},
                    group_strength_evidence={"detail": "G" * 320},
                    divergence_decay_evidence={"detail": "V" * 320},
                    persistence_evidence={"detail": "P" * 320},
                    sample_confidence={"detail": "C" * 120},
                    input_snapshot_id="snapshot-id",
                    input_snapshot_identity="snapshot-identity",
                    input_snapshot_hash="snapshot-hash",
                    membership_snapshot_id="membership-id",
                    membership_snapshot_hash="membership-hash",
                    relation_version="relation-v1",
                    reference_registry_version="registry-v1",
                    mapping_policy_version="mapping-v1",
                    session_code="TWSE_REGULAR",
                    calendar_code="TWSE",
                    source_artifact_id="artifact-id",
                    source_artifact_hash="artifact-hash",
                    source_reference={},
                    lineage_hash="lineage-hash",
                    member_fact_hashes={},
                    correction_sequence=0,
                    supersession_state="ACTIVE",
                    decision_revision=0,
                    supersedes_decision_id=None,
                    supersession_reason=None,
                )
            )

    def encoded_size(payload):
        return len(
            json.dumps(
                payload,
                ensure_ascii=False,
                separators=(",", ":"),
                default=lambda value: (
                    value.isoformat() if hasattr(value, "isoformat") else str(value)
                ),
            ).encode("utf-8")
        )

    full_session = _Session(topic_rows, lifecycle_rows)
    summary_session = _Session(topic_rows, lifecycle_rows)
    started = perf_counter()
    full = read_topics(full_session, limit=500, observation_dir=None)
    full_ms = (perf_counter() - started) * 1000
    started = perf_counter()
    summary = read_topics(
        summary_session, limit=500, observation_dir=None, view="summary"
    )
    summary_ms = (perf_counter() - started) * 1000
    TopicReadModelSummaryPage.model_validate(summary)
    full_bytes = encoded_size(full)
    summary_bytes = encoded_size(summary)
    reduction = 1 - summary_bytes / full_bytes

    assert len(full_session.statements) == len(summary_session.statements) == 2
    assert reduction >= 0.8
    print(
        f"topics fixture: full={full_bytes}B/{full_ms:.2f}ms, "
        f"summary={summary_bytes}B/{summary_ms:.2f}ms, reduction={reduction:.1%}, "
        f"SQL calls={len(summary_session.statements)}"
    )
