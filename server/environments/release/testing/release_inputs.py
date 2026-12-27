"""Record the exact Actions ZIPs used by one package check."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import zipfile


def record_inputs(files):
    inputs = {}
    for artifact_id, path in files:
        with path.open("rb") as stream:
            digest = hashlib.sha256()
            while chunk := stream.read(1024 * 1024):
                digest.update(chunk)
            inputs[artifact_id] = "sha256:" + digest.hexdigest()
    with open(os.environ["GITHUB_OUTPUT"], "a") as out:
        print("tested=" + json.dumps(inputs), file=out)


def download(artifact_id, path):
    if not artifact_id.isdecimal():
        raise ValueError("Missing release package ID")
    repo = os.environ["GITHUB_REPOSITORY"]
    with path.open("xb") as stream:
        subprocess.run(["gh", "api", f"repos/{repo}/actions/artifacts/{artifact_id}/zip"],
                       stdout=stream, check=True)
    return artifact_id, path


if __name__ == "__main__":
    mode, directory, *ids = sys.argv[1:]
    root = Path(directory)
    root.mkdir(exist_ok=True, parents=True)
    if mode == "compatibility":
        record_inputs([download(ids[0], root / "candidate.zip")])
    else:
        destinations = {"install": ["server", "server", "machine"], "join": ["."]}[mode]
        if len(ids) != len(destinations):
            raise ValueError("Incomplete package selection")
        files = []
        for artifact_id, dest in zip(ids, destinations):
            path = root / f"{artifact_id}.zip"
            files.append(download(artifact_id, path))
            with zipfile.ZipFile(path) as archive:
                archive.extractall(root / dest)
        record_inputs(files)
        for _, path in files:
            path.unlink()
