#!/usr/bin/env python3
"""Install the server and machine code, or join an extra machine, without a source checkout.

This bootstrap uses Python's standard library and the official public releases.
"""

from __future__ import annotations

import sys

# The Python that comes with macOS is 3.9. Refuse before an import that needs 3.11.
if sys.version_info < (3, 11):
    raise SystemExit(
        "Regular Staff setup refused: Python 3.11 or newer is required. "
        "On a Mac, install it with Homebrew (brew install python), then run the command again."
    )

import argparse
import ctypes
import getpass
import hashlib
import json
import os
import platform
import re
import shutil
import signal
import socket
import subprocess
import tarfile
import tempfile
import urllib.error
import urllib.request
import zipfile
from datetime import datetime
from http.client import HTTPException, HTTPMessage
from pathlib import Path
from types import FrameType
from typing import IO, Any, NoReturn

def _run(*arguments: str, check: bool = True) -> subprocess.CompletedProcess[str]:
    return subprocess.run(arguments, check=check, capture_output=True, text=True, timeout=20)


def host_target() -> str:
    pair = (platform.system(), platform.machine())
    if pair == ("Darwin", "arm64"):
        return "darwin"
    if pair == ("Linux", "x86_64"):
        return "linux"
    raise ValueError("Use an Apple Silicon Mac or a Linux x86_64 machine.")


# This check runs before the download, so it cannot read server/installation/service_definition.ts.
# A test in server/installation/home.test.ts holds these names equal to that description.
HOME_LAUNCH_AGENTS = ("", ".machine", ".backup", ".maintenance", ".stall-watchdog")
HOME_UNITS = (
    ".service",
    ".machine.service",
    ".backup.service",
    ".backup.timer",
    ".maintenance.service",
    ".maintenance.timer",
    ".stall-watchdog.service",
    ".stall-watchdog.timer",
)


