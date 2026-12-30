"""Use the same Swift driver, SwiftPM's framework objects and WebAssembly link flags."""
import json,shlex,subprocess,sys,os,time
from pathlib import Path
out=Path(sys.argv[1]).resolve()
site=out/'build/browser/Regular'
cache=out/'objects'
cache.mkdir(exist_ok=True)
source=out/"quick/Sources/Regular"
stable=cache/"sources"
stable.mkdir(exist_ok=True)
for src in source.glob("*.swift"):
    dest=stable/src.name
    if not dest.exists() or dest.read_bytes()!=src.read_bytes(): dest.write_bytes(src.read_bytes())
files=sorted(stable/f.name for f in source.glob("*.swift"))
mapping={'':{'swift-dependencies':str(cache/'master.swiftdeps')}}
for f in files:
    mapping[str(f)]={k:str(cache/(f.stem+'.'+ext)) for k,ext in [('object','o'),('swift-dependencies','swiftdeps'),('dependencies','d')]}
table=cache/'map.json'
table.write_text(json.dumps(mapping))
print('Compiler start',time.time(),flush=True)
start=time.monotonic()
subprocess.run(['swiftc',*(['-driver-show-incremental'] if 'PHONE_TRACE' in os.environ else []),*sys.argv[2:],'-static-stdlib','-package-name','consumer','-incremental','-enable-batch-mode','-emit-dependencies','-output-file-map',table,'-j','2','-c',*files],check=True)
compiled=time.monotonic()
print('Objects ready',time.time(),flush=True)
lines=(site/'swift-build.commands').read_text().splitlines()
args=shlex.split(next(s.strip() for s in lines if 'swiftc -target wasm32' in s and '-emit-executable' in s))
i=next(i for i,s in enumerate(args) if s.endswith('/Regular.LinkFileList'))
deps=[s for s in Path(args[i][1:]).read_text().splitlines() if '/Regular-p.build/' not in s]
for source in ['sha-256','Inflate','inflate','inffast','inftrees','zutil','adler32','crc32']:
    if not any('CPreviewDigest' in f and source in f for f in deps):
        deps.append(str(out/'cdigest'/(source+'.o')))
args[args.index('-o')+1]=cache/'new.wasm'
args[i:i+1]=[mapping[str(f)]['object'] for f in files]+deps
subprocess.run(args,check=True)
if 'PHONE_TRACE' in os.environ:
    print('Phase times',json.dumps([compiled-start,time.monotonic()-compiled]))
    sys.exit(0)
os.replace(cache/'new.wasm',site/'app.wasm')
print('Linked',time.time(),(site/'app.wasm').stat().st_size)
