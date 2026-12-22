"""Opt-in, immutable scope shared by catalog and formal publication."""

from __future__ import annotations

import base64
import gzip
import io
import json
import os
import re
import zlib
from datetime import date
from functools import lru_cache
from hashlib import sha256
from pathlib import Path
from uuid import UUID

from .topic_catalog_scope import CatalogDisplayScope, CatalogLabel, TopicCatalogUnavailable


@lru_cache(maxsize=2)
def _load_scope(path: str, expected_sha: str) -> CatalogDisplayScope:
    if not re.fullmatch(r"[0-9a-f]{64}", expected_sha):
        raise ValueError("scope digest is required")
    with Path(path).open("rb") as stream:
        raw = stream.read(2 * 1024 * 1024 + 1)
    if len(raw) > 2 * 1024 * 1024 or sha256(raw).hexdigest() != expected_sha:
        raise ValueError("scope package digest mismatch")
    return _parse_scope(raw, expected_sha)


@lru_cache(maxsize=2)
def _parse_scope(raw: bytes, expected_sha: str) -> CatalogDisplayScope:
    if (
        not re.fullmatch(r"[0-9a-f]{64}", expected_sha)
        or len(raw) > 2 * 1024 * 1024
        or sha256(raw).hexdigest() != expected_sha
    ):
        raise ValueError("scope package digest mismatch")
    payload = json.loads(raw)
    if set(payload) != {"effective_from", "labels", "memberships"}:
        raise ValueError("scope shape mismatch")
    labels = tuple(
        CatalogLabel(
            topic_id=str(UUID(row["topic_id"])),
            slug=row["slug"],
            name=row["name"],
            parent_id=str(UUID(row["parent_id"])) if row["parent_id"] is not None else None,
        )
        for row in payload["labels"]
    )
    if not labels or any(
        not (
            isinstance(label.slug, str)
            and label.slug.strip()
            and len(label.slug) <= 128
            and isinstance(label.name, str)
            and label.name.strip()
            and len(label.name) <= 160
        )
        for label in labels
    ):
        raise ValueError("scope labels are incomplete")
    memberships = tuple(
        (str(UUID(topic)), str(UUID(stock)), kind) for topic, stock, kind in payload["memberships"]
    )
    if not memberships:
        raise ValueError("scope memberships are empty")
    scope = CatalogDisplayScope(date.fromisoformat(payload["effective_from"]), labels, memberships)
    scope.validated_authority()
    return scope


@lru_cache(maxsize=2)
def _load_encoded_scope(parts: tuple[str, ...], expected_sha: str) -> CatalogDisplayScope:
    # Bounded transport for existing runtime environment variables. No research or credentials.
    if not parts or not all(0 < len(part) <= 20_000 for part in parts):
        raise ValueError("scope transport segment missing or too large")
    compressed = base64.b64decode("".join(parts), validate=True)
    with gzip.GzipFile(fileobj=io.BytesIO(compressed), mode="rb") as stream:
        raw = stream.read(2 * 1024 * 1024 + 1)
    return _parse_scope(raw, expected_sha)


def configured_scope() -> CatalogDisplayScope | None:
    path = os.getenv("TOPICPILOT_CATALOG_SCOPE_FILE", "")
    digest = os.getenv("TOPICPILOT_CATALOG_SCOPE_SHA256", "")
    parts = tuple(os.getenv(f"TOPICPILOT_CATALOG_SCOPE_GZIP_{i:02}", "") for i in range(1, 9))
    count = os.getenv("TOPICPILOT_CATALOG_SCOPE_GZIP_COUNT", "")
    if not path and not digest and not count and not any(parts):
        return None
    try:
        if path:
            if count or any(parts):
                raise ValueError("ambiguous catalog scope transport")
            return _load_scope(path, digest)
        if not count.isdigit() or not 1 <= int(count) <= len(parts):
            raise ValueError("invalid catalog scope segment count")
        n = int(count)
        if any(parts[n:]):
            raise ValueError("unexpected catalog scope segment")
        return _load_encoded_scope(parts[:n], digest)
    except (
        OSError,
        EOFError,
        zlib.error,
        ValueError,
        TypeError,
        KeyError,
        AttributeError,
        IndexError,
    ) as exc:
        raise TopicCatalogUnavailable("Configured catalog version cannot be verified") from exc


def active_scope_for_date(as_of: date) -> CatalogDisplayScope | None:
    scope = configured_scope()
    return scope if scope is not None and scope.select(as_of) else None


def exact_scoped_leaves(leaves, as_of: date):
    scope = active_scope_for_date(as_of)
    if scope is None:
        return leaves
    labels, _ = scope.validated_authority()
    expected = {tid for tid, label in labels.items() if label.parent_id is not None}
    selected = [row for row in leaves if str(row.id) in expected]
    if {str(row.id) for row in selected} != expected:
        raise TopicCatalogUnavailable("Formal scoped leaf identities are not materialized")
    return selected


def scoped_snapshot_rows(rows, as_of: date):
    scope = active_scope_for_date(as_of)
    if scope is None:
        return rows
    labels, _ = scope.validated_authority()
    expected = {tid for tid, label in labels.items() if label.parent_id is not None}
    fingerprint = scope.fingerprint()
    return [
        row
        for row in rows
        if str(row.topic_id) in expected
        and (row.metadata_payload or {}).get("catalogScopeFingerprint") == fingerprint
    ]
