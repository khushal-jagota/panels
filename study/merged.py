"""Run five fixed merge pairs. No changes to the preview during this run."""
from pathlib import Path
import hashlib,json,subprocess,shutil,sys
def git(*args):
    return subprocess.check_output(['git',*args],text=True).strip()
cases=[
    (3029,'7badc3eff','Worker','default'),
    (3165,'96daa7b74','Server move','available'),
    (3188,'503e7a412','Review draft','default'),
    (3197,'5660e2f42','Review','pair'),
    (3194,'cf93fec46','Usage','accounts'),
]
def main():
    frozen=git('rev-parse','HEAD:study')
    out=Path('../artifacts/merged')
    selected=cases
    if len(sys.argv)>1:
        plan=json.loads(Path(sys.argv[1]).read_text())
        if plan['tree']!=frozen:sys.exit('Wrong preview revision for this plan.')
        selected=plan['cases']
        if len(set(i[0] for i in selected))!=5 or {i[0] for i in selected}&{i[0] for i in cases}:sys.exit('Need five new changes.')
        out=Path('../artifacts/third' if plan.get('round')==3 else '../artifacts/second')
    out.mkdir(exist_ok=False)
    for n,merge,page,fixture in selected:
        for side,branch,other in [('before',merge+'^1',merge),('after',merge,merge+'^1')]:
            if git('rev-parse','HEAD:study')!=frozen or git('status','--porcelain','--','study'):
                sys.exit('Study changed. Stop the comparison.')
            print(n,side,branch,page,flush=True)
            result=subprocess.run(['study/preview',branch,page,'--base',other,'--fixture',fixture],capture_output=True,text=True)
            folder=out/str(n)/side
            folder.mkdir(parents=True)
            address=next((s.split()[-1] for s in result.stdout.splitlines() if s.startswith('Private link ')),None)
            if not address:
                print(result.stdout[-380:],result.stderr[-420:],flush=True)
                sys.exit('No revision report. Check infrastructure.')
            data=Path('../build-cache/browser/runs')/address.split('/')[-2]
            for f in ('state.json','result.json','screen.png','diagnostic.png'):
                if (data/f).exists():shutil.copyfile(data/f,folder/f)
            report=json.loads((folder/'result.json').read_text())
            assert report['revision']==git('rev-parse',branch)
            print(report.get('error','rendered')[:160],report.get('quick-link'),report.get('quick-check'),flush=True)
    (out/'preview-tree.txt').write_text(frozen+'\n')
    files=sorted(out.glob('*/*/*'))
    (out/'SHA256SUMS').write_text(''.join(hashlib.sha256(f.read_bytes()).hexdigest()+'  '+str(f.relative_to(out))+'\n' for f in files))
if __name__=='__main__':main()
