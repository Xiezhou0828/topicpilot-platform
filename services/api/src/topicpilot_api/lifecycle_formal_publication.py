"""Lifecycle V1.3 formal evaluation, persistence, and readback boundary.

This module consumes only the accepted formal Topic Daily Snapshot authority.
It deliberately has no adapter from the existing SHADOW table: a formal row
is either freshly evaluated from qualified formal inputs or is recorded as a
fail-closed unavailable decision.
"""

from __future__ import annotations

import hashlib
import json
from collections import Counter, defaultdict
from collections.abc import Collection, Iterable, Mapping
from dataclasses import dataclass
from datetime import UTC, date, datetime
from decimal import ROUND_HALF_UP, Decimal
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session, aliased, load_only

from topicpilot_api.formal_lifecycle_evaluator import evaluate_formal_structural_lifecycle
from topicpilot_api.formal_strength_publication import (
    build_market_context,
    read_formal_strength,
)
from topicpilot_api.orm import (
    Topic,
    TopicHierarchy,
    TopicLifecycleFormalResult,
    TopicSnapshot,
    TopicSnapshotMemberFact,
)
from topicpilot_api.topic_lifecycle_engine import (
    _formal_observations,
    _formal_snapshot_lineage,
)
from topicpilot_api.topic_lifecycle_v1 import LifecycleInput, LifecyclePolicy, LifecycleResult
from topicpilot_api.topic_lifecycle_v1_3_formal import (
    BASE,
    FORMAL_EVALUATION_MODE,
    FORMAL_INITIALIZATION_CONTRACT_VERSION,
    LIFECYCLE_CALCULATION_VERSION,
    LIFECYCLE_CONTRACT_VERSION,
    evaluate_formal_lifecycle,
)
from topicpilot_api.topic_member_eligibility import (
    DAILY_RETURN_EXCLUSION_POLICY_VERSION,
    excluded_member_counts,
    validate_formal_calculation_members,
)
from topicpilot_api.topic_snapshot_engine import read_price_evidence

A9_FORMAL_TOPIC_SNAPSHOT_START = date(2026, 8, 24)
FORMAL_SCOPE_CONTRACT_VERSION = "lifecycle-formal-leaf-scope.v1"
FORMAL_PUBLICATION_STATUS_PUBLISHED = "PUBLISHED"
FORMAL_PUBLICATION_STATUS_UNAVAILABLE = "UNAVAILABLE"
FORMAL_PUBLICATION_STATUS_SUPERSEDED = "SUPERSEDED"


@dataclass(frozen=True)
class FormalLifecycleGate:
    passed: bool
    reason: str | None
    lineage: dict[str, Any]
    input_snapshot_hash: str | None


@dataclass(frozen=True)
class FormalLifecycleRun:
    evaluation_date: date
    status: str
    expected_leaf_date_rows: int
    formal_rows: int
    unavailable_rows: int
    accounted_unavailable_rows: int
    persisted_rows: int
    reason_breakdown: dict[str, int]
    backward_transitions: int
    topic_results: list[dict[str, Any]]

    def as_dict(self) -> dict[str, Any]:
        return {
            "evaluationDate": self.evaluation_date.isoformat(),
            "status": self.status,
            "expectedLeafDateRows": self.expected_leaf_date_rows,
            "formalLifecycleRows": self.formal_rows,
            "unavailableRows": self.unavailable_rows,
            "accountedUnavailableRows": self.accounted_unavailable_rows,
            "persistedRows": self.persisted_rows,
            "reasonBreakdown": self.reason_breakdown,
            "backwardTransitions": self.backward_transitions,
            "topicResults": self.topic_results,
            "contractVersion": LIFECYCLE_CONTRACT_VERSION,
            "policyVersion": LifecyclePolicy().version,
            "calculationVersion": LIFECYCLE_CALCULATION_VERSION,
            "evaluationMode": FORMAL_EVALUATION_MODE,
        }


def _canonical_hash(value: Mapping[str, Any]) -> str:
    encoded = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


def input_snapshot_hash(snapshot: TopicSnapshot, facts: Iterable[TopicSnapshotMemberFact]) -> str:
    """Create a stable identity for the exact formal snapshot input set."""

    fact_hashes = sorted((str(fact.instrument_id), str(fact.fact_hash)) for fact in facts)
    return _canonical_hash(
        {
            "snapshotIdentity": snapshot.snapshot_identity,
            "snapshotLineageHash": snapshot.lineage_hash,
            "correctionSequence": snapshot.correction_sequence,
            "memberFactHashes": fact_hashes,
        }
    )


def _active_leaf_topics(session: Session, as_of_date: date) -> list[Topic]:
    """Return the versioned formal Leaf identity scope.

    Formal scope follows active effective hierarchy child identities.  Missing
    observation data never removes an active Leaf, while disabled/retired
    predecessor identities cannot be counted as their canonical replacement.
    """
    topics = list(session.scalars(select(Topic).order_by(Topic.slug)))
    child_ids = set(
        session.scalars(
            select(TopicHierarchy.child_topic_id).where(
                TopicHierarchy.valid_from <= as_of_date,
                (TopicHierarchy.valid_to.is_(None)) | (TopicHierarchy.valid_to >= as_of_date),
            )
        )
    )
    leaves = [
        topic
        for topic in topics
        if topic.id in child_ids
        and topic.status not in ("DISABLED", "RETIRED")
        and (getattr(topic, "valid_from", None) is None or topic.valid_from <= as_of_date)
        and (getattr(topic, "valid_to", None) is None or topic.valid_to >= as_of_date)
    ]
    from .topic_catalog_cutover_config import exact_scoped_leaves

    return exact_scoped_leaves(leaves, as_of_date)


