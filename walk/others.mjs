// Other desktop systems, and what goes wrong early. Each one is a container that starts systemd.
import { writeFileSync } from 'node:fs';
import { INSTALL, OUT, Terminal, record, redact, sh, sleep } from './lib.mjs';
const DEB = 'RUN apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends systemd systemd-sysv dbus dbus-user-session libpam-systemd login ca-certificates curl python3 iproute2 >/dev/null 2>&1';
const RPM = 'RUN dnf install -y -q systemd passwd util-linux hostname python3 curl iproute libxcrypt-compat >/dev/null 2>&1 || dnf install -y -q systemd passwd util-linux hostname python3 curl iproute';
const SYSTEMS = [
  ['debian-13', 'debian:13', DEB], ['debian-12', 'debian:12', DEB], ['ubuntu-26-04', 'ubuntu:26.04', DEB], ['ubuntu-22-04', 'ubuntu:22.04', DEB],
  ['mint-22', 'linuxmintd/mint22-amd64:latest', DEB], ['fedora', 'fedora:latest', RPM], ['arch', 'archlinux:latest', 'RUN pacman -Sy --noconfirm iproute2 >/dev/null 2>&1'],
];
const box_rx = (box) => () => Number(sh(`docker exec ${box} cat /sys/class/net/eth0/statistics/rx_bytes 2>/dev/null`).match(/^\d+/)?.[0] ?? 0);
async function box(name, image, options = '') {
  sh(`docker run --detach --name ${name} --hostname ${name}-pc --privileged --cgroupns=private --tmpfs /run ${options} ${image} /sbin/init`);
  sh(`for i in $(seq 60); do docker exec ${name} systemctl is-system-running 2>/dev/null | grep -qE 'running|degraded' && break; sleep 1; done`);
  sh(`docker exec ${name} sh -c 'useradd --create-home --shell /bin/bash sam; touch /home/sam/.hushlogin; cp -n /etc/skel/.bashrc /home/sam/ 2>/dev/null; chown -R sam: /home/sam; sed -i "/pam_loginuid/d;/pam_nologin/d" /etc/pam.d/login /etc/pam.d/remote; rm -f /run/nologin'`);
  const term = new Terminal(name, { rx: box_rx(name) });
  if (!(await term.open(`docker exec -it ${name} login -f sam`))) {
    record({ name: `${name}-no-login`, kind: 'note', title: 'login did not work in this container', text: term.text(), sessions: sh(`docker logs ${name} | tail -5`) });
    term.close();
    const again = new Terminal(name + 'b', { rx: box_rx(name) });
    await again.open(`docker exec -it -u sam -w /home/sam -e HOME=/home/sam -e USER=sam -e XDG_RUNTIME_DIR=/run/user/1000 -e DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus ${name} bash -l`);
    return again;
  }
  return term;
}
const linger = (name) => { sh(`docker exec ${name} loginctl enable-linger sam`); sh(`docker exec ${name} sh -c 'systemctl start user@$(id -u sam)'`); };
const pull = SYSTEMS.map(([name, image, more]) => { writeFileSync(`/tmp/${name}.Dockerfile`, `FROM ${image}\n${more}\nCMD ["/sbin/init"]\n`); return `(docker build -q -t walk-${name} - < /tmp/${name}.Dockerfile || echo failed ${name})`; });
writeFileSync(`/tmp/base.Dockerfile`, `FROM ubuntu:24.04\n${DEB}\nCMD ["/sbin/init"]\n`);
console.log(sh(`${pull.join(' & ')} & docker build -q -t walk-base - < /tmp/base.Dockerfile & wait`));

const only = async (name, run) => { try { await run(); } catch (e) { record({ name: `${name}-fault`, kind: 'note', title: 'The walk script met a fault here', error: String(e).slice(0, 500) }); } };
for (const [name] of SYSTEMS) await only(name, async () => {
  const t = await box(name, `walk-${name}`);
  const facts = sh(`docker exec ${name} sh -c '. /etc/os-release; echo "$ID $VERSION_ID | $PRETTY_NAME"; python3 --version 2>&1; curl --version 2>/dev/null | head -1; git --version 2>&1; ldd --version 2>&1 | head -1; systemctl --version | head -1; df -h /tmp | tail -1'`);
  record({ name: `${name}-facts`, kind: 'note', title: 'What this container holds', text: facts });
  await t.run(`${name}-1`, INSTALL, { title: 'The command, first try', timeout: 180 });
  if (name === 'arch') { sh(`docker exec ${name} pacman -S --noconfirm python`); await t.run(`${name}-1b`, INSTALL, { title: 'The command, after an install of Python', timeout: 180 }); }
  linger(name);
  const out = await t.run(`${name}-2`, INSTALL, { title: 'The command, after lingering is on', timeout: 420 });
  // Is the refusal only about the name? A changed name in this throwaway container shows it.
  if (out.includes('supported Linux distribution')) {
    sh(`docker exec ${name} sh -c 'rm -f /etc/os-release; printf "ID=ubuntu\\nVERSION_ID=\\"24.04\\"\\n" > /etc/os-release'`);
    await t.run(`${name}-3-name-changed`, INSTALL, { title: 'Test only: the same system, which says that it is Ubuntu 24.04', timeout: 420 });
  }
  record({ name: `${name}-end`, kind: 'note', title: 'The home in this container', text: sh(`docker exec ${name} sh -c 'su - sam -c "XDG_RUNTIME_DIR=/run/user/\\$(id -u) systemctl --user --no-pager --no-legend list-units com.panels*"; curl -s http://127.0.0.1:8767/api/home-setup | head -c 200; du -sh /home/sam/.local/share/panels-home'`) });
  t.close(); sh(`docker rm -f ${name}`);
});

