"""Installer interruption must wait until the sealed installer completes rollback."""
from __future__ import annotations

import contextlib
import copy
import hashlib
import io
import json
import os
import re
import urllib.error
import urllib.request
import zipfile
from email.message import Message
from pathlib import Path
import shutil
import signal
import socket
import subprocess
import sys
import tarfile
import tempfile
import time
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

import regular_staff_install


class InstallerInterruption(unittest.TestCase):
    def test_term_reaches_installer_and_waits_for_rollback(self) -> None:
        with tempfile.TemporaryDirectory(prefix="panels-bootstrap-test-") as temporary:
            ready = Path(temporary) / "ready"
            cleaned = Path(temporary) / "cleaned"
            # A regressed bootstrap can die before it forwards TERM. The child remains
            # bounded even in that failure, and the outer test retains its own process.
            child = """
import signal, sys, time
from pathlib import Path
ready, cleaned = map(Path, sys.argv[1:])
def stop(signum, frame):
    time.sleep(0.1)
    cleaned.write_text('rollback complete')
    sys.exit(0)
signal.signal(signal.SIGTERM, stop)
ready.write_text('ready')
sys.stdin.read()
deadline = time.monotonic() + 5
while time.monotonic() < deadline:
    time.sleep(0.01)
"""
            wrapper = """
import os, sys
sys.path.insert(0, sys.argv[1])
from regular_staff_install import run_installer
run_installer([sys.executable, '-c', sys.argv[2], *sys.argv[3:]], '{}', dict(os.environ))
"""
            process = subprocess.Popen(
                [sys.executable, "-c", wrapper, str(Path(__file__).parent.resolve()), child,
                 str(ready), str(cleaned)],
                env={**os.environ, "PYTHONDONTWRITEBYTECODE": "1"},
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
            )
            try:
                deadline = time.monotonic() + 5
                while not ready.exists() and process.poll() is None and time.monotonic() < deadline:
                    time.sleep(0.01)
                self.assertTrue(ready.exists(), "The installer child did not start")
                process.send_signal(signal.SIGTERM)
                stdout, stderr = process.communicate(timeout=10)
                self.assertEqual(process.returncode, 128 + signal.SIGTERM, (stdout, stderr))
                self.assertEqual(cleaned.read_text(), "rollback complete")
            finally:
                if process.poll() is None:
                    process.kill()
                process.communicate(timeout=10)


class LostTerminal(unittest.TestCase):
    def test_lines_for_a_terminal_that_went_away_do_not_end_the_script(self) -> None:
        script = "import regular_staff_install as i; i.say('one'); i.say('two')"
        reader, writer = os.pipe()
        os.close(reader)
        try:
            ended = subprocess.run(
                [sys.executable, "-B", "-c", script], stdout=writer, stderr=subprocess.PIPE,
                cwd=Path(__file__).parent, timeout=10,
            )
        finally:
            os.close(writer)
        self.assertEqual((ended.returncode, ended.stderr), (0, b""))


