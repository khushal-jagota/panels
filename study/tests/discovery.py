"""Recheck a dropped caller when a dependency changes inside a function."""
from pathlib import Path
import sys,tempfile
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import discover
with tempfile.TemporaryDirectory() as tmp:
    out=Path(tmp)
    tree=out/'quick/Sources/Regular'
    tree.mkdir(parents=True)
    names={'Store.swift':'ios/Store.swift','Row.swift':'ios/Row.swift'}
    support={f.name for f in Path('study/browser/Sources/Regular').glob('*.swift')}
    for name in support:(tree/name).write_text('')
    store=tree/'Store.swift'
    store.write_text('struct Store { func load(){ missing() } }')
    (tree/'Row.swift').write_text('struct Row { let store: Store }')
    def check(folder,files,primary,index,headers):
        if headers or 'missing()' not in store.read_text():return {}
        if 'Store.swift' in primary:return {'Store.swift':'missing()'}
        return {'Row.swift':'missing Store'}
    paths=list(names.values())
    with patch.object(discover.subprocess,'run',return_value=discover.subprocess.CompletedProcess([],0)), \
         patch.object(discover,'classify',return_value=None) as classifier, \
         patch.object(discover,'check',side_effect=check) as probe:
        classifier.side_effect=lambda *args:(names,support,{})
        assert discover.select(out,paths)[0]==[]
        probe.reset_mock()
        assert discover.select(out,paths)[0]==[]
        assert not probe.called
        store.write_text('struct Store { func load(){ } }')
        assert discover.select(out,paths)[0]==paths
        assert probe.called
print('A body-only fix restores both the file and its caller.')
