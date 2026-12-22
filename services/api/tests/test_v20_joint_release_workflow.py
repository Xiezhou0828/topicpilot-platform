from copy import deepcopy

import certifi
import pytest

from topicpilot_api import v20_joint_release_workflow as workflow
from topicpilot_api.v20_joint_release_workflow import run, validate_maintenance_environment

SHA = "a" * 40


def valid_config():
    return (
        {
            "name": "production-db-maintenance",
            "deployment_branch_policy": {"custom_branch_policies": True},
            "protection_rules": [{"type": "required_reviewers", "reviewers": [{"id": 1}]}],
        },
        {"total_count": 1, "branch_policies": [{"name": "main", "type": "branch"}]},
        {"object": {"sha": SHA}},
    )


def test_existing_protected_environment_is_valid():
    validate_maintenance_environment(*valid_config(), SHA)


@pytest.mark.parametrize(
    "case", ["no_reviewers", "no_policy", "extra_branch", "wrong_branch", "tag", "stale_sha"]
)
def test_environment_guard_fails_closed(case):
    env, branches, ref = deepcopy(valid_config())
    if case == "no_reviewers":
        env["protection_rules"][0]["reviewers"] = []
    elif case == "no_policy":
        env["deployment_branch_policy"] = None
    elif case == "extra_branch":
        branches["branch_policies"].append({"name": "feature", "type": "branch"})
        branches["total_count"] = 2
    elif case == "wrong_branch":
        branches["branch_policies"][0]["name"] = "*"
    elif case == "tag":
        branches["branch_policies"][0]["type"] = "tag"
    else:
        ref["object"]["sha"] = "b" * 40
    with pytest.raises(ValueError, match="MAINTENANCE_ENVIRONMENT_PROTECTION_REQUIRED"):
        validate_maintenance_environment(env, branches, ref, SHA)


@pytest.mark.parametrize("marker", [None, "b" * 40])
def test_preflight_cannot_connect_without_verified_environment(marker):
    env = {
        "GITHUB_ACTIONS": "true",
        "GITHUB_REF": "refs/heads/main",
        "GITHUB_EVENT_NAME": "workflow_dispatch",
        "GITHUB_SHA": SHA,
        "APPROVED_REVISION": SHA,
    }
    if marker is not None:
        env["TOPICPILOT_PROTECTED_ENVIRONMENT_VERIFIED"] = marker
    with pytest.raises(ValueError, match="PROTECTED_MAIN_DISPATCH_REQUIRED"):
        run(env)


HOST = "ep-example-123.c-3.ap-southeast-1.aws.neon.tech"
POOLER = HOST.replace("ep-example-123.", "ep-example-123-pooler.")


def connection_env(url):
    return {
        "DATABASE_URL": url,
        "EXPECTED_HOST": HOST,
        "EXPECTED_DATABASE": "testdb",
        "EXPECTED_ROLE": "test_owner",
    }


@pytest.mark.parametrize(
    "scheme,host,tls",
    [
        ("postgresql", POOLER, "require"),
        ("postgresql+psycopg", HOST, "verify-full"),
        ("postgres", HOST, "verify-ca"),
    ],
)
def test_equivalent_neon_format_is_verified_and_tls_strengthened(scheme, host, tls, capsys):
    raw = (
        f"{scheme}://test_owner:synthetic_only@{host}/testdb?sslmode={tls}&channel_binding=require"
    )
    url = workflow.verified_database_url(connection_env(raw))
    assert url.drivername == "postgresql+psycopg"
    assert url.host == HOST
    assert url.username == "test_owner" and url.database == "testdb"
    assert url.query == {
        "sslmode": "verify-full",
        "sslrootcert": certifi.where(),
        "channel_binding": "require",
    }
    assert "synthetic_only" not in capsys.readouterr().out


