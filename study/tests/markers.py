"""Every substitute declaration must fail the gate if its warning disappears."""
import sys,tempfile,re
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import markers
count=0
with tempfile.TemporaryDirectory() as tmp:
    path=Path(tmp)/'Probe.swift'
    for folder in (Path('study/browser/Sources/Regular'),Path('study/isolation')):
        for name in markers.validate(folder):
            path.write_text('func '+name+'() -> some View { EmptyView() }')
            try: markers.validate(path.parent)
            except ValueError as error:
                assert name in str(error)
                count+=1
            else:raise AssertionError(name)
            path.write_text('struct '+name+': View { var body:some View { Unsupported("'+name+'") } }')
            assert markers.validate(path.parent)==[name]
assert count>40
print(count,'substitute declaration tests passed')
