"""The part of linux_system_proof.sh that runs inside the throwaway virtual machine."""
import json
import os
import platform
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

PROOF = Path.home() / "proof"
ROOT = PROOF / "installed"
SERVICE = "com.panels.linux-proof"
PORT = 18767
HOME = f"http://127.0.0.1:{PORT}"
NOTE = "We did not test Regular Staff on this system."
SCRIPTS = PROOF / "source/scripts"


def run(*command, check=True, **options):
    result = subprocess.run(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, **options)
    print(f"$ {' '.join(map(str, command))}\n{result.stdout}", flush=True)
    if check and result.returncode:
        sys.exit(f"The command ended with {result.returncode}")
    return result


def ask(path, body=None, address=HOME):
    request = urllib.request.Request(
        address + path, None if body is None else json.dumps(body).encode(),
        {"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=15) as response:
            return json.loads(response.read() or b"null")
    except urllib.error.HTTPError as error:
        sys.exit(f"{path}: {error.code} {error.read().decode()}")
    except OSError:
        return None


def wait_for(what, read, seconds=300):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if found := read():
            return found
        time.sleep(2)
    sys.exit(f"Waited {seconds} seconds for {what}")


def healthy(revision, address=HOME):
    wait_for(f"a healthy {revision}", lambda: (ask(f"/api/health?expected_sha={revision}", address=address) or {}).get("ready"))
    print(f"The home runs {revision}.", flush=True)


def revision(name):
    return (PROOF / f"{name}.sha").read_text().strip()


def package():
    build = json.loads((PROOF / "build/server/linux-publication-build.json").read_text())
    receipt = PROOF / "receipt.json"
    receipt.write_text(json.dumps({"manifest": build["manifest"], "archive_sha256": build["archive"]["sha256"],
                                   "archive_size": build["archive"]["size"]}))
    return ["--archive", str(PROOF / "build/server/panels-app.tar.gz"), "--receipt", str(receipt),
            "--revision", revision("predecessor")]


def install(tested):
    print(platform.freedesktop_os_release(), platform.libc_ver(), flush=True)
    run("getenforce", check=False) if Path("/sys/fs/selinux").is_dir() else print("No SELinux.")
    command = ["python3", str(SCRIPTS / "regular_staff_install.py"), "home", "--root", str(ROOT), "--service", SERVICE,
               "--port", str(PORT), "--isolated-providers", "--skip-command-link", *package()]
    result = run(*command, check=False)
    if allow := re.search(r"install again: (sudo loginctl enable-linger \S+)", result.stdout):
        if ROOT.exists() or list(Path.home().glob(".config/systemd/user/com.panels*")):
            sys.exit("The refusal left files behind")
        print("The refusal left nothing behind.")
        run(*allow[1].split())
        result = run(*command)
    if result.returncode:
        sys.exit("The install failed")
    if (NOTE in result.stdout) == (tested == "tested"):
        sys.exit("The note about an untested system is wrong")
    healthy(revision("predecessor"))


def restarted():
    """The host waits before this first login, so an old enough start came without a person."""
    pid = run("systemctl", "--user", "show", f"{SERVICE}.service", "--property=MainPID", "--value").stdout.strip()
    ticks = int(Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()[19]) / os.sysconf("SC_CLK_TCK")
    uptime = float(Path("/proc/uptime").read_text().split()[0])
    print(f"The computer started {uptime:.0f} seconds ago, and the home {ticks:.0f} seconds later.")
    if uptime - ticks < 30:
        sys.exit("The home did not start before a person logged in")
    healthy(revision("predecessor"))


def update():
    feed = PROOF / "feed"
    server = PROOF / "source/server/environments/release/testing"
    run("systemd-run", "--user", "--unit=proof-feed", f"--property=StandardOutput=file:{feed}/port",
        "python3", str(server / "qualification_feed.py"), str(feed))
    port = wait_for("the feed", lambda: (feed / "port").exists() and (feed / "port").read_text().strip())
    run("python3", str(server / "configure_feed.py"), str(PROOF), port, SERVICE,
        env={**os.environ, "RUNNER_ENVIRONMENT": "github-hosted", "RUNNER_TEMP": str(PROOF)})
    candidate = revision("candidate")
    healthy(revision("predecessor"))
    ask("/api/home-setup/finish", {})
    wait_for("the offer of the update", lambda: ((ask("/api/updates") or {}).get("available") or {}).get("app_sha") == candidate)
    attempt = ask("/api/updates/install", {"app_sha": candidate})["attempt"]["attempt_id"]

    def done():
        status = ask("/api/updates") or {}
        now = status.get("attempt") or {}
        if now.get("attempt_id") == attempt and now.get("state") == "failed":
            sys.exit(f"The update failed: {now.get('detail')}")
        return status.get("app_sha") == candidate and now.get("state") == "done" and status

    status = wait_for("the end of the update", done, 600)
    healthy(candidate)
    print("The update is done:", status["attempt"], flush=True)


def programs():
    """The commands of the card for Git and of the notice about video, from the installed home."""
    node, words = ROOT / "app/node/bin/node", ROOT / "app/server/core/install_command.ts"
    for program, shown in (("git", "git"), ("ffmpeg", "ffprobe")):
        tool = "dnf" if platform.freedesktop_os_release()["ID"] == "fedora" else "apt-get"
        run("sudo", tool, "remove", "-y", *({"git": ["git", "git-core"], "ffmpeg": ["ffmpeg"]}[program] if tool == "dnf" else [program]), check=False)
        if subprocess.run(["sh", "-c", f"command -v {shown}"]).returncode == 0:
            sys.exit(f"{shown} is still there")
        if program == "git":
            command = ask("/api/github/programs?machine_id=75a49e78-97de-4e28-8dc5-79646761c46f").get("git_command")
        else:
            command = run(node, "--disable-warning=ExperimentalWarning", "--input-type=module", "-e",
                          f"import {{linux_install_command as c}} from {json.dumps(words.as_uri())};"
                          "import {readFileSync as r} from 'node:fs';"
                          f"process.stdout.write(c(r('/etc/os-release','utf8'),{json.dumps(program)}) ?? '')").stdout
        if not command:
            sys.exit("No command")
        # The person answers yes.
        run("bash", "-o", "pipefail", "-c", f"yes 2>/dev/null | ({command}) | tail -n 5; exit ${{PIPESTATUS[1]}}")
        run(shown, "-version" if shown == "ffprobe" else "--version")


def server_setup():
    """scripts/regular_staff_server_setup.sh up to the download of Tailscale, with the package of this proof."""
    # The setup refuses a server that already has a home.
    units = [path.name for path in Path.home().glob(f".config/systemd/user/{SERVICE}*") if path.is_file()]
    run("systemctl", "--user", "disable", "--now", *units)
    for name in units:
        (Path.home() / ".config/systemd/user" / name).unlink()
    run("sudo", "dnf", "remove", "-y", "git", "git-core", "cronie", check=False)
    run("sudo", "mkdir", "-p", "/srv/proof")
    arguments = package()
    for index in (1, 3):
        run("sudo", "install", "-m", "644", arguments[index], "/srv/proof/")
        arguments[index] = "/srv/proof/" + Path(arguments[index]).name
    run("sudo", "install", "-m", "644", str(SCRIPTS / "regular_staff_install.py"), str(SCRIPTS / "regular_staff_keep_running.sh"), "/srv/proof/")
    wrapper = PROOF / "wrapper.py"
    wrapper.write_text("import os, sys\nos.execv(sys.executable, [sys.executable, '/srv/proof/regular_staff_install.py', "
                       f"*sys.argv[1:], *{arguments!r}])\n")
    run("sudo", "install", "-m", "644", str(wrapper), "/srv/proof/wrapper.py")
    # Only the two scripts of this repository and Tailscale come from here. The public ones are older.
    shim = PROOF / "curl"
    shim.write_text("""#!/bin/bash
for last; do :; done
out=''; while [ $# -gt 0 ]; do if [ "$1" = --output ]; then out=$2; fi; shift; done
case "$last" in
  */regular_staff_install.py) cat /srv/proof/wrapper.py >"$out" ;;
  */regular_staff_keep_running.sh) cat /srv/proof/regular_staff_keep_running.sh >"$out" ;;
  *) exit 6 ;;
esac
""")
    run("sudo", "install", "-m", "755", str(shim), "/usr/local/bin/curl")
    setup = ["sudo", "sh", str(SCRIPTS / "regular_staff_server_setup.sh"), "--time-zone", "Europe/Berlin"]
    refused = run(*setup, check=False).stdout
    need = re.search(r"This server has no git and no cron\. Install git and cron there first: (.+)", refused)
    if not need or subprocess.run(["id", "regularstaff"]).returncode == 0:
        sys.exit("The setup must refuse before it makes its user")
    run("sh", "-c", need[1].replace("dnf install", "dnf install -y"))
    for _ in range(2):
        result = run(*setup, check=False).stdout
        if "Regular Staff setup refused: Tailscale's own install script did not download" not in result:
            sys.exit("The setup did not reach Tailscale")
    if "Continue a setup" not in result:
        sys.exit("The second run did not continue")
    healthy(revision("predecessor"), "http://127.0.0.1:8767")
    wait_for("the crontab line of the machine code", lambda: "com.regularstaff.home.machine.service" in
             run("sudo", "crontab", "-l", "-u", "regularstaff", check=False).stdout, 60)
    run("sudo", "systemctl", "is-active", "crond")


def selinux():
    if run("getenforce").stdout.strip() != "Enforcing":
        sys.exit("SELinux is not on")
    # Without --input-logs it reads the empty input of SSH. An empty answer counts only from a full log.
    if "SERVICE_START" not in run("sudo", "sh", "-c", "ausearch --input-logs --message SERVICE_START | tail -n 3").stdout:
        sys.exit("The audit log is empty")
    found = run("sudo", "ausearch", "--input-logs", "--message", "AVC,USER_AVC,SELINUX_ERR", "--interpret", check=False).stdout
    if "<no matches>" not in found:
        ours = [line for line in found.splitlines() if "avc:" in line
                and re.search(r"panels|/home/|node|proof|user_home|unconfined|crond", line)]
        if ours:
            sys.exit("SELinux refused something of ours:\n" + "\n".join(ours))
    run("sudo", "restorecon", "-Rnv", str(ROOT), str(Path.home() / ".config"))


globals()[sys.argv[1]](*sys.argv[2:])
print(f"Passed: {sys.argv[1]}", flush=True)
