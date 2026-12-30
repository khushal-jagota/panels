"""Bundle only the app's local presentation resources, never branch scripts."""
import base64,json,sys
from pathlib import Path
css='web/src/lib/proposalCard/'
paths=['assets/tokens.css',*(css+n for n in ('insideFrame.css','fold.css','frameParts.css','frameNames.json')),'web/src/components/proposalCard/card.css']
art_dir='web/src/lib/avatars/felt/'
def artwork(names):
    return [p for p in names if p.startswith(art_dir) and p.endswith('.felt')
            and p[len(art_dir):-5].isascii() and p[len(art_dir):-5].isalnum()]

def unavailable(root):
    missing=[]
    for path in paths:
        f=root/path
        if not f.is_file() or f.is_symlink() or f.stat().st_size>500_000:
            missing.append(path)
        elif f.name=='frameNames.json':
            try:
                names=json.loads(f.read_text())
                if not isinstance(names,dict) or not names or not all(isinstance(v,str) for v in names.values()):
                    missing.append(path)
            except (ValueError,UnicodeError):
                missing.append(path)
    return missing

def bundle(root,dest):
    # Disable the entire card if its resources are incomplete. Other pages can
    # still compile. A valid empty dictionary avoids a trap at theme initialization.
    missing=unavailable(root)
    if missing:print('Unavailable HTML styles • '+', '.join(missing),file=sys.stderr)
    parts=[]
    for path in paths:
        f=root/path
        data=(b'{}' if f.name=='frameNames.json' else b'') if missing else f.read_bytes()
        parts.append('        case "'+f.name+'": encoded = "'+base64.b64encode(data).decode()+'"')
    pictures=[]
    for name in ('lake.svg','dusk.svg'):
        data=Path(__file__).with_name('assets').joinpath(name).read_bytes()
        pictures.append('        case "'+name+'": return Data(base64Encoded:"'+base64.b64encode(data).decode()+'")')
    for path in sorted(artwork(str(f.relative_to(root)) for f in (root/art_dir).glob('*.felt'))):
        f=root/path
        if not f.is_symlink() and f.stat().st_size<=500_000:
            pictures.append('        case "'+f.name+'": return Data(base64Encoded:"'+base64.b64encode(f.read_bytes()).decode()+'")')
    dest.write_text('''import Foundation
enum PreviewBundle {
    static func imageData(_ path:String) -> Data? {
        switch path {
'''+'\n'.join(pictures)+'''
        default: return nil
        }
    }
    static func resource(_ name: String, _ kind: String) -> String {
        let encoded: String
        switch name + "." + kind {
'''+ '\n'.join(parts)+'''
        default: return "" // No scripts from the branch. The closed browser host has one fixed script.
        }
        guard let data = Data(base64Encoded:encoded) else { return "" }
        return String(decoding:data,as:UTF8.self)
    }
}
''')
if __name__=='__main__':bundle(Path(sys.argv[1]),Path(sys.argv[2]))