def preflight(args: argparse.Namespace, target: str) -> None:
    """Refuse host and namespace conflicts before downloads or installation writes."""
    if not hasattr(tarfile, "data_filter"):
        raise ValueError(
            "Install Python 3.11.8 or newer, then run this command with that interpreter."
        )
    root = args.root
    if any(ord(character) < 32 or ord(character) == 127 for character in str(root)):
        raise ValueError("The installation root must not contain control characters.")
    if args.command == "home":
        # A server that moved away and back is in a numbered folder. The first folder can be gone.
        # desktop/src/this_mac/setup.ts has the same rule.
        numbers = [
            int(match[1])
            for entry in (root.parent.iterdir() if root.parent.is_dir() else ())
            if (match := re.fullmatch(re.escape(root.name) + r"-([0-9]+)", entry.name))
            and os.path.isfile(entry / "data/planner.db")
        ]
        if numbers:
            raise ValueError(
                f"This machine already has a Regular Staff server: {root}-{max(numbers)}. "
                "Setup does not install a second one next to it. "
                "To install a separate server, select a --root with another name."
            )
    if root.exists() or root.is_symlink():
        if args.command == "join" and target == "darwin":
            raise ValueError(f"This machine already has Regular Staff machine code: {root}")
        raise ValueError(f"The installation root already exists: {root}. Select a new --root.")
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", args.service):
        raise ValueError("Use a service name with letters, numbers, dots, and hyphens.")
    if not 1 <= args.port <= 65535:
        raise ValueError("Use a --port from 1 through 65535.")
    if args.command == "home":
        # Match executor_link_socket_path and MAX_SOCKET_PATH_BYTES in server/core/http/executor_link.ts.
        socket_path = root.resolve() / "data/executor-link/server.sock"
        if len(str(socket_path).encode("utf-8")) > 103:
            raise ValueError(
                "The executor socket path exceeds 103 UTF-8 bytes. Choose a shorter --root."
            )
        # Two machine codes in one account would both claim the agents' account skill links. A test
        # home has its own agent folders.
        joined = Path.home() / "Library/Application Support/Panels/executor-typescript"
        if target == "darwin" and not args.isolated_providers and os.path.lexists(joined):
            raise ValueError(
                "This Mac already does work for another Regular Staff home. One macOS account "
                "can serve one home. Use another macOS account for this one."
            )
        with socket.socket() as listener:
            try:
                listener.bind(("127.0.0.1", args.port))
            except OSError as error:
                raise ValueError(f"Port {args.port} is busy. Select an unused --port.") from error
    # Server and Apple Silicon machine releases carry their own Node.
    if args.command == "join" and target == "linux":
        node = shutil.which("node")
        if node is None:
            raise ValueError("Linux executor join requires host Node 22 >=22.18.0.")
        require_linux_join_node(_run(node, "--version").stdout)
    if target == "darwin":
        if int(platform.mac_ver()[0].split(".")[0]) < 15:
            raise ValueError("Update this Mac to macOS 15 or newer.")
        domain = f"gui/{os.getuid()}"
        suffixes = (
            ("",)
            if args.command == "join"
            else HOME_LAUNCH_AGENTS
        )
        labels = tuple(args.service + suffix for suffix in suffixes)
        for label in labels:
            path = Path.home() / "Library/LaunchAgents" / (label + ".plist")
            # A join has one fixed job, so the person cannot choose another name.
            remedy = (
                " Remove the earlier Regular Staff machine code first."
                if args.command == "join"
                else " Select another --service."
            )
            if path.exists() or path.is_symlink():
                raise ValueError(f"The LaunchAgent file already exists: {path}." + remedy)
            result = _run("/bin/launchctl", "print", f"{domain}/{label}", check=False)
            if result.returncode == 0:
                raise ValueError(f"The LaunchAgent already exists: {label}." + remedy)
            if "Could not find service" not in result.stderr:
                raise ValueError("Log in to the Mac graphical session before installation.")
    else:
        if shutil.which("systemctl") is None:
            raise ValueError(
                "Install systemd and enable a user service manager before installation."
            )
        if args.command == "home":
            linger = _run(
                "loginctl",
                "show-user",
                str(os.getuid()),
                "--property=Linger",
                "--value",
                check=False,
            )
            if linger.returncode != 0 or linger.stdout.strip() != "yes":
                raise ValueError(
                    'Enable user lingering before installation: loginctl enable-linger "$USER"'
                )
        _run("systemctl", "--user", "show-environment")
        services = (
            [args.service]
            if args.command == "join"
            else [args.service + suffix for suffix in HOME_UNITS]
        )
        for service in services:
            unit = Path.home() / ".config/systemd/user" / service
            if unit.exists() or unit.is_symlink():
                raise ValueError(
                    f"The service file already exists: {unit}. It will not be replaced."
                )
            result = _run(
                "systemctl",
                "--user",
                "show",
                service,
                "--property=LoadState",
                "--value",
                check=False,
            )
            if result.stdout.strip() != "not-found":
                raise ValueError(f"The service already exists or cannot be inspected: {service}.")


# --- Release source --------------------------------------------------------------------
# The only part of this script that knows where releases come from: the official
# public GitHub Releases. The rest of the script uses fetch_newest_release().

REPOSITORY = "khushal-jagota/panels"
# GitHub keeps the repository ID through a rename.
REPOSITORY_API = "https://api.github.com/repositories/1308911820"
# Release files have fixed addresses here, which need no API. The publisher keeps the files that
# start an install in INSTALLATION_FILES: server/environments/release/installation_files.ts.
RELEASE_FILES = f"https://github.com/{REPOSITORY}/releases/download"
INSTALLATION_FILES = f"{RELEASE_FILES}/installation-files"
PUBLICATION_WORKFLOW = ".github/workflows/publish-typescript-release.yml"
PACKAGE_FILES = {
    None: "app.zip", "mac_home": "mac-home.zip", "mac": "mac.zip",
    "linux_executor": "linux-executor.zip",
}
# The server's limits: ARCHIVE_MAX_* in server/environments/release/configuration.ts, and
# MAX_MAC_RUNTIME_* in server/environments/updates/machine/configuration.ts for machine code.
GIB = 1024**3
ARCHIVE_LIMITS = {"home": (4 * GIB, 8 * GIB), "join": (2 * GIB, 4 * GIB)}
MAX_ARCHIVE_ENTRIES = 250_000


