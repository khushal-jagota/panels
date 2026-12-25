#!/usr/bin/env python3
"""Throwaway: a clean Ubuntu Desktop from the official ISO, and what a person meets in it."""
import json, os, re, socket, subprocess, sys, time, traceback
from pathlib import Path
W = Path(sys.argv[1]); EV = Path(sys.argv[2]); RELEASE = sys.argv[3]; OUT = Path(sys.argv[4]).resolve(); REPO = Path(sys.argv[5]).resolve()
EV.mkdir(parents=True, exist_ok=True)
PASSWORD = "cleanstart"
T0 = time.time()
LOG = (EV / "log.txt").open("a", buffering=1)
def log(*a):
    s = f"[{int(time.time()-T0):5d}s] " + " ".join(str(x) for x in a); print(s, flush=True); LOG.write(s + "\n")
class VM:
    def __init__(self, extra=()):
        self.args = ["qemu-system-x86_64", "-enable-kvm", "-cpu", "host", "-smp", "4", "-m", "10240", "-device", "virtio-vga,xres=1280,yres=800",
            "-display", "none", "-device", "qemu-xhci", "-device", "usb-tablet", "-device", "usb-kbd",
            "-drive", f"file={W}/disk.qcow2,if=virtio,cache=unsafe,discard=unmap", "-netdev", "user,id=n,hostfwd=tcp:127.0.0.1:2222-:22",
            "-device", "virtio-net,netdev=n", "-qmp", f"unix:{W}/qmp,server,nowait", "-serial", f"file:{EV}/serial.txt", *extra]
        self.p = None; self.n = 0
    def start(self):
        (W/"qmp").unlink(missing_ok=True)
        self.p = subprocess.Popen(self.args)
        for _ in range(60):
            try:
                self.s = socket.socket(socket.AF_UNIX); self.s.connect(str(W/"qmp")); break
            except OSError: time.sleep(1)
        self.f = self.s.makefile("rw"); self.f.readline(); self.q("qmp_capabilities")
    def q(self, cmd, **a):
        self.f.write(json.dumps({"execute": cmd, **({"arguments": a} if a else {})}) + "\n"); self.f.flush()
        while True:
            r = json.loads(self.f.readline())
            if "return" in r or "error" in r: return r
    def shot(self, name):
        self.n += 1; ppm = W/"s.ppm"; png = EV/f"{self.n:02d}-{name}.png"
        self.q("screendump", filename=str(ppm)); time.sleep(.5)
        subprocess.run(["convert", str(ppm), str(png)], check=False); return png
    def keys(self, *codes):
        self.q("send-key", keys=[{"type": "qcode", "data": c} for c in codes]); time.sleep(.15)
    def type(self, text):
        for c in text: self.keys(c)
    def click(self, x, y, w, h, double=False):
        self.q("input-send-event", events=[{"type": "abs", "data": {"axis": "x", "value": int(x*32767/w)}}, {"type": "abs", "data": {"axis": "y", "value": int(y*32767/h)}}]); time.sleep(.4)
        for _ in range(2 if double else 1):
            for down in (True, False):
                self.q("input-send-event", events=[{"type": "btn", "data": {"down": down, "button": "left"}}]); time.sleep(.06)
    def words(self, png):
        big = W/"big.png"; subprocess.run(["convert", str(png), "-resize", "200%", "-colorspace", "Gray", str(big)], check=True)
        found = []
        for extra in ([], ["-negate"]):
            subprocess.run(["convert", str(big), *extra, str(W/"ocr.png")], check=True)
            t = subprocess.run(["tesseract", str(W/"ocr.png"), "stdout", "--psm", "11", "tsv"], capture_output=True, text=True).stdout
            for line in t.splitlines()[1:]:
                c = line.split("\t")
                if len(c) == 12 and c[11].strip(): found.append((c[11].strip(), (int(c[6])+int(c[8])/2)/2, (int(c[7])+int(c[9])/2)/2))
        return found
    def size(self, png):
        return tuple(map(int, subprocess.run(["identify", "-format", "%w %h", str(png)], capture_output=True, text=True).stdout.split()))