class HostNode(unittest.TestCase):
    # Existing release-source and interruption tests do not exercise prerequisites.
    # Prove both platform preflights never select or execute the account's Node.
    def test_home_preflight_needs_no_node(self) -> None:
        import argparse
        with tempfile.TemporaryDirectory(prefix="panels-no-host-node-") as temporary:
            home = Path(temporary)
            args = argparse.Namespace(
                command="home", root=home / "new", service="proof", port=18767,
                isolated_providers=False,
            )
            def run(*arguments, **kwargs):
                self.assertNotIn("node", " ".join(arguments))
                ready = "show-environment" in arguments
                return subprocess.CompletedProcess(arguments, 0 if ready else 1, "not-found", "Could not find service")
            def which(name, **kwargs):
                self.assertNotEqual(name, "node")
                return "/usr/bin/" + name
            # The sealed installer resolves aliases. Keep this fixture independent of TMPDIR length.
            suffix = "/data/link/s.sock"
            prefix = "/fictional/é"
            limit = prefix + "x" * (103 - len((prefix + suffix).encode()))
            with patch.object(Path, "home", return_value=home), \
                 patch.object(regular_staff_install, "_run", run), \
                 patch.object(regular_staff_install.shutil, "which", which), \
                 patch.object(regular_staff_install.platform, "mac_ver", return_value=("15.0", (), "")), \
                 patch.object(Path, "resolve", return_value=Path(limit)) as resolved, \
                 patch.object(regular_staff_install.socket, "socket"):
                with patch.object(regular_staff_install.platform, "machine", return_value="unsupported"):
                    with self.assertRaisesRegex(ValueError, "Apple Silicon.*Linux"):
                        regular_staff_install.host_target()
                with patch.object(regular_staff_install.shutil, "which", return_value=None):
                    with self.assertRaisesRegex(ValueError, "needs systemd"):
                        regular_staff_install.preflight(args, "linux")
                join_args = argparse.Namespace(command="join", root=home / "new", service="proof", port=18767)
                regular_staff_install.preflight(join_args, "linux")
                self.assertFalse(join_args.root.exists())
                for target, old, new in (("linux", ".local/share/panels-home", ".local/share/regular-staff-home"),
                                         ("darwin", "Library/Application Support/PanelsHome", "Library/Application Support/RegularStaff")):
                    request = argparse.Namespace(command="home", root=home / old, service="com.panels.home", port=18767)
                    other = home / new
                    other.mkdir(parents=True)
                    with self.assertRaisesRegex(ValueError, "Check that folder"):
                        regular_staff_install.preflight(request, target)
                    self.assertTrue(other.is_dir())
                    (other / "data").mkdir()
                    (other / "data/planner.db").touch()
                    with patch.object(regular_staff_install, "refuse_existing", side_effect=ValueError("existing")) as existing:
                        with self.assertRaisesRegex(ValueError, "existing"):
                            regular_staff_install.preflight(request, target)
                        existing.assert_called_once_with(other, "com.regularstaff.home", 18767, target)
                        (request.root / "data").mkdir(parents=True)
                        (request.root / "data/planner.db").touch()
                        with self.assertRaisesRegex(ValueError, "found homes in"):
                            regular_staff_install.preflight(request, target)
                        existing.assert_called_once()
                        # A home that moved leaves a link at its old name.
                        shutil.rmtree(request.root)
                        request.root.symlink_to(other)
                        for root, service in ((request.root, "com.panels.home"), (other, "com.regularstaff.home")):
                            existing.reset_mock()
                            again = argparse.Namespace(command="home", root=root, service=service, port=18767, remove_unfinished=False)
                            with self.assertRaisesRegex(ValueError, "existing"):
                                regular_staff_install.preflight(again, target)
                            self.assertEqual(existing.call_args.args[:2], (other, "com.regularstaff.home"))
                    request.root.unlink()
                    shutil.rmtree(other)
                for target in ("linux", "darwin"):
                    with self.subTest(target=target):
                        regular_staff_install.preflight(args, target)
                # A server that moved away and back can be the only one left, in a numbered folder.
                # A folder that only has such a name is no server.
                (home / "new-old").mkdir()
                (home / "new-11").mkdir()
                for target in ("linux", "darwin"):
                    regular_staff_install.preflight(args, target)
                for number in (2, 10):
                    (home / f"new-{number}/data").mkdir(parents=True)
                    (home / f"new-{number}/data/planner.db").touch()
                for target in ("linux", "darwin"):
                    with self.assertRaisesRegex(ValueError, "folder already exists: .*/new-10[.].*another folder"):
                        regular_staff_install.preflight(args, target)
                for number in (2, 10):
                    shutil.rmtree(home / f"new-{number}")
                # A Mac that works for another home refuses. Only a test home may pass.
                joined = home / "Library/Application Support/Panels/executor-typescript"
                joined.mkdir(parents=True)
                with self.assertRaisesRegex(ValueError, "already does work for another"):
                    regular_staff_install.preflight(args, "darwin")
                regular_staff_install.preflight(args, "linux")
                args.isolated_providers = True
                regular_staff_install.preflight(args, "darwin")
                for target, leftover in (
                    ("linux", home / ".config/systemd/user/proof.machine.service"),
                    ("darwin", home / "Library/LaunchAgents/proof.machine.plist"),
                ):
                    leftover.parent.mkdir(parents=True)
                    leftover.touch()
                    with self.assertRaisesRegex(ValueError, "file already exists.*proof.machine"):
                        regular_staff_install.preflight(args, target)
                    leftover.unlink()
                resolved.return_value = Path(limit + "x")
                with self.assertRaisesRegex(ValueError, "too long.*shorter one with --root"):
                    regular_staff_install.preflight(args, "darwin")
        self.join_uses_only_the_packaged_node()

    def join_uses_only_the_packaged_node(self) -> None:
        with tempfile.TemporaryDirectory(prefix="panels-join-node-") as temporary:
            # The system resolves /var on a Mac.
            place = Path(temporary).resolve()
            own, system = place / "nvm", place / "usr"
            def node(folder: Path, answer: str) -> Path:
                folder.mkdir(parents=True, exist_ok=True)
                (folder / "node").write_text(f"#!/bin/sh\n{answer}\n")
                (folder / "node").chmod(0o755)
                return folder / "node"
            payload = place / "payload"
            payload.mkdir()
            revision = "a" * 40
            (payload / "manifest.json").write_text(json.dumps({
                "app_sha": revision,
                "runtime_contract": {
                    "version": 2, "system": "linux", "architecture": "x86_64", "node_major": 26,
                    "minimum_node_version": "26.0.0",
                },
            }))
            (payload / "mac-runtime.json").write_text(json.dumps({
                "schema_version": 1, "platform": "linux", "architecture": "x86_64",
                "role": "executor", "application_revision": revision,
            }))
            node(own, "echo v26.1.0")
            host = node(system, "echo v26.2.0")
            packaged = payload / "node/bin"
            with patch.dict(os.environ, {"PATH": f"{own}:{system}:/usr/bin:/bin"}), \
                 patch.object(regular_staff_install, "SYSTEM_PROGRAM_FOLDERS", str(system)):
                with self.assertRaisesRegex(ValueError, "no executable Node"):
                    regular_staff_install.linux_executor_node(payload, revision)
                bundled = node(packaged, "echo v22.24.0")
                with self.assertRaisesRegex(ValueError, "requires Node 26"):
                    regular_staff_install.linux_executor_node(payload, revision)
                bundled.unlink()
                bundled.symlink_to(host)
                with self.assertRaisesRegex(ValueError, "no executable Node"):
                    regular_staff_install.linux_executor_node(payload, revision)
                bundled.unlink()
                node(packaged, "echo v26.0.0")
                self.assertEqual(regular_staff_install.linux_executor_node(payload, revision), bundled)


