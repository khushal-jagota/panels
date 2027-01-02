#!/usr/bin/env python3
"""Install the server and machine code, or join an extra machine, without a source checkout.

This bootstrap uses Python's standard library and the official public releases.
"""

from __future__ import annotations

import platform
import sys
import tarfile

PROTECTION_SCRIPT = (
    "https://raw.githubusercontent.com/regularstaff/regular-staff/main/scripts/regular_staff_keep_running.sh"
)

# The Python that comes with macOS is 3.9. Refuse before an import that needs 3.11.
if sys.version_info < (3, 11) or not hasattr(tarfile, "data_filter"):
    raise SystemExit(
        "Regular Staff setup refused: "
        + (
            "Regular Staff needs Python 3.11.8 or newer. Install it with Homebrew "
            "(brew install python), then run the command again."
            if sys.platform == "darwin"
            else "This Linux system is too old for Regular Staff. Its Python is "
            + platform.python_version()
            + ", and Regular Staff needs 3.11.8 or newer."
        )
    )

import argparse
import ctypes
import errno
import getpass
import hashlib
import json
import os
import pwd
import re
import shlex
import shutil
import signal
import socket
import subprocess
import tempfile
import time
import urllib.error
import urllib.request
from urllib.parse import urlsplit
import zipfile
from collections.abc import Callable
from datetime import datetime
from http.client import HTTPException, HTTPMessage
from pathlib import Path
from types import FrameType
from typing import IO, Any, NoReturn


def say(text: str, end: str = "\n") -> None:
    """Print a line. A terminal that went away must not stop an install that is under way."""
    try:
        print(text, end=end, flush=True)
    except OSError:
        os.dup2(os.open(os.devnull, os.O_WRONLY), sys.stdout.fileno())


def _run(*arguments: str, check: bool = True) -> subprocess.CompletedProcess[str]:
    return subprocess.run(arguments, check=check, capture_output=True, text=True, timeout=20)


def host_target() -> str:
    pair = (platform.system(), platform.machine())
    if pair == ("Darwin", "arm64"):
        return "darwin"
    if pair == ("Linux", "x86_64"):
        return "linux"
    raise ValueError(
        "Regular Staff needs a Mac with Apple Silicon or a Linux computer with an "
        "Intel or AMD x86-64 processor."
    )


# Before the download, this script cannot read server/installation/names.ts. This is a copy of the
# names that it uses, in JSON form, and server/installation/names.test.ts compares the two.
INSTALLED_NAMES: dict[str, dict[str, Any]] = {
    "mac_home_folder": {"newest": "Library/Application Support/RegularStaff", "earlier": ["Library/Application Support/PanelsHome"]},
    "linux_home_folder": {"newest": ".local/share/regular-staff-home", "earlier": [".local/share/panels-home"]},
    "home_service": {"newest": "com.regularstaff.home", "earlier": ["com.panels.home"]},
    "command": {"newest": ".local/bin/panels", "earlier": []},
    "mac_joined_machine_data_folder": {"newest": "Library/Application Support/RegularStaffMachine", "earlier": ["Library/Application Support/Panels/executor-typescript"]},
    "mac_joined_machine_job": {"newest": "com.regularstaff.machine", "earlier": ["com.panels.executor.typescript"]},
    "linux_joined_machine_folder": {"newest": "regular-staff-machine", "earlier": ["panels/executor-typescript"]},
    "linux_joined_machine_service": {"newest": "regular-staff-machine.service", "earlier": ["panels-executor-typescript.service"]},
    "linux_protection_file": {"newest": "regular-staff.conf", "earlier": []},
    "command_temporary_folder_prefix": {"newest": "panels-install-", "earlier": []}
}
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


# The most that an install holds in each folder, for each byte of the download. The temporary folder
# has the download, the archive from it and one unpacked copy. The install folder has two copies.
TEMPORARY_SPACE_PER_DOWNLOADED_BYTE = 5
INSTALLED_SPACE_PER_DOWNLOADED_BYTE = 6
# The release's installer keeps this free next to what it unpacks: ARCHIVE_SPACE_RESERVE_BYTES in
# server/environments/release/configuration.ts.
KEPT_FREE_BYTES = 1024**3
FULL_DISK = "The disk is full. Make space, then run the command again."


def temporary_folder(target: str) -> Path:
    """Where the command downloads and unpacks. Many Linux systems keep /tmp in memory.

    After a sudo command, the cache folder can belong to root. Then the normal folder must do.
    """
    if target == "linux" and not os.environ.get("TMPDIR"):
        cache = Path(os.environ.get("XDG_CACHE_HOME", ""))
        folder = cache if cache.is_absolute() else Path.home() / ".cache"
        try:
            folder.mkdir(mode=0o700, parents=True, exist_ok=True)
            if os.access(folder, os.W_OK | os.X_OK):
                return folder
        except OSError:
            pass
    try:
        return Path(tempfile.gettempdir())
    except FileNotFoundError:
        raise ValueError(FULL_DISK) from None