def _formal_snapshots_for_date(
    session: Session, evaluation_date: date
) -> dict[UUID, list[TopicSnapshot]]:
    successor = aliased(TopicSnapshot)
    rows = list(
        session.scalars(
            select(TopicSnapshot)
            .where(
                TopicSnapshot.snapshot_date == evaluation_date,
                TopicSnapshot.publication_mode == "FORMAL",
                TopicSnapshot.membership_mode == "PIT_FORMAL",
                TopicSnapshot.publication_state == "PUBLISHED",
                TopicSnapshot.finality_state == "FINAL",
                ~select(successor.id)
                .where(successor.supersedes_snapshot_id == TopicSnapshot.id)
                .exists(),
            )
            .order_by(TopicSnapshot.topic_slug, TopicSnapshot.id)
        )
    )
    from .topic_catalog_cutover_config import scoped_snapshot_rows

    grouped: dict[UUID, list[TopicSnapshot]] = defaultdict(list)
    for row in scoped_snapshot_rows(rows, evaluation_date):
        grouped[row.topic_id].append(row)
    return grouped


def _facts_for_snapshot(session: Session, snapshot_id: UUID) -> list[TopicSnapshotMemberFact]:
    return list(
        session.scalars(
            select(TopicSnapshotMemberFact)
            .where(TopicSnapshotMemberFact.snapshot_id == snapshot_id)
            .order_by(
                TopicSnapshotMemberFact.membership_order,
                TopicSnapshotMemberFact.instrument_id,
            )
        )
    )


def _formal_gate(
    snapshot: TopicSnapshot,
    facts: list[TopicSnapshotMemberFact],
) -> FormalLifecycleGate:
    lineage, lineage_reason = _formal_snapshot_lineage(snapshot, facts)
    if lineage is None:
        return FormalLifecycleGate(False, lineage_reason, {}, None)

    if snapshot.stock_count <= 0:
        return FormalLifecycleGate(
            False,
            "INSUFFICIENT_FORMAL_INPUT:NO_LEAF_MEMBERS",
            lineage,
            input_snapshot_hash(snapshot, facts),
        )
    input_reason = validate_formal_calculation_members(snapshot, facts)
    if input_reason is not None:
        if (
            input_reason == "FORMAL_MEMBER_OBSERVATION_UNAVAILABLE"
            and snapshot.data_status == "PARTIAL"
        ):
            input_reason = "SNAPSHOT_DATA_STATUS_PARTIAL"
        return FormalLifecycleGate(
            False,
            f"INSUFFICIENT_FORMAL_INPUT:{input_reason}",
            lineage,
            input_snapshot_hash(snapshot, facts),
        )
    if any(not fact.structural_role or not fact.role_source for fact in facts):
        return FormalLifecycleGate(
            False,
            "INSUFFICIENT_FORMAL_INPUT:STRUCTURAL_ROLE_AUTHORITY_INCOMPLETE",
            lineage,
            input_snapshot_hash(snapshot, facts),
        )
    return FormalLifecycleGate(
        True,
        None,
        lineage,
        input_snapshot_hash(snapshot, facts),
    )


def _source_reference(snapshot: TopicSnapshot) -> dict[str, Any]:
    return {
        "authority": "topicpilot.topic_snapshots",
        "sourceRunId": snapshot.source_run_id,
        "sourceArtifactId": snapshot.source_artifact_id,
        "sourceArtifactHash": snapshot.source_artifact_hash,
        "referenceRegistryVersion": snapshot.reference_registry_version,
        "mappingPolicyVersion": snapshot.mapping_policy_version,
        "relationVersion": snapshot.relation_version,
        "sessionCode": snapshot.session_code,
        "calendarCode": snapshot.calendar_code,
        "snapshotDate": snapshot.snapshot_date.isoformat(),
    }


def _state_from_row(row: TopicLifecycleFormalResult) -> dict[str, Any]:
    memory = row.state_memory or {}
    last_published = memory.get("lastPublishedState") or {}

    def as_date(value: Any) -> date | None:
        if isinstance(value, date):
            return value
        if isinstance(value, str):
            try:
                return date.fromisoformat(value[:10])
            except ValueError:
                return None
        return None

    return {
        "final_stage": row.final_stage or last_published.get("finalStage"),
        "stage_entered_at": as_date(row.stage_entered_at or last_published.get("stageEnteredAt")),
        "stage_trading_days": (
            row.stage_trading_days
            if row.stage_trading_days is not None
            else last_published.get("stageTradingDays")
        ),
        "candidate_stage": row.candidate_stage or last_published.get("candidateStage"),
        "candidate_streak": (row.confirmation_state or {}).get(
            "candidateStreak", last_published.get("candidateStreak", 0)
        ),
        "state_memory": memory,
    }