class ExistingInstall(unittest.TestCase):
    """Each state of the install folder needs another next step from the person."""

    def test_says_what_is_there_and_where(self) -> None:
        with tempfile.TemporaryDirectory() as temporary, \
             patch.object(Path, "home", return_value=Path(temporary)):
            root = Path(temporary) / "panels-home"
            (root / "data").mkdir(parents=True)
            unit = Path(temporary) / ".config/systemd/user/proof.service"
            unit.parent.mkdir(parents=True)
            unit.write_text('Environment="REGULAR_STAFF_PORT=18999"\n')

            def said() -> str:
                with self.assertRaises(ValueError) as refusal:
                    regular_staff_install.refuse_existing(root, "proof", 8767, "linux")
                return str(refusal.exception)

            self.assertIn("Move it away", said())
            (root / "data/planner.db").touch()
            with patch("urllib.request.OpenerDirector.open", return_value=io.BytesIO()):
                self.assertIn("it runs. Open http://127.0.0.1:18999", said())
                shorter = Path(temporary) / "Library/Application Support/PanelsHome"
                (shorter / "data").mkdir(parents=True)
                (shorter / "data/planner.db").touch()
                agent = Path(temporary) / "Library/LaunchAgents/com.panels.home.plist"
                agent.parent.mkdir(parents=True)
                agent.write_text(f"<key>REGULAR_STAFF_DB_PATH</key><string>{shorter}/data/planner.db</string>"
                                 "<key>REGULAR_STAFF_PORT</key><string>18998</string>")
                with self.assertRaisesRegex(ValueError, "it runs. Open http://127.0.0.1:18998"):
                    regular_staff_install.refuse_existing(shorter, "com.regularstaff.home", 8767, "darwin")
            with patch("urllib.request.OpenerDirector.open", side_effect=ConnectionRefusedError):
                self.assertTrue(said().endswith("systemctl --user enable --now proof.service"))
                for suffix in regular_staff_install.HOME_UNITS[1:]:
                    (unit.parent / f"proof{suffix}").touch()
                self.assertTrue(said().endswith(
                    "systemctl --user enable --now proof.service proof.machine.service "
                    "proof.backup.timer proof.maintenance.timer proof.stall-watchdog.timer"
                ))
            for state, answer, words in (
                ("off", {"answer": "refused", "reason": "An update runs."}, "An update runs."),
                ("on", None, "systemctl --user enable --now"),
            ):
                homes = {"homes": [{"root": str(root.resolve()), "state": state}]}
                with patch.object(regular_staff_install, "ask_home", side_effect=[homes, answer]), \
                     patch("urllib.request.OpenerDirector.open", side_effect=ConnectionRefusedError):
                    self.assertIn(words, said())
            failed = regular_staff_install.HomeDidNotAnswer("The home did not answer.")
            with patch.object(regular_staff_install, "ask_home", side_effect=failed), \
                 patch("urllib.request.OpenerDirector.open", side_effect=ConnectionRefusedError):
                self.assertIn("systemctl --user enable --now", said())
            homes["homes"][0]["state"] = "off"
            with patch.object(regular_staff_install, "ask_home", side_effect=[
                homes, {"answer": "on", "address": "http://127.0.0.1:18999"},
            ]) as asked, self.assertRaises(SystemExit) as end:
                regular_staff_install.refuse_existing(root, "proof", 8767, "linux")
            self.assertEqual(end.exception.code, 0)
            self.assertEqual(asked.call_args.args[1], {"command": "turn_on", "root": str(root)})

            for target, folder, earlier in (
                ("linux", ".local/share/regular-staff-home", "panels-home"),
                ("darwin", "Library/Application Support/RegularStaff", "PanelsHome"),
            ):
                current = Path(temporary) / folder
                previous = current.with_name(earlier)
                for path in (previous, current):
                    (path / "data").mkdir(parents=True, exist_ok=True)
                    (path / "data/planner.db").touch()
                request = SimpleNamespace(command="home", root=current, service="com.regularstaff.home",
                                          port=8767, remove_unfinished=False)
                for active, moved in ((previous, current), (current, previous)):
                    report = {"homes": [
                        {"root": str(moved.resolve()), "state": "moved"},
                        {"root": str(active.resolve()), "state": "off"},
                    ]}
                    def control(path, action):
                        if action["command"] == "list":
                            return report
                        self.assertEqual(path, active)
                        self.assertEqual(action, {"command": "turn_on", "root": str(active)})
                        return {"answer": "on", "address": "http://127.0.0.1:18999"}
                    with patch.object(regular_staff_install, "ask_home", side_effect=control) as asked:
                        with self.assertRaises(SystemExit) as end:
                            regular_staff_install.preflight(request, target)
                        self.assertEqual(end.exception.code, 0)
                        report["homes"][0]["state"] = "off"
                        asked.reset_mock()
                        with self.assertRaisesRegex(ValueError, "found homes in"):
                            regular_staff_install.preflight(request, target)
                        self.assertTrue(all(call.args[1]["command"] == "list" for call in asked.call_args_list))

    def test_a_second_run_never_names_what_another_install_uses(self) -> None:
        with tempfile.TemporaryDirectory() as temporary, \
             patch.object(Path, "home", return_value=Path(temporary)):
            root = Path(temporary).resolve() / "panels-home"
            root.mkdir()
            units = Path(temporary) / ".config/systemd/user"
            units.mkdir(parents=True)
            path = root / "installation-unfinished.json"

            def said(**changes: object) -> str:
                path.write_text(json.dumps({
                    "version": 1, "root": str(root), "service": "proof",
                    "installer_pid": os.getpid(), "database_sha256": None, **changes,
                }))
                return refusal()

            def refusal() -> str:
                with self.assertRaises(ValueError) as refused:
                    regular_staff_install.refuse_existing(root, "normal", 8767, "linux")
                return str(refused.exception)

            # The first install still works.
            running = said()
            self.assertIn("still running", running)
            self.assertNotIn("rm ", running)

            # The same mark from before the last start of the computer, whose number is used again.
            os.utime(path, (1, 1))
            self.assertTrue(refusal().endswith(f"install again: rm -rf {root}"))

            with subprocess.Popen([sys.executable, "-c", ""]) as ended:
                pass
            files = [units / f"proof{suffix}" for suffix in regular_staff_install.HOME_UNITS]
            for file in files:
                file.write_text(f"[Service]\nWorkingDirectory={root}\n")
            for name in ("normal.service", "proof.test.service"):
                (units / name).touch()
            self.assertTrue(said(installer_pid=ended.pid).endswith(
                f"rm -rf {root} && rm -f {' '.join(map(str, files))} "
                "&& systemctl --user daemon-reload"
            ))
            # Another home took the name of an install that broke off before its start files.
            files[0].write_text(f"[Service]\nWorkingDirectory={root}-other\n")
            self.assertTrue(said(installer_pid=ended.pid).endswith(f"rm -rf {root}"))

            # --remove-unfinished passes only a folder that the release's installer can remove.
            def goes_on() -> None:
                self.assertIsNone(
                    regular_staff_install.refuse_existing(root, "proof", 8767, "linux", True)
                )

            files[0].write_text(f"[Service]\nWorkingDirectory={root}\n")
            with self.assertRaisesRegex(ValueError, "Remove what it left with this command"):
                goes_on()
            for file in files:
                file.unlink()
            goes_on()
            said()
            with self.assertRaisesRegex(ValueError, "still running"):
                goes_on()
            path.rename(f"{path}.new")
            goes_on()
            (root / "data").mkdir()
            with self.assertRaisesRegex(ValueError, "already exists"):
                goes_on()
            (root / "data").rmdir()

            unproven = [said(installer_pid=ended.pid, service=None), said(root="/elsewhere")]
            path.write_text("{")
            for text in (*unproven, refusal()):
                self.assertIn("did not finish", text)
                self.assertNotIn("rm ", text)