def check_free_space(root: Path, temporary: Path, download: int) -> None:
    folder = next(parent for parent in root.parents if parent.is_dir())
    installed = download * INSTALLED_SPACE_PER_DOWNLOADED_BYTE + KEPT_FREE_BYTES
    unpacked = download * TEMPORARY_SPACE_PER_DOWNLOADED_BYTE
    needs = {folder: installed, temporary: unpacked}
    if folder.stat().st_dev == temporary.stat().st_dev:
        needs = {folder: installed + unpacked}
    for place, needed in needs.items():
        free = shutil.disk_usage(place).free
        if free < needed:
            # Needed rounds up and free rounds down, so the two never look the same.
            raise ValueError(
                f"The disk that holds {place} has {free // 10**8 / 10:.1f} GB free, and the install "
                f"needs {-(-needed // 10**8) / 10:.1f} GB. Make space, then run the command again."
            )


def port_is_free(port: int) -> bool:
    with socket.socket() as listener:
        # A canceled home can leave connections in TIME_WAIT after its listener stops.
        listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            listener.bind(("127.0.0.1", port))
            listener.listen()
        except OSError:
            return False
    return True


def release_environment() -> dict[str, str]:
    """The settings of this shell without those that change how a release runs."""
    return {
        key: value
        for key, value in os.environ.items()
        if not key.startswith(("PLAN_", "PANELS_", "REGULAR_STAFF_", "LD_", "DYLD_"))
        and key not in ("NODE_OPTIONS", "NODE_PATH")
    }


class HomeDidNotAnswer(ValueError):
    pass


def ask_home(root: Path, request: dict[str, str]) -> dict[str, Any] | None:
    """One answer of the home's own server/installation/home_control_main.ts. An older home has none."""
    node = root / "app/node/bin/node"
    program = root / "app/server/installation/home_control_main.ts"
    if not (node.is_file() and program.is_file()):
        return None
    result = subprocess.run(
        [node, "--disable-warning=ExperimentalWarning", program],
        input=json.dumps(request),
        stdout=subprocess.PIPE,
        text=True,
        env=release_environment(),
        check=False,
    )
    if result.returncode or not result.stdout.strip():
        raise HomeDidNotAnswer("The home did not answer. Read the reason above, then try again.")
    return dict(json.loads(result.stdout.removesuffix("\n").rsplit("\n", 1)[-1]))


def turn_on_if_off(root: Path) -> None:
    """A home that a person turned off starts again. Any other state changes nothing."""
    listed = ask_home(root, {"command": "list"})
    homes = listed["homes"] if listed else ()
    if not any(
        home["root"] == str(root.resolve()) and home["state"] in ("off", "partly")
        for home in homes
    ):
        return
    say("Regular Staff is already on this computer, but not all of it runs. Turning it on.")
    answer = ask_home(root, {"command": "turn_on", "root": str(root)})
    if answer is None or answer["answer"] != "on":
        raise ValueError(answer["reason"] if answer else "The home did not answer.")
    say(f"Regular Staff is on again. Open {answer['address']} on this machine.")
    raise SystemExit(0)


def refuse_unfinished(
    root: Path, mark: Any, written: float, target: str, remove_unfinished: bool
) -> None:
    """Print a delete command only when the mark proves which install broke off.

    With --remove-unfinished, return if the release's installer can remove the folder itself.
    """
    if not (
        isinstance(mark, dict)
        and mark.get("root") == str(root.resolve())
        and isinstance(service := mark.get("service"), str)
        and isinstance(installer := mark.get("installer_pid"), int)
        and installer > 0
    ):
        raise ValueError(
            f"The last install did not finish, and its record in {root} is not readable. If no "
            "other install is running, move this folder away, then install again."
        )
    # The same rule as installer_runs in server/installation/unfinished.ts: a mark from before this
    # start of the computer has no installer. On macOS, CLOCK_MONOTONIC counts from that start.
    clock = time.CLOCK_BOOTTIME if sys.platform == "linux" else time.CLOCK_MONOTONIC
    if written >= time.time() - time.clock_gettime(clock):
        try:
            os.kill(installer, 0)
            runs = True
        except PermissionError:
            runs = True
        except (ProcessLookupError, OverflowError):
            runs = False
        if runs:
            raise ValueError(
                "The last install is still running. Wait for it to finish, then run the command again."
            )
    files: list[Path] = []
    remove = f"rm -rf {shlex.quote(str(root))}"
    if target == "linux":
        units = Path.home() / ".config/systemd/user"
        files = [
            path for suffix in HOME_UNITS if os.path.lexists(path := units / (service + suffix))
        ]
        # An install that broke off early wrote no start files. Another home can have the name now.
        definition = units / f"{service}.service"
        folder = "WorkingDirectory=" + str(root.resolve()).replace("%", "%%")
        if definition in files and folder not in definition.read_text(errors="replace").split("\n"):
            files = []
        if files:
            remove += (
                f" && rm -f {shlex.join(map(str, files))} && systemctl --user daemon-reload"
            )
    if remove_unfinished and not files:
        return
    raise ValueError(
        "The last install did not finish. Remove what it left with this command, then install "
        f"again: {remove}"
    )