await only('lost', async () => {
  const t = await box('lost', 'walk-base'); linger('lost');
  sh('docker network disconnect bridge lost'); await t.run('lost-1-offline', INSTALL, { title: 'No connection at the start', timeout: 120 });
  sh('docker network connect bridge lost'); await sleep(2000);
  const shape = () => sh(`i=$(docker exec lost cat /sys/class/net/eth0/iflink); d=$(ip -o link | awk -F': ' -v n=$i '$1==n{print $2}' | cut -d@ -f1); sudo tc qdisc replace dev $d root tbf rate 50mbit burst 256kb latency 200ms; sudo tc qdisc show dev $d`);
  const shaped = shape();
  await t.run('lost-2-stop', INSTALL, { title: 'Ctrl+C in the download, at 50 Mbit/s', timeout: 60, during: [{ at: 8, do: (x) => { x.shot('lost-2-waiting'); x.tmux('send-keys', '-t', 'p', 'C-c'); } }], note: shaped });
  await t.run('lost-3-cut', INSTALL, { title: 'The connection goes away in the download', timeout: 400, during: [{ at: 8, do: () => sh('docker network disconnect bridge lost') }] });
  sh('docker network connect bridge lost'); await sleep(2000); shape();
  sh(`docker exec --detach lost python3 -m http.server 8767 --bind 127.0.0.1`); await sleep(1000);
  await t.run('lost-4-port', INSTALL, { title: 'Another program uses port 8767', timeout: 60 });
  sh('docker exec lost pkill -f http.server');
  await t.run('lost-5-home-line', INSTALL, { title: 'The whole install at 50 Mbit/s', timeout: 420 });
  t.close(); sh('docker rm -f lost');
});
for (const [name, title, options] of [['full-tmp', 'Not enough space in /tmp (300 MB)', '--tmpfs /tmp:exec,mode=1777,size=300m'], ['full-home', 'Not enough space in the home folder (300 MB)', '--tmpfs /home:exec,size=300m']])
  await only(name, async () => {
    const t = await box(name, 'walk-base', options); linger(name);
    await t.run(name, INSTALL, { title, timeout: 300 });
    record({ name: `${name}-left`, kind: 'note', title: 'What stays', text: sh(`docker exec ${name} sh -c 'df -h /tmp /home; ls -A /tmp /home/sam/.local/share'`) });
    t.close(); sh(`docker rm -f ${name}`);
  });
// What the desktop package sets of each system bring.
const pick = `grep -oE '(^| )(curl|git|git-core|python3|python|python3-minimal|libpam-systemd|dbus-user-session)([ .:-][^ ]*)?( .*)?$' | sort -u | head -40`;
writeFileSync(`${OUT}/desktops.txt`, redact(sh(`
echo '== Fedora Workstation (dnf, the package set of the product)'; docker run --rm fedora:latest sh -c 'dnf install --assumeno @workstation-product-environment 2>&1' | awk '{print $1, $3}' | grep -E '^(curl|git|git-core|python3|systemd|wget2?) ' ; docker run --rm fedora:latest rpm -q curl python3 git systemd
echo '== Debian 13 GNOME (apt, task-gnome-desktop)'; docker run --rm debian:13 sh -c 'apt-get update -qq; apt-get install -s task-gnome-desktop task-desktop standard 2>/dev/null' | grep -E '^Inst (curl|git|python3|libpam-systemd|wget|dbus-user-session) '
echo '== Arch (pacman, base + gnome, as archinstall)'; docker run --rm archlinux:latest sh -c 'pacman -Sy >/dev/null 2>&1; pacman -S --print-format "%n %v" --assume-installed none base linux gnome networkmanager 2>/dev/null' | grep -E '^(curl|git|python|systemd|wget) '; docker run --rm archlinux:latest sh -c 'pacman -Qi curl | grep -E "Required By|Version"; pacman -Q python git 2>&1'
echo '== Mint 22'; docker run --rm linuxmintd/mint22-amd64 sh -c 'cat /etc/os-release | head -4; dpkg -l curl git python3 2>&1 | tail -3'
`)));
process.exit(0);