class HostChecks(unittest.TestCase):
    def test_home_can_retry_after_the_server_closes_first(self) -> None:
        def run(*command, **kwargs):
            ready = "show-environment" in command
            return subprocess.CompletedProcess(command, 0 if ready else 1, "not-found", "Could not find service")

        with (
            tempfile.TemporaryDirectory() as home,
            patch.object(Path, "home", return_value=Path(home)),
            patch.object(regular_staff_install, "socket_too_long", return_value=False),
            patch.object(regular_staff_install, "_run", run),
            patch.object(regular_staff_install.shutil, "which", return_value="systemctl"),
            patch.object(regular_staff_install.platform, "mac_ver", return_value=("15.0", (), "")),
        ):
            with socket.socket() as server:
                server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                server.bind(("127.0.0.1", 0))
                server.listen()
                address = server.getsockname()
                args = SimpleNamespace(command="home", root=Path(home) / "new", service="proof",
                                       port=address[1], isolated_providers=False)
                for target in ("linux", "darwin"):
                    with self.assertRaisesRegex(ValueError, f"Another program uses port {args.port}") as error:
                        regular_staff_install.preflight(args, target)
                    suggested = int(str(error.exception).split("--port ")[1].split()[0])
                    self.assertNotEqual(suggested, args.port)
                    self.assertTrue(regular_staff_install.port_is_free(suggested))

                # Closing the server end first leaves the home port in TIME_WAIT.
                with socket.create_connection(address, timeout=5) as client:
                    connection, _ = server.accept()
                    connection.close()
                    self.assertEqual(client.recv(1), b"")
            for target in ("linux", "darwin"):
                with self.subTest(target=target):
                    regular_staff_install.preflight(args, target)

    def test_only_a_missing_need_stops_a_system(self) -> None:
        repository = Path(__file__).parents[1] / "server/environments"
        systems = json.loads((repository / "release/testing/linux_systems.json").read_text())
        source = (repository / "updates/logic/runtime_contract.ts").read_text()
        platforms = [
            {"distribution": name, "version": version, "minimum_glibc": glibc,
             **({"codename": codename} if codename else {})}
            for name, version, glibc, codename in re.findall(
                r"distribution: '(\w+)', version: '([\d.]+)', minimum_glibc: '([\d.]+)'"
                r"(?:, codename: '(\w+)')?", source)
        ]
        needs = {"cpu_features": [], "external_libraries": [], "external_executables": []}
        old = {"system": "linux", "platforms": platforms, **needs}
        minimum = re.search(r"MINIMUM_GLIBC = '([\d.]+)'", source)[1]
        new = {**old, "minimum_glibc": minimum}
        download = Mock(side_effect=InterruptedError)
        for system in systems:
            lines = "\n".join(system["os_release"])
            release = dict(re.findall(r'^(\w+)="?([^"\n]*)"?$', lines, re.MULTILINE))
            with self.subTest(source=system["source"]), \
                 patch.object(regular_staff_install.platform, "freedesktop_os_release", return_value=release), \
                 patch.object(regular_staff_install.platform, "libc_ver", return_value=("glibc", system["glibc"])), \
                 patch.object(Path, "read_text", return_value="flags : sse2\n"), \
                 patch.object(regular_staff_install, "_get", download):
                def attempt(contract):
                    download.reset_mock()
                    receipt = {"artifact_id": 1, "manifest": {"runtime_contract": contract}}
                    regular_staff_install.download_release(receipt, "home", Path("/nonexistent"))

                if system["glibc"] == "2.35":
                    with self.assertRaisesRegex(ValueError, f"too old: glibc 2.35. .* glibc {minimum} or"):
                        attempt(new)
                    download.assert_not_called()
                    continue
                with self.assertRaises(InterruptedError):
                    attempt(new)
                self.assertEqual(regular_staff_install.tested_linux(new), system["tested"])
                # The home of an older package updates only on the exact systems that it names.
                if release["ID"] in ("ubuntu", "debian", "fedora"):
                    with self.assertRaises(InterruptedError):
                        attempt(old)
                else:
                    with self.assertRaisesRegex(ValueError, "does not run on .* It runs on Debian 13"):
                        attempt(old)
                    download.assert_not_called()

    def test_each_disk_has_its_own_need(self) -> None:
        with tempfile.TemporaryDirectory() as sandbox:
            person = Path(sandbox)
            cache, chosen = person / ".cache", person / "chosen"
            chosen.mkdir()
            for settings, folder in (
                ({}, cache),
                ({"XDG_CACHE_HOME": "relative"}, cache),
                ({"XDG_CACHE_HOME": str(person / "xdg")}, person / "xdg"),
                ({"XDG_CACHE_HOME": str(person / "xdg"), "TMPDIR": str(chosen)}, chosen),
            ):
                with patch.dict(os.environ, settings, clear=True), \
                     patch.object(Path, "home", return_value=person), \
                     patch.object(tempfile, "tempdir", None):
                    self.assertEqual(regular_staff_install.temporary_folder("linux"), folder)
                    self.assertTrue(folder.is_dir())
            # A folder of root after a sudo command, and a parent in which nothing can be made.
            blocked = person / "file"
            blocked.touch()
            for settings, writable in (({}, False), ({"XDG_CACHE_HOME": str(blocked / "x")}, True)):
                with patch.dict(os.environ, settings, clear=True), \
                     patch.object(Path, "home", return_value=person), \
                     patch.object(os, "access", return_value=writable), \
                     patch.object(tempfile, "tempdir", str(chosen)):
                    self.assertEqual(regular_staff_install.temporary_folder("linux"), chosen)

            # A download of 100 MB needs 0.5 GB in the cache, and 0.6 GB and 1 GiB for the install.
            root, one_disk = person / "new/panels-home", Path.stat
            two_disks = lambda path, **options: SimpleNamespace(st_dev=path == cache)
            for disks, free, refusal in (
                (one_disk, {person: 2_180_000_000}, None),
                (one_disk, {person: 2_170_000_000}, f"holds {person} has 2.1 GB free.*needs 2.2 GB"),
                (two_disks, {person: 1_680_000_000, cache: 500_000_000}, None),
                (two_disks, {person: 1_670_000_000, cache: 500_000_000}, f"holds {person} has 1.6 GB free.*needs 1.7 GB"),
                (two_disks, {person: 1_680_000_000, cache: 499_000_000}, f"holds {cache} has 0.4 GB free.*needs 0.5 GB"),
            ):
                usage = lambda place: SimpleNamespace(free=free[place])
                with self.subTest(free=free), \
                     patch.object(regular_staff_install.shutil, "disk_usage", usage), \
                     patch.object(Path, "is_dir", lambda path: path == person), \
                     patch.object(Path, "stat", disks):
                    if refusal:
                        with self.assertRaisesRegex(ValueError, refusal):
                            regular_staff_install.check_free_space(root, cache, 100_000_000)
                    else:
                        regular_staff_install.check_free_space(root, cache, 100_000_000)

    def test_lingering_that_the_system_refuses_gives_one_command(self) -> None:
        answers = subprocess.CompletedProcess([], 1, "no", "Access denied")
        with patch.object(regular_staff_install, "_run", return_value=answers):
            with self.assertRaisesRegex(ValueError, "sudo loginctl enable-linger"):
                regular_staff_install.turn_on_lingering()