@pytest.mark.parametrize(
    "url,code",
    [
        (
            "postgresql://test_owner:synthetic_only@ep-unrelated.neon.tech/testdb?sslmode=require",
            "DATABASE_HOST_MISMATCH",
        ),
        (
            f"postgresql://wrong:synthetic_only@{HOST}/testdb",
            "DATABASE_ROLE_OR_CREDENTIAL_MISMATCH",
        ),
        (f"postgresql://test_owner:synthetic_only@{HOST}/wrong", "DATABASE_NAME_MISMATCH"),
        (f"postgresql://test_owner:synthetic_only@{HOST}:6432/testdb", "DATABASE_PORT_MISMATCH"),
        (
            f"postgresql://test_owner:synthetic_only@{HOST}/testdb?host=other.example",
            "DATABASE_QUERY_PARAMETERS_UNEXPECTED",
        ),
        (
            f"postgresql://test_owner:synthetic_only@{HOST}/testdb?sslmode=disable",
            "DATABASE_TLS_MODE_UNEXPECTED",
        ),
        (
            f"postgresql://test_owner:synthetic_only@{HOST}/testdb?sslmode=require&sslrootcert=untrusted.pem",
            "DATABASE_TLS_ROOT_UNEXPECTED",
        ),
        (
            f"postgresql://test_owner:synthetic_only@{HOST}/testdb?channel_binding=disable",
            "DATABASE_CHANNEL_BINDING_UNEXPECTED",
        ),
        (
            f"postgresql+psycopg2://test_owner:synthetic_only@{HOST}/testdb",
            "DATABASE_DRIVER_MISMATCH",
        ),
    ],
)
def test_wrong_or_unsafe_connection_stops_without_connecting(url, code):
    with pytest.raises(ValueError, match=code):
        workflow.verified_database_url(connection_env(url))


def test_migration_requires_apply_and_exact_seal(monkeypatch):
    with pytest.raises(ValueError, match="APPLY_MODE_REQUIRED"):
        workflow.run_approved_migration({"MODE": "dry-run"})
    monkeypatch.setattr(
        workflow, "approved_inputs", lambda *_: (None, None, "seal", None, None, None)
    )
    with pytest.raises(ValueError, match="EXACT_JOINT_APPROVAL_REQUIRED"):
        workflow.run_approved_migration(
            {"MODE": "apply", "JOINT_PACKET_DIR": ".", "PLAN_SHA256": "sha", "GITHUB_SHA": SHA}
        )


def test_migration_uses_verified_direct_url_after_readonly_preflight(monkeypatch):
    from types import SimpleNamespace

    calls = []
    monkeypatch.setattr(
        workflow, "approved_inputs", lambda *_: (None, None, "seal", None, None, None)
    )
    monkeypatch.setattr(workflow, "run", lambda e: calls.append(("preflight", e["MODE"])))

    def simulate(command, **kwargs):
        calls.append(("migrate", kwargs["env"]["MIGRATION_DATABASE_URL"]))
        assert kwargs["capture_output"] is True
        assert "0053_v20_topic_research" in command
        return SimpleNamespace(returncode=0)

    monkeypatch.setattr(workflow.subprocess, "run", simulate)
    env = connection_env(f"postgresql://test_owner:synthetic_only@{POOLER}/testdb?sslmode=require")
    env.update(
        MODE="apply",
        JOINT_PACKET_DIR=".",
        PLAN_SHA256="sha",
        GITHUB_SHA=SHA,
        CONFIRMATION=f"APPLY JOINT V20 seal {SHA}",
    )
    assert workflow.run_approved_migration(env)["status"] == "APPEND_ONLY_MIGRATION_COMPLETED"
    assert calls[0] == ("preflight", "dry-run")
    assert f"@{HOST}/" in calls[1][1]
    assert "sslmode=verify-full" in calls[1][1]


@pytest.mark.parametrize(
    "message,sqlstate,expected",
    [
        (
            "SSL error: certificate verify failed secret=PRIVATE",
            None,
            "DATABASE_TLS_VERIFICATION_FAILED",
        ),
        ("root certificate file missing", None, "DATABASE_TLS_VERIFICATION_FAILED"),
        ("password authentication failed secret=PRIVATE", None, "DATABASE_AUTHENTICATION_FAILED"),
        ("hidden driver text", "28P01", "DATABASE_AUTHENTICATION_FAILED"),
        ("channel binding required but unavailable", None, "DATABASE_CHANNEL_BINDING_FAILED"),
        ("connection timeout expired", None, "DATABASE_NETWORK_FAILED"),
        ("secret=PRIVATE", None, "DATABASE_OPERATIONAL_ERROR"),
    ],
)
def test_safe_operational_error_categories(message, sqlstate, expected):
    from types import SimpleNamespace

    class DriverError(Exception):
        pass

    original = DriverError(message)
    original.sqlstate = sqlstate
    assert workflow.operational_error_code(SimpleNamespace(orig=original)) == expected
