"""Read the Panels app target from this revision's XcodeGen project."""
from pathlib import Path
import fnmatch, subprocess, yaml
def sources(commit=None):
    def git(*args):
        return subprocess.check_output(['git',*args])
    spec='ios/project.yml'
    config=yaml.safe_load(git('show',commit+':'+spec) if commit else Path(spec).read_bytes())
    target=config['targets']['Panels']
    if target['type']!='application':raise ValueError('Expected the Panels application target')
    if commit:
        paths=git('ls-tree','-r','--name-only','-z',commit,'--','ios').decode().split('\0')
    else:
        paths=[str(p) for p in Path('ios').rglob('*.swift') if p.is_file() and not p.is_symlink()]
    paths=[Path(p) for p in paths if p.endswith('.swift')]
    result=set()
    for entry in target['sources']:
        if isinstance(entry,str):entry={'path':entry}
        if entry.get('buildPhase','sources')!='sources':continue
        parent=Path('ios')/entry['path']
        if parent.is_absolute() or '..' in parent.parts:raise ValueError('Unsupported source root '+str(parent))
        for p in paths:
            if not p.is_relative_to(parent):continue
            local=str(p.relative_to(parent))
            def matches(patterns):
                return any(fnmatch.fnmatchcase(local,k) or local.startswith(k.rstrip('/')+'/') for k in patterns)
            if matches(entry.get('excludes',[])):continue
            if 'includes' in entry and not matches(entry['includes']):continue
            if any(c in str(p) for c in '\n\r'):raise ValueError('Unsupported source path')
            result.add(str(p))
    if not result:raise ValueError('Empty Panels target')
    return sorted(result)