def _copy_limited(source: IO[bytes], destination: IO[bytes], limit: int) -> None:
    copied = 0
    while chunk := source.read(1024 * 1024):
        copied += len(chunk)
        if copied > limit:
            raise ValueError("The release download is larger than a release package can be.")
        destination.write(chunk)


class NotGiven(ValueError):
    """GitHub gave no answer or refused. It did not give wrong content."""


class DownloadLimit(NotGiven):
    """GitHub's hourly limit for one internet address."""


# scripts/panels_server_setup.sh tells this end from the others by its exit status.
DOWNLOAD_LIMIT_STATUS = 75


class DownloadRedirect(urllib.request.HTTPRedirectHandler):
    """Release asset redirects must keep HTTPS."""

    def redirect_request(
        self,
        req: urllib.request.Request,
        fp: IO[bytes],
        code: int,
        msg: str,
        headers: HTTPMessage,
        newurl: str,
    ) -> urllib.request.Request | None:
        if not newurl.startswith("https://"):
            raise ValueError("The release download redirect must use HTTPS.")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _api(
    path: str, destination: Path | None = None, accept: str = "application/vnd.github+json",
    limit: int = 0,
) -> Any:
    return _get(f"{REPOSITORY_API}/{path}", destination, accept, limit)


def _get(
    address: str, destination: Path | None = None, accept: str = "application/octet-stream",
    limit: int = 0,
) -> Any:
    headers = {"Accept": accept, "User-Agent": "panels-install"}
    request = urllib.request.Request(address, headers=headers)
    opener = urllib.request.build_opener(DownloadRedirect())
    try:
        response = opener.open(request, timeout=60)
    except urllib.error.HTTPError as error:
        # GitHub answers 403 or 429 when one internet address asks too often in an hour.
        if error.code == 429 or (
            error.code == 403 and error.headers.get("x-ratelimit-remaining") == "0"
        ):
            raise DownloadLimit(
                "GitHub stopped the download, because this network asked too often. Try again in an hour."
            ) from None
        raise NotGiven(
            f"GitHub refused the public release request ({error.code})."
        ) from None
    except (OSError, HTTPException) as error:
        raise NotGiven(f"GitHub did not answer the public release request: {error}") from error
    with response:
        if destination is None:
            return json.load(response)
        with destination.open("xb") as stream:
            _copy_limited(response, stream, limit)
    return None


def _published_releases(revision: str | None) -> list[dict[str, Any]]:
    """Published server releases, newest first. GitHub's own list order is not that order."""
    prefix = "server-" if revision is None else f"server-{revision}-"
    found: list[tuple[float, dict[str, Any]]] = []
    page = 1
    while True:
        releases = _api(f"releases?per_page=100&page={page}")
        for release in releases:
            if (
                release.get("draft") is not False
                or release.get("prerelease") is not False
                or not str(release.get("tag_name", "")).startswith(prefix)
            ):
                continue
            try:
                date = datetime.fromisoformat(release["published_at"]).timestamp()
            except (KeyError, TypeError, ValueError):
                _refuse_release(release, "it has no valid publication date")
            found.append((date, release))
        if len(releases) < 100:
            break
        page += 1
    return [release for _, release in sorted(found, key=lambda item: item[0], reverse=True)]


def _refuse_release(release: dict[str, Any], reason: str) -> NoReturn:
    raise ValueError(f"The release {release['tag_name'][:16]} failed its trust check: {reason}.")


def _matches(value: Any, pattern: str) -> bool:
    return isinstance(value, str) and re.fullmatch(pattern, value) is not None


