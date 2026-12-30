"""Choose complete Swift inputs in the context of the browser support module."""
from pathlib import Path
import json,hashlib,os,re,subprocess,time
decl=re.compile(r'^(?:(?:@\w+(?:\([^\n]*?\))?|public|internal|final|indirect|open|nonisolated)\s+)*(?:enum|typealias|class|struct|protocol|actor) +(\w+)',re.M)
imports=re.compile(r'^(?:@\w+(?:\(.*?\))?\s+)?import +(\w+)',re.M)
def stage(out,paths):
    target=out/'selected.txt'
    target.write_text(''.join(f+'\n' for f in paths))
    os.environ['PHONE_TARGET']=str(target)
def check(out,files,primary,index,headers=False):
    (out/'check-inputs').write_text(''.join(('+' if f in primary else '')+f+'\n' for f in sorted(files)))
    log=out/('candidates-'+str(index)+'.log')
    with log.open('wb') as stream:
        result=subprocess.run(['bash','study/quick.sh',str(out),'quick-candidates'],stdout=stream,stderr=subprocess.STDOUT,timeout=540,env={**os.environ,"PHONE_DECLARATIONS":"1" if headers else ""})
    errors={}
    for file,msg in re.findall(r'(?m)^.*/([^/]+\.swift):\d+:\d+: error: (.+)$',log.read_text(errors='replace')):
        errors.setdefault(file,msg[:200])
    if result.returncode and not errors:raise ValueError('Compiler failed. See '+log.name)
    return errors
def classify(out,paths):
    tree=out/'quick/Sources/Regular'
    names={Path(p).name:p for p in paths}
    support={f.name for f in tree.glob('*.swift')}-names.keys()
    reserved={n:f for f in sorted(support) for n in decl.findall((out/"consumer/Sources/Regular"/f).read_text())}
    products=out/'dev/full-swift/scratch/out/Products/Debug-webassembly-wasm32'
    modules={p.stem for p in products.glob('*.swiftmodule')}|set('CPreviewDigest Swift SwiftUI Foundation Charts AVKit UserNotifications UniformTypeIdentifiers'.split())
    rejected={}
    for f in names:
        code=(tree/f).read_text()
        conflict=sorted(set(decl.findall((out/"consumer/Sources/Regular"/f).read_text())) & reserved.keys())
        missing=sorted(set(imports.findall(code))-modules)
        if missing:rejected[f]='Unavailable module '+', '.join(missing)
        elif conflict:rejected[f]='Duplicate '+conflict[0]+' in '+reserved[conflict[0]]
        elif re.search(r'^@main\b',code,re.M):rejected[f]='Duplicate entry point with the browser app'
    return names,support,rejected

def select(out,paths):
    # Lower once with the complete project. No Git revision supplies tools or flags.
    start=time.monotonic()
    def lower(selected):
        stage(out,selected)
        with (out/'discovery.log').open('wb') as log:
            proc=subprocess.run(['bash','study/build.sh','quick-discover'],stdout=log,stderr=subprocess.STDOUT)
        if proc.returncode:raise ValueError('Swift lowering failed. See discovery.log.')
    lower(paths)
    names,support,rejected=classify(out,paths)
    if len(names)!=len(paths) or len(support-{"PreviewBundle.swift"})!=len(list(Path(os.environ.get('PHONE_SUPPORT','study/browser'),'Sources/Regular').glob('*.swift'))):
        raise ValueError('Duplicate Swift filenames in application or support module.')
    # SwiftUIWeb infers @StateObject across the entire module. Recompute
    # after removing duplicate fixture types to avoid rejecting their callers.
    lower([p for f,p in names.items() if f not in rejected])
    tree=out/'quick/Sources/Regular'
    # A missing type can be a consequence of an error in the body of
    # another file. Never reuse that exclusion across distinct builds.
    # Warm saves still use the driver's per-file incremental object cache.
    cache=out/'discovery-cache'
    cache.mkdir(exist_ok=True)
    active=names.keys()-rejected.keys()
    key=hashlib.sha256(b'swift-target-v3')
    key.update(Path('study/quick.sh').read_bytes())
    for name in sorted(support|names.keys()):
        key.update(names.get(name,name).encode()+b'\0')
        if name in rejected:
            key.update(rejected[name].encode())
        else:
            key.update(hashlib.sha256((tree/name).read_bytes()).digest())
    record=cache/(key.hexdigest()+'.json')
    primary=set(active)
    if record.is_file():
        saved=json.loads(record.read_text())
        if saved.keys()==active:
            rejected.update({f:reason for f,reason in saved.items() if reason})
            primary.clear()
    attempt=0
    headers=True
    while primary:
        attempt+=1
        print('Checking',len(primary),'Swift inputs in the target',flush=True)
        errors=check(out,support|(names.keys()-rejected.keys()),primary,attempt,headers)
        failed=errors.keys() & primary
        # Retry callers after removing conflicting declarations.
        if headers:
            failed={f for f in failed if 'ambiguous' not in errors[f]}
            headers=False
            if not failed:continue
        unambiguous={f for f in failed if 'ambiguous' not in errors[f]}
        if unambiguous:failed=unambiguous
        if not failed:break
        for f in failed:
            rejected[f]=errors[f]

        primary-=failed
    pending=record.with_suffix('.next')
    pending.write_text(json.dumps({f:rejected.get(f,'') for f in sorted(active)}))
    pending.replace(record)
    kept=[p for f,p in names.items() if f not in rejected]
    stage(out,kept)
    return kept,{names[f]:msg for f,msg in sorted(rejected.items())},round(time.monotonic()-start,3)
