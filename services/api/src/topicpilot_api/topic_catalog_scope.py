"""Versioned public catalog projection over materialized read-model rows.

This code never constructs an instrument, a membership or a score. The scope only
selects existing rows and applies display names. An incomplete projection fails
closed instead of quietly falling back to the old catalog.
"""

import hashlib
import json
from dataclasses import dataclass
from datetime import date
from functools import lru_cache
from typing import Any


class TopicCatalogUnavailable(RuntimeError):
    """The catalog read model or version authority is unavailable."""


class CatalogScopeMismatch(ValueError):
    """An internally selected catalog scope disagrees with the read model."""


@dataclass(frozen=True, slots=True)
class CatalogLabel:
    topic_id: str
    slug: str
    name: str
    parent_id: str | None = None


@dataclass(frozen=True, slots=True)
class CatalogDisplayScope:
    effective_from: date
    labels: tuple[CatalogLabel, ...]
    # Keys use canonical instrument IDs, not stock codes, to avoid market ambiguity.
    memberships: tuple[tuple[str, str, str], ...]

    def select(self, as_of: date) -> bool:
        return as_of >= self.effective_from

    def validated_authority(self) -> tuple[dict[str, CatalogLabel], dict[tuple[str, str], str]]:
        labels = {x.topic_id: x for x in self.labels}
        if not labels or len(labels) != len(self.labels):
            raise CatalogScopeMismatch("catalog scope has missing or repeated topic identities")
        if len({x.slug for x in self.labels}) != len(labels):
            raise CatalogScopeMismatch("catalog scope repeats a slug")
        expected_edges = {(x.topic_id, x.parent_id) for x in self.labels if x.parent_id is not None}
        if any(
            child == parent or parent not in labels or labels[parent].parent_id is not None
            for child, parent in expected_edges
        ):
            raise CatalogScopeMismatch("catalog scope has invalid parent identities")

        desired = {(topic, instrument): kind for topic, instrument, kind in self.memberships}
        if len(desired) != len(self.memberships) or any(
            topic not in labels
            or labels[topic].parent_id is None
            or kind not in {"PRIMARY", "SECONDARY"}
            for (topic, _), kind in desired.items()
        ):
            raise CatalogScopeMismatch("catalog scope has invalid membership keys")
        if {stock for _, stock in desired} != {
            stock for (_, stock), kind in desired.items() if kind == "PRIMARY"
        }:
            raise CatalogScopeMismatch("catalog scope stock missing a primary membership")

        return labels, desired

    def fingerprint(self) -> str:
        return _scope_fingerprint(self)

    def project(
        self, topics: list[Any], hierarchy: list[Any], members: list[Any]
    ) -> tuple[list[Any], list[Any], list[Any]]:
        labels, desired = self.validated_authority()
        expected_edges = {
            (x.topic_id, x.parent_id) for x in labels.values() if x.parent_id is not None
        }
        topic_rows = {}
        for row in topics:
            tid = str(row["topic_id"])
            if tid not in labels:
                continue
            if tid in topic_rows:
                raise CatalogScopeMismatch("catalog has overlapping topic versions")
            item = labels[tid]
            topic_rows[tid] = {**row, "name": item.name, "slug": item.slug}

        if topic_rows.keys() != labels.keys():
            raise CatalogScopeMismatch("catalog scope has unmaterialized topics")

        edges, edge_rows = set(), []
        for row in hierarchy:
            child, parent = str(row["child_topic_id"]), str(row["parent_topic_id"])
            key = (child, parent)
            if key not in expected_edges or row["relationship_type"] != "PARENT":
                continue
            if key in edges:
                raise CatalogScopeMismatch("catalog has overlapping parent versions")
            edges.add(key)
            edge_rows.append(
                {
                    **row,
                    "child_slug": labels[child].slug,
                    "child_name": labels[child].name,
                    "parent_slug": labels[parent].slug,
                    "parent_name": labels[parent].name,
                }
            )
        if edges != expected_edges:
            raise CatalogScopeMismatch("catalog scope has unmaterialized parent links")

        relation_rows = []
        seen = set()
        for row in members:
            key = (str(row["topic_id"]), str(row["instrument_id"]))
            if key not in desired:
                continue
            if key in seen or row["relation_type"] != desired[key]:
                raise CatalogScopeMismatch("catalog membership differs from its selected version")
            seen.add(key)
            relation_rows.append(row)
        if seen != desired.keys():
            raise CatalogScopeMismatch("catalog scope has unmaterialized memberships")
        return sorted(topic_rows.values(), key=lambda r: r["slug"]), edge_rows, relation_rows


@lru_cache(maxsize=4)
def _scope_fingerprint(self: CatalogDisplayScope) -> str:
    self.validated_authority()
    canonical = json.dumps(
        [
            self.effective_from.isoformat(),
            sorted((x.topic_id, x.slug, x.name, x.parent_id) for x in self.labels),
            sorted(self.memberships),
        ],
        ensure_ascii=False,
        separators=(",", ":"),
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()