class BootstrapEntryPath(unittest.TestCase):
    def test_sealed_node_receives_the_resolved_entry_from_both_temp_paths(self) -> None:
        def unpack(_archive: Path, payload: Path, _digest: str, _command: str) -> None:
            node = payload / "node/bin/node"
            node.parent.mkdir(parents=True)
            node.touch(mode=0o755)

        # macOS commonly spells the same directory /var and /private/var.
        # The historical Node entrypoint compares import.meta.url to its argv.
        with tempfile.TemporaryDirectory() as sandbox:
            root = Path(sandbox).resolve()
            actual, alias = root / "private", root / "alias"
            actual.mkdir()
            alias.symlink_to(actual, target_is_directory=True)
            for temporary in (actual, alias):
                with (
                    self.subTest(temporary=temporary),
                    patch.object(tempfile, "tempdir", str(temporary)),
                    patch.object(sys, "argv", ["panels-install", "home", "--root", str(root / "home")]),
                    patch.object(regular_staff_install, "host_target", return_value="darwin"),
                    patch.object(regular_staff_install, "preflight"),
                    patch.object(regular_staff_install, "select_publication", return_value=(
                        root / "archive", {"revision": "a" * 40, "archive_sha256": "b" * 64}
                    )),
                    patch.object(regular_staff_install, "extract_bootstrap", side_effect=unpack),
                    patch.object(regular_staff_install, "run_installer") as launch,
                    patch.object(regular_staff_install, "open_browser", return_value=False),
                ):
                    regular_staff_install.main()
                    node, entry = map(Path, launch.call_args.args[0])
                    self.assertTrue(node.is_relative_to(actual))
                    self.assertTrue(entry.is_relative_to(actual))
                    self.assertEqual(entry.name, "home_main.ts")


class HomeInstallRequest(unittest.TestCase):
    def test_last_reply_keeps_unicode_separators(self) -> None:
        reply = {"value": "a\u2028b\u2029c\\u2028"}
        for ending in ("", "\n", "\r\n"):
            output = "before\n" + json.dumps(reply, ensure_ascii=False) + ending
            with patch.object(Path, "is_file", return_value=True), patch.object(
                subprocess, "run", return_value=SimpleNamespace(stdout=output, returncode=0)
            ):
                self.assertEqual(regular_staff_install.ask_home(Path("home"), {}), reply)


    # The sealed installer's own test covers its writes and its rollback. This one covers what the
    # script asks of it.
    def test_an_existing_command_stays_and_outside_settings_do_not_reach_the_installer(self) -> None:
        def unpack(_archive: Path, payload: Path, _digest: str, _command: str) -> None:
            node = payload / "node/bin/node"
            node.parent.mkdir(parents=True)
            node.touch(mode=0o755)

        refusal = subprocess.CalledProcessError(1, ["node"])
        outside = {
            "NODE_OPTIONS": "--inspect", "NODE_PATH": "/x", "LD_PRELOAD": "/x", "LD_LIBRARY_PATH": "/x",
            "DYLD_INSERT_LIBRARIES": "/x", "REGULAR_STAFF_DB_PATH": "/x",
        }
        for existing, failure in ((True, None), (True, refusal), (False, None)):
            with (
                self.subTest(existing=existing, failure=failure),
                tempfile.TemporaryDirectory() as temporary,
                patch.object(Path, "home", return_value=Path(temporary)),
                patch.dict(os.environ, {**outside, "KEPT": "yes"}),
                patch.object(sys, "argv", ["panels-install", "home"]),
                patch.object(regular_staff_install, "host_target", return_value="darwin"),
                patch.object(regular_staff_install, "preflight"),
                patch.object(regular_staff_install, "select_publication", return_value=(
                    Path(temporary) / "archive", {"revision": "a" * 40, "archive_sha256": "b" * 64}
                )),
                patch.object(regular_staff_install, "extract_bootstrap", side_effect=unpack),
                patch.object(regular_staff_install, "run_installer", side_effect=failure) as launch,
                patch("sys.stdout", new_callable=io.StringIO) as output,
            ):
                command = Path(temporary) / ".local/bin/panels"
                if existing:
                    command.parent.mkdir(parents=True)
                    command.write_text("the person's own command")
                if failure:
                    with self.assertRaises(SystemExit):
                        regular_staff_install.main()
                else:
                    regular_staff_install.main()
                _, request, environment = launch.call_args.args
                self.assertIs(json.loads(request)["skip_command_link"], existing)
                self.assertEqual("it stays" in output.getvalue(), existing)
                if existing:
                    self.assertEqual(command.read_text(), "the person's own command")
                    self.assertIn(str(regular_staff_install.home_root("darwin") / "app/bin/panels"), output.getvalue())
                self.assertEqual(environment["KEPT"], "yes")
                self.assertFalse(outside.keys() & environment.keys())


    def test_an_interruption_after_the_installer_ended_says_that_it_is_installed(self) -> None:
        class CleanupInterrupted(tempfile.TemporaryDirectory):
            def __exit__(self, *_: object) -> None:
                self.cleanup()
                raise KeyboardInterrupt

        def unpack(_archive: Path, payload: Path, _digest: str, _command: str) -> None:
            node = payload / "node/bin/node"
            node.parent.mkdir(parents=True)
            node.touch(mode=0o755)

        for failure, end in (
            (None, regular_staff_install.STOPPED_TOO_LATE), (KeyboardInterrupt, regular_staff_install.STOPPED)
        ):
            with (
                self.subTest(end=end),
                tempfile.TemporaryDirectory() as temporary,
                patch.object(Path, "home", return_value=Path(temporary)),
                patch.object(sys, "argv", ["panels-install", "home"]),
                patch.object(regular_staff_install, "host_target", return_value="darwin"),
                patch.object(regular_staff_install, "preflight"),
                patch.object(regular_staff_install, "select_publication", return_value=(
                    Path(temporary) / "archive", {"revision": "a" * 40, "archive_sha256": "b" * 64}
                )),
                patch.object(regular_staff_install, "extract_bootstrap", side_effect=unpack),
                patch.object(regular_staff_install, "run_installer", side_effect=failure),
                patch.object(regular_staff_install.tempfile, "TemporaryDirectory", CleanupInterrupted),
                patch("sys.stdout", new_callable=io.StringIO),
                patch("sys.stderr", new_callable=io.StringIO) as errors,
            ):
                with self.assertRaises(SystemExit):
                    regular_staff_install.main()
                self.assertEqual(errors.getvalue(), f"\n{end}\n")


