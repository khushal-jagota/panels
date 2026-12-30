"""One serial Swift driver. Publish a candidate and recheck all source bodies."""
import select,os,time,subprocess,re,json,sys,fcntl
from pathlib import Path
if "--pipe" in sys.argv:os.environ["PHONE_EDITS"]=sys.argv[-1]
base=Path(os.environ.get("PHONE_BUILD","../build-cache/browser"))
status=base/"status.json"
lock=(base/"driver.lock").open('w')
fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
def inputs():
    edits=Path(os.environ["PHONE_EDITS"]) if os.environ.get("PHONE_EDITS") else None
    yield Path("study/files")
    for path in Path('study/files').read_text().splitlines():
        p=Path('ios/Panels/Features',path)
        variant=edits/p.name if edits else None
        yield variant if variant and variant.exists() else p
    yield from sorted(Path("ios/LiveActivity").glob("*.swift"))
    yield from sorted(Path('study/browser/Sources/Regular').glob('*.swift'))
def stamp():
    return [(str(p),p.stat().st_mtime_ns) for p in inputs()]
def publish(phase,error=""):
    data=dict(phase=phase,build=build,error=error,at=time.time_ns()//1000000)
    tmp=status.with_suffix('.next')
    tmp.write_text(json.dumps(data))
    tmp.replace(status)
    print(json.dumps(data),flush=True)
def compile_step(mode):
    log=base/(mode+".log")
    with log.open("w") as f:
        res=subprocess.run(['bash','study/build.sh',mode],stdout=f,stderr=f)
    if res.returncode:
        for line in log.read_text(errors="replace").splitlines():
            if 'error:' in line:
                return re.sub(r'^.*/([^/]+\.swift:\d+:\d+:)',r'\1',line)[:240]
        return "Swift build stopped. See the local compiler log."
    return ""
def update():
    global build
    publish("building")
    error=compile_step('quick-link')
    if error:
        publish("failed",error)
        return
    build=str(time.time_ns())
    publish("checking")
    error=compile_step('quick-check')
    publish("failed" if error else "checked",error)
build=json.loads(status.read_text())["build"] if status.exists() else "initial"
last=stamp()
if '--once' in sys.argv:
    update()
    sys.exit(0 if json.loads(status.read_text())['phase']=='checked' else 1)
print("Watching",len(last),"files",flush=True)
while True:
    if "--pipe" in sys.argv:
        if select.select([sys.stdin],[],[],.075)[0]:break
    else: time.sleep(.075)
    current=stamp()
    if current!=last:
        time.sleep(.055)
        last=stamp()
        update()
