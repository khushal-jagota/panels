"""One disposable hosted Mac. Use the same private catalog as the installed upgrade proof."""
import base64, hashlib, json, os, platform, socket, subprocess, sys, zipfile
from pathlib import Path
assert os.environ["RUNNER_ENVIRONMENT"] == "github-hosted" and platform.system()=="Darwin" and platform.machine()=="arm64"
root=Path(os.environ["RUNNER_TEMP"]).resolve()/"speed"
feed=root/"feed"
evidence=root/"evidence"
tools=Path("server/environments/release/testing").resolve()
old="5033bf09ac9e8987300fdce428a7336449ce3361"
new="df089cb2fd63213d99bd806c20bdfa23cf9b0cf2"
service="com.panels.speedproof"
def run(*a,**kw):
    subprocess.run(a,check=True,**kw)
def get(tag,files,dest):
    dest.mkdir(exist_ok=True,parents=True)
    metadata=json.loads(subprocess.check_output(["gh","release","view",tag,"--json","assets"]))
    run("gh","release","download",tag,"-D",dest,*[arg for f in files for arg in ("-p",f)])
    for name in files:
        asset=next(x for x in metadata["assets"] if x["name"]==name)
        with (dest/name).open("rb") as f:
            assert asset["digest"]=="sha256:"+hashlib.file_digest(f,"sha256").hexdigest()
        print("verified",tag,name,flush=True)
if sys.argv[1]=="prepare":
    evidence.mkdir(parents=True)
    get(f"server-{old}-50574083091-1",["mac-home.zip","publication.json"],root)
    get(f"server-{new}-50714762085-1",["mac-home.zip","mac.zip","publication.json"],feed)
    for offset,build in enumerate(("proof-a","proof-b")):
        version="0.0."+str(int(os.environ["GITHUB_RUN_NUMBER"])*3+offset)
        dest=root/version
        dest.mkdir()
        for name in ("Panels-mac-arm64.zip","latest-mac.yml"):
            (root.parent/"proof-builds"/("panels-desktop-mac-"+build)/name).rename(dest/name)
    with zipfile.ZipFile(root/"mac-home.zip") as z:
        z.extract("panels-app.tar.gz",root)
    bootstrap=json.loads(subprocess.check_output(["gh","api","repos/"+os.environ["GITHUB_REPOSITORY"]+"/contents/scripts/panels_install.py?ref="+old]))
    (root/"install.py").write_bytes(base64.b64decode(bootstrap["content"]))
    # Keep every package and digest. Only the local catalog coordinates differ.
    pub=json.loads((feed/"publication.json").read_text())
    src=pub["source_run"]
    assert src["source_sha"]==new
    src["repository"]="qualification/panels"
    src["workflow_ref"]="qualification/panels/"+src["workflow_path"]+"@refs/heads/main"
    pub["artifact_id"]=2
    pub["mac"]["artifact_id"]=3
    pub["mac_home"]["artifact_id"]=4
    pub.pop("linux_executor",None)
    pub["parts"]["machines"].pop("linux-x86_64",None)
    pub["parts"]["server"]["artifact_digest"]=pub["mac_home"]["manifest"]["artifact_digest"]
    (feed/"mac.zip").rename(feed/"machine.zip")
    (feed/"publication.json").write_text(json.dumps(pub))
    assets=[dict(id=i+1,name=name) for i,name in enumerate(["publication.json","app.zip","mac.zip","mac-home.zip"])]
    (feed/"releases.json").write_text(json.dumps([dict(draft=False,prerelease=False,tag_name=f"server-{new}-50714762085-1",published_at="2026-12-21T02:41:09Z",target_commitish=new,assets=assets)]))
    sys.exit(0)
assert sys.argv[1]=="measure" and not os.getenv("GH_TOKEN")
home=root/"installed"
assert not home.exists() and not Path("/Applications/Panels.app").exists()
with socket.socket() as sock:
    sock.bind(("127.0.0.1",0))
    port=str(sock.getsockname()[1])
    assert port!="8767"
peer=subprocess.Popen([sys.executable,tools/"qualification_feed.py",feed],stdout=subprocess.PIPE,text=True)
try:
    proxy_port=str(int(peer.stdout.readline()))
    run(sys.executable,root/"install.py","home","--root",home,"--service",service,"--port",port,"--archive",root/"panels-app.tar.gz","--receipt",root/"publication.json","--revision",old,"--isolated-providers","--skip-command-link")
    run(sys.executable,tools/"configure_feed.py",root,proxy_port,service)
    run("node","tests/e2e/desktop/time_release.mjs",root,port,new,timeout=900)
finally:
    peer.terminate()
    peer.wait()
    attempt=home/"data/update-attempt.json"
    if attempt.exists():
        a=json.loads(attempt.read_text())
        (evidence/"attempt.json").write_text(json.dumps({k:a.get(k) for k in ["state","steps","snapshot_seconds","detail"]},indent=2))
    if (home/"logs").exists():
        for f in (home/"logs").glob("*.log"):
            lines=[s for s in f.read_text(errors="replace").splitlines() if any(k in s for k in ["startup ","prefetch","Update failed","Error:"])]
            (evidence/f.name).write_text("\n".join(lines[-40:]))
    for job in (home/"agents").glob("*.plist"):
        if job.stem.startswith(service):
            subprocess.run(["launchctl","bootout",f"gui/{os.getuid()}/{job.stem}"],capture_output=True)