SSH = ["ssh", "-q", "-i", str(W/"key"), "-p", "2222", "-o", "StrictHostKeyChecking=no", "-o", "UserKnownHostsFile=/dev/null", "-o", "ConnectTimeout=5", "root@127.0.0.1"]
def root(cmd, timeout=120, show=True):
    try: r = subprocess.run([*SSH, cmd], capture_output=True, text=True, timeout=timeout, stdin=subprocess.DEVNULL)
    except subprocess.TimeoutExpired: log("ROOT timeout:", cmd[:150]); return 124, ""
    o = (r.stdout + r.stderr).strip()
    if show: log("ROOT$", cmd[:300], "-> rc", r.returncode, "\n" + o[-3500:])
    return r.returncode, o
def user(cmd, timeout=120, show=True):
    """Runs under the person's own service manager, as GNOME starts apps. No terminal, no sudo."""
    q = cmd.replace("'", "'\\''")
    try: r = subprocess.run([*SSH, f"systemd-run --quiet --user -M tester@.host --pipe --wait --collect bash -lc '{q}'"], capture_output=True, text=True, timeout=timeout, stdin=subprocess.DEVNULL)
    except subprocess.TimeoutExpired: log("USER timeout:", cmd[:200]); return 124, ""
    o = (r.stdout + r.stderr).strip()
    if show: log("USER$", cmd[:300], "-> rc", r.returncode, "\n" + o[-3500:])
    return r.returncode, o
def spawn(name, cmd):
    q = cmd.replace("'", "'\\''")
    root(f"systemd-run --quiet --user -M tester@.host --collect --unit={name} bash -lc '{q}'")
def wait_ssh(seconds=300):
    end = time.time() + seconds
    while time.time() < end:
        if root("true", 10, False)[0] == 0: return True
        time.sleep(3)
    return False
def put(local, remote): subprocess.run(["scp", "-q", "-i", str(W/"key"), "-P", "2222", "-o", "StrictHostKeyChecking=no", "-o", "UserKnownHostsFile=/dev/null", str(local), f"root@127.0.0.1:{remote}"], check=True)
def session(seconds=180):
    end = time.time() + seconds
    while time.time() < end:
        if root("loginctl list-sessions --no-legend | grep tester | grep -q seat0 && pgrep -u tester gnome-shell", 15, False)[0] == 0: time.sleep(15); return True
        time.sleep(3)
    return False
def home_up(): return root("curl -s -m 5 -o /dev/null -w '%{http_code}' http://127.0.0.1:8767/api/meta", 15, False)[1]
def step(name, f):
    log("=" * 20, name)
    try: f()
    except Exception: log("STEP FAILED", name, traceback.format_exc())

subprocess.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", "throwaway", "-f", str(W/"key")], check=True)
key = (W/"key.pub").read_text().strip()
h = subprocess.run(["openssl", "passwd", "-6", PASSWORD], capture_output=True, text=True).stdout.strip()
seed = W/"seed"; seed.mkdir()
(seed/"user-data").write_text((REPO/"proof/user-data.tpl").read_text().replace("@HASH@", h).replace("@KEY@", key)); (seed/"meta-data").write_text("")
subprocess.run(["cloud-localds", str(W/"seed.iso"), str(seed/"user-data"), str(seed/"meta-data")], check=True)
subprocess.run(["qemu-img", "create", "-q", "-f", "qcow2", str(W/"disk.qcow2"), "40G"], check=True)
inst = VM(["-cdrom", str(W/"os.iso"), "-drive", f"file={W}/seed.iso,format=raw,if=virtio,readonly=on", "-kernel", str(W/"vmlinuz"), "-initrd", str(W/"initrd"),
    "-append", "autoinstall quiet console=tty0 console=ttyS0 ---", "-no-reboot"])
inst.start(); log("installing Ubuntu", RELEASE)
for i in range(110):
    time.sleep(30)
    if inst.p.poll() is not None: break
    if i % 8 == 7: inst.shot("os-install")