def _trusted_receipt(
    release: dict[str, Any] | None, original: dict[str, Any], target: str, command: str
) -> dict[str, Any] | None:
    """The package of this release for this system, or None when the release has none.

    An install from a fixed address has no release record. The address holds the tag and the file
    name, so GitHub can give only that file of that release.
    """
    source = original.get("source_run") or {}
    sha, run_id, attempt = (source.get(key) for key in ("source_sha", "run_id", "run_attempt"))
    tag = f"server-{sha}-{run_id}-{attempt}"
    named = release or {"tag_name": tag}
    if (
        source.get("repository") != REPOSITORY
        or source.get("event") != "push"
        or source.get("ref") != "refs/heads/main"
        or source.get("workflow_path") != PUBLICATION_WORKFLOW
        or source.get("workflow_ref") != f"{REPOSITORY}/{PUBLICATION_WORKFLOW}@refs/heads/main"
        or not _matches(sha, r"[0-9a-f]{40}")
        or not _matches(run_id, r"[1-9][0-9]*")
        or not _matches(attempt, r"[1-9][0-9]*")
        or (
            release is not None
            and (release["tag_name"] != tag or release.get("target_commitish") != sha)
        )
        or original.get("publication_run_id") != int(run_id)
        or original.get("expires_at", "missing") is not None
        or (original.get("manifest") or {}).get("app_sha") != sha
    ):
        _refuse_release(named, "its publication does not prove its source")
    files = None if release is None else {(item["id"], item["name"]) for item in release["assets"]}
    for key, name in PACKAGE_FILES.items():
        package = original if key is None else original.get(key)
        if package is not None and (
            package.get("artifact_source") != "github-release"
            or type(package.get("artifact_id")) is not int
            or (files is not None and (package["artifact_id"], name) not in files)
            or not _matches(package.get("archive_sha256"), r"[0-9a-f]{64}")
        ):
            _refuse_release(named, f"its publication names another file as {name}")
    if command == "join":
        selected = original.get("mac" if target == "darwin" else "linux_executor")
        return None if selected is None else {**selected, "revision": sha}
    selected = original.get("mac_home") if target == "darwin" else original
    if selected is None:
        return None
    manifest = selected.get("manifest") or {}
    contract = manifest.get("runtime_contract")
    if contract is None:
        return None
    if (
        contract.get("version") != 2
        or contract.get("system") != target
        or contract.get("architecture") != ("arm64" if target == "darwin" else "x86_64")
        or (target == "darwin" and contract.get("role") != "home")
        or manifest.get("app_sha") != sha
    ):
        _refuse_release(named, "its server package is for another system or version")
    return {**selected, "revision": sha}


def find_fixed_release(
    target: str, command: str, revision: str | None
) -> dict[str, Any] | None:
    """The release that the file at a fixed address names, or None when only the list can tell.

    A file that fails a check stops the install. It never leads to the list.
    """
    try:
        original = _get(f"{INSTALLATION_FILES}/{revision or 'newest'}.json")
    except (NotGiven, OSError, HTTPException):
        return None
    except (json.JSONDecodeError, UnicodeDecodeError):
        original = None
    try:
        receipt = _trusted_receipt(None, original, target, command)
    except (AttributeError, TypeError):
        raise ValueError(
            "The file for first installs failed its trust check: it is not readable."
        ) from None
    source = original["source_run"]
    if revision is not None and source["source_sha"] != revision:
        raise ValueError(
            "The file for first installs failed its trust check: it names another version."
        )
    if receipt is None:
        return None
    key = {"home": {"linux": None, "darwin": "mac_home"},
           "join": {"linux": "linux_executor", "darwin": "mac"}}[command][target]
    tag = f"server-{source['source_sha']}-{source['run_id']}-{source['run_attempt']}"
    return {**receipt, "address": f"{RELEASE_FILES}/{tag}/{PACKAGE_FILES[key]}"}


def find_release(target: str, command: str, revision: str | None) -> dict[str, Any]:
    """The newest trusted release with a package for this target and command.

    server/environments/release/published_releases.ts holds the same rules for the server. A
    release on the way that fails a check stops the choice.
    """
    for release in _published_releases(revision):
        proof = next(
            (item for item in release["assets"] if item["name"] == "publication.json"), None
        )
        if proof is None:
            continue
        original = _api(f"releases/assets/{proof['id']}", accept="application/octet-stream")
        receipt = _trusted_receipt(release, original, target, command)
        if receipt is not None:
            return receipt
    raise ValueError("No release with a package for this machine exists yet.")


def download_release(receipt: dict[str, Any], command: str, work: Path) -> Path:
    """Fetch the sealed archive that a receipt from one of the two ways names."""
    artifact_zip = work / "artifact.zip"
    _get(
        receipt.get("address") or f"{REPOSITORY_API}/releases/assets/{receipt['artifact_id']}",
        artifact_zip,
        limit=ARCHIVE_LIMITS[command][0],
    )
    with zipfile.ZipFile(artifact_zip) as zipped:
        candidates = [name for name in zipped.namelist() if name.endswith(".tar.gz")]
        if len(candidates) != 1:
            raise ValueError("The release must contain exactly one sealed archive.")
        archive = work / "runtime.tar.gz"
        with zipped.open(candidates[0]) as source, archive.open("xb") as stream:
            _copy_limited(source, stream, ARCHIVE_LIMITS[command][0])
    return archive


