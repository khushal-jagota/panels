"""Build complete iPhone sources in the app target from a local Git revision."""
import isolate,project,discover,page_resources
import argparse,fcntl,io,json,os,re,secrets,shutil,subprocess,sys,tarfile,time
from pathlib import Path
from html import escape

root=Path.cwd()
site=(root.parent/'build-cache/browser').resolve()
work=site.parent/'named'
pages=json.loads(Path('study/pages.json').read_text())
def git(*args):
    return subprocess.check_output(['git',*args])
def resolve(ref):
    return git('rev-parse','--verify','--end-of-options',ref+'^{commit}').decode().strip()
def inputs(commit=None):
    return project.sources(commit)
def extract(commit,paths,dest):
    # Only ordinary file contents. Never execute a branch's build scripts or follow links.
    archive=git('archive','--format=tar',commit,'--',*paths)
    wanted=set(paths)
    with tarfile.open(fileobj=io.BytesIO(archive)) as tar:
        for entry in tar:
            if not entry.isfile() or entry.name not in wanted:continue
            f=dest/entry.name
            f.parent.mkdir(parents=True,exist_ok=True)
            f.write_bytes(tar.extractfile(entry).read())
            wanted.remove(entry.name)
    if wanted:raise ValueError('Missing source files • '+' '.join(sorted(wanted)))
def artwork(commit):
    return page_resources.artwork(git('ls-tree','-r','--name-only',commit,'--',page_resources.art_dir).decode().splitlines())
def build(commit,run,fixture,failures=frozenset()):
    paths=inputs(commit)
    sources=work/'checkout'
    if sources.exists():shutil.rmtree(sources)
    missing=set(page_resources.paths)-set(git('ls-tree','-r','--name-only',commit,'--',*page_resources.paths).decode().splitlines())
    extract(commit,paths+artwork(commit)+[f for f in page_resources.paths if f not in missing],sources)
    report['missingStyles']=page_resources.unavailable(sources)
    if report['missingStyles']:
        for f in page_resources.paths:
            if f in report['included']:
                report['included'].remove(f)
                report['excluded'].append(f)
        print('HTML cards unavailable • '+', '.join(report['missingStyles']),flush=True)
    # Isolate all mutable outputs from the preview currently open for the User.
    product=work/'build/browser/Regular'
    product.mkdir(parents=True,exist_ok=True)
    shutil.copyfile(site/'build/browser/Regular/swift-build.commands',product/'swift-build.commands')
    if not (work/'dev').exists():(work/'dev').symlink_to(site/'dev',target_is_directory=True)
    support=work/'fixture'
    if support.exists():shutil.rmtree(support)
    shutil.copytree('study/browser',support)
    from fixtures import prepare,theme_names
    prepare(support,fixture)
    # The shell inherits the caller's toolchain. No branch setting crosses this boundary.
    for name in ['PHONE_TARGET','PHONE_FILES','PHONE_EDITS','PHONE_PRIMARY','PHONE_TRACE']:os.environ.pop(name,None)
    os.environ.update(PHONE_BUILD=str(work),PHONE_APP=str(sources),PHONE_SUPPORT=str(support))
    if theme_names(support,sources):
        report['aliases']='Study support uses the earlier names for the theme and related APIs.'
    target=paths
    paths,excluded,elapsed=discover.select(work,target)
    report.update(target=len(target),discovery=elapsed,omitted=sorted(excluded),reasons=excluded)
    # A missing destination has to be flagged even when the file itself
    # no longer exists. Match declarations so moves and renames still work.
    available=set().union(*(set(discover.decl.findall((sources/f).read_text())) for f in paths))
    failures=set(failures)|(isolate.roots.keys()|isolate.shared.keys())-available
    if failures:
        skipped,affected=isolate.plan(failures)
        isolate.configure(failures,support)
        for f in paths[:]:
            if Path(f).stem in skipped:
                excluded[f]='Requires an unavailable destination'
                paths.remove(f)
        report.update(unavailable=affected,failedInputs=sorted(failures))
    discover.stage(work,paths)
    report.update(target=len(target),selected=paths,discovery=elapsed,omitted=sorted(excluded),reasons=excluded)
    print(len(paths),'selected of',len(target),'target files',flush=True)
    for f in sorted(excluded):
        if f in report.get('included',[]):
            report['included'].remove(f)
            report['excluded'].append(f)
            print('OUTSIDE PREVIEW',f,excluded[f],flush=True)
    for mode in ('quick-link','quick-check'):
        start=time.monotonic()
        log=work/(mode+'.txt')
        with log.open('wb') as out:
            result=subprocess.run(['bash','study/build.sh',mode],stdout=out,stderr=subprocess.STDOUT)
        report[mode]=round(time.monotonic()-start,3)
        if result.returncode:
            issues=[re.sub(r'^.*/([^/]+\.swift:\d+:\d+:)',r'\1',line)[:220] for line in log.read_text(errors='replace').splitlines() if 'error:' in line]
            report['errors']=list(dict.fromkeys(issues))
            raise ValueError(report['errors'][0] if issues else 'Build failed at '+mode+'. See the local log.')
        if mode=='quick-link':
            for path in paths:
                if (sources/path).read_bytes()!=(work/'consumer/Sources/Regular'/Path(path).name).read_bytes():
                    raise ValueError('The staged file differs • '+path)
    report['compiled']=len(paths)
    report['lines']=sum(len((sources/f).read_bytes().splitlines()) for f in paths)
    shutil.move(product/'app.wasm',run/'app.wasm')
    report['bytes']=(run/'app.wasm').stat().st_size
