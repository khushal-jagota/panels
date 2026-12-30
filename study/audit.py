"""Measure after-merge builds without opening a browser. Use one driver, in order."""
import argparse,fcntl,json,os,re,subprocess,sys,time
from pathlib import Path
import branch
def git(*args):
    return branch.git(*args).decode().strip()
def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('revision')
    parser.add_argument('since')
    parser.add_argument('out',type=Path)
    args=parser.parse_args()
    tip=branch.resolve(args.revision)
    lock=(branch.site/'driver.lock').open('a')
    fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
    selected=set(branch.inputs())
    args.out.mkdir(exist_ok=False)
    work=branch.work/'sample'
    work.mkdir(parents=True,exist_ok=True)
    records=[]
    skipped=[]
    history=git('log','--first-parent','--format=%H %s','--since='+args.since,tip,'--','ios/Panels').splitlines()
    for line in history:
        commit,title=line.split(' ',1)
        match=re.search(r'#(\d+)',title)
        if not match: continue
        n=int(match[1])
        if subprocess.run(['git','grep','-q','enum RegularStaffTheme',commit,'--','ios/Panels/Core/Theme/Appearance.swift']).returncode:
            skipped.append(n)
            continue
        if len(records)>=40:break
        names=git('diff','--no-renames','--name-only',commit+'^1',commit,'--','ios/Panels').splitlines()
        if not names:continue
        records.append(dict(number=n,revision=commit,included=sorted(set(names)&selected),excluded=sorted(set(names)-selected)))
    plan=dict(tip=tip,since=args.since,compiler=git('rev-parse','HEAD:study'),skipped=skipped,records=records)
    (args.out/'plan.json').write_text(json.dumps(plan,indent=2))
    print(len(records),'post-rename merges,',len(skipped),'older changes excluded',flush=True)
    for record in reversed(records):
        n=record['number']
        print('Build',n,len(record['included']),len(record['excluded']),flush=True)
        branch.report.clear()
        branch.report.update(record)
        try:
            branch.build(record['revision'],work,'default')
        except ValueError as exc:
            branch.report['error']=str(exc)
            mode='quick-check' if 'quick-check' in branch.report else 'quick-link'
            if mode in branch.report:
                raw=(branch.work/(mode+'.txt')).read_text(errors='replace')
                messages=re.findall(r'(?m)^.*/([^/\n]+\.swift:\d+:\d+: error: [^\n]+)',raw)
                branch.report['errors']=list(dict.fromkeys(messages)) or branch.report.get('errors',[])
        else:
            (work/'app.wasm').unlink()
        print(n,branch.report.get('error','OK'),branch.report.get('quick-link'),branch.report.get('quick-check'),flush=True)
        (args.out/f'{n}.json').write_text(json.dumps(branch.report,indent=2))
if __name__=='__main__':main()