def fetch_newest_release(
    target: str, command: str, revision: str | None, work: Path
) -> tuple[Path, dict[str, Any]]:
    """The fixed address first. GitHub's list, with all its checks, when GitHub gives nothing there."""
    receipt = find_fixed_release(target, command, revision)
    if receipt is not None:
        try:
            return download_release(receipt, command, work), receipt
        except NotGiven:
            pass
    receipt = find_release(target, command, revision)
    return download_release(receipt, command, work), receipt


# --- End of release source ---------------------------------------------------------------


def select_publication(
    args: argparse.Namespace,
    target: str,
    work: Path,
) -> tuple[Path, dict[str, Any]]:
    """A supplied archive and receipt, or the newest release from the release source."""
    if args.archive is not None:
        if args.receipt is None:
            raise ValueError("Supply --receipt with --archive.")
        receipt = json.loads(args.receipt.read_text())
        return args.archive, select_receipt(receipt, target, args.command)
    if args.receipt is not None:
        raise ValueError("Supply --archive with --receipt.")
    return fetch_newest_release(target, args.command, args.revision, work)


def select_receipt(receipt: dict[str, Any], target: str, command: str) -> dict[str, Any]:
    if command == "join":
        selected = receipt.get("mac" if target == "darwin" else "linux_executor", receipt)
        revision = receipt.get("manifest", {}).get("app_sha") or receipt.get("application_revision")
    else:
        selected = receipt.get("mac_home", receipt) if target == "darwin" else receipt
        manifest = selected.get("manifest", {})
        revision = manifest.get("app_sha")
        contract = manifest.get("runtime_contract", {})
        if (contract.get("system"), contract.get("architecture")) != (
            target,
            "arm64" if target == "darwin" else "x86_64",
        ):
            raise ValueError("The release target differs from this machine.")
        if contract.get("version") != 2:
            raise ValueError("This bootstrap needs a sealed Node home release.")
        if target == "darwin" and contract.get("role") != "home":
            raise ValueError("The release must be a Darwin home artifact.")
    if not isinstance(selected, dict) or not re.fullmatch(r"[0-9a-f]{40}", revision or ""):
        raise ValueError("The publication receipt has no exact application revision.")
    digest = selected.get("archive_sha256")
    if not isinstance(digest, str) or re.fullmatch(r"[0-9a-f]{64}", digest) is None:
        raise ValueError("The publication receipt has no valid archive SHA256.")
    return {**selected, "revision": revision}


def extract_bootstrap(archive: Path, destination: Path, digest: str, command: str) -> None:
    packed_limit, unpacked_limit = ARCHIVE_LIMITS[command]
    if archive.stat().st_size > packed_limit:
        raise ValueError("The release archive is larger than a release package can be.")
    actual = hashlib.sha256()
    with archive.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            actual.update(chunk)
    if actual.hexdigest() != digest:
        raise ValueError("The release checksum differs from its publication. Download it again.")
    with tarfile.open(archive, "r:gz") as packed:
        members = []
        unpacked = 0
        for member in packed:
            members.append(member)
            unpacked += member.size
            if unpacked > unpacked_limit or len(members) > MAX_ARCHIVE_ENTRIES:
                raise ValueError("The unpacked release is larger than a release package can be.")
        names: set[str] = set()
        for member in members:
            path = Path(member.name)
            if (
                path.is_absolute()
                or ".." in path.parts
                or member.name in names
                or member.mode & ~0o777
                or not (member.isfile() or member.isdir() or member.issym() or member.islnk())
            ):
                raise ValueError("The release contains unsafe or duplicate archive entries.")
            names.add(member.name)

        def safe_member(member: tarfile.TarInfo, root: str) -> tarfile.TarInfo | None:
            checked = tarfile.data_filter(member, root)
            if checked is not None:
                checked.mode = member.mode
            return checked

        packed.extractall(destination, members=members, filter=safe_member)