def build_available(rev,run,fixture):
    try:
        build(rev,run,fixture)
        return
    except ValueError as exc:
        issues=report.get('errors',[str(exc)])
        failures=isolate.failed(issues)
        if not failures:raise
    skipped,affected=isolate.plan(failures)
    report.update(failedInputs=sorted(failures),unavailable=affected,
        omitted=[f for f in inputs(rev) if Path(f).stem in skipped],
        firstErrors=report.pop('errors',[]))
    for k in ('quick-link','quick-check'):
        if k in report:report['first-'+k]=report.pop(k)
    for f in report['omitted']:
        if f in report['included']:
            report['included'].remove(f)
            report['excluded'].append(f)
        print('UNAVAILABLE',f,flush=True)
    print('Affected pages:',', '.join(affected),flush=True)
    build(rev,run,fixture,failures)
def publish(run):
    def group(title,names):
        if not names:return ''
        return '<details open><summary>'+title+'</summary><ul>'+''.join('<li>'+escape(x)+'</li>' for x in names)+'</ul></details>'
    error=report.get('error')
    label=escape(report['page'])+' · '+report['revision'][:10]
    message='⚠ Cannot show this revision. '+escape(error) if error else 'The selected sources compiled. A picture does not prove that the changed code ran.'
    if report['excluded']:message='⚠ '+str(len(report['excluded']))+' changed files outside this build. '+message
    intro=f'<h1>{label}</h1><p role="status">{message}</p>'
    intro+=group('Changed files outside the preview',report['excluded'])
    intro+=group('⚠ HTML cards unavailable. Missing or invalid styles',report.get('missingStyles',[]))
    if 'unavailable' in report:
        intro+=group('⚠ Unavailable or incomplete pages',report['unavailable'])

        intro+=group('Compiler diagnostics',report.get('firstErrors',[])[:6])
    if 'compiled' in report:
        intro+='<p>'+str(report['compiled'])+' of '+str(report['target'])+' application files compiled.</p>'
    if 'reasons' in report:
        intro+=group('Target files outside this build', [f+' • '+reason for f,reason in report['reasons'].items()]).replace('<details open>','<details>')
    intro+=group('Selected files. Visibility unverified.',report['included'])
    if 'aliases' in report:intro+='<p>'+escape(report['aliases'])+'</p>'
    if report['fixture']=='limited':intro+='<p>Cedar can run Workers only.</p>'
    if report['fixture'] in ('livecard','answer'):intro+='<p>The sample form runs offline. A choice starts a local draft. No answer leaves the tab.</p>'
    if report['fixture']=='available':intro+='<p>The invented laptop is available.</p>'
    template=Path('study/assets/preview.html').read_text().replace('<h1>Browser preview</h1>',intro)
    template=template.replace('src="/"','src="index.html"').replace('Try Settings, send a reply in Review or open Design in Task types.','')
    if error:
        if (run/'diagnostic.png').is_file():
            template=template.replace('</aside>','<img style="max-width:100%" alt="Missing control" src="diagnostic.png"></aside>')
        template=re.sub('<iframe.*?</iframe>','',template).replace('</style>','aside{display:block!important}body{overflow:auto!important}</style>')
    elif 'unavailable' in report:
        template=template.replace('>i</a>','>⚠ Partial preview · See omissions</a>')
    elif report['excluded']:
        template=template.replace('>i</a>','>⚠ '+str(len(report['excluded']))+' files outside preview</a>')
    (run/'preview.html').write_text(template)
    (run/'result.json').write_text(json.dumps(report,indent=2))
