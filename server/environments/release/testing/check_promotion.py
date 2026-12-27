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


PRODUCERS = {
    "app": ("linux", "artifact_id"), "build": ("linux", "build_artifact_id"),
    "linux-executor": ("linux-executor", "artifact_id"), "mac": ("mac", "artifact_id"),
    "mac-home": ("mac", "mac_home_artifact_id"), "mac-home-build": ("mac", "mac_home_build_artifact_id"),
    **{job: (job, "artifact_id") for job in COMPATIBILITY},
}
LINUX = ["app", "build", "linux-executor"]
MAC = ["mac-home", "mac-home-build", "mac"]
INPUTS = {
    "linux-upgrade": LINUX, "first-install-linux": LINUX,
    "mac-upgrade": MAC, "first-install-mac": MAC, "mac-join": ["mac"], "mac-signature": ["mac"],
    "machine-compatibility-linux": ["linux-executor"], "machine-compatibility-darwin": ["mac"],
}
PAIRS = {"machine-compatibility": list(COMPATIBILITY), "first-install": ["first-install-linux", "first-install-mac"]}


REQUIRED = {"inventory", "staging-upgrade", "linux", "mac", "linux-executor"}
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
    return {job for check in checks for job in PAIRS.get(check, [check])}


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


def run_artifacts(repo, run):
    artifacts = []
    page = 1
    while True:
        batch = read_api(repo, f"actions/runs/{run}/artifacts?per_page=100&page={page}")["artifacts"]
        artifacts.extend(batch)
        if len(batch) < 100:
            return artifacts
        page += 1


def artifact(artifacts, name):
    matches = [a for a in artifacts if a["name"] == name and not a["expired"]]
    if len(matches) != 1:
        raise ValueError(f"Missing or ambiguous qualification artifact {name}")
    return matches[0]


def packages(artifacts, checks, ids):
    names = (ARTIFACTS | COMPATIBILITY) if "machine-compatibility" in checks else ARTIFACTS
    selected = {key: artifact([a for a in artifacts if str(a["id"]) == str(ids.get(key))], name)
                for key, name in names.items()}
    if not all(re.fullmatch(r"sha256:[0-9a-f]{64}", item.get("digest") or "") for item in selected.values()):
        raise ValueError("Missing package digest")
    return {"checks": checks,
            "inputs": {job: [selected[key]["id"] for key in INPUTS[job]]
                       for job in sorted(jobs(checks)) if job in INPUTS},
            "artifacts": {k: a["id"] for k, a in selected.items()},
            "digests": {k: a["digest"] for k, a in selected.items()}}


def job_attempts(packages, attempts, final):
    producers = {PRODUCERS[key][0] for key in packages["artifacts"]}
    for job in producers | packages["inputs"].keys():
        value = attempts.get(job, "")
        if not re.fullmatch("[1-9][0-9]*", value) or int(value) > int(final):
            raise ValueError(f"Invalid attempt for {job}")
    for job in packages["inputs"]:
        if any(int(attempts[PRODUCERS[key][0]]) > int(attempts[job]) for key in INPUTS[job]):
            raise ValueError(f"Retry {job} with the current packages")
    return attempts


def bind_checks(artifacts, checks, results, attempt):
    """Match the ZIPs read by each check to the immutable outputs of the successful builds."""
    ids = {key: results[job]["outputs"].get(field) for key, (job, field) in PRODUCERS.items()
           if results[job]["result"] == "success"}
    proof = packages(artifacts, checks, ids)
    attempts = {job: item["outputs"]["attempt"] for job, item in results.items()
                if item["result"] == "success" and "attempt" in item.get("outputs", {})}
    for job in proof["inputs"]:
        if job == "mac-signature":
            # A step of the Mac build tests the runtime before it leaves the runner.
            attempts[job] = attempts["mac"]
            continue
        expected = {ids[key]: proof["digests"][key] for key in INPUTS[job]}
        if json.loads(results[job]["outputs"].get("tested", "null")) != expected:
            raise ValueError(f"Retry {job} with the current packages")
    proof["attempts"] = job_attempts(proof, attempts, attempt)
    return proof


def record(results):
    checks = event_checks()
    gate(checks, results)
    repo, sha = os.environ["GITHUB_REPOSITORY"], os.environ["GITHUB_SHA"]
    run, attempt = os.environ["GITHUB_RUN_ID"], os.environ["GITHUB_RUN_ATTEMPT"]
    proof = bind_checks(run_artifacts(repo, run), checks, results, attempt)
    proof.update(source_sha=sha, run=run, attempt=attempt)
    if os.environ["GITHUB_EVENT_NAME"] == "pull_request":
        event = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text())
        proof.update(head=event["pull_request"]["head"]["sha"], pr=event["number"],
                     tree=read_api(repo, f"git/commits/{sha}")["tree"]["sha"])
    return proof


