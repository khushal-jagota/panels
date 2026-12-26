"""feed.py HOME_PACKAGE MACHINE_PACKAGE FEED SOURCE: a local release feed, as prepare_qualification.py makes it."""
import json, os, subprocess, sys, zipfile
from pathlib import Path
home, machine_dir, feed, source = map(Path, sys.argv[1:])
feed.mkdir(parents=True)
build = json.loads((home / "mac-home-build.json").read_bytes()); boot = json.loads((home / "boot-proof.json").read_bytes())
machine = json.loads((machine_dir / "mac-runtime-publication.json").read_bytes()); sha = build["manifest"]["app_sha"]
def pack(name, *files):
    with zipfile.ZipFile(feed / name, "w", zipfile.ZIP_STORED, strict_timestamps=False) as z:
        for f in files: z.write(f, f.name)
pack("mac-home.zip", home / "panels-app.tar.gz"); pack("machine.zip", machine_dir / "panels-mac-runtime.tar.gz", machine_dir / "mac-runtime-publication.json")
app = {"manifest": build["manifest"], "archive_sha256": build["archive_sha256"], "artifact_id": 2, "artifact_source": "github-release"}
run = {"workflow_path": ".github/workflows/publish-typescript-release.yml", "event": "push", "ref": "refs/heads/main", "repository": "khushal-jagota/panels",
       "source_sha": sha, "run_id": os.environ["GITHUB_RUN_ID"], "run_attempt": os.environ["GITHUB_RUN_ATTEMPT"]}
run["workflow_ref"] = run["repository"] + "/" + run["workflow_path"] + "@refs/heads/main"
policy = json.loads(subprocess.check_output(["node", "--input-type=module", "-e",
    "import {CLIENT_COMPATIBILITY} from './server/client_versions/policy.ts';import {SUPPORTED_UPDATE_SCHEMA_FLOOR} from './server/environments/updates/configuration.ts';"
    "console.log(JSON.stringify({compatibility:CLIENT_COMPATIBILITY,schema_floor:SUPPORTED_UPDATE_SCHEMA_FLOOR}));"], cwd=source))
target = {**app, **policy, "publication_run_id": int(run["run_id"]), "expires_at": None, "source_run": run,
    "parts": {"server": {"app_sha": sha, "artifact_digest": build["manifest"]["artifact_digest"]}, "screens": {"sha256": boot["screens_sha256"]},
              "machines": {"darwin-arm64": {"archive_sha256": machine["archive_sha256"], "build_id": machine["build_id"]}}},
    "mac": {"artifact_id": 3, "artifact_source": "github-release", "archive_sha256": machine["archive_sha256"], "archive_size": machine["archive_size"]},
    "mac_home": {**app, "artifact_id": 4}}
assets = [{"name": n, "id": i} for n, i in [("publication.json", 1), ("app.zip", 2), ("mac.zip", 3), ("mac-home.zip", 4)]]
(feed / "releases.json").write_text(json.dumps([{"tag_name": f'server-{sha}-{run["run_id"]}-{run["run_attempt"]}', "target_commitish": sha,
    "published_at": "2026-01-01T00:00:00Z", "draft": False, "prerelease": False, "assets": assets}]))
(feed / "publication.json").write_text(json.dumps(target)); print("feed for", sha)
