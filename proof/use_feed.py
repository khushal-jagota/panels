import os, plistlib, subprocess, sys, time
from pathlib import Path
plist, feed, label = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3]
token = feed / "token"; token.write_text("local-qualification\n"); token.chmod(0o600)
data = plistlib.loads(plist.read_bytes()); domain = f"gui/{os.getuid()}"
data["EnvironmentVariables"].update({"PLAN_UPDATE_REPOSITORY": "khushal-jagota/headroom", "PLAN_UPDATE_TOKEN_FILE": str(token),
    "HTTPS_PROXY": "http://127.0.0.1:" + (feed / "port").read_text().strip(), "NO_PROXY": "127.0.0.1,localhost,::1", "NODE_USE_ENV_PROXY": "1", "NODE_EXTRA_CA_CERTS": str(feed / "cert.pem")})
subprocess.run(["launchctl", "bootout", f"{domain}/{label}"], check=False)
while subprocess.run(["launchctl", "print", f"{domain}/{label}"], capture_output=True).returncode == 0: time.sleep(0.3)
plist.write_bytes(plistlib.dumps(data, sort_keys=False)); subprocess.run(["launchctl", "bootstrap", domain, str(plist)], check=True); print("feed is on")
