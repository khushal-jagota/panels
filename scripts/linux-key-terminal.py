"""Run only with an isolated fake GitHub service. The Mac trial also uses its disposable pasteboard."""
import json
import socket
import sys

if sys.argv[0].split("/")[-1] in ("gh", "paste"):
    sys.argv[0] = "./" + sys.argv[0].split("/")[-1]
    with socket.socket(socket.AF_UNIX) as client:
        client.connect("fixture")
        client.sendall(json.dumps([sys.argv, sys.stdin.read()]).encode())
        client.shutdown(socket.SHUT_WR)
        response = client.recv(65536)
        if not response:
            sys.exit(1)
        sys.stdout.write(json.loads(response))
    sys.exit()

import base64
import os
from pathlib import Path
import pty
import select
import shutil
import signal
import subprocess
import tempfile
import time

source = Path(__file__).with_name("linux-keys").resolve()
mac = sys.argv[1:] == ["--mac-trial"]
if mac:
    assert sys.platform == "darwin" and os.environ.get("RUNNER_ENVIRONMENT") == "github-hosted"
    evidence = Path(os.environ["RUNNER_TEMP"]) / "terminal.txt"

repo = "repos/regularstaff/regular-staff"
settings = repo + "/environments/linux-update-signing"
secret = "LINUX_UPDATE_SIGNING_KEY"
pins = Path("desktop/src/updates/linux_public_keys.json")
node = shutil.which("node")
private = []
arguments = []
scratch = {}
board = ""
saved = ""
public = []
output = b""


def fake(args, data):
    global board, saved
    arguments.append(json.dumps(args))
    if args[0] == "./paste":
        action = args[-1]
        if action == "write":
            assert "org.nspasteboard.ConcealedType" in args[-2]
            board = saved = data
            private.append(data)
        elif action == "read":
            value, board = board, ""
            return value
        else:
            assert action == "clear"
            board = ""
        return ""
    if args[1] == "secret":
        assert args[2:] == ["set", secret, "--repo", "github.com/regularstaff/regular-staff",
                            "--env", "linux-update-signing"]
        assert scratch["rules"] == [{"name": "main", "type": "branch"}]
        assert len(base64.b64decode(data)) == 48
        private.append(data)
        scratch["key"] = data
        return ""
    assert args[1:5] == ["api", "--hostname", "github.com", "-X"]
    method, path = args[5:7]
    if path == repo:
        return {"id": 1308911820}
    if path.startswith(repo + "/contents/"):
        if path.endswith("updates?ref=main"):
            return [{"path": str(pins)}]
        assert path.split("?")[0] == repo + "/contents/" + str(pins)
        return {"type": "file", "encoding": "base64", "content": base64.b64encode(json.dumps(public).encode()).decode()}
    if path == repo + "/environments?per_page=100":
        items = [{"name": "linux-update-signing"}] if scratch else []
        return {"total_count": len(items), "environments": items}
    if path == settings:
        if method == "PUT":
            assert not scratch and saved
            scratch.update(json.loads(data), rules=[])
        return {"deployment_branch_policy": scratch["deployment_branch_policy"]}
    if path == settings + "/secrets":
        items = [{"name": secret}] if "key" in scratch else []
        return {"total_count": len(items), "secrets": items}
    assert path == settings + "/deployment-branch-policies"
    if method == "POST":
        scratch["rules"].append(json.loads(data))
    return {"total_count": len(scratch["rules"]), "branch_policies": scratch["rules"]}


def clipboard():
    if mac:
        return subprocess.check_output(["/usr/bin/pbpaste"]).decode()
    return board