def main():
    repo, sha = os.environ["GITHUB_REPOSITORY"], os.environ["GITHUB_SHA"]
    pull = next((p for p in read_api(repo, f"commits/{sha}/pulls?per_page=100")
                 if p["merged_at"] and p["base"]["ref"] == "main" and
                 p["merge_commit_sha"] == sha and p["base"]["repo"]["full_name"] == repo
                 and p["head"]["repo"]["full_name"] == repo), None)
    if not pull:
        raise ValueError("The main commit must have entered through a merged release PR")
    return qualified(repo, pull, read_api(repo, f"git/commits/{sha}")["tree"]["sha"])


def qualified(repo, pull, tree):
    ref = ".github/workflows/publish-typescript-release.yml"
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
    artifacts = run_artifacts(repo, run["id"])

    receipt = artifact(artifacts, f"qualified-merge-tree-{attempt}")["id"]
    with zipfile.ZipFile(io.BytesIO(read_api(repo, f"actions/artifacts/{receipt}/zip", binary=True))) as archive:
        proof = json.loads(archive.read("qualified.json"))
    candidate = proof.get("source_sha", "")
    if not re.fullmatch("[0-9a-f]{40}", candidate):
        raise ValueError("Missing qualified commit")
    candidate_tree = read_api(repo, f"git/commits/{candidate}")["tree"]["sha"]
    expected = {"tree": tree, "source_sha": candidate, "pr": pull["number"], "head": head,
                "run": str(run["id"]), "attempt": str(attempt),
                **packages(artifacts, selection(pull["body"]), proof.get("artifacts", {}))}
    expected["attempts"] = job_attempts(expected, proof.get("attempts", {}), attempt)
    if candidate_tree != tree or proof != expected:
        raise ValueError("The qualified tree, release checks or package evidence changed")
    return {**proof, "branch": pull["head"]["ref"]}


def candidate(repo, number, pin):
    if not re.fullmatch("[0-9a-f]{40}", pin):
        raise ValueError("Use the full commit selected for release")
    pull = read_api(repo, f"pulls/{number}")
    if (pull["state"] != "open" or pull["base"]["ref"] != "main" or not pull["merge_commit_sha"]
            or pull["head"]["repo"]["full_name"] != repo):
        raise ValueError("A release pull request with a current test merge is required")
    tree = subprocess.check_output(["git", "rev-parse", "--verify", pin + "^{tree}"], text=True).strip()
    head, merge = pull["head"]["sha"], pull["merge_commit_sha"]
    tested = read_api(repo, f"git/commits/{merge}")
    if (read_api(repo, f"git/commits/{head}")["tree"]["sha"] != tree or tested["tree"]["sha"] != tree
            or [parent["sha"] for parent in tested["parents"]] != [pull["base"]["sha"], head]):
        raise ValueError("The pull request head or test merge differs from the selected tree")
    return pull, {"pin": pin, "pr": number, "head": head, "source_sha": merge, "tree": tree,
                  "checks": selection(pull["body"])}


def review(repo, saved):
    pull, current = candidate(repo, saved["pr"], saved["pin"])
    if any(saved[key] != value for key, value in current.items()):
        raise ValueError("The release candidate changed")
    proof = qualified(repo, pull, current["tree"])
    if proof["source_sha"] != current["source_sha"]:
        raise ValueError("The test merge changed since qualification")
    return {**proof, "pin": saved["pin"]}


def verify(repo, approved):
    if review(repo, approved) != approved:
        raise ValueError("The approved qualification changed")
    return approved["head"]


if __name__ == "__main__":
    if sys.argv[1:] == ["plan"]:
        with open(os.environ["GITHUB_OUTPUT"], "a") as output:
            print("checks=" + json.dumps(event_checks()), file=output)
    elif sys.argv[1:] == ["gate"]:
        print(json.dumps(record(json.loads(os.environ["RESULTS"]))))
    elif sys.argv[1:2] in (["pin"], ["ready"], ["verify"]):
        repo = subprocess.check_output(["gh", "repo", "view", "--json", "nameWithOwner",
                                        "--jq", ".nameWithOwner"], text=True).strip()
        if sys.argv[1] == "pin":
            print(json.dumps(candidate(repo, int(sys.argv[2]), sys.argv[3])[1], indent=2))
        else:
            saved = json.loads(Path(sys.argv[2]).read_text())
            print(verify(repo, saved) if sys.argv[1] == "verify" else json.dumps(review(repo, saved), indent=2))
    else:
        with open(os.environ["GITHUB_OUTPUT"], "a") as output:
            print("qualified=" + json.dumps(main(), separators=(",", ":")), file=output)
