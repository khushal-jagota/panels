"""Absent styles disable the local frame without blocking other destinations."""
from pathlib import Path
import tempfile,sys
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import page_resources as resources
with tempfile.TemporaryDirectory() as path:
    root=Path(path)
    dest=root/'PreviewBundle.swift'
    for name in resources.paths:
        f=root/name
        f.parent.mkdir(parents=True,exist_ok=True)
        f.write_text('{"text":"--text"}' if name.endswith('.json') else 'button { color: red }')
    assert resources.unavailable(root)==[]
    resources.bundle(root,dest)
    original=dest.read_text()
    for path in resources.paths:
        f=root/path
        saved=f.read_text()
        f.unlink()
        assert resources.unavailable(root)==[path]
        resources.bundle(root,dest)
        disabled=dest.read_text()
        assert original!=disabled and disabled.count('encoded = ""')==len(resources.paths)-1
        assert 'encoded = "e30="' in disabled
        f.write_text(saved)
    (root/'web/src/lib/proposalCard/frameNames.json').write_text('invalid')
    assert resources.unavailable(root)==['web/src/lib/proposalCard/frameNames.json']
print('Six missing resources and an invalid name map disable the frame.')