def refuse_existing(
    root: Path, service: str, port: int, target: str, remove_unfinished: bool = False
) -> None:
    """Say what is in the folder: an install that runs, one that is off, or one that broke off.

    Return only for a folder that the release's installer can remove with --remove-unfinished.
    """
    units = Path.home() / ".config/systemd/user"
    definition = (
        Path.home() / f"Library/LaunchAgents/{service}.plist"
        if target == "darwin"
        else units / f"{service}.service"
    )
    # The shorter Mac folder can have either service. An older install keeps its start file.
    if target == "darwin" and not definition.is_file():
        for label in every_form("home_service"):
            candidate = definition.with_name(label + ".plist")
            if candidate.is_file() and str(root / "data/planner.db") in candidate.read_text(errors="replace"):
                definition = candidate
                break
    # server/installation/unfinished.ts keeps this file until the first start.
    try:
        with (root / "installation-unfinished.json").open(encoding="utf-8") as file:
            written = os.fstat(file.fileno()).st_mtime
            try:
                mark = json.load(file)
            except ValueError:
                mark = None
    except (FileNotFoundError, NotADirectoryError):
        # A power loss can come before the mark is complete.
        if (
            remove_unfinished
            and root.is_dir()
            and all(entry.name == "installation-unfinished.json.new" for entry in root.iterdir())
        ):
            return
    else:
        return refuse_unfinished(root, mark, written, target, remove_unfinished)
    if (root / "data/planner.db").is_file():
        try:
            turn_on_if_off(root)
        except HomeDidNotAnswer:
            # Without its start file, the words below would tell the person to move the folder away.
            if not definition.is_file():
                raise
    if not (root / "data/planner.db").is_file() or not definition.is_file():
        raise ValueError(
            f"This folder already exists: {root}. Move it away, or choose another folder with --root."
        )
    found = re.search(
        r"(?:PLAN|REGULAR_STAFF)_PORT(?:=|</key>\s*<string>)([0-9]+)", definition.read_text(errors="replace")
    )
    address = f"http://127.0.0.1:{found[1] if found else port}"
    try:
        # No proxy: this address is on this computer.
        urllib.request.build_opener(urllib.request.ProxyHandler({})).open(address, timeout=10).close()
    except urllib.error.HTTPError:
        pass
    except (OSError, HTTPException):
        # A power loss in the first start can leave them off, and one missing name fails the command.
        started = [
            service + suffix
            for suffix in HOME_UNITS
            if (suffix in (".service", ".machine.service") or suffix.endswith(".timer"))
            and (units / (service + suffix)).is_file()
        ]
        start = (
            "Log out of this Mac and log in again to start it."
            if target == "darwin"
            else f"Start it with this command: systemctl --user enable --now {shlex.join(started)}"
        )
        raise ValueError(
            f"Regular Staff is already on this computer, but it does not run. {start}"
        ) from None
    raise ValueError(f"Regular Staff is already on this computer, and it runs. Open {address}")


def lingers() -> bool:
    state = _run(
        "loginctl", "show-user", str(os.getuid()), "--property=Linger", "--value", check=False
    )
    return state.returncode == 0 and state.stdout.strip() == "yes"


def turn_on_lingering() -> None:
    """Without lingering, systemd stops the services of a person who logs out."""
    if lingers():
        return
    name = pwd.getpwuid(os.getuid()).pw_name
    _run("loginctl", "--no-ask-password", "enable-linger", name, check=False)
    if not lingers():
        raise ValueError(
            "This computer does not let Regular Staff run after you log out. Allow it with this "
            f"command, then install again: sudo loginctl enable-linger {shlex.quote(name)}"
        )
    say("Regular Staff keeps running after you log out.")


def offer_protection() -> None:
    """One administrator command stops a plain kill from ending all services of this person."""
    folder = Path(f"/etc/systemd/system/user@{os.getuid()}.service.d")
    names = INSTALLED_NAMES["linux_protection_file"]
    if any((folder / name).exists() for name in (names["newest"], *names["earlier"])):
        return
    name = pwd.getpwuid(os.getuid()).pw_name
    say(
        "\nAn agent can end Regular Staff on this computer by accident. To prevent that, run this "
        "command once. It asks for your administrator password, and nothing restarts.\n"
        f"curl --proto '=https' -fsSL {PROTECTION_SCRIPT} | sudo sh -s -- {shlex.quote(name)}"
    )


def every_form(key: str) -> list[str]:
    name = INSTALLED_NAMES[key]
    return [name["newest"], *name["earlier"]]


def moved_away(root: Path) -> bool:
    # Only the home's own report can rule it out. An older install may have no report.
    try:
        listed = ask_home(root, {"command": "list"})
    except HomeDidNotAnswer:
        return False
    return bool(listed) and any(
        home["root"] == str(root.resolve()) and home["state"] == "moved"
        for home in listed["homes"]
    )