class PermanentReleaseSource(unittest.TestCase):
    # Existing rollback coverage never resolves release metadata or a package source.
    # This adapter boundary proves each role survives removal of Actions artifacts.
    def setUp(self) -> None:
        self.sha = "a" * 40
        self.receipt = {
            "artifact_source": "github-release",
            "artifact_id": 11,
            "publication_run_id": 123,
            "expires_at": None,
            "archive_sha256": "b" * 64,
            "manifest": {
                "app_sha": self.sha,
                "runtime_contract": {"version": 2, "system": "linux", "architecture": "x86_64"},
            },
            "source_run": {
                "repository": regular_staff_install.REPOSITORY,
                "source_sha": self.sha,
                "run_id": "123",
                "run_attempt": "2",
                "event": "push",
                "ref": "refs/heads/main",
                "workflow_path": ".github/workflows/publish-typescript-release.yml",
                "workflow_ref": f"{regular_staff_install.REPOSITORY}/.github/workflows/publish-typescript-release.yml@refs/heads/main",
            },
        }
        self.receipt["mac_home"] = {
            **self.receipt,
            "artifact_id": 12,
            "manifest": {
                "app_sha": self.sha,
                "runtime_contract": {
                    "version": 2, "system": "darwin", "architecture": "arm64", "role": "home",
                },
            },
        }
        for name, identifier in [("mac", 13), ("linux_executor", 14)]:
            self.receipt[name] = {
                "artifact_source": "github-release", "artifact_id": identifier,
                "archive_sha256": "c" * 64, "archive_size": 7,
            }
        self.release = {
            "tag_name": f"server-{self.sha}-123-2",
            "html_url": f"https://github.com/{regular_staff_install.REPOSITORY}/releases/tag/server-{self.sha}-123-2",
            "published_at": "2026-12-21T07:55:48Z",
            "target_commitish": self.sha,
            "draft": False,
            "prerelease": False,
            "assets": [
                {"name": name, "id": identifier}
                for name, identifier in [
                    ("publication.json", 10), ("app.zip", 11), ("mac-home.zip", 12),
                    ("mac.zip", 13), ("linux-executor.zip", 14),
                ]
            ],
        }
        self.requests: list[str] = []
        # HostChecks covers this check. These tests also run on a Mac.
        host = patch.object(regular_staff_install, "check_linux_contract")
        host.start()
        self.addCleanup(host.stop)

    def api(self, path, destination=None, accept="application/vnd.github+json", limit=0):
        self.requests.append(path)
        if path == "releases?per_page=100&page=1":
            return [{"tag_name": "desktop-v1"}, {**self.release, "draft": True}, self.release]
        self.assertEqual(accept, "application/octet-stream")
        if path == "releases/assets/10":
            return copy.deepcopy(self.receipt)
        self.assertIn(path, [f"releases/assets/{identifier}" for identifier in (11, 12, 13, 14)])
        self.assertIsNotNone(destination)
        with zipfile.ZipFile(destination, "w") as zipped:
            zipped.writestr("panels-app.tar.gz", b"archive")

    def get(self, address, destination=None, accept="application/octet-stream", limit=0):
        return self.api(
            address.removeprefix(regular_staff_install.REPOSITORY_API + "/"), destination, accept, limit
        )

    def test_downloads_all_roles_without_actions_metadata(self) -> None:
        with patch.object(regular_staff_install, "_get", self.get):
            for target, command, identifier in [
                ("linux", "home", 11), ("darwin", "home", 12),
                ("darwin", "join", 13), ("linux", "join", 14),
            ]:
                with self.subTest(target=target, command=command):
                    with tempfile.TemporaryDirectory(prefix="panels-release-source-") as temporary:
                        work = Path(temporary)
                        receipt = regular_staff_install.find_release(target, command, None)
                        self.assertEqual(receipt["artifact_id"], identifier)
                        archive = regular_staff_install.download_release(receipt, command, work)
                        self.assertEqual(archive.read_bytes(), b"archive")
        self.assertFalse(any(path.startswith("actions/") for path in self.requests))

    def test_rejects_provenance_and_asset_substitution(self) -> None:
        for change in ("workflow", "target", "asset"):
            with self.subTest(change=change):
                original = copy.deepcopy(self.receipt)
                target = self.release["target_commitish"]
                if change == "workflow":
                    self.receipt["source_run"]["workflow_path"] = ".github/workflows/untrusted.yml"
                elif change == "target":
                    self.release["target_commitish"] = "d" * 40
                else:
                    self.receipt["artifact_id"] = 13
                with patch.object(regular_staff_install, "_api", self.api):
                    with self.assertRaisesRegex(ValueError, "failed its trust check"):
                        regular_staff_install.find_release("linux", "home", None)
                self.receipt = original
                self.release["target_commitish"] = target

    def test_a_first_install_needs_the_list_only_when_github_gives_nothing(self) -> None:
        """A busy network gets no list. A refused file must not lead to the list."""
        fixed = regular_staff_install.RELEASE_FILES
        app = f"{fixed}/server-{self.sha}-123-2/app.zip"
        given: dict[str, bytes] = {}
        promised: dict[str, int] = {}

        def respond(_opener, request, timeout):
            address = request.full_url
            self.requests.append(address)
            if address in given:
                redirects = next(h for h in _opener.handlers if isinstance(h, regular_staff_install.DownloadRedirect))
                moved = address.replace(regular_staff_install.REPOSITORY, "example-owner/example-app")
                request = redirects.redirect_request(request, None, 301, "Moved", {}, moved)
                redirects.redirect_request(request, None, 302, "Found", {}, stores.get(address, store))
                response = io.BytesIO(given[address])
                response.length = promised.get(address, len(given[address]))
                return response
            raise urllib.error.HTTPError(address, 429, "Too Many Requests", {}, None)

        package = io.BytesIO()
        with zipfile.ZipFile(package, "w") as zipped:
            zipped.writestr("panels-app.tar.gz", b"archive")
        stores = {}
        store = "https://release-assets.githubusercontent.com/github-production-release-asset/1308911820/file"
        proof = json.dumps(self.receipt).encode()
        with patch.object(urllib.request.OpenerDirector, "open", respond):
            for name, revision in [("newest", None), (self.sha, self.sha)]:
                given = {f"{fixed}/installation-files/{name}.json": proof, app: package.getvalue()}
                with tempfile.TemporaryDirectory() as temporary:
                    archive, receipt = regular_staff_install.fetch_newest_release(
                        "linux", "home", revision, Path(temporary)
                    )
                    self.assertEqual(archive.read_bytes(), b"archive")
                    self.assertEqual(receipt["revision"], self.sha)
            self.assertFalse([item for item in self.requests if "api.github.com" in item])
            newest = f"{fixed}/installation-files/newest.json"
            given = {newest: proof, app: package.getvalue()}
            for address in (newest, app):
                for location, problem in [
                    (store.replace("1820", "18201"), "another repository"),
                    (store.replace("github-production-release-asset", "other"), "Try again in an hour"),
                ]:
                    stores = {address: location}
                    with tempfile.TemporaryDirectory() as temporary, self.assertRaisesRegex(ValueError, problem):
                        regular_staff_install.fetch_newest_release("linux", "home", None, Path(temporary))
            stores.clear()
            for given, message, uses_list in [
                ({}, "Try again in an hour", True),
                ({newest: proof}, "Try again in an hour", True),
                ({newest: b"{"}, "failed its trust check", False),
            ]:
                self.requests.clear()
                with tempfile.TemporaryDirectory() as temporary:
                    with self.assertRaisesRegex(ValueError, message):
                        regular_staff_install.fetch_newest_release("linux", "home", None, Path(temporary))
                self.assertEqual(any("api.github.com" in item for item in self.requests), uses_list)
            # A line that ends early must not look like a wrong package, and must not lead to the list.
            given, promised[app] = {newest: proof, app: package.getvalue()}, 10_000
            self.requests.clear()
            with tempfile.TemporaryDirectory() as temporary:
                with self.assertRaisesRegex(ValueError, "connection was lost"):
                    regular_staff_install.fetch_newest_release("linux", "home", None, Path(temporary))
            self.assertFalse([item for item in self.requests if "api.github.com" in item])

    def test_a_redirect_to_http_is_refused(self) -> None:
        url = f"{regular_staff_install.INSTALLATION_FILES}/newest.json"
        for other in (url.replace("newest", "wrong"), url.replace("installation-files", "other-tag")):
            with self.assertRaisesRegex(ValueError, "different release file"):
                regular_staff_install.DownloadRedirect().redirect_request(
                    urllib.request.Request(url), io.BytesIO(), 302, "Found", {}, other
                )
        request = urllib.request.Request("https://api.github.com/release")
        with self.assertRaisesRegex(ValueError, "must use HTTPS"):
            regular_staff_install.DownloadRedirect().redirect_request(
                request, io.BytesIO(), 302, "Found", {}, "http://store.example/package.zip"
            )

    def test_a_release_over_the_size_limits_is_refused(self) -> None:
        with self.assertRaisesRegex(ValueError, "larger than"):
            regular_staff_install._copy_limited(io.BytesIO(b"x" * 17), io.BytesIO(), 16)
        with tempfile.TemporaryDirectory() as temporary:
            archive = Path(temporary) / "release.tar.gz"
            with tarfile.open(archive, "w:gz") as packed:
                member = tarfile.TarInfo("file")
                member.size = 5000
                packed.addfile(member, io.BytesIO(b"x" * 5000))
            digest = hashlib.sha256(archive.read_bytes()).hexdigest()
            for limits, message in (((10, 9000), "archive is larger"), ((9000, 4999), "unpacked release is larger")):
                with patch.dict(regular_staff_install.ARCHIVE_LIMITS, {"home": limits}):
                    with self.assertRaisesRegex(ValueError, message):
                        regular_staff_install.extract_bootstrap(archive, Path(temporary) / "out", digest, "home")
            self.assertFalse((Path(temporary) / "out").exists())

    def test_newest_publication_can_be_on_a_later_page(self) -> None:
        older = copy.deepcopy(self.release)
        older["published_at"] = "2026-12-21T02:41:09Z"
        older["created_at"] = "2026-12-22T00:00:00Z"
        older["assets"][0]["id"] = 6
        newest = copy.deepcopy(self.release)
        newest["created_at"] = "2026-12-20T00:00:00Z"

        def paged(path, **kwargs):
            if path == "releases?per_page=100&page=1":
                return [older] + [{"tag_name": "desktop-v1"}] * 99
            if path == "releases?per_page=100&page=2":
                return [newest, older]
            return self.api(path, **kwargs)

        with patch.object(regular_staff_install, "_api", paged):
            regular_staff_install.find_release("darwin", "home", None)
        self.assertEqual(self.requests, ["releases/assets/10"])