else:
    inst.shot("os-install-stuck"); inst.p.kill(); log("the OS install did not end"); sys.exit(1)
log("Ubuntu installed")
vm = VM(); vm.start()
if not wait_ssh(400): vm.shot("no-ssh"); sys.exit("no ssh")
root("cloud-init status --wait", 300)
root("systemctl reboot", 15); time.sleep(20); wait_ssh(); log("session:", session())
user("gsettings set org.gnome.desktop.session idle-delay 0; gsettings set org.gnome.desktop.screensaver lock-enabled false; gsettings set org.gnome.desktop.notifications show-banners false")
root("systemctl stop unattended-upgrades apt-daily.timer apt-daily-upgrade.timer packagekit; true")
vm.shot("desktop")

def facts():
    root("grep -E '^(PRETTY_NAME|ID|VERSION_ID)=' /etc/os-release; ldd --version | head -1; sysctl kernel.apparmor_restrict_unprivileged_userns; systemctl --version | head -1; df -h / | tail -1")
    root("for c in python3 git curl wget node ffmpeg ffprobe pkexec gdebi snap flatpak; do printf '%s: ' $c; command -v $c || echo none; done; python3 --version; dpkg -l | grep -E 'libfuse2|appimage' || echo 'no libfuse2'; snap list")
    user("xdg-mime query default application/vnd.debian.binary-package; xdg-mime query default application/vnd.appimage; xdg-mime query default application/x-iso9660-appimage; loginctl show-user $(id -u) -p Linger; id -nG; loginctl list-sessions")
    root("for a in org.freedesktop.login1.set-self-linger org.freedesktop.login1.set-user-linger org.freedesktop.packagekit.system-update org.freedesktop.packagekit.package-install org.freedesktop.packagekit.package-install-untrusted org.freedesktop.policykit.exec io.snapcraft.snapd.manage; do pkaction --verbose --action-id $a | grep -E '^[a-z].*:|implicit'; done; grep -rlE 'packagekit|linger' /usr/share/polkit-1/rules.d /etc/polkit-1/rules.d | xargs -r tail -n +1")
step("facts", facts)
root("install -d -o tester -g tester /home/tester/Downloads")
for n in ("deb/Regular-Staff-deb.deb", "appimage-old/Regular-Staff-appimage-old.AppImage", "appimage-new/Regular-Staff-appimage-new.AppImage"):
    put(OUT/n, "/home/tester/Downloads/")
root("chown tester:tester /home/tester/Downloads/*; chmod 644 /home/tester/Downloads/*; ls -l /home/tester/Downloads")

def open_in_files(name, tag, wait=20):
    """Enter on the selected file in Files is the same action as a double click."""
    user("nautilus -q; true", 30, False); time.sleep(2)
    spawn(f"files-{tag}", f"nautilus --new-window --select /home/tester/Downloads/{name}"); time.sleep(8)
    png = vm.shot(f"{tag}-in-files")
    stem = name.split(".")[0][:12]
    hits = [w for w in vm.words(png) if w[0].startswith(stem[:9])]
    vm.keys("ret"); time.sleep(wait); vm.shot(f"{tag}-opened"); return hits
def app_state(match):
    root(f"pgrep -af '{match}' | cut -c1-160 | head -12; for p in $(pgrep -f '{match}.*type=renderer|type=renderer.*'); do echo renderer $p $(grep -E '^(Seccomp|NoNewPrivs):' /proc/$p/status | tr '\\n' ' ') userns=$(readlink /proc/$p/ns/user) host=$(readlink /proc/1/ns/user) pidns=$(readlink /proc/$p/ns/pid) hostpid=$(readlink /proc/1/ns/pid); done; pgrep -fa 'no-sandbox' | head -2 | cut -c1-200")