def leads_to_new_name(path: Path, other: Path) -> bool:
    """A folder that moved to its new name leaves a link at the old one."""
    return path != other and path.is_symlink() and path.resolve() == other.resolve()


def check_other_names(args: argparse.Namespace, target: str) -> None:
    mac = target == "darwin"
    if args.command == "join":
        parent = Path.home() if mac else Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local/share")
        for folder in every_form("mac_joined_machine_data_folder" if mac else "linux_joined_machine_folder"):
            path = parent / folder
            if path != args.root and os.path.lexists(path) and not leads_to_new_name(path, args.root):
                raise ValueError(f"Check the existing machine folder at {path} before joining again.")
        return
    folders = every_form("mac_home_folder" if mac else "linux_home_folder")
    defaults = [Path.home() / folder for folder in folders]
    if args.root not in defaults:
        defaults = [args.root]
        services = [args.service]
    else:
        services = every_form("home_service")
    # Find all candidates before starting even an existing home.
    candidates = []
    for path, service in zip(defaults, services, strict=True):
        numbers = [
            int(match[1])
            for entry in (path.parent.iterdir() if path.parent.is_dir() else ())
            if (match := re.fullmatch(re.escape(path.name) + r"-([0-9]+)", entry.name))
            and os.path.isfile(entry / "data/planner.db")
        ]
        if numbers:
            suffix = f"-{max(numbers)}"
            candidates.append((Path(str(path) + suffix), service + suffix))
        elif os.path.lexists(path) and not any(leads_to_new_name(path, other) for other in defaults):
            candidates.append((path, args.service if path == args.root else service))
    homes = [(path, label) for path, label in candidates if (path / "data/planner.db").is_file()]
    if len(homes) > 1:
        remaining = [(path, label) for path, label in homes if not moved_away(path)]
        if len(remaining) != 1:
            places = " and ".join(str(path) for path, _ in homes)
            raise ValueError(f"Regular Staff found homes in {places}. Check which home to use before trying again.")
        homes = remaining
    for path, service in homes or candidates:
        if path != args.root:
            if not homes:
                raise ValueError(f"Setup found {path}. Check that folder for an existing home before trying again.")
            refuse_existing(path, service, args.port, target)
    if not homes and args.root in defaults and len(defaults) > 1:
        directory = Path.home() / ("Library/LaunchAgents" if mac else ".config/systemd/user")
        for path, service in zip(defaults, services, strict=True):
            definition = directory / (service + (".plist" if mac else ".service"))
            if path != args.root and os.path.lexists(definition):
                raise ValueError(f"Setup found {definition}. Check the existing home before trying again.")


def home_root(target: str) -> Path:
    folders = every_form("mac_home_folder" if target == "darwin" else "linux_home_folder")
    return Path.home() / folders[0]


def socket_too_long(root: Path) -> bool:
    return len(os.fsencode(root.resolve() / "data/link/s.sock")) > 103


