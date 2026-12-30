"""One serial Swift driver. Publish a candidate and recheck all source bodies."""
import project,discover,page_resources
import select,os,time,subprocess,re,json,sys,fcntl
from pathlib import Path
if "--pipe" in sys.argv:os.environ["PHONE_EDITS"]=sys.argv[-1]
base=Path(os.environ.get("PHONE_BUILD","../build-cache/browser"))
status=base/"status.json"
lock=(base/"driver.lock").open('w')
fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
target=[]
selected=set()
def discover_target():
    global target,selected
    target=project.sources()
    os.environ['PHONE_BUILD']=str(base.resolve())
    files,omitted,elapsed=discover.select(base.resolve(),target)
    selected=set(files)
    (base/'omissions.json').write_text(json.dumps(omitted,indent=2))
    print(len(files),'of',len(target),'target files after',elapsed,'seconds',flush=True)
    for f,why in omitted.items():print('OUTSIDE PREVIEW',f,why,flush=True)
def inputs():
    edits=Path(os.environ["PHONE_EDITS"]) if os.environ.get("PHONE_EDITS") else None
    yield Path('ios/project.yml')
    yield from map(Path,page_resources.paths)
    yield Path(page_resources.art_dir)
    yield from sorted(Path(page_resources.art_dir).glob("*.felt"))
    for path in target:
        p=Path(path)
        variant=edits/p.name if edits else None
        yield variant if variant and variant.exists() else p
    # Watch the source directories too. Adding or removing a file changes
    # the target even when XcodeGen still names exactly the same folders.
    yield from sorted({q for f in target for q in Path(f).parents if q!=Path('.')})
    yield from sorted(Path('study/browser/Sources/Regular').glob('*.swift'))
def stamp():
    return [(str(p),p.stat().st_mtime_ns if p.exists() else None) for p in inputs()]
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
discover_target()
last=stamp()
if '--once' in sys.argv:
    update()
    sys.exit(0 if json.loads(status.read_text())['phase']=='checked' else 1)
# Discovery can contain inputs that do not compile. Prime lowering with
# the selected inputs so that the first warm edit uses exactly that set.
error=compile_step('quick-prepare')
if error:
    publish("failed",error)
    sys.exit(1)
print("Watching",len(last),"files",flush=True)
while True:
    if "--pipe" in sys.argv:
        if select.select([sys.stdin],[],[],.075)[0]:break
    else: time.sleep(.075)
    current=stamp()
    if current!=last:
        time.sleep(.055)
        previous=dict(last)
        current=stamp()
        if any(f not in selected and not (os.environ.get("PHONE_EDITS") and Path(f).parent==Path(os.environ["PHONE_EDITS"])) and previous.get(f)!=t for f,t in current) or len(current)!=len(last):
            discover_target()
        last=stamp()
        update()
