import base64
import json
import zlib
from datetime import date
from types import SimpleNamespace

import pytest
from test_stock_master_batch_release import NOW, REV, receipt

from topicpilot_api import stock_master_batch_workflow as workflow
from topicpilot_api.stock_master_batch_release import release_plan


def packet(tmp_path):
    pin, file = receipt(tmp_path)
    plan = release_plan(tmp_path, pin, file, date(2099, 1, 5), REV, now=NOW)
    (tmp_path / "plan.json").write_text(json.dumps(plan))
    data = {
        name: base64.b64encode((tmp_path / name).read_bytes()).decode() for name in workflow.FILES
    }
    return plan, base64.b64encode(zlib.compress(json.dumps(data).encode())).decode()


def config(plan, blob):
    return {
        "GITHUB_ACTIONS": "true",
        "GITHUB_REF": "refs/heads/main",
        "GITHUB_REF_PROTECTED": "true",
        "GITHUB_EVENT_NAME": "workflow_dispatch",
        "GITHUB_SHA": REV,
        "BATCH_MODE": "apply",
        "REQUESTED_PLAN_SHA256": plan["planSha256"],
        "BATCH_CONFIRMATION": plan["requiredOwnerConfirmation"],
        "BATCH_PACKET_B64": blob,
        "BATCH_DATABASE_URL": "postgresql+psycopg://batch@example.test/prod?sslmode=verify-full",
        "EXPECTED_HOST": "example.test",
        "EXPECTED_DATABASE": "prod",
        "EXPECTED_ROLE": "batch",
    }


@pytest.mark.parametrize(
    "changes, reason",
    [
        ({"GITHUB_REF": "refs/heads/feature"}, "PROTECTED_MAIN_DISPATCH_REQUIRED"),
        ({"GITHUB_REF_PROTECTED": "false"}, "PROTECTED_MAIN_DISPATCH_REQUIRED"),
        ({"GITHUB_EVENT_NAME": "pull_request"}, "PROTECTED_MAIN_DISPATCH_REQUIRED"),
        ({"REQUESTED_PLAN_SHA256": "b" * 64}, "SEALED_PLAN_MISMATCH"),
        ({"GITHUB_SHA": "b" * 40}, "SEALED_PLAN_MISMATCH"),
        ({"BATCH_CONFIRMATION": ""}, "EXACT_OWNER_CONFIRMATION_REQUIRED"),
        ({"EXPECTED_HOST": "wrong.test"}, "DATABASE_TARGET_MISMATCH"),
    ],
)
def test_never_connects_before_all_checks(tmp_path, monkeypatch, changes, reason):
    plan, blob = packet(tmp_path)

    def forbidden(*args, **kwargs):
        pytest.fail("database engine must not be created on a rejected packet")

    monkeypatch.setattr(workflow, "create_engine", forbidden)
    with pytest.raises(ValueError, match=reason):
        workflow.execute({**config(plan, blob), **changes}, now=NOW)


def test_exact_apply_carries_same_connection_guard(tmp_path, monkeypatch):
    plan, blob = packet(tmp_path)
    cleanups = []
    engine = SimpleNamespace(dispose=lambda: cleanups.append("dispose"))
    monkeypatch.setattr(workflow, "create_engine", lambda *_a, **_k: engine)

    def fake_apply(target, folder, readback, checked, **kwargs):
        assert target is engine and checked == plan and readback.is_file()
        assert folder != tmp_path and callable(kwargs["verify_connection"])
        assert kwargs["checked_out_revision"] == REV
        return {"status": "INSERTED"}

    monkeypatch.setattr(workflow, "apply_sealed_plan", fake_apply)
    assert workflow.execute(config(plan, blob), now=NOW)["status"] == "INSERTED"
    assert cleanups == ["dispose"]


def test_packet_disallows_arbitrary_paths(tmp_path):
    blob = base64.b64encode(zlib.compress(b'{"../elsewhere":"c2FtcGxl"}')).decode()
    with pytest.raises(ValueError, match="INVALID_PACKET_FILES"):
        workflow.unpack_packet(blob, tmp_path)


def test_packer_round_trips_exact_input_files(tmp_path):
    plan, _ = packet(tmp_path)
    encoded = workflow.pack_packet(tmp_path, tmp_path / "readback.json", tmp_path / "plan.json")
    dest = tmp_path / "roundtrip"
    dest.mkdir()
    assert workflow.unpack_packet(encoded, dest) == plan
    for name in workflow.FILES:
        assert (dest / name).read_bytes() == (tmp_path / name).read_bytes()
