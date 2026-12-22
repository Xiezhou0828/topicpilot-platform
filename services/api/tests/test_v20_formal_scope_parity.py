from datetime import date, timedelta
from types import SimpleNamespace as Row
from uuid import UUID

import pytest

from topicpilot_api import home_v2_publication, topic_daily_state
from topicpilot_api.topic_catalog_scope import CatalogDisplayScope, CatalogLabel

CUT = date(2026, 12, 24)
PARENT, LEAF, LEGACY, STOCK, OLD_STOCK = (UUID(int=i) for i in range(1, 6))
SCOPE = CatalogDisplayScope(
    CUT,
    (
        CatalogLabel(str(PARENT), "parent", "Parent"),
        CatalogLabel(str(LEAF), "new-leaf", "New leaf", str(PARENT)),
    ),
    ((str(LEAF), str(STOCK), "PRIMARY"),),
)


def test_formal_scope_does_not_add_retained_legacy_members_or_change_approval():
    good = Row(instrument_id=STOCK, relation_type="PRIMARY")
    retained = Row(instrument_id=OLD_STOCK, relation_type="PRIMARY")
    select = topic_daily_state._catalog_scoped_candidates
    assert select([retained, good], {STOCK: "PRIMARY"}) == [good]
    for rows in ([retained], [good, good], [Row(instrument_id=STOCK, relation_type="SECONDARY")]):
        with pytest.raises(topic_daily_state.CatalogScopeMembershipMismatch):
            select(rows, {STOCK: "PRIMARY"})


def test_formal_planner_uses_scoped_labels_and_members_only_after_boundary(monkeypatch):
    topics = [
        Row(id=PARENT, slug="parent", name="Parent"),
        Row(id=LEAF, slug="old-leaf", name="Old leaf"),
        Row(id=LEGACY, slug="old-only", name="Old only"),
    ]

    class Session:
        def scalars(self, statement):
            return iter(topics)

    calls = {}

    def resolve(session, topic_id, trading_date, **kwargs):
        calls[(trading_date, topic_id)] = kwargs
        return Row(members=[])

    monkeypatch.setattr(topic_daily_state, "configured_scope", lambda: SCOPE)
    monkeypatch.setattr(topic_daily_state, "resolve_formal_membership", resolve)
    monkeypatch.setattr(topic_daily_state, "read_canonical_member_facts", lambda *a, **k: [])
    old, new = topic_daily_state.plan_formal_materialization(
        Session(), [CUT, CUT - timedelta(days=1)]
    )
    assert [x.topic_slug for x in old.topics] == ["parent", "old-leaf", "old-only"]
    assert [x.topic_slug for x in new.topics] == ["parent", "new-leaf"]
    assert calls[(CUT - timedelta(days=1), LEAF)] == {}
    assert calls[(CUT, LEAF)] == {
        "expected_memberships": {STOCK: "PRIMARY"},
        "catalog_scope_fingerprint": SCOPE.fingerprint(),
    }


def test_home_binds_new_snapshots_and_scores_to_scope_but_preserves_history(monkeypatch):
    from topicpilot_api import topic_catalog_cutover_config

    monkeypatch.setattr(topic_catalog_cutover_config, "configured_scope", lambda: SCOPE)
    statements = []

    class Rows(list):
        def mappings(self):
            return self

    class Session:
        def execute(self, statement, params):
            statements.append((str(statement), params))
            return Rows()

    for day in (CUT - timedelta(days=1), CUT):
        home_v2_publication._formal_topic_state_rows(
            Session(), trading_date=day, current_only=False
        )
    old, new = statements
    assert "catalogScopeFingerprint" not in old[0]
    assert "catalogScopeFingerprint" in new[0]
    assert "s.snapshot_date >= :catalog_effective_from" in new[0]
    assert "f.input_snapshot_id = s.id" in new[0] and "l.input_snapshot_id = s.id" in new[0]
    assert new[1]["catalog_fingerprint"] == SCOPE.fingerprint()


def test_home_hides_already_published_envelope_from_old_scope(monkeypatch):
    from topicpilot_api import topic_catalog_cutover_config

    monkeypatch.setattr(topic_catalog_cutover_config, "configured_scope", lambda: SCOPE)

    class Session:
        def execute(self, statement, params):
            return self

        def mappings(self):
            return self

        def one_or_none(self):
            return {"payload": {"publication": {"tradingDate": CUT, "lineage": {}}}}

    assert home_v2_publication.read_latest_home_publication(Session(), trading_date=CUT) is None


def test_strength_lifecycle_and_worker_scope_selects_same_exact_leaves(monkeypatch):
    from topicpilot_api import topic_catalog_cutover_config as cfg
    from topicpilot_api.formal_strength_publication import _active_leaf_topics as strength_leaves
    from topicpilot_api.lifecycle_formal_publication import _active_leaf_topics as lifecycle_leaves

    monkeypatch.setattr(cfg, "configured_scope", lambda: SCOPE)
    old = Row(id=LEGACY, slug="legacy", status="ENABLED", valid_from=None, valid_to=None)
    leaf = Row(id=LEAF, slug="leaf", status="ENABLED", valid_from=None, valid_to=None)

    class Session:
        def __init__(self):
            self.calls = 0

        def scalars(self, statement):
            self.calls += 1
            return iter([old, leaf] if self.calls == 1 else [LEGACY, LEAF])

    for publisher in (strength_leaves, lifecycle_leaves):
        assert {x.id for x in publisher(Session(), CUT - timedelta(days=1))} == {LEGACY, LEAF}
        assert [x.id for x in publisher(Session(), CUT)] == [LEAF]
    with pytest.raises(Exception, match="not materialized"):
        cfg.exact_scoped_leaves([old], CUT)
    current = Row(topic_id=LEAF, metadata_payload={"catalogScopeFingerprint": SCOPE.fingerprint()})
    wrong = Row(topic_id=LEAF, metadata_payload={"catalogScopeFingerprint": "stale"})
    out = Row(topic_id=LEGACY, metadata_payload={"catalogScopeFingerprint": SCOPE.fingerprint()})
    assert cfg.scoped_snapshot_rows([current, wrong, out], CUT) == [current]
    assert cfg.scoped_snapshot_rows([current, wrong, out], CUT - timedelta(days=1)) == [
        current,
        wrong,
        out,
    ]