def check_linux_contract(payload: Path) -> None:
    """Check loader prerequisites before the sealed runtime can start."""
    contract = json.loads((payload / "manifest.json").read_text())["runtime_contract"]
    release = platform.freedesktop_os_release()
    supported = next(
        (
            item
            for item in contract["platforms"]
            if (item["distribution"], item["version"])
            == (release.get("ID"), release.get("VERSION_ID"))
        ),
        None,
    )
    if supported is None:
        names = ", ".join(
            item["distribution"] + " " + item["version"] for item in contract["platforms"]
        )
        raise ValueError("Use a supported Linux distribution: " + names + ".")
    libc, version = platform.libc_ver()
    if libc != "glibc" or tuple(map(int, version.split("."))) < tuple(
        map(int, supported["minimum_glibc"].split("."))
    ):
        raise ValueError("This release requires glibc " + supported["minimum_glibc"] + " or newer.")
    feature_sets = [
        set(line.split(":", 1)[1].split())
        for line in Path("/proc/cpuinfo").read_text().splitlines()
        if line.startswith("flags")
    ]
    if not feature_sets or any(
        not set(contract["cpu_features"]) <= flags for flags in feature_sets
    ):
        raise ValueError("This processor lacks CPU features required by the published runtime.")
    for library in contract["external_libraries"]:
        try:
            ctypes.CDLL(library)
        except OSError as error:
            raise ValueError("Install the host runtime library " + library + ".") from error
    for executable in contract["external_executables"]:
        if shutil.which(executable, path="/usr/local/bin:/usr/bin:/bin") is None:
            raise ValueError("Install the host executable " + executable + ".")


def require_linux_join_node(version: str) -> None:
    match = re.fullmatch(r"v(\d+)\.(\d+)\.(\d+)", version.strip())
    if (
        match is None
        or int(match.group(1)) != 22
        or (int(match.group(2)), int(match.group(3))) < (18, 0)
    ):
        raise ValueError("Linux executor join requires host Node 22 >=22.18.0.")


def linux_executor_node(payload: Path, revision: str) -> Path:
    """Bind the native executor target before any downloaded helper executes."""
    manifest = json.loads((payload / "manifest.json").read_text())
    contract = manifest.get("runtime_contract") if isinstance(manifest, dict) else None
    if (
        not isinstance(contract, dict)
        or type(contract.get("version")) is not int
        or contract["version"] != 2
        or (contract.get("system"), contract.get("architecture")) != ("linux", "x86_64")
        or contract.get("node_major") != 22
        or contract.get("minimum_node_version") != "22.18.0"
        or manifest.get("app_sha") != revision
    ):
        raise ValueError("Linux join requires a native version 2 Linux executor release.")
    marker = json.loads((payload / "mac-runtime.json").read_text())
    if (
        not isinstance(marker, dict)
        or type(marker.get("schema_version")) is not int
        or marker["schema_version"] != 1
        or (
            marker.get("platform"),
            marker.get("architecture"),
            marker.get("role"),
            marker.get("application_revision"),
        )
        != ("linux", "x86_64", "executor", revision)
    ):
        raise ValueError("Linux executor target or revision differs from the approved release.")
    found = shutil.which("node")
    if found is None:
        raise ValueError("Linux executor join requires host Node 22 >=22.18.0.")
    node = Path(found).resolve(strict=True)
    require_linux_join_node(_run(str(node), "--version").stdout)
    return node


def mac_executor_node(payload: Path, revision: str) -> Path:
    """Bind the Apple Silicon machine code and its own Node before any of it executes."""
    marker = json.loads((payload / "mac-runtime.json").read_text())
    if (
        not isinstance(marker, dict)
        or type(marker.get("schema_version")) is not int
        or marker["schema_version"] != 1
        or (
            marker.get("application_revision"),
            marker.get("platform"),
            marker.get("architecture"),
        )
        != (revision, "darwin", "arm64")
        or (
            "build_id" in marker
            and (
                not isinstance(marker["build_id"], str)
                or re.fullmatch(r"[0-9a-f]{64}", marker["build_id"]) is None
            )
        )
    ):
        raise ValueError("The release is not the Apple Silicon machine code of this revision.")
    node = payload / "node/bin/node"
    if not node.is_file() or node.is_symlink():
        raise ValueError("The Apple Silicon release has no Node of its own.")
    return node


