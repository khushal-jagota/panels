"""Draft the optional release checks from the change between two trees."""
import os
import subprocess
import sys


ENV = "server/environments/"
RELEASE = ENV + "release/"
PACKAGING = "server/executor/machine/packaging/"
SHARED = ("scripts/dev", "server/core/http/", "server/client_versions/")
INSTALL = ("server/installation/", "scripts/regular_staff_install.py", ENV + "linux_executor/", ENV + "mac_executor/",
           PACKAGING, RELEASE + "mac_home_", RELEASE + "build.", RELEASE + "archive", RELEASE + "native/",
           RELEASE + "entrypoints.", RELEASE + "launcher_main.", RELEASE + "logic/archive", "server/package")
UPGRADE = INSTALL + (
    ENV + "updates/", ENV + "backup/", "server/core/database/schema_steps/",
    "server/core/database/application_schema.", RELEASE + "migration",
    ".github/workflows/installed-release-upgrade.yml",
)
MAC_ONLY = (ENV + "mac_executor/", ENV + "updates/darwin/", RELEASE + "mac_home_",
            "server/installation/darwin.", PACKAGING)
LINUX_ONLY = (ENV + "linux_executor/", "server/installation/linux.", RELEASE + "native/elf.")
RISKS = {
    "first-install": INSTALL + (ENV + "bootstrap.", RELEASE + "installation_files.",
                                ".github/workflows/typescript-first-install.yml"),
    "mac-join": (ENV + "mac_executor/", PACKAGING + "launcher", "server/executor/machine/runtime/launcher",
                 "server/installation/join", "server/installation/refusal", ".github/workflows/typescript-mac-executor.yml"),
    "mac-signature": (PACKAGING, "server/executor/imessage/", RELEASE + "promote_mac.", RELEASE + "mac_publication"),
    "machine-compatibility": ("server/executor/protocol", "server/executor/wire", "server/executor/workspace_wire",
                              "server/client_versions/policy.", "server/execution_configuration.", ENV + "updates/machine/",
                              ENV + "updates/recovery.", RELEASE + "machine_", "server/executor/machine/runtime/",
                              ".github/workflows/historical-machine-compatibility.yml"),
    "server-suite": SHARED + ("server/core/", "server/package", "server/tsconfig", "server/vitest",
                              ".github/workflows/typescript-backend-server."),
    "web-suite": SHARED + ("web/package", "web/tsconfig", "web/vite", "assets/", "web/src/lib/api.",
                           "web/src/lib/changeStream.", "web/src/lib/clientIdentity.", ".github/workflows/development-tools."),
}


def affected(path):
    if path.endswith((".md", ".test.ts", "_test.py")) or path.startswith(("tests/", "web/tests/")):
        return
    if "/testing/" in path:
        if path == "server/executor/machine/testing/native_join_rehearsal.ts":
            yield "mac-join"
        if path == "server/installation/testing/first_install_proof.ts":
            yield "first-install"
        if path.startswith((RELEASE + "testing/prepare_qualification.", RELEASE + "testing/installed_upgrade.",
                            RELEASE + "testing/qualification_feed.", "server/installation/testing/first_install_proof.")):
            yield from ("linux-upgrade", "mac-upgrade")
        return
    if path.startswith(UPGRADE):
        if not path.startswith(MAC_ONLY):
            yield "linux-upgrade"
        if not path.startswith(LINUX_ONLY):
            yield "mac-upgrade"
    for check, prefixes in RISKS.items():
        if path.startswith(prefixes):
            yield check


def draft(paths):
    reasons = {}
    for path in paths:
        for check in affected(path):
            reasons.setdefault(check, path.replace("\n", " ").replace("\r", " ").replace("`", ""))
    lines = ["Release checks: " + (", ".join(sorted(reasons)) or "none")]
    for question, checks in [
        ("Which systems have install, update or data changes?", ["linux-upgrade", "mac-upgrade"]),
        ("Does fresh setup, Mac join or Mac signing change?", ["first-install", "mac-join", "mac-signature"]),
        ("Did the machine protocol, recovery or minimum version change?", ["machine-compatibility"]),
        ("Which suites have changed shared inputs?", ["server-suite", "web-suite"]),
    ]:
        answers = [f"{key} (`{reasons[key]}`)" for key in checks if key in reasons]
        lines.append("- " + question + " " + (", ".join(answers) or "None identified."))
    return "\n".join(lines)


if __name__ == "__main__":
    base, pin = sys.argv[1:]
    changes = subprocess.check_output(["git", "diff", "--name-only", "--no-renames", "-z", "--end-of-options", base, pin, "--"])
    print(draft(os.fsdecode(path) for path in changes.split(b"\0") if path))