def preflight(args: argparse.Namespace, target: str) -> None:
    """Refuse host and namespace conflicts before downloads or installation writes."""
    root = args.root
    if any(ord(character) < 32 or ord(character) == 127 for character in str(root)):
        raise ValueError("The installation root must not contain control characters.")
    check_other_names(args, target)
    if root.exists() or root.is_symlink():
        if args.command == "join" and target == "darwin":
            raise ValueError(f"This Mac already does work for a Regular Staff server: {root}")
        if args.command == "home":
            refuse_existing(root, args.service, args.port, target, args.remove_unfinished)
        else:
            raise ValueError(f"This folder already exists: {root}. Choose another one with --root.")
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", args.service):
        raise ValueError("Use a service name with letters, numbers, dots, and hyphens.")
    if not 1 <= args.port <= 65535:
        raise ValueError("Use a --port from 1 through 65535.")
    if args.command == "home":
        # Match executor_link_socket_path and MAX_SOCKET_PATH_BYTES in server/core/http/executor_link.ts.
        if socket_too_long(root):
            raise ValueError(
                f"The path of the install folder is too long: {root}. Choose a shorter one with --root."
            )
        # Two machine codes in one account would both claim the agents' account skill links. A test
        # home has its own agent folders.
        joined = (Path.home() / folder for folder in every_form("mac_joined_machine_data_folder"))
        if target == "darwin" and not args.isolated_providers and any(map(os.path.lexists, joined)):
            raise ValueError(
                "This Mac already does work for another Regular Staff server. One macOS account "
                "can work for one server. Use another macOS account for this one."
            )
        if not port_is_free(args.port):
            other = next(filter(port_is_free, range(args.port + 1, 65536)), 8768)
            raise ValueError(
                f"Another program uses port {args.port}. Close that program, or add "
                f"--port {other} after the word home in the command."
            )
    if target == "darwin":
        if int(platform.mac_ver()[0].split(".")[0]) < 15:
            raise ValueError("Update this Mac to macOS 15 or newer.")
        domain = f"gui/{os.getuid()}"
        suffixes = (
            ("",)
            if args.command == "join"
            else HOME_LAUNCH_AGENTS
        )
        labels = every_form("mac_joined_machine_job") if args.command == "join" else tuple(args.service + suffix for suffix in suffixes)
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
                "Regular Staff needs systemd. This Linux system does not have the systemctl command."
            )
        if _run("systemctl", "--user", "show-environment", check=False).returncode:
            raise ValueError(
                "This terminal has no login session of its own. Log in to this computer with your "
                "own account, not with su or sudo, then run the command again."
            )
        services = (
            every_form("linux_joined_machine_service")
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

REPOSITORY = "regularstaff/regular-staff"
PREVIOUS_REPOSITORY = "khushal-jagota/panels"
# GitHub keeps the repository ID through a rename.
REPOSITORY_ID = "1308911820"
REPOSITORY_API = f"https://api.github.com/repositories/{REPOSITORY_ID}"
REPOSITORY_NAME = r"[a-zA-Z0-9-]+/(?!\.{1,2}(?:/|$))[a-zA-Z0-9_.-]+"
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


def _copy_limited(source: IO[bytes] | Download, destination: IO[bytes], limit: int) -> None:
    copied = 0
    while chunk := source.read(1024 * 1024):
        copied += len(chunk)
        if copied > limit:
            raise ValueError("The release download is larger than a release package can be.")
        destination.write(chunk)


class Download:
    """One package from GitHub. It shows the progress and knows a line that broke off."""

    def __init__(self, response: Any) -> None:
        self.response = response
        # The bytes that GitHub promised, or None.
        self.size: int | None = response.length
        self.received = 0
        self.shown = -1

    def read(self, limit: int) -> bytes:
        try:
            chunk = self.response.read1(min(limit, 256 * 1024))
        except (OSError, HTTPException):
            chunk = b""
            complete = False
        else:
            complete = self.size is None or self.received + len(chunk) >= self.size
        if not chunk and not complete:
            raise ValueError("The connection was lost during the download. Run the command again.")
        self.received += len(chunk)
        self.show()
        return chunk

    def show(self) -> None:
        megabytes = f"{self.received / 1e6:.0f} MB"
        if self.size:
            percent = self.received * 100 // self.size
            megabytes = f"{self.received / 1e6:.0f} of {self.size / 1e6:.0f} MB ({percent}%)"
            step = percent if sys.stdout.isatty() else percent // 10
        else:
            step = self.received // (1_000_000 if sys.stdout.isatty() else 10_000_000)
        if step == self.shown:
            return
        self.shown = step
        line = f"Downloading Regular Staff: {megabytes}"
        if sys.stdout.isatty():
            say(f"\r{line}  ", end="")
        else:
            say(line)


class NotGiven(ValueError):
    """GitHub gave no answer or refused. It did not give wrong content."""


class DownloadLimit(NotGiven):
    """GitHub's hourly limit for one internet address."""


# scripts/regular_staff_server_setup.sh tells this end from the others by its exit status.
DOWNLOAD_LIMIT_STATUS = 75


def _release_asset_number(address: str) -> bool:
    # GitHub puts the owning repository ID in the asset URL. This path format is not guaranteed.
    url = urlsplit(address)
    if url.scheme != "https" or url.netloc != "release-assets.githubusercontent.com":
        return False
    match = re.match(r"/github-production-release-asset/([0-9]+)/", url.path)
    if not match:
        return False
    if match[1] != REPOSITORY_ID or ".." in urllib.parse.unquote(url.path).split("/"):
        raise ValueError("The release file belongs to another repository.")
    return True


class DownloadRedirect(urllib.request.HTTPRedirectHandler):
    """Fixed files must reach GitHub's numbered asset host before we read any bytes."""

    verified = False
    max_redirections = 5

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
        if req.full_url.startswith(f"{REPOSITORY_API}/releases?"):
            raise ValueError("The numbered release list cannot redirect.")
        numbered = _release_asset_number(newurl)
        if self.verified:
            raise NotGiven("Unknown asset redirect")
        if req.full_url.startswith("https://github.com/"):
            if numbered:
                self.verified = True
            elif newurl.startswith("https://github.com/"):
                suffix = req.full_url[req.full_url.index("/releases/download/"):]
                if not re.fullmatch(rf"https://github\.com/{REPOSITORY_NAME}" + re.escape(suffix), newurl):
                    raise ValueError("GitHub redirected to a different release file.")
            else:
                raise NotGiven("Unknown asset address")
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
    redirects = DownloadRedirect()
    opener = urllib.request.build_opener(redirects)
    try:
        response = opener.open(request, timeout=30)
    except urllib.error.HTTPError as error:
        # GitHub answers 403 or 429 when one internet address asks too often in an hour.
        if error.code == 429 or (
            error.code == 403 and error.headers.get("x-ratelimit-remaining") == "0"
        ):
            raise DownloadLimit(
                "GitHub stopped the download, because this network asked too often. Try again in an hour."
            ) from None
        raise NotGiven(
            f"GitHub did not give the download ({error.code}). Try again later."
        ) from None
    except (OSError, HTTPException) as error:
        raise NotGiven(
            "This computer cannot reach GitHub. Check the internet connection, then run the command "
            "again."
        ) from error
    with response:
        if address.startswith(RELEASE_FILES + "/") and not redirects.verified:
            raise NotGiven("Missing asset address")
        if destination is None:
            return json.load(response)
        with destination.open("xb") as stream:
            try:
                _copy_limited(Download(response), stream, limit)
            finally:
                if sys.stdout.isatty():
                    say("")
    return None


# GitHub lists only the first 1,000 releases, 100 on a page. It refuses each page after them.
RELEASE_LIST_PAGES = 10


def _published_releases(revision: str | None) -> list[dict[str, Any]]:
    """Published server releases, newest first. GitHub's own list order is not that order."""
    prefix = "server-" if revision is None else f"server-{revision}-"
    found: list[tuple[float, dict[str, Any]]] = []
    for page in range(1, RELEASE_LIST_PAGES + 1):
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
    recorded = source.get("repository")
    publisher = original.get("publishing_run")
    current = recorded
    if release is not None:
        match = re.fullmatch(
            rf"https://github\.com/({REPOSITORY_NAME})/releases/tag/{re.escape(tag)}",
            str(release.get("html_url")),
        )
        current = match[1] if match else None
    if (
        not _matches(recorded, REPOSITORY_NAME)
        or not current or recorded not in (current, REPOSITORY, PREVIOUS_REPOSITORY)
        or ("publishing_run" in original and (
            not isinstance(publisher, dict) or publisher.get("repository") != recorded
            or publisher.get("workflow_ref") != source.get("workflow_ref")
        ))
        or source.get("event") != "push"
        or source.get("ref") != "refs/heads/main"
        or source.get("workflow_path") != PUBLICATION_WORKFLOW
        or source.get("workflow_ref") != f"{recorded}/{PUBLICATION_WORKFLOW}@refs/heads/main"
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
            (item for item in release["assets"] if item["name"] in ("publication.json", "release.json")), None
        )
        if proof is None:
            continue
        original = _api(f"releases/assets/{proof['id']}", accept="application/octet-stream")
        receipt = _trusted_receipt(release, original, target, command)
        if receipt is not None:
            return receipt
    raise ValueError("No release with a package for this machine exists yet.")


def download_release(
    receipt: dict[str, Any], command: str, work: Path, root: Path | None = None
) -> Path:
    """Fetch the sealed archive that a receipt from one of the two ways names."""
    # A join package names no contract here. Its check follows the download.
    contract = (receipt.get("manifest") or {}).get("runtime_contract") or {}
    if contract.get("system") == "linux":
        check_linux_contract(contract)
    # A release from before artifact_size has no size here.
    if root is not None and type(receipt.get("artifact_size")) is int:
        check_free_space(root, work.parent, receipt["artifact_size"])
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
    target: str, command: str, revision: str | None, work: Path, root: Path | None = None
) -> tuple[Path, dict[str, Any]]:
    """The fixed address first. GitHub's list, with all its checks, when GitHub gives nothing there."""
    receipt = find_fixed_release(target, command, revision)
    if receipt is not None:
        try:
            return download_release(receipt, command, work, root), receipt
        except NotGiven:
            pass
    receipt = find_release(target, command, revision)
    return download_release(receipt, command, work, root), receipt