def parser() -> argparse.ArgumentParser:
    result = argparse.ArgumentParser(description=__doc__)
    result.add_argument("command", choices=("home", "join"))
    result.add_argument("--revision")
    result.add_argument("--archive", type=Path)
    result.add_argument("--receipt", type=Path)
    result.add_argument("--root", type=Path)
    result.add_argument(
        "--service",
        help="Home service label. Joins use their fixed machine service.",
    )
    result.add_argument("--port", type=int, default=8767)
    result.add_argument("--time-zone", help="Home only: IANA time zone for daily attention.")
    result.add_argument("--isolated-providers", action="store_true")
    result.add_argument(
        "--skip-command-link", action="store_true",
        help="Home only: leave ~/.local/bin/panels untouched and use ROOT/app/bin/panels.",
    )
    result.add_argument("--home")
    result.add_argument("--machine-id")
    return result


def run_installer(
    command: list[str],
    payload: str,
    environment: dict[str, str],
) -> None:
    """Forward the first interruption and wait through the installer's rollback."""
    process: subprocess.Popen[str] | None = None
    interrupted: int | None = None
    forwarded = False

    def interrupt(signum: int, frame: FrameType | None) -> None:
        nonlocal interrupted, forwarded
        if interrupted is None:
            interrupted = signum
        if process is not None and not forwarded:
            forwarded = True
            try:
                process.send_signal(interrupted)
            except ProcessLookupError:
                pass

    handled = (signal.SIGINT, signal.SIGTERM)
    previous = {signum: signal.signal(signum, interrupt) for signum in handled}
    try:
        # A separate session prevents repeated terminal interrupts from reaching cleanup.
        process = subprocess.Popen(
            command,
            stdin=subprocess.PIPE,
            text=True,
            env=environment,
            start_new_session=True,
        )
        if interrupted is not None:
            interrupt(interrupted, None)
        process.communicate(payload)
    finally:
        for signum, handler in previous.items():
            signal.signal(signum, handler)
    if interrupted is not None:
        raise SystemExit(128 + interrupted)
    if process.returncode:
        raise subprocess.CalledProcessError(process.returncode, command)


