"""Select the immutable packages which qualified the pull request that reached main."""
import io
import json
import os
import re
import subprocess
import sys
from pathlib import Path
import zipfile


ARTIFACTS = {
    "app": "panels-app", "build": "panels-publication-build",
    "mac": "panels-mac-runtime", "linux-executor": "panels-linux-executor",
    "mac-home": "panels-mac-home", "mac-home-build": "panels-mac-home-build",
}
COMPATIBILITY = {
    "machine-compatibility-linux": "panels-machine-compatibility-linux",
    "machine-compatibility-darwin": "panels-machine-compatibility-darwin",
}


REQUIRED = {"inventory", "linux", "mac", "linux-executor"}
OPTIONAL = {"machine-compatibility", "linux-upgrade", "mac-upgrade", "server-suite",
            "web-suite", "mac-join", "first-install", "mac-signature"}


def selection(body):
    lines = re.findall(r"^Release checks:([^\n]*)", body or "", re.MULTILINE)
    if len(lines) != 1:
        raise ValueError("Add one Release checks: line to the PR description. See scripts/release-prep/README.md.")
    if lines[0].strip() == "none":
        return []
    checks = [item.strip() for item in lines[0].split(",")]
    if set(checks) - OPTIONAL or len(set(checks)) != len(checks):
        raise ValueError("Select none or distinct comma-separated checks from " + ", ".join(sorted(OPTIONAL)))
    return sorted(checks)


def event_checks():
    event = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text())
    if os.environ["GITHUB_EVENT_NAME"] == "workflow_dispatch":
        value = event["inputs"]["checks"]
        if len(value.splitlines()) != 1:
            raise ValueError("Enter release checks on one line")
        return selection("Release checks: " + value)
    return selection(event["pull_request"]["body"])


def jobs(checks):
    """The workflow jobs behind the selected checks. Older machines need one job for each system."""
    return {job for check in checks
            for job in (COMPATIBILITY if check == "machine-compatibility" else [check])}


def gate(checks, results):
    outcomes = {job: item["result"] for job, item in results.items()}
    outcomes["mac-signature"] = results["mac"]["outputs"].get("signature_result")
    selected = REQUIRED | jobs(checks)
    expected = {job: "success" if job in selected else "skipped"
                for job in REQUIRED | jobs(OPTIONAL)}
    if outcomes != expected:
        raise ValueError(f"Release checks differ: expected {expected}, got {outcomes}")


def read_api(repository, path, *, binary=False):
    data = subprocess.check_output(["gh", "api", f"repos/{repository}/{path}"])
    return data if binary else json.loads(data)


def artifact(artifacts, name):
    matches = [a for a in artifacts if a["name"] == name and not a["expired"]]
    if len(matches) != 1:
        raise ValueError(f"Missing or ambiguous qualification artifact {name}")
    return matches[0]


def packages(artifacts, checks):
    names = (ARTIFACTS | COMPATIBILITY) if "machine-compatibility" in checks else ARTIFACTS
    selected = {key: artifact(artifacts, name) for key, name in names.items()}
    if not all(re.fullmatch(r"sha256:[0-9a-f]{64}", item.get("digest") or "") for item in selected.values()):
        raise ValueError("Missing package digest")
    return {"checks": checks, "artifacts": {k: a["id"] for k, a in selected.items()},
            "digests": {k: a["digest"] for k, a in selected.items()}}


def record():
    repo, sha = os.environ["GITHUB_REPOSITORY"], os.environ["GITHUB_SHA"]
    run = os.environ["GITHUB_RUN_ID"]
    artifacts = read_api(repo, f"actions/runs/{run}/artifacts?per_page=100")["artifacts"]
    event = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text())
    pull = event["pull_request"]
    return {"source_sha": sha, "head": pull["head"]["sha"], "pr": event["number"],
            "tree": read_api(repo, f"git/commits/{sha}")["tree"]["sha"], "run": run,
            "attempt": os.environ["GITHUB_RUN_ATTEMPT"],
            **packages(artifacts, selection(pull["body"]))}


def main():
    repo, sha = os.environ["GITHUB_REPOSITORY"], os.environ["GITHUB_SHA"]
    ref = ".github/workflows/publish-typescript-release.yml"
    pull = next((p for p in read_api(repo, f"commits/{sha}/pulls?per_page=100")
                 if p["merged_at"] and p["base"]["ref"] == "main" and
                 p["merge_commit_sha"] == sha and p["base"]["repo"]["full_name"] == repo
                 and p["head"]["repo"]["full_name"] == repo), None)
    if not pull:
        raise ValueError("The main commit must have entered through a merged release PR")
    head = pull["head"]["sha"]
    runs = read_api(repo, f"actions/workflows/publish-typescript-release.yml/runs?event=pull_request&head_sha={head}&per_page=100")
    run = next((r for r in runs["workflow_runs"] if r["path"] == ref
                and r["head_branch"] == pull["head"]["ref"]
                and r["head_repository"]["full_name"] == repo
                and (not r["pull_requests"] or any(
                    pr["number"] == pull["number"] for pr in r["pull_requests"]))), None)
    if not run or run["conclusion"] != "success":
        raise ValueError("The latest main PR qualification did not succeed")
    attempt = run["run_attempt"]
    artifacts = read_api(repo, f"actions/runs/{run['id']}/artifacts?per_page=100")["artifacts"]

    receipt = artifact(artifacts, f"qualified-merge-tree-{attempt}")["id"]
    with zipfile.ZipFile(io.BytesIO(read_api(repo, f"actions/artifacts/{receipt}/zip", binary=True))) as archive:
        proof = json.loads(archive.read("qualified.json"))
    candidate = proof.get("source_sha", "")
    if not re.fullmatch("[0-9a-f]{40}", candidate):
        raise ValueError("Missing qualified commit")
    tree = read_api(repo, f"git/commits/{sha}")["tree"]["sha"]
    candidate_tree = read_api(repo, f"git/commits/{candidate}")["tree"]["sha"]
    expected = {"tree": tree, "source_sha": candidate, "pr": pull["number"], "head": head,
                "run": str(run["id"]), "attempt": str(attempt), **packages(artifacts, selection(pull["body"]))}
    if candidate_tree != tree or proof != expected:
        raise ValueError("The qualified tree, release checks or package evidence changed")
    return {**proof, "branch": pull["head"]["ref"]}


if __name__ == "__main__":
    if sys.argv[1:] == ["plan"]:
        with open(os.environ["GITHUB_OUTPUT"], "a") as output:
            print("checks=" + json.dumps(event_checks()), file=output)
    elif sys.argv[1:] == ["gate"]:
        gate(event_checks(), json.loads(os.environ["RESULTS"]))
    elif sys.argv[1:] == ["record"]:
        print(json.dumps(record()))
    else:
        with open(os.environ["GITHUB_OUTPUT"], "a") as output:
            print("qualified=" + json.dumps(main(), separators=(",", ":")), file=output)