def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('branch')
    parser.add_argument('page',choices=list(pages))
    parser.add_argument('--base',help='Compare with this exact revision')
    parser.add_argument('--fixture',choices=['default','available','accounts','pair','limited','livecard','answer','busy','failures'],default='default')
    args=parser.parse_args()
    if args.page=='Choose program' and args.fixture=='default':args.fixture='limited'
    if args.page=='Server move' and args.fixture=='default':args.fixture='available'
    rev=resolve(args.branch)
    if args.base:ref=resolve(args.base)
    else:
        ref=git('merge-base','origin/staging',rev).decode().strip()
        if ref==rev:ref=resolve(rev+'^1')
    changed=sorted(filter(None,git('diff','--no-renames','--name-only','-z',ref,rev).decode(errors='replace').split('\0')))
    wanted=set(inputs(rev)) | set(page_resources.paths)
    skipped=[f for f in changed if f not in wanted]
    report.update(revision=rev,base=ref,page=args.page,fixture=args.fixture,excluded=skipped,included=[f for f in changed if f in wanted])
    print('Revision',rev,'compared with',ref,flush=True)
    for f in changed:print('OUTSIDE PREVIEW' if f in skipped else 'Selected source. Visibility unverified.',f,flush=True)
    host=(site/'private-host').read_text().strip()
    if not re.fullmatch(r'https://[a-zA-Z0-9.-]+:8474',host):raise ValueError('Set the assigned private host first.')
    work.mkdir(exist_ok=True)
    lock=(site/'driver.lock').open('a')
    fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
    key=secrets.token_hex(12)
    run=site/'runs'/key
    run.mkdir(parents=True)
    url='/runs/'+key+'/'
    report['url']=host+url
    (run/'state-route.json').write_text(json.dumps(pages[args.page]))
    (run/'status.json').write_text(json.dumps(dict(phase='checked',build=key,error='')))
    try:
        build_available(rev,run,args.fixture)
        missed=[Path(f).name for f in report['excluded'] if f.startswith(('ios/Panels/','ios/LiveActivity/','ios/MessageSending/'))]
        if report.get('missingStyles'):missed.append('HTML cards unavailable')
        (run/'status.json').write_text(json.dumps(dict(phase='checked',build=key,error='',omitted=missed,expectLive=args.fixture in ('livecard','answer'))))
        subprocess.run(['node','study/branch.cjs','http://127.0.0.1:48474'+url,str(run)],check=True)
    except (ValueError,subprocess.CalledProcessError,subprocess.TimeoutExpired) as e:
        report['error']=str(e) if isinstance(e,ValueError) else 'The requested controls did not open. No picture was published.'
        if isinstance(e,subprocess.TimeoutExpired):report['error']='Swift timed out while checking the target.'
        if (run/'state.json').is_file():
            observed=json.loads((run/'state.json').read_text())
            report['error']=next((line for line in observed['text'].splitlines() if 'Unsupported in preview' in line or 'Page did not open' in line),report['error'])
        print('NOT SHOWN',report['error'],flush=True)
        (run/'app.wasm').unlink(missing_ok=True)
    publish(run)
    print('Private link',report['url'])
    if 'error' in report:return 1
    print('Picture',report['url']+'screen.png')
    print('Compiled inputs do not guarantee that the changed lines ran.')
    return 0
report={}
if __name__=='__main__':sys.exit(main())