def _previous_formal_states(session: Session, evaluation_date: date) -> dict[UUID, dict[str, Any]]:
    successor = aliased(TopicLifecycleFormalResult)
    rows = list(
        session.scalars(
            select(TopicLifecycleFormalResult)
            .where(
                TopicLifecycleFormalResult.evaluation_date < evaluation_date,
                TopicLifecycleFormalResult.contract_version == LIFECYCLE_CONTRACT_VERSION,
                TopicLifecycleFormalResult.publication_status.in_(
                    (FORMAL_PUBLICATION_STATUS_PUBLISHED, FORMAL_PUBLICATION_STATUS_UNAVAILABLE)
                ),
                ~select(successor.id)
                .where(successor.supersedes_decision_id == TopicLifecycleFormalResult.id)
                .exists(),
            )
            .order_by(
                TopicLifecycleFormalResult.topic_id,
                TopicLifecycleFormalResult.evaluation_date,
            )
        )
    )
    from .topic_catalog_cutover_config import active_scope_for_date

    scope = active_scope_for_date(evaluation_date)
    states: dict[UUID, dict[str, Any]] = {}
    for row in rows:
        if scope is not None and row.evaluation_date < scope.effective_from:
            continue
        candidate = _state_from_row(row)
        if candidate["final_stage"] is not None:
            states[row.topic_id] = candidate
        elif row.publication_status == FORMAL_PUBLICATION_STATUS_UNAVAILABLE:
            # Keep the last successful confirmed state in memory, but expose
            # the gap to the next successful observation.  No state is
            # published for the unavailable day itself.
            prior = states.get(row.topic_id)
            if prior is not None:
                gap_dates = list((prior.get("state_memory") or {}).get("observationGapDates") or [])
                gap_dates.append(row.evaluation_date.isoformat())
                prior["state_memory"] = {
                    **(prior.get("state_memory") or {}),
                    "observationGapDates": sorted(set(gap_dates)),
                }
    return states


def _prior_or_bootstrap(
    previous: Mapping[UUID, dict[str, Any]], topic_id: UUID, evaluation_date: date
) -> tuple[dict[str, Any], str | None]:
    """Resolve only prior FORMAL state, or the first-eligible BASE bootstrap."""

    prior = previous.get(topic_id)
    if prior is not None:
        return prior, None
    return (
        {
            "final_stage": BASE,
            "stage_entered_at": evaluation_date,
            "stage_trading_days": 0,
            "candidate_stage": None,
            "candidate_streak": 0,
            "state_memory": {},
        },
        FORMAL_INITIALIZATION_CONTRACT_VERSION,
    )


