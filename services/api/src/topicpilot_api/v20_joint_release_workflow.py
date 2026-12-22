"""Protected joint release CLI. No external data is loaded from the repository."""

from __future__ import annotations

import hashlib
import json
import os
import re
import subprocess
import sys
from datetime import date, datetime
from pathlib import Path
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

import certifi
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import OperationalError

from .reference_data.bootstrap import canonical_instrument_id
from .stock_master_batch_preflight import _read_verified_master
from .topic_catalog_cutover import role_evidence
from .topic_catalog_release_plan import _fingerprint
from .v20_joint_release import _inventory, apply_joint_release, joint_release_seal
from .v20_public_projection_release import validate_research_draft
from .v20_score_projection import baseline_digest, read_score_baseline, validate_score_plan


def validate_maintenance_environment(environment, branches, main_ref, revision):
    """Verify the existing environment reviewer gate and exact main branch policy."""
    policy = environment.get("deployment_branch_policy") or {}
    reviewers = [
        row
        for row in environment.get("protection_rules", [])
        if row.get("type") == "required_reviewers" and row.get("reviewers")
    ]
    policies = branches.get("branch_policies", [])
    if (
        environment.get("name") != "production-db-maintenance"
        or not reviewers
        or policy.get("custom_branch_policies") is not True
        or branches.get("total_count") != 1
        or len(policies) != 1
        or policies[0].get("name") != "main"
        or policies[0].get("type") != "branch"
        or main_ref.get("object", {}).get("sha") != revision
    ):
        raise ValueError("MAINTENANCE_ENVIRONMENT_PROTECTION_REQUIRED")


def verify_maintenance_environment(env):
    """Read GitHub's current protection settings without reading any secret values."""
    if (
        env.get("GITHUB_ACTIONS") != "true"
        or env.get("GITHUB_REF") != "refs/heads/main"
        or env.get("GITHUB_EVENT_NAME") != "workflow_dispatch"
        or env.get("GITHUB_REPOSITORY") != "Xiezhou0828/topicpilot-platform"
    ):
        raise ValueError("PROTECTED_MAIN_DISPATCH_REQUIRED")
    sha = env["GITHUB_SHA"]
    if not re.fullmatch(r"[0-9a-f]{40}", sha) or sha != env["APPROVED_REVISION"]:
        raise ValueError("REVISION_MISMATCH")
    stem = "https://api.github.com/repos/Xiezhou0828/topicpilot-platform"
    headers = {
        "Authorization": f"Bearer {env['GH_TOKEN']}",
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
    }

    def get(path):
        with urlopen(Request(stem + path, headers=headers), timeout=15) as response:
            return json.load(response)

    prefix = "/environments/production-db-maintenance"
    validate_maintenance_environment(
        get(prefix), get(prefix + "/deployment-branch-policies"), get("/git/ref/heads/main"), sha
    )
    return {"status": "PROTECTED_ENVIRONMENT_VERIFIED", "revision": sha}


def approved_inputs(folder: Path, expected_plan_sha: str):
    raw = (folder / "plan.json").read_bytes()
    if hashlib.sha256(raw).hexdigest() != expected_plan_sha:
        raise ValueError("JOINT_PLAN_HASH_MISMATCH")
    plan = json.loads(raw)
    day = date.fromisoformat(plan["effectiveDate"])
    hashes = plan["hashes"]
    expected = {
        "master_sha",
        "catalog_sha",
        "role_sha",
        "research_sha",
        "score_sha",
        "before_sha",
        "after_master_sha",
    }
    if set(hashes) != expected or any(
        not re.fullmatch(r"[0-9a-f]{64}", x) for x in hashes.values()
    ):
        raise ValueError("JOINT_PLAN_HASH_FORMAT")
    seal = joint_release_seal(**hashes, effective=day)
    if plan["status"] != "DRAFT_NOT_AUTHORIZED" or plan["jointSeal"] != seal:
        raise ValueError("JOINT_PLAN_INVALID")
    cat, role, research = folder / "catalog.json", folder / "roles.json", folder / "research.json"
    if hashlib.sha256(cat.read_bytes()).hexdigest() != hashes["catalog_sha"]:
        raise ValueError("CATALOG_CANDIDATE_DIGEST_MISMATCH")
    candidate = json.loads(cat.read_bytes())
    role_evidence(candidate, role.read_bytes(), hashes["catalog_sha"], day, hashes["role_sha"])
    validate_research_draft(
        research.read_bytes(), hashes["research_sha"], hashes["catalog_sha"], candidate
    )
    validate_score_plan(
        (folder / "score.json").read_bytes(),
        hashes["score_sha"],
        candidate,
        candidate_sha=hashes["catalog_sha"],
        role_sha=hashes["role_sha"],
        effective=day,
    )
    _, rows, reference = _read_verified_master(folder / "master", hashes["master_sha"])
    if day < reference:
        raise ValueError("EFFECTIVE_DATE_PRECEDES_SOURCE")
    return plan, day, seal, hashes, candidate, rows


