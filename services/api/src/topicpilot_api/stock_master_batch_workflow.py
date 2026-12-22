"""Protected GitHub entry point for the insert-only stock-master stage."""

from __future__ import annotations

import base64
import json
import os
import re
import sys
import tempfile
import zlib
from datetime import date, datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url

from .stock_master_batch_inventory_sql import inventory_query
from .stock_master_batch_release import apply_sealed_plan, release_plan

FILES = {"manifest.json", "stock-master-review.csv", "readback.json", "plan.json"}
MUTATIONS = ("INSERT", "UPDATE", "DELETE", "TRUNCATE", "TRIGGER", "REFERENCES", "MAINTAIN")
LOCK_TABLES = {"markets", "instruments", "security_identities"}
INSERT_TABLES = {"instruments", "security_identities"}


def pack_packet(folder: Path, readback_file: Path, plan_file: Path) -> str:
    """Package local input bytes for staging in a Protected Environment secret."""
    paths = {
        "manifest.json": folder / "manifest.json",
        "stock-master-review.csv": folder / "stock-master-review.csv",
        "readback.json": readback_file,
        "plan.json": plan_file,
    }
    contents = {name: base64.b64encode(path.read_bytes()).decode() for name, path in paths.items()}
    payload = json.dumps(contents, separators=(",", ":")).encode()
    if len(payload) >= 1024 * 1024:
        raise ValueError("PACKET_SIZE")
    encoded = base64.b64encode(zlib.compress(payload, level=9)).decode()
    if len(encoded) > 48 * 1024:
        raise ValueError("PACKET_SIZE")
    return encoded


def unpack_packet(encoded: str, folder: Path) -> dict:
    if not encoded or len(encoded) > 48 * 1024:
        raise ValueError("PACKET_SIZE")
    decoder = zlib.decompressobj()
    unpacked = decoder.decompress(base64.b64decode(encoded, validate=True), 1024 * 1024)
    if not decoder.eof or decoder.unused_data or decoder.unconsumed_tail:
        raise ValueError("INVALID_COMPRESSED_PACKET")
    files = json.loads(unpacked)
    if not isinstance(files, dict) or set(files) != FILES:
        raise ValueError("INVALID_PACKET_FILES")
    for name, payload in files.items():
        (folder / name).write_bytes(base64.b64decode(payload, validate=True))
    return json.loads((folder / "plan.json").read_bytes())


def verify_role(conn, database: str, role: str, head: str) -> None:
    row = conn.execute(
        text("""
        SELECT current_database(), current_user, session_user, rolcanlogin, rolsuper,
               rolcreatedb, rolcreaterole, rolreplication, rolbypassrls, rolinherit,
               EXISTS (SELECT 1 FROM pg_auth_members WHERE member = pg_roles.oid)
        FROM pg_roles WHERE rolname = current_user
    """)
    ).one()
    if tuple(row) != (database, role, role, True, False, False, False, False, False, False, False):
        raise ValueError("UNEXPECTED_OR_OVERPRIVILEGED_DATABASE_ROLE")
    if int(conn.exec_driver_sql("SHOW server_version_num").scalar_one()) < 170000:
        raise ValueError("MAINTAIN_ROLE_CONTRACT_REQUIRES_POSTGRES_17")
    if conn.execute(
        text("""
        SELECT has_database_privilege(current_user, current_database(), 'CREATE') OR
          EXISTS (SELECT 1 FROM pg_namespace
                  WHERE nspname NOT LIKE 'pg_%' AND nspname <> 'information_schema'
                    AND has_schema_privilege(current_user, oid, 'CREATE'))
    """)
    ).scalar_one():
        raise ValueError("ROLE_HAS_CREATE_PRIVILEGE")
    if list(conn.exec_driver_sql("SELECT version_num FROM public.alembic_version").scalars()) != [
        head
    ]:
        raise ValueError("MIGRATION_HEAD_MISMATCH")
    rows = conn.execute(
        text("""
        SELECT n.nspname, c.relname, p.privilege
        FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        CROSS JOIN unnest(CAST(:privileges AS text[])) AS p(privilege)
        WHERE n.nspname NOT LIKE 'pg_%' AND n.nspname <> 'information_schema'
          AND c.relkind IN ('r','p','v','m','f')
          AND has_table_privilege(current_user, c.oid, p.privilege)
    """),
        {"privileges": list(MUTATIONS)},
    ).all()
    expected = {("topicpilot", t, "MAINTAIN") for t in LOCK_TABLES} | {
        ("topicpilot", t, "INSERT") for t in INSERT_TABLES
    }
    if set(map(tuple, rows)) != expected:
        raise ValueError("DATABASE_WRITE_OR_LOCK_PRIVILEGES_MISMATCH")