def changed(base, change):
    if not isinstance(base, dict) or not isinstance(change, dict):
        return change
    return {**base, **{key: changed(base.get(key), value) for key, value in change.items()}}


def fictional_release(shared, entry):
    number = str(entry["number"])
    filled = json.dumps([shared["release"], shared["publication"]])
    filled = filled.replace("@sha", number * 40).replace("@run", number + "9")
    filled = re.sub(r'"@n(\d)"', number + r"\1", filled)
    release, publication = json.loads(re.sub(r"@n(\d)", number + r"\1", filled))
    release["published_at"] = entry.get("published_at")
    return (
        changed(release, entry.get("release", {})),
        changed(publication, entry.get("publication", {})),
    )


class SharedReleaseCases(unittest.TestCase):
    """The server and the Mac app answer the same cases in their own tests."""

    def test_answers_each_shared_case(self) -> None:
        shared = json.loads((
            Path(__file__).parents[1]
            / "server/environments/release/testing/published_releases.json"
        ).read_text())
        for redirect in shared["asset_redirects"]:
            if redirect["result"] == "refused":
                with self.assertRaisesRegex(ValueError, "another repository"):
                    regular_staff_install._release_asset_number(redirect["url"])
            else:
                self.assertEqual(regular_staff_install._release_asset_number(redirect["url"]), redirect["result"] == "verified")
        for case in shared["cases"]:
            listed = [{"tag_name": "desktop-v1.0.0"}] * case.get("padding", 0)
            proofs = {}
            for entry in case["releases"]:
                release, publication = fictional_release(shared, entry)
                listed.append(release)
                proofs[f"releases/assets/{entry['number']}0"] = publication

            listed += [{"tag_name": "desktop-v1.0.0"}] * case.get("padding_after", 0)

            def api(path, **_kwargs):
                page = re.fullmatch(r"releases\?per_page=100&page=(\d+)", path)
                if page is None:
                    return proofs[path]
                if int(page[1]) > 10:
                    raise ValueError("GitHub refuses the page (422)")
                return listed[(int(page[1]) - 1) * 100 : int(page[1]) * 100]

            for name, expected in case["answers"].items():
                target, role = name.split("_")
                with self.subTest(case=case["name"], package=name), \
                     patch.object(regular_staff_install, "_api", api):
                    try:
                        answer = regular_staff_install.find_release(
                            target, "home" if role == "home" else "join", case.get("revision")
                        )["artifact_id"]
                    except ValueError as error:
                        answer = "refused" if "failed its trust check" in str(error) else "none"
                    self.assertEqual(answer, expected)

        for case in shared["fixed_address_cases"]:
            file = case["file"]
            text = json.dumps(fictional_release(shared, file)[1]) if isinstance(file, dict) else file

            def get(_address):
                if text is None:
                    raise regular_staff_install.NotGiven("GitHub gave nothing.")
                return json.loads(text)

            for name, expected in case["answers"].items():
                target, role = name.split("_")
                with self.subTest(case=case["name"], package=name), \
                     patch.object(regular_staff_install, "_get", get):
                    try:
                        receipt = regular_staff_install.find_fixed_release(
                            target, "home" if role == "home" else "join", case.get("revision")
                        )
                        answer = "list" if receipt is None else receipt["artifact_id"]
                    except ValueError as error:
                        self.assertIn("failed its trust check", str(error))
                        answer = "refused"
                    self.assertEqual(answer, expected)