# --- End of release source ---------------------------------------------------------------


def select_publication(
    args: argparse.Namespace,
    target: str,
    work: Path,
) -> tuple[Path, dict[str, Any]]:
    """A supplied archive and receipt, or the newest release from the release source."""
    # Only a home install checks the space.
    root = args.root if args.command == "home" else None
    if args.archive is not None:
        if args.receipt is None:
            raise ValueError("Supply --receipt with --archive.")
        if root is not None:
            check_free_space(root, work.parent, args.archive.stat().st_size)
        receipt = json.loads(args.receipt.read_text())
        return args.archive, select_receipt(receipt, target, args.command)
    if args.receipt is not None:
        raise ValueError("Supply --archive with --receipt.")
    return fetch_newest_release(target, args.command, args.revision, work, root)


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


# The same folders as HOST_PATH in server/environments/release/admission.ts.
SYSTEM_PROGRAM_FOLDERS = "/usr/local/bin:/usr/bin:/bin"


def linux_release() -> dict[str, str]:
    try:
        return platform.freedesktop_os_release()
    except OSError:
        return {}


def tested_linux(contract: dict[str, Any]) -> bool:
    """A tested system, or one that names a tested system as its base."""
    release = linux_release()
    family = release.get("ID_LIKE", "").split()
    return any(
        (item["distribution"], item["version"]) == (release.get("ID"), release.get("VERSION_ID"))
        or (
            item["distribution"] in family
            and "codename" in item
            and item["codename"] == release.get(item["distribution"].upper() + "_CODENAME")
        )
        for item in contract["platforms"]
    )


