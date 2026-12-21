"""One disposable hosted Mac. Use the same private catalog as the installed upgrade proof."""
import base64, hashlib, json, os, platform, socket, subprocess, sys, zipfile
from pathlib import Path
assert os.environ["RUNNER_ENVIRONMENT"] == "github-hosted" and platform.system()=="Darwin" and platform.machine()=="arm64"
root=Path(os.environ["RUNNER_TEMP"]).resolve()/"speed"
feed=root/"feed"
evidence=root/"evidence"
tools=Path("server/environments/release/testing").resolve()
start=os.environ['START']
end=os.environ['END']
day="5033bf09ac9e8987300fdce428a7336449ce3361" if start.endswith("20") else "df089cb2fd63213d99bd806c20bdfa23cf9b0cf2"
new="e281bea04141b5d59b6feb3838586a3a11643563" if end=="fixed" else "04af1538d27499a0b779860f5ce4d3087cb6ded0"
old=day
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
    if start.startswith('stock'):
        suffix='50574083091-1' if start.endswith('20') else '50714762085-1'
        get(f"server-{day}-{suffix}",["mac-home.zip","publication.json"],root)
    else:
        folder=root.parent/'previous'
        prior=json.loads((folder/'mac-home-build.json').read_text())
        old=prior['manifest']['app_sha']
        assert json.loads((folder/'boot-proof.json').read_text())['requested_sha']==old
        (root/'publication.json').write_text(json.dumps({'mac_home':prior}))
        (folder/'mac-home.zip').rename(root/'mac-home.zip')
    if end=="control":
        for v in ['0.0.4158','0.0.4212']:
            get("desktop-v"+v,["Panels-mac-arm64.zip","latest-mac.yml"],root/v)
    else:
        for offset,build in enumerate(("proof-a","proof-b")):
            version="0.0."+str(int(os.environ["GITHUB_RUN_NUMBER"])*3+offset)
            dest=root/version
            dest.mkdir()
            for name in ("Panels-mac-arm64.zip","latest-mac.yml"):
                (root.parent/"proof-builds"/("panels-desktop-mac-"+build)/name).rename(dest/name)
    with zipfile.ZipFile(root/"mac-home.zip") as z:
        z.extract("panels-app.tar.gz",root)
    bootstrap=json.loads(subprocess.check_output(["gh","api","repos/"+os.environ["GITHUB_REPOSITORY"]+"/contents/scripts/panels_install.py?ref="+day]))
    (root/"install.py").write_bytes(base64.b64decode(bootstrap["content"]))
    source=root.parent/'destination'
    build=json.loads((source/'mac-home-build.json').read_text())
    manifest=build['manifest']
    boot=json.loads((source/'boot-proof.json').read_text())
    machine=json.loads((source/'mac-runtime-publication.json').read_text())
    sha=manifest['app_sha']
    home_digest=build['archive_sha256']
    assert sha==new==boot['requested_sha']==machine['application_revision'] and boot['health']['ready'] and boot['archive_sha256']==home_digest
    feed.mkdir()
    for name in ['mac-home.zip','machine.zip']:
        (source/name).rename(feed/name)
    with zipfile.ZipFile(feed/'machine.zip') as archive, archive.open('panels-mac-runtime.tar.gz') as f:
        assert hashlib.file_digest(f,'sha256').hexdigest()==machine['archive_sha256']
    with zipfile.ZipFile(feed/'mac-home.zip') as archive,archive.open('panels-app.tar.gz') as f:
        assert hashlib.file_digest(f,'sha256').hexdigest()==home_digest
    (evidence/'inputs.json').write_text(json.dumps(dict(old=old,day=day,sha=sha,archive=home_digest,build=machine['build_id'])))
    app = {"manifest": manifest, "archive_sha256": home_digest, "artifact_id": 2,
           "artifact_source": "github-release"}
    source = {"workflow_path": ".github/workflows/publish-typescript-release.yml", "event": "push", "ref": "refs/heads/main",
              "repository": "qualification/panels", "source_sha": sha,
              "run_id": os.environ["GITHUB_RUN_ID"], "run_attempt": os.environ["GITHUB_RUN_ATTEMPT"]}
    source["workflow_ref"] = "qualification/panels/" + source["workflow_path"] + "@refs/heads/main"
    policy = json.loads(subprocess.check_output([
        "node", "--input-type=module", "-e",
        "import {CLIENT_COMPATIBILITY} from './server/client_versions/policy.ts';"
        "import {SUPPORTED_UPDATE_SCHEMA_FLOOR} from './server/environments/updates/configuration.ts';"
        "console.log(JSON.stringify({compatibility:CLIENT_COMPATIBILITY,schema_floor:SUPPORTED_UPDATE_SCHEMA_FLOOR}));"
    ], cwd=None))
    target = {**app, **policy, "publication_run_id": int(source["run_id"]), "expires_at": None,
              "source_run": source,
              "parts": {"server": {"app_sha": sha, "artifact_digest": manifest["artifact_digest"]},
                        "screens": {"sha256": boot["screens_sha256"]},
                        "machines": {"darwin-arm64": {"archive_sha256": machine["archive_sha256"],
                                                "build_id": machine["build_id"]}}},
              "mac": {"artifact_id": 3, "artifact_source": "github-release",
                        "archive_sha256": machine["archive_sha256"], "archive_size": machine["archive_size"]}}
    assets = [{"name": "publication.json", "id": 1}, {"name": "app.zip", "id": 2},
              {"name": "mac.zip", "id": 3}]
    if True:
        assets.append({"name": "mac-home.zip", "id": 4})
        target["mac_home"] = {**app, "artifact_id": 4}
    tag = f'server-{sha}-{source["run_id"]}-{source["run_attempt"]}'
    (feed / "releases.json").write_text(json.dumps([{"tag_name": tag, "target_commitish": sha,
        "published_at": "2026-01-01T00:00:00Z", "draft": False, "prerelease": False, "assets": assets}]))
    (feed / "publication.json").write_text(json.dumps(target))
    sys.exit(0)
old=json.loads((evidence/'inputs.json').read_text())['old']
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
    run("node","tests/e2e/desktop/time_base.mjs" if end=="control" else "tests/e2e/desktop/time_release.mjs",root,port,new,timeout=900)
finally:
    peer.terminate()
    peer.wait()
    attempt=home/"data/update-attempt.json"
    if attempt.exists():
        a=json.loads(attempt.read_text())
        (evidence/"attempt.json").write_text(json.dumps({k:a.get(k) for k in ["state","steps","snapshot_seconds","detail","snapshot_required","from_sha","to_sha"]},indent=2))
    if (home/"logs").exists():
        for f in (home/"logs").glob("*.log"):
            lines=[s for s in f.read_text(errors="replace").splitlines() if any(k in s for k in ["startup ","prefetch","Update failed","Error:","archive","update failed"])]
            (evidence/f.name).write_text("\n".join(lines[-40:]))
    for job in (home/"agents").glob("*.plist"):
        if job.stem.startswith(service):
            subprocess.run(["launchctl","bootout",f"gui/{os.getuid()}/{job.stem}"],capture_output=True)
