from copy import deepcopy

import pytest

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