def minimum_glibc(contract: dict[str, Any]) -> str:
    """The home of a package without this fact updates only on the exact systems that it names."""
    if "minimum_glibc" in contract:
        return str(contract["minimum_glibc"])
    release = linux_release()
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
        names = " and ".join(
            item["distribution"].capitalize() + " " + item["version"]
            for item in contract["platforms"]
        )
        system = " ".join(
            release[key] for key in ("NAME", "VERSION_ID") if release.get(key)
        ) or "this Linux system"
        raise ValueError(f"Regular Staff does not run on {system}. It runs on {names}.")
    return str(supported["minimum_glibc"])


def check_linux_contract(contract: dict[str, Any]) -> None:
    """Check loader prerequisites before the download, and before the sealed runtime can start."""
    minimum = minimum_glibc(contract)
    libc, version = platform.libc_ver()
    if libc != "glibc":
        raise ValueError(
            "This system does not have the C library that Regular Staff needs: "
            f"glibc {minimum} or newer."
        )
    if tuple(map(int, version.split("."))) < tuple(map(int, minimum.split("."))):
        raise ValueError(
            f"The C library of this system is too old: glibc {version}. Regular Staff needs glibc "
            f"{minimum} or newer. Update the system, then run the command again."
        )
    feature_sets = [
        set(line.split(":", 1)[1].split())
        for line in Path("/proc/cpuinfo").read_text().splitlines()
        if line.startswith("flags")
    ]
    if not feature_sets or any(
        not set(contract["cpu_features"]) <= flags for flags in feature_sets
    ):
        raise ValueError(
            "The processor of this computer is too old for Regular Staff. It needs an Intel or AMD "
            "processor from about 2013 or newer, with AVX2."
        )
    for library in contract["external_libraries"]:
        try:
            ctypes.CDLL(library)
        except OSError as error:
            raise ValueError(
                f"This system does not have the library {library}, which Regular Staff needs."
            ) from error
    for executable in contract["external_executables"]:
        if shutil.which(executable, path=SYSTEM_PROGRAM_FOLDERS) is None:
            raise ValueError(
                f"This system does not have the program {executable}, which Regular Staff needs."
            )