def appimages():
    for kind in ("old", "new"):
        f = f"Regular-Staff-appimage-{kind}.AppImage"
        log("-- as downloaded, not executable"); open_in_files(f, f"appimage-{kind}-plain", 12)
        root(f"pgrep -af 'regular-staff|AppImage' | head -5 || echo 'nothing runs'")
        user("nautilus -q; true", 30, False)
        root(f"chmod +x /home/tester/Downloads/{f}")
        log("-- after 'Allow executing file as program'"); open_in_files(f, f"appimage-{kind}-executable", 15)
        root(f"pgrep -af 'regular-staff|AppImage' | cut -c1-160 | head -5 || echo 'nothing runs'")
        user(f"timeout -k 3 20 /home/tester/Downloads/{f} 2>&1 | grep -v -i 'dbus\\|vaapi' | head -15; echo rc ${{PIPESTATUS[0]}}", 60)
        root("pkill -f regular-staff; true"); user("nautilus -q; true", 30, False)
step("AppImage", appimages)

def deb():
    open_in_files("Regular-Staff-deb.deb", "deb", 25)
    root("ps -u tester -o args= | grep -i 'snap-store\\|app-center\\|gdebi\\|software\\|file-roller' | grep -v grep | cut -c1-160 | head -4")
    asked = 0
    for turn in range(14):
        if root("dpkg-query -W -f='${Status}' regular-staff", 20, False)[1] == "install ok installed": log("installed; password asked", asked, "times"); break
        png = vm.shot(f"deb-turn{turn}"); words = vm.words(png); text = " ".join(w[0] for w in words)
        size = vm.size(png)
        if re.search(r"Authenticat|Password", text): asked += 1; log("password prompt:", text[:400]); vm.type(PASSWORD); vm.keys("ret"); time.sleep(25); continue
        hits = [w for w in words if re.fullmatch(r"Install", w[0])]
        log("words:", text[:500])
        if hits: x = max(hits, key=lambda w: w[2]); log("press Install at", x); vm.click(x[1], x[2], *size); time.sleep(8)
        else: time.sleep(10)
    else:
        log("the double click did not end in an install. Use pkexec in the session instead.")
        root("DEBIAN_FRONTEND=noninteractive apt-get install -y /home/tester/Downloads/Regular-Staff-deb.deb 2>&1 | tail -5", 400)
    vm.shot("deb-end"); user("nautilus -q; true", 30, False); root("pkill -f snap-store; true")
    root("ls -l '/opt/Regular Staff/chrome-sandbox' /etc/apparmor.d/regular-staff; cat /etc/apparmor.d/regular-staff; aa-status 2>/dev/null | grep -i regular; du -sh '/opt/Regular Staff'")
    spawn("rs-opt", "gtk-launch regular-staff"); time.sleep(20); vm.shot("app-from-deb"); app_state("/opt/Regular Staff/regular-staff")
    root("journalctl -b --no-pager | grep -i 'apparmor.*DENIED' | tail -4"); root("pkill -f 'Regular Staff/regular-staff'; true")
step(".deb", deb)

def own_folder():
    """A copy that the app could replace by itself: with and without the package's security rule."""
    root("install -d -o tester -g tester /home/tester/.local /home/tester/.local/share /home/tester/.local/share/regular-staff && cp -a '/opt/Regular Staff' /home/tester/.local/share/regular-staff/app-0.0.2 && chown -R tester:tester /home/tester/.local/share/regular-staff && chmod 755 /home/tester/.local/share/regular-staff/app-0.0.2/chrome-sandbox")
    log("-- without a rule for this folder"); user("timeout -k 3 15 ~/.local/share/regular-staff/app-0.0.2/regular-staff 2>&1 | grep -i 'sandbox\\|FATAL\\|namespace' | head -6; echo rc ${PIPESTATUS[0]}", 60)
    root("""cat > /etc/apparmor.d/regular-staff-own <<'X'
abi <abi/4.0>,
include <tunables/global>
profile regular-staff-own @{HOME}/.local/share/regular-staff/app-*/regular-staff flags=(unconfined) {
  userns,
}
X
apparmor_parser --replace --write-cache /etc/apparmor.d/regular-staff-own""")
    log("-- with the rule"); spawn("rs-own", "exec ~/.local/share/regular-staff/app-0.0.2/regular-staff"); time.sleep(18); vm.shot("app-from-own-folder"); app_state("regular-staff/app-0.0.2/regular-staff")
    root("pkill -f app-0.0.2; true")
