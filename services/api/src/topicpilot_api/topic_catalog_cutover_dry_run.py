"""Protected dry-run for the topic-catalog release; cannot write Production."""

from __future__ import annotations

import base64
import json
import os
import re
import sys
import zlib
from datetime import date, datetime
from hashlib import sha256
from zoneinfo import ZoneInfo

from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url

from .topic_catalog_cutover import build_cutover
from .topic_catalog_release_plan import _STATEMENTS


def decode_review(parts: list[str], digest: str) -> dict:
    if not re.fullmatch(r"[0-9a-f]{64}", digest):
        raise ValueError("CANDIDATE_DIGEST_FORMAT")
    if not parts[0] or any(len(part) > 48 * 1024 for part in parts):
        raise ValueError("PROTECTED_PACKET_REQUIRED")
    # Each fragment belongs to the same base64 representation, in order.
    stream = zlib.decompressobj()
    raw = stream.decompress(base64.b64decode("".join(parts), validate=True), 2 * 1024 * 1024)
    if not stream.eof or stream.unused_data or stream.unconsumed_tail:
        raise ValueError("INVALID_COMPRESSED_PACKET")
    if sha256(raw).hexdigest() != digest:
        raise ValueError("CATALOG_CANDIDATE_DIGEST_MISMATCH")
    return json.loads(raw.decode("utf-8-sig"))


def public_summary(candidate, inventory, effective, digest):
    changes = build_cutover(candidate, inventory, effective, "dry-run")
    scope = changes["scope"]
    canonical = json.dumps(scope, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return {
        "status": "CATALOG_DRY_RUN_ONLY",
        "productionWriteAuthorized": False,
        "catalogCandidateSha256": digest,
        "inventorySha256": changes["inventorySha256"],
        "scopeSha256": sha256(canonical.encode()).hexdigest(),
        "effectiveDate": effective.isoformat(),
        "topicCount": len(scope["labels"]),
        "relationshipCount": len(scope["memberships"]),
        "existingRolesPreserved": changes["preservedExistingRoles"],
        "operations": {
            key: len(changes[key])
            for key in ("topics", "parentAdds", "relationAdds", "parentCloses", "relationCloses")
        },
    }


def execute(args: dict[str, str], today: date) -> dict:
    if (
        args.get("GITHUB_ACTIONS") != "true"
        or args.get("GITHUB_REF") != "refs/heads/main"
        or args.get("GITHUB_EVENT_NAME") != "workflow_dispatch"
        or args.get("GITHUB_REF_PROTECTED") != "true"
    ):
        raise ValueError("PROTECTED_MAIN_DISPATCH_REQUIRED")
    effective = date.fromisoformat(args["EFFECTIVE_DATE"])
    if effective <= today:
        raise ValueError("FUTURE_CATALOG_EFFECTIVE_DATE_REQUIRED")
    digest = args["CANDIDATE_SHA256"]
    candidate = decode_review([args.get(f"PACKET_{i}", "") for i in range(1, 5)], digest)
    url = make_url(args["CATALOG_DATABASE_URL"])
    host, database, role = (
        args[x] for x in ("EXPECTED_HOST", "EXPECTED_DATABASE", "EXPECTED_ROLE")
    )
    if (
        not all((host, database, role))
        or url.drivername != "postgresql+psycopg"
        or (url.host, url.database, url.username) != (host, database, role)
        or url.query.get("sslmode") != "verify-full"
        or set(url.query) != {"sslmode"}
        or url.port not in {None, 5432}
    ):
        raise ValueError("DATABASE_TARGET_MISMATCH")
    engine = create_engine(url, connect_args={"connect_timeout": 10})
    try:
        with engine.connect() as conn, conn.begin():
            conn.exec_driver_sql("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
            conn.exec_driver_sql("SET LOCAL statement_timeout = '20s'")
            check = conn.exec_driver_sql(
                "SELECT current_database(), current_user, current_setting('transaction_read_only')"
            ).one()
            if tuple(check) != (database, role, "on"):
                raise ValueError("DATABASE_IDENTITY_OR_MODE_MISMATCH")
            heads = list(
                conn.exec_driver_sql("SELECT version_num FROM public.alembic_version").scalars()
            )
            if heads not in (["0052_company_research_publications"], ["0053_v20_topic_research"]):
                raise ValueError("MIGRATION_HEAD_MISMATCH")
            inventory = {
                key: [dict(row) for row in conn.execute(text(sql)).mappings()]
                for key, sql in _STATEMENTS.items()
            }
            result = public_summary(candidate, inventory, effective, digest)
    finally:
        engine.dispose()
    return {**result, "sourceRevision": args["GITHUB_SHA"]}


def main() -> int:
    try:
        result = execute(dict(os.environ), today=datetime.now(ZoneInfo("Asia/Taipei")).date())
    except Exception as exc:
        # Never emit private packet data, SQL parameters or connection details.
        code = (
            str(exc)
            if type(exc) is ValueError and re.fullmatch(r"[A-Z_]+", str(exc))
            else type(exc).__name__
        )
        print(json.dumps({"status": "BLOCKED", "reason": code}), file=sys.stderr)
        return 1
    print(json.dumps(result, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