def execute(args: dict[str, str], *, now: datetime) -> dict:
    if (
        args.get("GITHUB_ACTIONS") != "true"
        or args.get("GITHUB_REF") != "refs/heads/main"
        or args.get("GITHUB_EVENT_NAME") != "workflow_dispatch"
        or args.get("GITHUB_REF_PROTECTED") != "true"
    ):
        raise ValueError("PROTECTED_MAIN_DISPATCH_REQUIRED")
    mode = args.get("BATCH_MODE")
    if mode not in {"dry-run", "apply"}:
        raise ValueError("INVALID_MODE")
    revision = args["GITHUB_SHA"]
    wanted = args["REQUESTED_PLAN_SHA256"]
    if not re.fullmatch(r"[0-9a-f]{64}", wanted):
        raise ValueError("PLAN_DIGEST_FORMAT")
    with tempfile.TemporaryDirectory(prefix="topicpilot-stock-master-batch-") as temp:
        folder = Path(temp)
        plan = unpack_packet(args["BATCH_PACKET_B64"], folder)
        readback = folder / "readback.json"
        actual = release_plan(
            folder,
            plan["manifestSha256"],
            readback,
            date.fromisoformat(plan["releaseEffectiveDate"]),
            revision,
            now=now,
        )
        if actual != plan or actual["planSha256"] != wanted:
            raise ValueError("SEALED_PLAN_MISMATCH")
        confirmation = args.get("BATCH_CONFIRMATION", "")
        if mode == "apply" and confirmation != plan["requiredOwnerConfirmation"]:
            raise ValueError("EXACT_OWNER_CONFIRMATION_REQUIRED")
        url = make_url(args["BATCH_DATABASE_URL"])
        host, database, role = (
            args[x] for x in ("EXPECTED_HOST", "EXPECTED_DATABASE", "EXPECTED_ROLE")
        )
        if (
            not all((host, database, role))
            or url.drivername != "postgresql+psycopg"
            or url.host != host
            or url.database != database
            or url.username != role
            or url.query.get("sslmode") != "verify-full"
            or set(url.query) != {"sslmode"}
            or url.port not in {None, 5432}
        ):
            raise ValueError("DATABASE_TARGET_MISMATCH")
        engine = create_engine(url, connect_args={"connect_timeout": 10})
        try:

            def guard(conn):
                verify_role(conn, database, role, plan["schemaHead"])

            if mode == "apply":
                result = apply_sealed_plan(
                    engine,
                    folder,
                    readback,
                    plan,
                    checked_out_revision=revision,
                    owner_confirmation=confirmation,
                    now=now,
                    verify_connection=guard,
                )
            else:
                with engine.connect() as conn, conn.begin():
                    conn.exec_driver_sql(
                        "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY"
                    )
                    conn.exec_driver_sql("SET LOCAL statement_timeout = '20s'")
                    guard(conn)
                    sql = inventory_query(folder, plan["manifestSha256"])
                    select = sql[sql.index("WITH candidate") : sql.rindex("ROLLBACK;")].strip()
                    checked = conn.exec_driver_sql(select).scalar_one()
                    if (
                        checked["readOnly"] is not True
                        or checked["conflicts"] != 0
                        or checked["marketMissing"] != 0
                        or checked["observedRows"] != plan["rows"]
                    ):
                        raise ValueError("LIVE_CHECK_FAILED")
                result = {"status": "DRY_RUN_PASSED", "rows": plan["rows"]}
            return {**result, "planSha256": wanted, "mode": mode}
        finally:
            engine.dispose()


def main() -> int:
    try:
        result = execute(dict(os.environ), now=datetime.now(ZoneInfo("Asia/Taipei")))
    except Exception as exc:
        # SQL, parameters and credential details never go into Actions logs.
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