class GitHubHourlyLimit(unittest.TestCase):
    def test_only_the_limit_has_its_own_sentence_and_exit_status(self) -> None:
        def ends(code: int, remaining: str) -> tuple[object, str]:
            headers = Message()
            headers["x-ratelimit-remaining"] = remaining
            refused = urllib.error.HTTPError("https://api.github.com", code, "", headers, None)
            errors = io.StringIO()
            with (
                patch.object(sys, "argv", ["regular_staff_install.py", "home"]),
                patch.object(regular_staff_install, "host_target", return_value="linux"),
                patch.object(regular_staff_install, "preflight"),
                patch("urllib.request.OpenerDirector.open", side_effect=refused),
                contextlib.redirect_stderr(errors),
                contextlib.redirect_stdout(io.StringIO()),
                self.assertRaises(SystemExit) as end,
            ):
                regular_staff_install.main()
            return end.exception.code, errors.getvalue()

        for code in (403, 429):
            status, said = ends(code, "0")
            self.assertEqual(status, regular_staff_install.DOWNLOAD_LIMIT_STATUS)
            self.assertIn("Try again in an hour.", said)
        self.assertIn("(403)", str(ends(403, "41")[0]))
        # The setup script on a server knows the limit only by this number.
        script = Path(__file__).with_name("regular_staff_server_setup.sh").read_text()
        self.assertIn(f'[ "$status" != {regular_staff_install.DOWNLOAD_LIMIT_STATUS} ]', script)


if __name__ == "__main__":
    unittest.main()