def verified_database_url(env):
    """Accept only equivalent Neon URL spellings; force direct, verified TLS."""
    raw = env.get("DATABASE_URL")
    host, database, role = (
        env.get(k) for k in ("EXPECTED_HOST", "EXPECTED_DATABASE", "EXPECTED_ROLE")
    )
    if not raw or not all((host, database, role)):
        raise ValueError("DATABASE_TARGET_NOT_CONFIGURED")
    # The protected variables name the canonical, direct Neon compute.
    if not re.fullmatch(r"ep-[a-z0-9-]+\.[a-z0-9.-]+\.neon\.tech", host):
        raise ValueError("DATABASE_EXPECTED_HOST_INVALID")
    endpoint, suffix = host.split(".", 1)
    if endpoint.endswith("-pooler"):
        raise ValueError("DATABASE_EXPECTED_HOST_INVALID")
    try:
        url = make_url(raw)
    except Exception:
        raise ValueError("DATABASE_URL_FORMAT_INVALID") from None
    if url.drivername not in ("postgres", "postgresql", "postgresql+psycopg"):
        raise ValueError("DATABASE_DRIVER_MISMATCH")
    if url.host not in (host, f"{endpoint}-pooler.{suffix}"):
        raise ValueError("DATABASE_HOST_MISMATCH")
    if url.database != database:
        raise ValueError("DATABASE_NAME_MISMATCH")
    if url.username != role or not url.password:
        raise ValueError("DATABASE_ROLE_OR_CREDENTIAL_MISMATCH")
    if url.port not in (None, 5432):
        raise ValueError("DATABASE_PORT_MISMATCH")
    # Do not let connection-query parameters override the validated target or TLS.
    if set(url.query) - {"sslmode", "sslrootcert", "channel_binding"}:
        raise ValueError("DATABASE_QUERY_PARAMETERS_UNEXPECTED")
    if any(not isinstance(value, str) for value in url.query.values()):
        raise ValueError("DATABASE_QUERY_PARAMETERS_UNEXPECTED")
    if url.query.get("sslmode") not in (None, "require", "verify-ca", "verify-full"):
        raise ValueError("DATABASE_TLS_MODE_UNEXPECTED")
    if url.query.get("sslrootcert") not in (None, "system"):
        raise ValueError("DATABASE_TLS_ROOT_UNEXPECTED")
    if url.query.get("channel_binding") not in (None, "prefer", "require"):
        raise ValueError("DATABASE_CHANNEL_BINDING_UNEXPECTED")
    query = {"sslmode": "verify-full", "sslrootcert": certifi.where()}
    if url.query.get("channel_binding") is not None:
        query["channel_binding"] = url.query["channel_binding"]
    # No passwords or endpoints in diagnostics. The role/database/compute must match.
    print(
        json.dumps(
            {
                "status": "DATABASE_TARGET_VERIFIED_LOCAL",
                "normalizedDriver": url.drivername != "postgresql+psycopg",
                "normalizedPooler": url.host != host,
                "tlsMode": "verify-full",
                "trustRoot": "certifi",
            }
        )
    )
    return url.set(drivername="postgresql+psycopg", host=host, query=query)


