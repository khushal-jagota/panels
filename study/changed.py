"""Reuse SwiftUIWeb output only while its package-wide inputs are unchanged."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

def digest(data):
    return hashlib.sha256(data).hexdigest()

def inventory(folder):
    return {str(p.relative_to(folder)):digest(p.read_bytes()) for p in folder.rglob("*.swift")}

def main(args):
    def at(flag):
        return Path(args[args.index(flag)+1])
    root=at('--root')
    workspace=at('--workspace')
    out=workspace.parent
    state=out/'lowered-inputs.json'
    cache=Path(os.environ['CACHE'])
    # Workspace.swift collects observable classes across files. The generic
    # type scan is only for --export-interface, unused by this application.
    # Include every source that contributes names in a partial invocation.
    inputs=inventory(root/'Sources')
    context={}
    for name in inputs:
        source=(root/'Sources'/name).read_bytes()
        if any(tag in source for tag in (b'@Observable',b'@Model',b'@main')):
            context[name]=inputs[name]
    config={str(p):digest(p.read_bytes()) for p in (
        Path('study/lower.py'),Path(__file__),cache/'bin/lower',cache/'libLoweringCore.so',root/'Package.swift'
    )}
    config['args']=args
    config['aliases']=os.environ.get('SWIFTUIWEB_MODULE_ALIASES','')
    try:
        saved=json.loads(state.read_text())
    except (OSError,ValueError):
        saved={}
    changed={f for f,h in inputs.items() if saved.get('inputs',{}).get(f)!=h}
    partial=(saved.get('config')==config and saved.get('context')==context
        and saved.get('inputs',{}).keys()==inputs.keys()
        and saved.get('output')==inventory(workspace/'Sources')
        and not any(opt.startswith(('--export-interface','--generic-types')) for opt in args)
        and not any((root/name).exists() for name in ('Web','Examples','Tests')))
    state.unlink(missing_ok=True)
    if not partial:
        subprocess.run(['study/lower.py',*args],check=True)
        # SwiftUIWeb prunes entries outside its current invocation. Keep
        # the small edit workspace separate and seed it from the full scan.
        if not (out/'edit-cache').exists() and at('--cache').is_dir():
            shutil.copytree(at('--cache'),out/'edit-cache')
    elif changed:
        scratch=out/'edit-input'
        if scratch.exists():shutil.rmtree(scratch)
        scratch.mkdir()
        shutil.copyfile(root/'Package.swift',scratch/'Package.swift')
        for f in changed|context.keys():
            dest=scratch/'Sources'/f
            dest.parent.mkdir(parents=True,exist_ok=True)
            shutil.copyfile(root/'Sources'/f,dest)
        small=args.copy()
        for flag,folder in [('--root',scratch),('--cache',out/'edit-cache'),
                            ('--workspace',out/'edit-output'),('--report',out/'edit-report.json')]:
            small[args.index(flag)+1]=str(folder)
        subprocess.run(['study/lower.py',*small],check=True)
        for f in changed:
            shutil.copyfile(out/'edit-output'/'Sources'/f,workspace/'Sources'/f)
    output=inventory(workspace/'Sources')
    if inputs.keys()!=output.keys():
        raise ValueError('The SwiftUIWeb source list differs from the app snapshot.')
    state.write_text(json.dumps(dict(inputs=inputs,context=context,config=config,output=output)))
    print('Converted',len(changed) if partial else len(inputs),'of',len(inputs),'inputs. Shared context:',len(context))
if __name__=='__main__':main(sys.argv[1:])