def linux_executor_node(payload: Path, revision: str) -> Path:
    """Bind the native executor target before any downloaded helper executes."""
    manifest = json.loads((payload / "manifest.json").read_text())
    contract = manifest.get("runtime_contract") if isinstance(manifest, dict) else None
    if (
        not isinstance(contract, dict)
        or type(contract.get("version")) is not int
        or contract["version"] != 2
        or (contract.get("system"), contract.get("architecture")) != ("linux", "x86_64")
        or contract.get("node_major") != 26
        or contract.get("minimum_node_version") != "26.0.0"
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
    node = payload / "node/bin/node"
    if not node.is_file() or node.is_symlink() or not os.access(node, os.X_OK):
        raise ValueError("The Linux machine package has no executable Node of its own.")
    if not re.fullmatch(r"v26\.\d+\.\d+", _run(str(node), "--version").stdout.strip()):
        raise ValueError("The Linux machine package requires Node 26.")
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
    result.add_argument(
        "--remove-unfinished", action="store_true",
        help="Home only: remove what an install that broke off left, then install.",
    )
    result.add_argument("--home")
    result.add_argument("--machine-id")
    return result


# The step lines of the release's installer, in the words of the person who reads them.
INSTALLER_STEPS = {
    "Checking the release.": "Unpacking.",
    "Preparing the database.": "Making a place for your work.",
    "Preparing the machine code.": "Getting ready for agents.",
    "Starting the server.": "Starting Regular Staff.",
    "Starting the machine code.": "Connecting this computer.",
}
INSTALLER_REFUSAL = "Home setup refused: "
# A last line for a person who has the source code, and a repeat of what this script says.
UNUSED_LINES = ("Next steps: see ops/", "Use this home's command: ")
STOPPED = "Stopped. Nothing was installed. Run the command again when you are ready."
STOPPED_TOO_LATE = "The stop came too late: Regular Staff is installed."


class HomeInstallerOutput:
    """Every published release speaks to its programmer. Say its lines in plain words."""

    def __init__(self) -> None:
        self.refusal: str | None = None

    def line(self, text: str) -> None:
        if text.startswith(INSTALLER_REFUSAL):
            self.refusal = text.removeprefix(INSTALLER_REFUSAL)
        elif text.startswith("Installed Regular Staff at ") and sys.stdout.isatty():
            pass
        elif not text.startswith(UNUSED_LINES):
            say(INSTALLER_STEPS.get(text, text))

    def reason(self) -> str:
        reason = self.refusal or "The install stopped before its end."
        if "free space" in reason or "ENOSPC" in reason:
            return FULL_DISK
        if reason.startswith("The home did not report ready release "):
            return "Regular Staff did not start, so the install was undone. Run the command again."
        return reason


def open_browser(address: str) -> bool:
    """Only for a person who sits at this computer."""
    if not sys.stdout.isatty() or os.environ.get("SSH_CONNECTION"):
        return False
    if sys.platform == "darwin":
        opener = "/usr/bin/open"
    elif os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY"):
        opener = shutil.which("xdg-open")
    else:
        opener = None
    if opener is None:
        return False
    subprocess.Popen(
        [opener, address],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
    )
    return True


def run_installer(
    command: list[str],
    payload: str,
    environment: dict[str, str],
    read_line: Callable[[str], None] | None = None,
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
            stdout=None if read_line is None else subprocess.PIPE,
            stderr=None if read_line is None else subprocess.STDOUT,
            text=True,
            errors="replace",
            env=environment,
            start_new_session=True,
        )
        if interrupted is not None:
            interrupt(interrupted, None)
        if read_line is None:
            process.communicate(payload)
        else:
            assert process.stdin is not None and process.stdout is not None
            try:
                with process.stdin as stream:
                    stream.write(payload)
            except BrokenPipeError:
                pass
            for line in process.stdout:
                read_line(line.rstrip("\n"))
            process.wait()
    finally:
        for signum, handler in previous.items():
            signal.signal(signum, handler)
    if interrupted is not None:
        raise SystemExit(128 + interrupted)
    if process.returncode:
        raise subprocess.CalledProcessError(process.returncode, command)


def main() -> None:
    args = parser().parse_args()
    stopped = STOPPED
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
        if args.command == "home":
            args.service = args.service or INSTALLED_NAMES["home_service"]["newest"]
            default_root = home_root(target)
        else:
            if args.time_zone is not None:
                raise ValueError("Use --time-zone only for a home installation.")
            if not args.home or not args.machine_id:
                raise ValueError(
                    "Join needs --home URL and --machine-id from the owner's join command."
                )
            if target == "darwin":
                # The join step owns the fixed paths. Preflight checks the state folder and the job.
                data_folder = INSTALLED_NAMES["mac_joined_machine_data_folder"]["newest"]
                default_root = Path.home() / data_folder
                args.service = INSTALLED_NAMES["mac_joined_machine_job"]["newest"]
            else:
                xdg_data = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local/share")
                if args.root is None and not xdg_data.is_absolute():
                    raise ValueError("Linux executor XDG_DATA_HOME must be absolute.")
                default_root = xdg_data / INSTALLED_NAMES["linux_joined_machine_folder"]["newest"]
                args.service = INSTALLED_NAMES["linux_joined_machine_service"]["newest"]
        args.root = (args.root or default_root).expanduser().absolute()
        preflight(args, target)
        command_link = Path.home() / INSTALLED_NAMES["command"]["newest"]
        if args.command == "home" and not args.skip_command_link and os.path.lexists(command_link):
            args.skip_command_link = True
            say(
                f"There is already a panels command, and it stays: {command_link}. "
                f"The command of this install is {args.root / 'app/bin/panels'}.",
            )
        if args.archive is None:
            # desktop/scripts/prove_server_setup.mjs waits for this line.
            say("Looking for the newest version.")
        prefix = INSTALLED_NAMES["command_temporary_folder_prefix"]["newest"]
        with tempfile.TemporaryDirectory(prefix=prefix, dir=temporary_folder(target)) as temporary:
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
                contract = json.loads((payload / "manifest.json").read_text())["runtime_contract"]
                check_linux_contract(contract)
                if not tested_linux(contract):
                    say("We did not test Regular Staff on this system.")
            environment = release_environment()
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
                    **({"remove_unfinished": True} if args.remove_unfinished and os.path.lexists(args.root) else {}),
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
                }
            if args.command == "join":
                say("Installing. This takes about a minute.")
                run_installer(command, json.dumps(value), environment)
                stopped = STOPPED_TOO_LATE
                if target == "linux":
                    offer_protection()
                return
            # The installer of a newer package does this itself.
            if target == "linux" and "minimum_glibc" not in contract:
                turn_on_lingering()
            say("Installing Regular Staff. This takes about a minute.")
            output = HomeInstallerOutput()
            try:
                run_installer(command, json.dumps(value), environment, read_line=output.line)
                stopped = STOPPED_TOO_LATE
            except subprocess.CalledProcessError:
                raise ValueError(output.reason()) from None
            except SystemExit:
                # A rollback that could not finish leaves the folder and says why.
                if not os.path.lexists(args.root):
                    end = STOPPED
                elif output.refusal is None:
                    end = STOPPED_TOO_LATE
                else:
                    end = f"Regular Staff setup refused: {output.refusal}"
                print(f"\n{end}", file=sys.stderr)
                raise
        address = f"http://127.0.0.1:{args.port}"
        say("\nRegular Staff is running.")
        if open_browser(address):
            say(f"It opens in your browser. The address is {address}")
        else:
            say(f"Open {address} in a browser on this computer.")
        if target == "linux":
            offer_protection()
    except KeyboardInterrupt:
        print(f"\n{stopped}", file=sys.stderr)
        raise SystemExit(128 + signal.SIGINT) from None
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
                else "The install stopped. Read the reason above."
            )
        elif isinstance(error, OSError) and error.errno == errno.ENOSPC:
            detail = FULL_DISK
        else:
            detail = str(error)
        raise SystemExit("Regular Staff setup refused: " + detail) from None


if __name__ == "__main__":
    main()