def run(env):
    if (
        env.get("GITHUB_ACTIONS") != "true"
        or env.get("GITHUB_REF") != "refs/heads/main"
        or env.get("TOPICPILOT_PROTECTED_ENVIRONMENT_VERIFIED") != env.get("GITHUB_SHA")
        or env.get("GITHUB_EVENT_NAME") != "workflow_dispatch"
    ):
        raise ValueError("PROTECTED_MAIN_DISPATCH_REQUIRED")
    sha = env["GITHUB_SHA"]
    if not re.fullmatch(r"[0-9a-f]{40}", sha) or sha != env["APPROVED_REVISION"]:
        raise ValueError("REVISION_MISMATCH")
    folder = Path(env["JOINT_PACKET_DIR"])
    _plan, day, seal, hashes, _candidate, rows = approved_inputs(folder, env["PLAN_SHA256"])
    today = datetime.now(ZoneInfo("Asia/Taipei")).date()
    if day <= today:
        raise ValueError("FUTURE_EFFECTIVE_DATE_REQUIRED")
    mode = env["MODE"]
    if mode not in ("dry-run", "apply"):
        raise ValueError("UNKNOWN_MODE")
    if mode == "apply" and env.get("CONFIRMATION") != f"APPLY JOINT V20 {seal} {sha}":
        raise ValueError("EXACT_JOINT_APPROVAL_REQUIRED")
    url = verified_database_url(env)
    database, role = env["EXPECTED_DATABASE"], env["EXPECTED_ROLE"]
    engine = create_engine(url, connect_args={"connect_timeout": 10})

    def guard(conn):
        actual = conn.exec_driver_sql("SELECT current_database(), current_user").one()
        if tuple(actual) != (database, role):
            raise ValueError("DATABASE_IDENTITY_MISMATCH")

    try:
        with engine.connect() as conn, conn.begin():
            conn.exec_driver_sql("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
            conn.exec_driver_sql("SET LOCAL statement_timeout = '20s'")
            guard(conn)
            if conn.exec_driver_sql("SHOW transaction_read_only").scalar_one() != "on":
                raise ValueError("READ_ONLY_REQUIRED")
            head = conn.exec_driver_sql(
                "SELECT version_num FROM public.alembic_version"
            ).scalar_one()
            if head not in ("0052_company_research_publications", "0053_v20_topic_research"):
                raise ValueError("MIGRATION_HEAD_MISMATCH")
            plan_score = json.loads((folder / "score.json").read_bytes())
            projections, members = read_score_baseline(conn, today)
            if baseline_digest(projections, members) != plan_score["baselineSha256"]:
                raise ValueError("SCORE_BASELINE_CHANGED")
            current = _inventory(conn)
            if _fingerprint(current) != hashes["before_sha"]:
                raise ValueError("JOINT_BASELINE_CHANGED")
            markets = {str(x["code"]): str(x["id"]) for x in current["markets"]}
            keys = {(str(x["market_id"]), x["instrument_code"]) for x in current["instruments"]}
            ids = {str(x["id"]) for x in current["instruments"]}
            for row in rows:
                key = (markets[row["market"]], row["code"])
                iid = str(canonical_instrument_id(row["market"], row["code"]))
                if key in keys or iid in ids:
                    raise ValueError("MASTER_IDENTITY_CONFLICT")
                keys.add(key)
                ids.add(iid)
                current["instruments"].append(
                    dict(
                        id=iid,
                        market_id=key[0],
                        instrument_code=key[1],
                        instrument_type="EQUITY",
                        is_active=True,
                        valid_from=day,
                        valid_to=None,
                    )
                )
            if _fingerprint(current) != hashes["after_master_sha"]:
                raise ValueError("JOINT_STOCK_PREDICTED_BASELINE_MISMATCH")
            conflicts = conn.execute(
                text(
                    "SELECT count(*) FROM topicpilot.security_identities WHERE "
                    "identifier_namespace='ISIN' AND identifier_value=ANY(:isins)"
                ),
                dict(isins=[r["ISIN"] for r in rows]),
            ).scalar_one()
            if conflicts:
                raise ValueError("MASTER_ISIN_CONFLICT")
        if mode == "dry-run":
            return dict(status="JOINT_DRY_RUN_ONLY", head=head, seal=seal, revision=sha)
        if head != "0053_v20_topic_research":
            raise ValueError("APPEND_ONLY_MIGRATION_REQUIRED")
        result = apply_joint_release(
            engine,
            master_folder=folder / "master",
            catalog_file=folder / "catalog.json",
            role_file=folder / "roles.json",
            research_file=folder / "research.json",
            score_file=folder / "score.json",
            effective=day,
            owner_confirmation=f"APPLY JOINT V20 {seal}",
            verify_connection=guard,
            **hashes,
        )
        catalog = result["catalog"]
        return dict(
            status=result["status"],
            seal=seal,
            revision=sha,
            stockMaster=result["stockMaster"]["masterRows"],
            roles=catalog["roleAuthoritiesVerified"],
            topics=catalog["topicsInserted"],
            score=result["score"],
            research=result["research"],
        )
    finally:
        engine.dispose()


def run_approved_migration(env):
    """Use the exact verified connection for the separately approved migration."""
    if env.get("MODE") != "apply":
        raise ValueError("APPLY_MODE_REQUIRED")
    _plan, _day, seal, _hashes, _candidate, _rows = approved_inputs(
        Path(env["JOINT_PACKET_DIR"]), env["PLAN_SHA256"]
    )
    sha = env["GITHUB_SHA"]
    if env.get("CONFIRMATION") != f"APPLY JOINT V20 {seal} {sha}":
        raise ValueError("EXACT_JOINT_APPROVAL_REQUIRED")
    # Repeat the full read-only preflight immediately before schema mutation.
    run({**env, "MODE": "dry-run"})
    url = verified_database_url(env).render_as_string(hide_password=False)
    child_env = {**env, "DATABASE_URL": url, "MIGRATION_DATABASE_URL": url}
    result = subprocess.run(
        [
            sys.executable,
            "-m",
            "alembic",
            "-c",
            "services/api/alembic.ini",
            "upgrade",
            "0053_v20_topic_research",
        ],
        env=child_env,
        capture_output=True,
        timeout=180,
        check=False,
    )
    if result.returncode:
        raise ValueError("APPEND_ONLY_MIGRATION_FAILED")
    return {"status": "APPEND_ONLY_MIGRATION_COMPLETED", "revision": sha}


def operational_error_code(error):
    """Return only fixed diagnostic categories, never the raw driver error or URL."""
    original = getattr(error, "orig", error)
    sqlstate = getattr(original, "sqlstate", None)
    message = str(original).lower()
    if sqlstate in ("28P01", "28000") or "password authentication failed" in message:
        return "DATABASE_AUTHENTICATION_FAILED"
    if "channel binding" in message:
        return "DATABASE_CHANNEL_BINDING_FAILED"
    if any(
        marker in message
        for marker in (
            "certificate verify failed",
            "root certificate file",
            "does not match host name",
            "ssl error",
            "tls error",
        )
    ):
        return "DATABASE_TLS_VERIFICATION_FAILED"
    if any(
        marker in message
        for marker in (
            "timeout",
            "connection refused",
            "could not translate host name",
            "network is unreachable",
            "connection reset",
        )
    ):
        return "DATABASE_NETWORK_FAILED"
    return "DATABASE_OPERATIONAL_ERROR"


def main():
    try:
        if sys.argv[1:] == ["--verify-environment"]:
            result = verify_maintenance_environment(dict(os.environ))
        elif sys.argv[1:] == ["--migrate-approved"]:
            result = run_approved_migration(dict(os.environ))
        elif not sys.argv[1:]:
            result = run(dict(os.environ))
        else:
            raise ValueError("UNKNOWN_MODE")
    except OperationalError as e:
        print(
            json.dumps({"status": "BLOCKED", "reason": operational_error_code(e)}), file=sys.stderr
        )
        return 1
    except Exception as e:
        code = (
            str(e)
            if type(e) is ValueError and re.fullmatch(r"[A-Z_]+", str(e))
            else type(e).__name__
        )
        print(json.dumps({"status": "BLOCKED", "reason": code}), file=sys.stderr)
        return 1
    print(json.dumps(result, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