def main() -> None:
    args = parser().parse_args()
    try:
        target = host_target()
        if args.command == "join" and args.skip_command_link:
            raise ValueError("--skip-command-link is a home installation option.")
        if args.command == "join" and args.service is not None:
            raise ValueError("A join uses its fixed machine service. Omit --service.")
        if args.command == "join" and target == "darwin" and args.root is not None:
            raise ValueError("An Apple Silicon join uses fixed paths. Omit --root.")
        if args.command == "join" and target == "darwin" and args.isolated_providers:
            raise ValueError("Isolated provider homes are a Linux join option.")
        args.service = args.service or "com.panels.home"
        default_root = (
            Path.home() / "Library/Application Support/PanelsHome"
            if target == "darwin"
            else Path.home() / ".local/share/panels-home"
        )
        if args.command == "join":
            if args.time_zone is not None:
                raise ValueError("Use --time-zone only for a home installation.")
            if not args.home or not args.machine_id:
                raise ValueError(
                    "Join needs --home URL and --machine-id from the owner's join command."
                )
            if target == "darwin":
                # The join step owns the fixed paths. Preflight checks the state folder and the job.
                default_root = (
                    Path.home() / "Library/Application Support/Panels/executor-typescript"
                )
                args.service = "com.panels.executor.typescript"
            else:
                xdg_data = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local/share")
                if args.root is None and not xdg_data.is_absolute():
                    raise ValueError("Linux executor XDG_DATA_HOME must be absolute.")
                default_root = xdg_data / "panels/executor-typescript"
                args.service = "panels-executor-typescript.service"
        args.root = (args.root or default_root).expanduser().absolute()
        preflight(args, target)
        command_link = Path.home() / ".local/bin/panels"
        if args.command == "home" and not args.skip_command_link and os.path.lexists(command_link):
            args.skip_command_link = True
            print(
                f"There is already a panels command, and it stays: {command_link}. "
                f"This home's own command is {args.root / 'app/bin/panels'}.",
                flush=True,
            )
        print("Host prerequisites passed. Select and check the release.", flush=True)
        with tempfile.TemporaryDirectory(prefix="panels-install-") as temporary:
            # Node resolves the entry module. Keep argv on that same path even
            # when macOS supplies a /var alias for its /private/var temp folder.
            work = Path(temporary).resolve()
            archive, receipt = select_publication(args, target, work)
            if args.revision is not None and receipt["revision"] != args.revision:
                raise ValueError("The publication differs from the requested --revision.")
            archive = archive.resolve()
            payload = work / "payload"
            extract_bootstrap(archive, payload, receipt["archive_sha256"], args.command)
            linux_node: Path | None = None
            mac_node: Path | None = None
            if target == "darwin" and args.command == "join":
                mac_node = mac_executor_node(payload, receipt["revision"])
            if target == "linux":
                if args.command == "join":
                    linux_node = linux_executor_node(payload, receipt["revision"])
                check_linux_contract(payload)
            environment = {
                key: value
                for key, value in os.environ.items()
                if not key.startswith(("PLAN_", "LD_", "DYLD_"))
                and key not in ("NODE_OPTIONS", "NODE_PATH")
            }
            if args.command == "home":
                node = payload / "node/bin/node"
                if not node.is_file() or node.is_symlink() or not os.access(node, os.X_OK):
                    raise ValueError("The server release has no executable Node of its own.")
                command = [str(node), str(payload / "server/installation/home_main.ts")]
                value = {
                    "root": str(args.root),
                    "service": args.service,
                    "port": args.port,
                    **({"owner_time_zone": args.time_zone} if args.time_zone is not None else {}),
                    "isolated_providers": args.isolated_providers,
                    "skip_command_link": args.skip_command_link,
                    "archive": str(archive),
                    "archive_sha256": receipt["archive_sha256"],
                    "revision": receipt["revision"],
                }
            elif mac_node is not None:
                command = [
                    str(mac_node),
                    str(payload / "server/environments/mac_executor/join_main.ts"),
                ]
                value = {
                    "archive": str(archive),
                    "archive_sha256": receipt["archive_sha256"],
                    "archive_size": receipt.get("archive_size", archive.stat().st_size),
                    "revision": receipt["revision"],
                    "home_url": args.home,
                    "machine_id": args.machine_id,
                    "credential": getpass.getpass("Private machine credential: "),
                    "home": str(Path.home()),
                }
            else:
                assert linux_node is not None
                command = [
                    str(linux_node),
                    str(payload / "server/environments/linux_executor/join_main.ts"),
                ]
                value = {
                    "archive": str(archive),
                    "archive_sha256": receipt["archive_sha256"],
                    "archive_size": receipt.get("archive_size", archive.stat().st_size),
                    "revision": receipt["revision"],
                    "home_url": args.home,
                    "machine_id": args.machine_id,
                    "isolated_providers": args.isolated_providers,
                    "credential": getpass.getpass("Private machine credential: "),
                    "root": str(args.root),
                    "home": str(Path.home()),
                    "node_executable": str(linux_node),
                }
            print(
                "Release checksum passed. Install the server and machine code."
                if args.command == "home"
                else "Release checksum passed. Install the machine code.",
                flush=True,
            )
            run_installer(
                command,
                json.dumps(value),
                environment,
            )
    except DownloadLimit as error:
        print(f"Regular Staff setup refused: {error}", file=sys.stderr)
        raise SystemExit(DOWNLOAD_LIMIT_STATUS) from None
    except (
        OSError,
        ValueError,
        KeyError,
        TypeError,
        subprocess.SubprocessError,
        tarfile.TarError,
        zipfile.BadZipFile,
    ) as error:
        # Child stderr contains the specific refusal; process arguments contain no secret.
        if isinstance(error, subprocess.CalledProcessError):
            detail = (
                error.stderr.strip()
                if error.stderr
                else "The release installer refused the operation. Read its error above."
            )
        else:
            detail = str(error)
        raise SystemExit("Regular Staff setup refused: " + detail) from None


if __name__ == "__main__":
    main()