def run(stop="", reserve=False, marker=False):
    global board, saved, output
    master, slave = pty.openpty()
    child_env = {"PATH": str(Path(node).parent) + ":/usr/bin:/bin", "HOME": os.getcwd(),
                 "HISTFILE": os.path.abspath("history"), "TERM": "dumb"}
    if marker:
        child_env["PLAN_ACTOR"] = "worker"
    command = ["/bin/sh", "linux-keys"] + (["--reserve"] if reserve else [])
    process = subprocess.Popen(command, stdin=slave, stdout=slave, stderr=slave, env=child_env)
    os.close(slave)
    transcript = b""
    handled = set()
    deadline = time.monotonic() + 55

    def interrupt(point):
        if point != stop or "interrupted" in handled:
            return
        handled.add("interrupted")
        args = subprocess.check_output(["ps", "-o", "args=", "-p", str(process.pid)])
        assert b"--input-type=module" in args and b"node" in args
        if stop == "ctrl-c":
            os.write(master, b"\x03")
        else:
            process.send_signal(signal.SIGKILL)

    try:
        while time.monotonic() < deadline:
            ready = select.select([listener, master], [], [], 0.1)[0]
            if listener in ready:
                with listener.accept()[0] as connection:
                    args, data = json.loads(connection.makefile("rb").read())
                    response = fake(args, data)
                    if args[1] == "secret":
                        interrupt("upload")
                    elif args[0] == "./gh" and args[5] in ("PUT", "POST"):
                        interrupt(args[5])
                    try:
                        connection.sendall(json.dumps(response if isinstance(response, str) else json.dumps(response)).encode())
                    except BrokenPipeError:
                        pass
            if master in ready:
                try:
                    chunk = os.read(master, 16384)
                except OSError:
                    break
                if not chunk:
                    break
                transcript += chunk
                for prompt, answer, point in [
                    (b"Type yes to", b"yes", "consent"), (b"Type new", b"new", "replace"),
                    (b"save within 30 seconds.", b"", "open"), (b"when saved.", b"", "saved"),
                    (b"ready to copy within", b"", "copy"), (b"Copy the saved password now", None, "check"),
                ]:
                    if prompt not in transcript or prompt in handled:
                        continue
                    handled.add(prompt)
                    if point == "saved":
                        saved = clipboard()
                        assert len(saved) == 64
                        private.append(saved)
                        if mac:
                            marks = subprocess.check_output(["osascript", "-l", "JavaScript", "-e",
                                'ObjC.import("AppKit"); $.NSPasteboard.generalPasteboard.types.js.map(x=>x.js).join(",")'])
                            assert b"ConcealedType" in marks and b"TransientType" in marks
                        interrupt("ctrl-c")
                    interrupt(point)
                    if "interrupted" in handled:
                        break
                    if answer is not None:
                        os.write(master, answer + b"\n")
                    else:
                        value = "mismatch" if stop == "wrong" else saved
                        if mac:
                            subprocess.run(["pbcopy"], input=value.encode(), check=True)
                        else:
                            board = value
        else:
            raise AssertionError("Terminal timed out")
    finally:
        os.close(master)
        process.wait(timeout=10)
    output += transcript
    if stop and stop != "wrong":
        assert "interrupted" in handled
    # After an abrupt exit the independent helper can still be clearing the clipboard.
    until = time.monotonic() + 6
    while time.monotonic() < until:
        if not clipboard():
            break
        if select.select([listener], [], [], 0.1)[0]:
            with listener.accept()[0] as connection:
                args, data = json.loads(connection.makefile("rb").read())
                assert args[-1] == "clear"
                connection.sendall(json.dumps(fake(args, data)).encode())
    assert not clipboard()
    return transcript.decode().replace("\r", "")


def check_no_leaks():
    files = [path.read_bytes() for path in Path(".").rglob("*") if path.is_file()]
    for value in private:
        for encoded in [value.encode(), base64.b64decode(value)]:
            if any(encoded in target for target in [output, str(arguments).encode(), *files]):
                raise AssertionError("Private value escaped")


def trial():
    global saved, public
    assert "outside an agent" in run(marker=True)
    for point in (["ctrl-c", "saved"] if mac else
                  ["consent", "open", "saved", "ctrl-c", "copy", "check", "wrong", "PUT", "POST", "upload"]):
        print("Checking", point, flush=True)
        scratch.clear()
        saved = ""
        stopped = run(point)
        if point in ("wrong", "ctrl-c"):
            assert "Stopped." in stopped and not scratch
        if point == "upload":
            assert "key" in scratch
            run("replace")
        previous = scratch.get("key")
        completed = run()
        assert "Send these two lines" in completed and scratch["key"] != previous
        assert ("Type new" in completed) == bool(previous)
        check_no_leaks()
    public = [line.split()[-1] for line in completed.splitlines() if line.startswith("Linux public key")]
    assert len(public) == 2
    for secret_value, expected in zip([scratch["key"], saved], public):
        actual = subprocess.check_output([node, "-e", """
          const crypto = require("node:crypto");
          const key = crypto.createPrivateKey({key: require("node:fs").readFileSync(0), format:"der", type:"pkcs8"});
          process.stdout.write(crypto.createPublicKey(key).export({format:"der",type:"spki"}).toString("base64"))
        """], input=base64.b64decode(secret_value))
        assert actual.decode() == expected
    pins.parent.mkdir(parents=True)
    pins.write_text(json.dumps(public))
    assert "already has public keys" in run()
    assert scratch["key"] != saved
    assert "Stopped." in run("wrong", True)
    assert scratch["key"] != saved
    assert "now uses the spare" in run(reserve=True)
    assert scratch["key"] == saved
    assert "now uses the spare" in run(reserve=True)
    check_no_leaks()
    if mac:
        import re
        evidence.write_text(re.sub(r"(Linux public key [12]  )\S+", r"\1[disposable public value]", completed))
    print("Terminal checks passed")


with tempfile.TemporaryDirectory() as folder, socket.socket(socket.AF_UNIX) as listener:
    helper = Path(__file__).read_text()
    os.chdir(folder)
    listener.bind("fixture")
    listener.listen()
    for name in ("gh", "paste"):
        Path(name).write_text("#!" + sys.executable + "\n" + helper)
        Path(name).chmod(0o700)
    script = source.read_text().replace('spawnSync("gh",', 'spawnSync("./gh",')
    assert 'spawnSync("./gh",' in script
    if not mac:
        script = script.replace('process.platform !== "darwin"', 'false').replace('"/usr/bin/osascript"', '"./paste"')
    Path("linux-keys").write_text(script)
    trial()