step("app in the person's own folder", own_folder)

def home():
    log("-- lingering from the desktop session, with no password")
    t = time.time(); user("timeout 20 loginctl enable-linger; echo rc $?; loginctl show-user $(id -u) -p Linger", 40); vm.shot("linger"); log("took", round(time.time()-t, 1))
    if "yes" not in root("loginctl show-user tester -p Linger --value")[1]: log("LINGER NEEDS A PASSWORD"); vm.keys("esc"); root("loginctl enable-linger tester")
    put(REPO/"scripts/panels_install.py", "/home/tester/Downloads/panels_install.py"); root("chmod 644 /home/tester/Downloads/panels_install.py")
    run = "python3 -u ~/Downloads/panels_install.py home 2>&1 | while IFS= read -r l; do echo \"$(date +%s) $l\"; done"
    t = time.time(); _, o = user(run, 900); log("install took", round(time.time()-t))
    if "supported Linux distribution" in o:
        log("REFUSED on this Ubuntu. Now the same machine with the name of Ubuntu 24.04, to see whether the release itself runs.")
        root("cp --remove-destination /usr/lib/os-release /etc/os-release; sed -i 's/^VERSION_ID=.*/VERSION_ID=\"24.04\"/' /etc/os-release /usr/lib/os-release; grep VERSION_ID /etc/os-release")
        t = time.time(); user(run, 900); log("install took", round(time.time()-t))
    log("home answers", home_up()); user("systemctl --user --no-legend list-units 'com.panels.home*' | cut -c1-110; du -sh ~/.local/share/panels-home")
    user("curl -s -m 5 http://127.0.0.1:8767/ | head -c 200")
step("home without a password", home)

def update():
    """A second version from a signed package list: does the desktop's own updater ask for a password?"""
    root("apt-get install -y packagekit-tools 2>&1 | tail -1", 300)
    root("install -m644 /dev/null /usr/share/keyrings/rs.gpg"); put(W/"rs.gpg", "/usr/share/keyrings/rs.gpg")
    root("echo 'deb [signed-by=/usr/share/keyrings/rs.gpg] http://10.0.2.2:8099/latest/download/ ./' > /etc/apt/sources.list.d/rs.list; apt-get update 2>&1 | grep -i '8099\\|err\\|warn'; apt-cache policy regular-staff", 200)
    user("timeout 150 pkcon refresh force --noninteractive 2>&1 | tail -4", 200)
    user("timeout 200 pkcon update regular-staff -y --noninteractive 2>&1 | tail -8; dpkg-query -W regular-staff", 240)
    log("-- the updater of electron-updater uses pkexec"); spawn("rs-pkexec", "pkexec --disable-internal-agent /bin/bash -c true"); time.sleep(6); vm.shot("pkexec"); vm.keys("esc"); time.sleep(2)
step("system update", update)

def stay():
    def reboot(auto):
        root(f"sed -i 's/^AutomaticLoginEnable=.*/AutomaticLoginEnable={'true' if auto else 'false'}/' /etc/gdm3/custom.conf"); root("systemctl reboot", 15); time.sleep(20); wait_ssh(); session() if auto else time.sleep(60)
    def state(label): log("STAY", label, "| home answers", home_up(), "|", root("loginctl list-sessions --no-legend; loginctl show-user tester -p Linger", 20, False)[1].replace("\n", " ; "))
    def logout(): root("for s in $(loginctl list-sessions --no-legend | awk '$3==\"tester\"{print $1}'); do loginctl terminate-session $s; done", 60); time.sleep(40)
    state("logged in, lingering on"); logout(); state("after logout, lingering on"); reboot(False); state("after restart, nobody logged in, lingering on"); vm.shot("login-screen")
    root("loginctl disable-linger tester"); reboot(True); time.sleep(30); state("logged in, lingering off"); logout(); state("after logout, lingering off"); reboot(False); state("after restart, nobody logged in, lingering off")
step("staying on", stay)
vm.p.kill(); log("done")