def test_scoped_stock_relation_read_uses_canonical_labels_and_rejects_missing(monkeypatch):
    from topicpilot_api import production_read_model as rm
    from topicpilot_api import topic_catalog_cutover_config as cfg

    monkeypatch.setattr(cfg, "configured_scope", lambda: SCOPE)

    def row(stock):
        return dict(
            instrument_id=stock,
            topic_id=LEAF,
            topic_slug="old-leaf",
            topic_name="Old leaf",
            structural_role="CORE",
            topic_role=None,
            relation_type="PRIMARY",
            approval_state="APPROVED",
            relation_weight=None,
        )

    class Rows(list):
        def mappings(self):
            return self

    class Session:
        def __init__(self, rows):
            self.rows = rows

        def execute(self, statement, params):
            return Rows(self.rows)

    result = rm._read_relations(Session([row(OLD_STOCK), row(STOCK)]), CUT)
    assert set(result) == {str(STOCK)}
    assert result[str(STOCK)][0]["topicSlug"] == "new-leaf"
    assert result[str(STOCK)][0]["topicRole"] == "\u6838\u5fc3\u80a1"
    assert result[str(STOCK)][0]["relationWeight"] is None
    with pytest.raises(Exception, match="incomplete"):
        rm._read_relations(Session([row(OLD_STOCK)]), CUT)


def test_scoped_strength_without_new_result_does_not_surface_old_diagnostic_score():
    from topicpilot_api import production_read_model as rm

    old = {
        "ownerSeededV0": {
            "status": "AVAILABLE",
            "absolute": {"grade": "S", "score": 95},
            "relative": {"grade": "A", "score": 70},
        }
    }
    row = {"slug": "new-leaf", "_versioned_scope": True, "formal_strength_components": None}
    result = rm._strength_read(None, row, None, old)["ownerSeededV0"]
    assert result["status"] == "UNAVAILABLE"
    assert result["absolute"] == {"score": None, "grade": None}
    assert result["relative"] == {"score": None, "grade": None}
    assert rm._strength_read(None, dict(row, _versioned_scope=False), None, old) == old


def test_segmented_runtime_scope_is_exact_and_fails_closed(monkeypatch):
    import base64
    import gzip
    import json
    from hashlib import sha256

    from topicpilot_api import topic_catalog_cutover_config as cfg

    for key in (
        "TOPICPILOT_CATALOG_SCOPE_FILE",
        "TOPICPILOT_CATALOG_SCOPE_SHA256",
        "TOPICPILOT_CATALOG_SCOPE_GZIP_COUNT",
    ):
        monkeypatch.delenv(key, raising=False)
    for i in range(1, 9):
        monkeypatch.delenv(f"TOPICPILOT_CATALOG_SCOPE_GZIP_{i:02}", raising=False)
    assert cfg.configured_scope() is None
    raw = json.dumps(
        dict(
            effective_from=CUT.isoformat(),
            labels=[
                dict(topic_id=x.topic_id, slug=x.slug, name=x.name, parent_id=x.parent_id)
                for x in SCOPE.labels
            ],
            memberships=SCOPE.memberships,
        )
    ).encode()
    encoded = base64.b64encode(gzip.compress(raw)).decode()
    monkeypatch.setenv("TOPICPILOT_CATALOG_SCOPE_SHA256", sha256(raw).hexdigest())
    monkeypatch.setenv("TOPICPILOT_CATALOG_SCOPE_GZIP_COUNT", "2")
    monkeypatch.setenv("TOPICPILOT_CATALOG_SCOPE_GZIP_01", encoded[:40])
    monkeypatch.setenv("TOPICPILOT_CATALOG_SCOPE_GZIP_02", encoded[40:])
    assert cfg.configured_scope().fingerprint() == SCOPE.fingerprint()
    monkeypatch.setenv("TOPICPILOT_CATALOG_SCOPE_GZIP_02", "")
    with pytest.raises(cfg.TopicCatalogUnavailable):
        cfg.configured_scope()
    monkeypatch.setenv("TOPICPILOT_CATALOG_SCOPE_GZIP_02", encoded[40:])
    monkeypatch.setenv("TOPICPILOT_CATALOG_SCOPE_SHA256", "0" * 64)
    with pytest.raises(cfg.TopicCatalogUnavailable):
        cfg.configured_scope()
    monkeypatch.setenv("TOPICPILOT_CATALOG_SCOPE_FILE", "duplicate.json")
    with pytest.raises(cfg.TopicCatalogUnavailable):
        cfg.configured_scope()