def _unavailable_values(
    *,
    topic: Topic,
    evaluation_date: date,
    snapshot: TopicSnapshot | None,
    facts: list[TopicSnapshotMemberFact],
    gate: FormalLifecycleGate,
    reason: str,
    diagnostic_detail: str | None = None,
    prior_state: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    lineage = gate.lineage
    prior_state = prior_state or {}
    previous_stage = prior_state.get("final_stage")
    previous_memory = dict(prior_state.get("state_memory") or {})
    gap_dates = sorted(
        {
            *previous_memory.get("observationGapDates", ()),
            evaluation_date.isoformat(),
        }
    )
    stage_entered_at = prior_state.get("stage_entered_at")
    previous_memory["lastPublishedState"] = {
        "finalStage": previous_stage,
        "stageEnteredAt": (
            stage_entered_at.isoformat() if isinstance(stage_entered_at, date) else stage_entered_at
        ),
        "stageTradingDays": prior_state.get("stage_trading_days"),
        "candidateStage": prior_state.get("candidate_stage"),
        "candidateStreak": prior_state.get("candidate_streak", 0),
    }
    previous_memory["observationGapDates"] = gap_dates
    return {
        "evaluation_date": evaluation_date,
        "topic_id": topic.id,
        "topic_slug": topic.slug,
        "previous_stage": previous_stage,
        "candidate_stage": None,
        "final_stage": None,
        "stage_entered_at": None,
        "stage_trading_days": None,
        "evaluation_status": "UNAVAILABLE",
        "data_status": "INSUFFICIENT_FORMAL_HISTORY",
        "transition_decision": "HOLD_FORMAL_GATE",
        "transition_reason": reason,
        "unavailable_reason": reason,
        "publication_status": FORMAL_PUBLICATION_STATUS_UNAVAILABLE,
        "evaluation_mode": FORMAL_EVALUATION_MODE,
        "contract_version": LIFECYCLE_CONTRACT_VERSION,
        "policy_version": LifecyclePolicy().version,
        "calculation_version": LIFECYCLE_CALCULATION_VERSION,
        "leadership_evidence": None,
        "diffusion_evidence": None,
        "group_strength_evidence": None,
        "divergence_decay_evidence": None,
        "persistence_evidence": None,
        "sample_confidence": None,
        "confirmation_state": None,
        "state_memory": previous_memory,
        "main_rise_segment": None,
        "segment_entry_date": None,
        "segment_anchor_date": None,
        "days_since_meaningful_expansion": None,
        "drawdown_from_peak_pct": None,
        "average_change": None,
        "coverage_pct": None,
        "input_snapshot_id": snapshot.id if snapshot else None,
        "input_snapshot_identity": lineage.get("snapshotIdentity"),
        "input_snapshot_hash": gate.input_snapshot_hash,
        "membership_snapshot_id": lineage.get("membershipSnapshotId"),
        "membership_snapshot_hash": lineage.get("membershipSnapshotHash"),
        "relation_version": lineage.get("relationVersion"),
        "reference_registry_version": snapshot.reference_registry_version if snapshot else None,
        "mapping_policy_version": snapshot.mapping_policy_version if snapshot else None,
        "session_code": snapshot.session_code if snapshot else None,
        "calendar_code": snapshot.calendar_code if snapshot else None,
        "source_artifact_id": lineage.get("sourceArtifactId"),
        "source_artifact_hash": lineage.get("sourceArtifactHash"),
        "source_reference": _source_reference(snapshot) if snapshot else None,
        "lineage_hash": lineage.get("lineageHash"),
        "member_fact_hashes": lineage.get("memberFactHashes") or None,
        "correction_sequence": lineage.get("correctionSequence"),
        "supersession_state": "ACTIVE",
        "published_at": None,
        "as_of_at": snapshot.as_of_at if snapshot else None,
        "generated_at": datetime.now(UTC),
        "diagnostic_detail": diagnostic_detail or f"facts={len(facts)};observationGap=true",
    }


def _result_values(
    *,
    snapshot: TopicSnapshot,
    result: LifecycleResult,
    lineage: dict[str, Any],
    input_hash: str,
    initialization_mode: str | None = None,
) -> dict[str, Any]:
    source_reference = _source_reference(snapshot)
    source_reference["formalInitialization"] = {
        "mode": initialization_mode or "PRIOR_FORMAL_STATE",
        "version": (FORMAL_INITIALIZATION_CONTRACT_VERSION if initialization_mode else None),
        "firstEligibleFormalDate": (
            result.trading_date.isoformat() if initialization_mode else None
        ),
        "logicalPriorState": BASE if initialization_mode else result.previous_stage,
        "logicalPriorEntryDate": (result.trading_date.isoformat() if initialization_mode else None),
        "logicalPriorTradingDayCount": 0 if initialization_mode else None,
        "confirmationMemory": "EMPTY_DEFAULT_ZERO" if initialization_mode else None,
    }
    return {
        "evaluation_date": result.trading_date,
        "topic_id": snapshot.topic_id,
        "topic_slug": snapshot.topic_slug,
        "previous_stage": result.previous_stage,
        "candidate_stage": result.candidate_stage,
        "final_stage": result.final_stage,
        "stage_entered_at": result.stage_entered_at,
        "stage_trading_days": result.stage_trading_days,
        "evaluation_status": result.evaluation_status,
        "data_status": "FORMAL" if result.final_stage is not None else "UNAVAILABLE",
        "transition_decision": result.transition_decision,
        "transition_reason": result.transition_reason,
        "unavailable_reason": None if result.final_stage is not None else result.transition_reason,
        "publication_status": (
            FORMAL_PUBLICATION_STATUS_PUBLISHED
            if result.final_stage is not None
            else FORMAL_PUBLICATION_STATUS_UNAVAILABLE
        ),
        "evaluation_mode": FORMAL_EVALUATION_MODE,
        "contract_version": LIFECYCLE_CONTRACT_VERSION,
        "policy_version": result.policy_version,
        "calculation_version": result.calculation_version,
        "leadership_evidence": result.evidence.leadership,
        "diffusion_evidence": result.evidence.diffusion,
        "group_strength_evidence": result.evidence.group_strength,
        "divergence_decay_evidence": result.evidence.divergence_decay,
        "persistence_evidence": result.evidence.persistence,
        "sample_confidence": result.evidence.sample_confidence,
        "confirmation_state": result.confirmation_state,
        "state_memory": result.state_memory,
        "main_rise_segment": result.main_rise_segment,
        "segment_entry_date": result.segment_entry_date,
        "segment_anchor_date": result.segment_anchor_date,
        "days_since_meaningful_expansion": result.days_since_meaningful_expansion,
        "drawdown_from_peak_pct": _decimal(result.drawdown_from_peak_pct),
        "average_change": _decimal(result.average_change),
        "coverage_pct": _decimal(result.coverage_pct, places=3),
        "input_snapshot_id": snapshot.id,
        "input_snapshot_identity": lineage["snapshotIdentity"],
        "input_snapshot_hash": input_hash,
        "membership_snapshot_id": lineage["membershipSnapshotId"],
        "membership_snapshot_hash": lineage["membershipSnapshotHash"],
        "relation_version": lineage["relationVersion"],
        "reference_registry_version": snapshot.reference_registry_version,
        "mapping_policy_version": snapshot.mapping_policy_version,
        "session_code": snapshot.session_code,
        "calendar_code": snapshot.calendar_code,
        "source_artifact_id": lineage["sourceArtifactId"],
        "source_artifact_hash": lineage["sourceArtifactHash"],
        "source_reference": source_reference,
        "lineage_hash": lineage["lineageHash"],
        "member_fact_hashes": lineage["memberFactHashes"],
        "correction_sequence": lineage["correctionSequence"],
        "supersession_state": "ACTIVE",
        "published_at": datetime.now(UTC) if result.final_stage is not None else None,
        "as_of_at": snapshot.as_of_at,
        "generated_at": datetime.now(UTC),
        "diagnostic_detail": None,
    }


def _decimal(value: float | None, *, places: int = 4) -> Decimal | None:
    if value is None:
        return None
    quantum = Decimal("1").scaleb(-places)
    return Decimal(str(value)).quantize(quantum, rounding=ROUND_HALF_UP)


def _serialize_result_values(values: Mapping[str, Any]) -> dict[str, Any]:
    result = dict(values)
    result["lineage"] = {
        "inputSnapshotId": str(values["input_snapshot_id"])
        if values.get("input_snapshot_id")
        else None,
        "inputSnapshotIdentity": values.get("input_snapshot_identity"),
        "inputSnapshotHash": values.get("input_snapshot_hash"),
        "membershipSnapshotId": values.get("membership_snapshot_id"),
        "membershipSnapshotHash": values.get("membership_snapshot_hash"),
        "relationVersion": values.get("relation_version"),
        "referenceRegistryVersion": values.get("reference_registry_version"),
        "mappingPolicyVersion": values.get("mapping_policy_version"),
        "sourceArtifactId": values.get("source_artifact_id"),
        "sourceArtifactHash": values.get("source_artifact_hash"),
        "sourceReference": values.get("source_reference") or {},
        "lineageHash": values.get("lineage_hash"),
        "memberFactHashes": values.get("member_fact_hashes") or {},
        "correctionSequence": values.get("correction_sequence"),
        "supersessionState": values.get("supersession_state"),
    }
    return result


def _topic_result_payload(
    values: Mapping[str, Any], *, publication_status: str | None = None
) -> dict[str, Any]:
    payload = {
        "topicId": str(values["topic_id"]),
        "topicSlug": values["topic_slug"],
        "evaluationDate": values["evaluation_date"],
        "previousStage": values.get("previous_stage"),
        "candidateStage": values.get("candidate_stage"),
        "finalStage": values.get("final_stage"),
        "stageEnteredAt": values.get("stage_entered_at"),
        "stageTradingDays": values.get("stage_trading_days"),
        "evaluationStatus": values["evaluation_status"],
        "dataStatus": values["data_status"],
        "transitionDecision": values["transition_decision"],
        "transitionReason": values["transition_reason"],
        "unavailableReason": values.get("unavailable_reason"),
        "publicationStatus": publication_status or values["publication_status"],
        "contractVersion": values["contract_version"],
        "policyVersion": values["policy_version"],
        "calculationVersion": values["calculation_version"],
        "evaluationMode": values["evaluation_mode"],
        "asOfAt": values.get("as_of_at"),
        "lineage": _serialize_result_values(values)["lineage"],
    }
    for key in (
        "main_rise_segment",
        "segment_entry_date",
        "segment_anchor_date",
        "days_since_meaningful_expansion",
        "drawdown_from_peak_pct",
        "average_change",
        "coverage_pct",
        "leadership_evidence",
        "diffusion_evidence",
        "group_strength_evidence",
        "divergence_decay_evidence",
        "persistence_evidence",
        "sample_confidence",
        "confirmation_state",
        "state_memory",
    ):
        payload[key] = values.get(key)
    return payload


class FormalLifecyclePublisher:
    """Evaluate and persist formal Lifecycle V1.3 rows from A9 authority."""

    def __init__(
        self,
        session: Session,
        *,
        policy: LifecyclePolicy | None = None,
    ) -> None:
        self.session = session
        self.policy = policy or LifecyclePolicy()

    def run_once(
        self,
        *,
        evaluation_date: date,
        eligible_topic_ids: Collection[UUID] | None = None,
        market_index_facts: Iterable[Any] = (),
        persist: bool = True,
    ) -> FormalLifecycleRun:
        if evaluation_date < A9_FORMAL_TOPIC_SNAPSHOT_START:
            raise ValueError(
                "FORMAL_LIFECYCLE_DATE_BEFORE_A9_AUTHORITY:"
                f"{A9_FORMAL_TOPIC_SNAPSHOT_START.isoformat()}"
            )
        leaves = _active_leaf_topics(self.session, evaluation_date)
        if eligible_topic_ids is not None:
            allowed = set(eligible_topic_ids)
            leaves = [topic for topic in leaves if topic.id in allowed]
        snapshots = _formal_snapshots_for_date(self.session, evaluation_date)
        evidence = read_price_evidence(self.session, evaluation_date)
        market_context = build_market_context(market_index_facts, evaluation_date).as_dict()
        previous = _previous_formal_states(self.session, evaluation_date)
        reason_breakdown: Counter[str] = Counter()
        topic_results: list[dict[str, Any]] = []
        values_to_persist: list[dict[str, Any]] = []
        formal_rows = 0
        unavailable_rows = 0
        accounted_unavailable_rows = 0
        backward_transitions = 0

        for topic in leaves:
            candidates = snapshots.get(topic.id, [])
            snapshot = candidates[0] if len(candidates) == 1 else None
            facts = _facts_for_snapshot(self.session, snapshot.id) if snapshot else []
            if not candidates:
                gate = FormalLifecycleGate(False, "FORMAL_TOPIC_SNAPSHOT_NOT_PUBLISHED", {}, None)
            elif len(candidates) > 1:
                gate = FormalLifecycleGate(False, "AMBIGUOUS_FORMAL_SNAPSHOT", {}, None)
            else:
                gate = _formal_gate(snapshot, facts)

            reason = gate.reason
            if gate.passed and snapshot is not None:
                observations, observation_reason = _formal_observations(
                    snapshot,
                    facts,
                    evidence,
                    None,
                    evaluation_date,
                )
                if observation_reason is not None or observations is None:
                    reason = observation_reason or "FORMAL_OBSERVATIONS_UNAVAILABLE"
                elif not observations:
                    reason = "NO_CALCULATION_MEMBERS_AFTER_AUTHORIZED_EXCLUSIONS"
                    prior, _ = _prior_or_bootstrap(previous, topic.id, evaluation_date)
                    values = _unavailable_values(
                        topic=topic,
                        evaluation_date=evaluation_date,
                        snapshot=snapshot,
                        facts=facts,
                        gate=gate,
                        reason=reason,
                        prior_state=prior,
                    )
                    values["sample_confidence"] = {
                        "status": "UNAVAILABLE",
                        "accountedUnavailableInput": True,
                        "calculationEligibleMemberCount": 0,
                        "dailyReturnExclusionPolicyVersion": DAILY_RETURN_EXCLUSION_POLICY_VERSION,
                        **excluded_member_counts(facts),
                    }
                    values_to_persist.append(values)
                    topic_results.append(_topic_result_payload(values))
                    unavailable_rows += 1
                    accounted_unavailable_rows += 1
                    reason_breakdown[reason] += 1
                    continue
                else:
                    prior, initialization_mode = _prior_or_bootstrap(
                        previous, topic.id, evaluation_date
                    )
                    lifecycle_input = LifecycleInput(
                        topic_id=str(topic.id),
                        trading_date=evaluation_date,
                        expected_member_count=len(observations),
                        observations=observations,
                        previous_stage=prior["final_stage"],
                        previous_stage_entered_at=prior["stage_entered_at"],
                        previous_stage_trading_days=prior["stage_trading_days"],
                        previous_candidate_stage=prior["candidate_stage"],
                        previous_candidate_streak=int(prior["candidate_streak"] or 0),
                        state_memory=prior["state_memory"],
                    )
                    try:
                        strength = read_formal_strength(self.session, topic.id, evaluation_date)
                    except Exception:
                        strength = None
                    if (
                        strength
                        and strength.get("publicationStatus") == FORMAL_PUBLICATION_STATUS_PUBLISHED
                    ):
                        absolute = strength.get("absolute") or {}
                        relative = strength.get("relative") or {}
                        derivatives = strength.get("derivatives") or {}
                        lifecycle_input = LifecycleInput(
                            topic_id=lifecycle_input.topic_id,
                            trading_date=lifecycle_input.trading_date,
                            expected_member_count=lifecycle_input.expected_member_count,
                            observations=lifecycle_input.observations,
                            previous_stage=lifecycle_input.previous_stage,
                            previous_stage_entered_at=lifecycle_input.previous_stage_entered_at,
                            previous_stage_trading_days=lifecycle_input.previous_stage_trading_days,
                            previous_candidate_stage=lifecycle_input.previous_candidate_stage,
                            previous_candidate_streak=lifecycle_input.previous_candidate_streak,
                            state_memory=lifecycle_input.state_memory,
                            absolute_strength=absolute.get("strength", absolute.get("score")),
                            relative_strength=relative.get("strength", relative.get("score")),
                            absolute_grade=absolute.get("grade"),
                            relative_grade=relative.get("grade"),
                            derivative_evidence=derivatives,
                            market_context=strength.get("marketContext") or market_context,
                            formal_history=tuple(
                                (lifecycle_input.state_memory or {}).get("derivativeHistory") or ()
                            ),
                        )
                        result = evaluate_formal_structural_lifecycle(lifecycle_input)
                    else:
                        result = evaluate_formal_lifecycle(lifecycle_input, self.policy)
                    lineage = gate.lineage
                    input_hash = gate.input_snapshot_hash or input_snapshot_hash(snapshot, facts)
                    values = _result_values(
                        snapshot=snapshot,
                        result=result,
                        lineage=lineage,
                        input_hash=input_hash,
                        initialization_mode=initialization_mode,
                    )
                    values["sample_confidence"] = {
                        **dict(values.get("sample_confidence") or {}),
                        "dailyReturnExclusionPolicyVersion": DAILY_RETURN_EXCLUSION_POLICY_VERSION,
                        "calculationEligibleMemberCount": len(observations),
                        **excluded_member_counts(facts),
                    }
                    values_to_persist.append(values)
                    payload = _topic_result_payload(values)
                    topic_results.append(payload)
                    if result.final_stage is not None:
                        formal_rows += 1
                    else:
                        unavailable_rows += 1
                        reason_breakdown[result.transition_reason] += 1
                    if result.transition_reason == "ILLEGAL_BACKWARD_TRANSITION_STATE_PERSISTED":
                        backward_transitions += 1
                    previous[topic.id] = {
                        "final_stage": result.final_stage,
                        "stage_entered_at": result.stage_entered_at,
                        "stage_trading_days": result.stage_trading_days,
                        "candidate_stage": result.candidate_stage,
                        "candidate_streak": result.confirmation_state.get("candidateStreak", 0),
                        "state_memory": result.state_memory,
                    }
                    continue

            unavailable_rows += 1
            reason_value = reason or "FORMAL_LIFECYCLE_GATE_FAILED"
            reason_breakdown[reason_value] += 1
            values = _unavailable_values(
                topic=topic,
                evaluation_date=evaluation_date,
                snapshot=snapshot,
                facts=facts,
                gate=gate,
                reason=reason_value,
                prior_state=previous.get(topic.id),
            )
            values_to_persist.append(values)
            topic_results.append(_topic_result_payload(values))

        if persist:
            for values in values_to_persist:
                self._persist(values)
            self.session.commit()

        return FormalLifecycleRun(
            evaluation_date,
            "SUCCESS" if unavailable_rows == accounted_unavailable_rows else "FAIL_CLOSED",
            len(leaves),
            formal_rows,
            unavailable_rows,
            accounted_unavailable_rows,
            len(values_to_persist) if persist else 0,
            dict(sorted(reason_breakdown.items())),
            backward_transitions,
            topic_results,
        )

    def run_replay(
        self,
        *,
        persist: bool = True,
        from_date: date = A9_FORMAL_TOPIC_SNAPSHOT_START,
        to_date: date | None = None,
    ) -> dict[str, Any]:
        successor = aliased(TopicSnapshot)
        dates = list(
            self.session.scalars(
                select(TopicSnapshot.snapshot_date)
                .where(
                    TopicSnapshot.snapshot_date >= from_date,
                    TopicSnapshot.publication_mode == "FORMAL",
                    TopicSnapshot.membership_mode == "PIT_FORMAL",
                    TopicSnapshot.publication_state == "PUBLISHED",
                    TopicSnapshot.finality_state == "FINAL",
                    ~select(successor.id)
                    .where(successor.supersedes_snapshot_id == TopicSnapshot.id)
                    .exists(),
                )
                .distinct()
                .order_by(TopicSnapshot.snapshot_date)
            )
        )
        if to_date is not None:
            dates = [item for item in dates if item <= to_date]
        runs = [self.run_once(evaluation_date=item, persist=persist) for item in dates]
        reason_breakdown: Counter[str] = Counter()
        for run in runs:
            reason_breakdown.update(run.reason_breakdown)
        return {
            "status": "SUCCESS"
            if runs and all(run.status == "SUCCESS" for run in runs)
            else ("FAIL_CLOSED" if runs else "INSUFFICIENT_FORMAL_HISTORY"),
            "dates": [run.as_dict() for run in runs],
            "formalDates": [item.isoformat() for item in dates],
            "formalLifecycleTradingSessions": len(dates),
            "expectedLeafDateRows": sum(run.expected_leaf_date_rows for run in runs),
            "formalLifecycleRows": sum(run.formal_rows for run in runs),
            "unavailableRows": sum(run.unavailable_rows for run in runs),
            "reasonBreakdown": dict(sorted(reason_breakdown.items())),
            "backwardTransitions": sum(run.backward_transitions for run in runs),
            "contractVersion": LIFECYCLE_CONTRACT_VERSION,
            "policyVersion": self.policy.version,
            "calculationVersion": LIFECYCLE_CALCULATION_VERSION,
            "evaluationMode": FORMAL_EVALUATION_MODE,
            "initializationContractVersion": FORMAL_INITIALIZATION_CONTRACT_VERSION,
            "formalScopeContractVersion": FORMAL_SCOPE_CONTRACT_VERSION,
            "formalScopeLeaves": runs[-1].expected_leaf_date_rows if runs else 0,
        }

    def _persist(self, values: dict[str, Any]) -> None:
        successor = aliased(TopicLifecycleFormalResult)
        existing = self.session.scalar(
            select(TopicLifecycleFormalResult).where(
                TopicLifecycleFormalResult.topic_id == values["topic_id"],
                TopicLifecycleFormalResult.evaluation_date == values["evaluation_date"],
                TopicLifecycleFormalResult.contract_version == LIFECYCLE_CONTRACT_VERSION,
                ~select(successor.id)
                .where(successor.supersedes_decision_id == TopicLifecycleFormalResult.id)
                .exists(),
            )
        )
        if existing is None:
            values["decision_revision"] = 0
            self.session.add(TopicLifecycleFormalResult(**values))
            return

        immutable_fields = (
            "final_stage",
            "candidate_stage",
            "transition_reason",
            "publication_status",
            "input_snapshot_hash",
            "lineage_hash",
        )
        if all(getattr(existing, field) == values[field] for field in immutable_fields):
            return
        values["decision_revision"] = getattr(existing, "decision_revision", 0) + 1
        values["supersedes_decision_id"] = existing.id
        values["supersession_reason"] = "CORRECTED_A9_STRUCTURAL_ROLE_AUTHORITY"
        self.session.add(TopicLifecycleFormalResult(**values))


def _serialize_formal_lifecycle(
    rows: list[TopicLifecycleFormalResult], *, include_history: bool
) -> dict[str, Any] | None:
    if not rows:
        return None
    current = rows[-1]
    segments: list[dict[str, Any]] = []
    if include_history:
        for row in rows:
            if row.final_stage is None:
                continue
            if not segments or segments[-1]["stage"] != row.final_stage:
                if segments:
                    segments[-1]["exitedAt"] = row.evaluation_date
                    segments[-1]["current"] = False
                segments.append(
                    {
                        "stage": row.final_stage,
                        "enteredAt": row.stage_entered_at,
                        "exitedAt": None,
                        "tradingDays": row.stage_trading_days,
                        "current": True,
                    }
                )
            else:
                segments[-1]["tradingDays"] = row.stage_trading_days
    formal_available = (
        current.publication_status == FORMAL_PUBLICATION_STATUS_PUBLISHED
        and current.final_stage is not None
    )
    result = {
        "currentStage": current.final_stage,
        "currentStageTradingDays": current.stage_trading_days,
        "dataStatus": "FORMAL_AVAILABLE" if formal_available else "NOT_AVAILABLE",
        "evaluationDate": current.evaluation_date,
        "publicationStatus": current.publication_status,
    }
    if not include_history:
        return result
    latest_evidence = {
        "leadership": current.leadership_evidence or {},
        "diffusion": current.diffusion_evidence or {},
        "groupStrength": current.group_strength_evidence or {},
        "divergenceDecay": current.divergence_decay_evidence or {},
        "persistence": current.persistence_evidence or {},
    }
    result.update(
        {
            "currentStageEnteredAt": current.stage_entered_at,
            "mainRiseSegment": current.main_rise_segment,
            "segmentEntryDate": current.segment_entry_date,
            "segmentAnchorDate": current.segment_anchor_date,
            "daysSinceMeaningfulExpansion": current.days_since_meaningful_expansion,
            "drawdownFromPeakPct": (
                float(current.drawdown_from_peak_pct)
                if current.drawdown_from_peak_pct is not None
                else None
            ),
            "history": segments,
            "previousStage": current.previous_stage,
            "candidateStage": current.candidate_stage,
            "transitionDecision": current.transition_decision,
            "transitionReason": current.transition_reason,
            "contractVersion": current.contract_version,
            "calculationVersion": current.calculation_version,
            "evaluationMode": current.evaluation_mode,
            "asOfAt": current.as_of_at,
            "policyVersion": current.policy_version,
            "evidence": latest_evidence,
            "confidence": current.sample_confidence or {},
            "lineage": {
                "inputSnapshotId": str(current.input_snapshot_id)
                if current.input_snapshot_id
                else None,
                "inputSnapshotIdentity": current.input_snapshot_identity,
                "inputSnapshotHash": current.input_snapshot_hash,
                "membershipSnapshotId": current.membership_snapshot_id,
                "membershipSnapshotHash": current.membership_snapshot_hash,
                "relationVersion": current.relation_version,
                "referenceRegistryVersion": current.reference_registry_version,
                "mappingPolicyVersion": current.mapping_policy_version,
                "sessionCode": current.session_code,
                "calendarCode": current.calendar_code,
                "sourceArtifactId": current.source_artifact_id,
                "sourceArtifactHash": current.source_artifact_hash,
                "sourceReference": current.source_reference or {},
                "lineageHash": current.lineage_hash,
                "memberFactHashes": current.member_fact_hashes or {},
                "correctionSequence": current.correction_sequence,
                "supersessionState": current.supersession_state,
                "decisionRevision": getattr(current, "decision_revision", 0),
                "supersedesDecisionId": (
                    str(getattr(current, "supersedes_decision_id", None))
                    if getattr(current, "supersedes_decision_id", None)
                    else None
                ),
                "supersessionReason": getattr(current, "supersession_reason", None),
            },
        }
    )
    return result


def read_formal_lifecycles(
    session: Session,
    topic_ids: list[UUID],
    *,
    include_history: bool = True,
    as_of: date | None = None,
) -> dict[UUID, dict[str, Any] | None]:
    """Read active formal lifecycle rows for many topics in one SQL query."""

    if not topic_ids:
        return {}
    successor = aliased(TopicLifecycleFormalResult)
    statement = select(TopicLifecycleFormalResult).where(
        TopicLifecycleFormalResult.topic_id.in_(topic_ids),
        TopicLifecycleFormalResult.contract_version == LIFECYCLE_CONTRACT_VERSION,
        TopicLifecycleFormalResult.publication_status != FORMAL_PUBLICATION_STATUS_SUPERSEDED,
        ~select(successor.id)
        .where(successor.supersedes_decision_id == TopicLifecycleFormalResult.id)
        .exists(),
    )
    from datetime import datetime
    from zoneinfo import ZoneInfo

    from topicpilot_api.topic_catalog_cutover_config import active_scope_for_date

    as_of = as_of or datetime.now(ZoneInfo("Asia/Taipei")).date()
    scope = active_scope_for_date(as_of)
    if scope is not None:
        statement = statement.join(
            TopicSnapshot, TopicSnapshot.id == TopicLifecycleFormalResult.input_snapshot_id
        ).where(
            TopicLifecycleFormalResult.evaluation_date >= scope.effective_from,
            TopicLifecycleFormalResult.evaluation_date <= as_of,
            TopicSnapshot.metadata_payload["catalogScopeFingerprint"].astext == scope.fingerprint(),
            TopicSnapshot.superseded_by_snapshot_id.is_(None),
        )
    if include_history:
        statement = statement.order_by(
            TopicLifecycleFormalResult.topic_id,
            TopicLifecycleFormalResult.evaluation_date,
        )
    else:
        # Summary views need current-state fields only, not JSON evidence or
        # lifecycle segments. Rows stay ordered so the serializer selects the
        # latest active decision for each topic.
        statement = statement.options(
            load_only(
                TopicLifecycleFormalResult.topic_id,
                TopicLifecycleFormalResult.evaluation_date,
                TopicLifecycleFormalResult.final_stage,
                TopicLifecycleFormalResult.stage_trading_days,
                TopicLifecycleFormalResult.publication_status,
            )
        ).order_by(
            TopicLifecycleFormalResult.topic_id,
            TopicLifecycleFormalResult.evaluation_date,
        )
    grouped: dict[UUID, list[TopicLifecycleFormalResult]] = {}
    for row in session.scalars(statement):
        row_topic_id = getattr(row, "topic_id", topic_ids[0] if len(topic_ids) == 1 else None)
        if row_topic_id is not None:
            grouped.setdefault(row_topic_id, []).append(row)
    return {
        topic_id: _serialize_formal_lifecycle(
            grouped.get(topic_id, []), include_history=include_history
        )
        for topic_id in topic_ids
    }


def read_formal_lifecycle(session: Session, topic_id: UUID) -> dict[str, Any] | None:
    """Read the active formal result; raise if the additive table is absent."""

    return read_formal_lifecycles(session, [topic_id]).get(topic_id)


__all__ = [
    "A9_FORMAL_TOPIC_SNAPSHOT_START",
    "FORMAL_PUBLICATION_STATUS_PUBLISHED",
    "FORMAL_PUBLICATION_STATUS_SUPERSEDED",
    "FORMAL_PUBLICATION_STATUS_UNAVAILABLE",
    "FormalLifecycleGate",
    "FormalLifecyclePublisher",
    "FormalLifecycleRun",
    "input_snapshot_hash",
    "read_formal_lifecycle",
    "read_formal_lifecycles",
]
