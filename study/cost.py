"""Measure Swift invalidation. Do not publish the temporary builds."""
from pathlib import Path
import os,json,time,subprocess
root=Path(os.environ.get('PHONE_BUILD','../build-cache/browser'))
edits=root/'cost'
edits.mkdir(exist_ok=True)
folder=Path('ios/Panels/Features/More')
files=[folder/'SettingsPlaces.swift',folder/'Settings/SettingsRows.swift']
baseline=[p.read_text() for p in files]
def objects():
    return {f.stem:f.stat().st_mtime_ns for f in (root/'objects').glob('*.o')}
data=[]
def trial(name,i=None,old=None,new=None):
    for j,f in enumerate(files):
        if j==i: assert old in baseline[j]
        (edits/f.name).write_text(baseline[j].replace(old,new,1) if i==j else baseline[j])
    before=objects()
    log=edits/(name+'.log')
    t=time.monotonic()
    with log.open('w') as stream:
        subprocess.run(['bash','study/build.sh','quick-link'],env=dict(os.environ,PHONE_TRACE='1',PHONE_EDITS=str(edits.resolve())),stdout=stream,stderr=stream,check=True)
    total=time.monotonic()-t
    compile,link=json.loads(log.read_text().split('Phase times ')[-1])
    updated=[k for k,v in objects().items() if v!=before.get(k)]
    data.append(dict(edit=name,files=sorted(updated),total=total,compile=compile,link=link,prepare=total-compile-link))
    print(name,len(updated),round(compile,2),round(link,2),round(total,2),flush=True)
    (edits/'record.json').write_text(json.dumps(data,indent=2))
try:
    trial('warm')
    trial('text',0,'"Appearance"','"Preferences"')
    trial('text-back')
    trial('spacing',1,'HStack(spacing: RegularStaffTheme.Space.md)','HStack(spacing: 21)')
    trial('spacing-back')
    trial('color-local',1,'.foregroundStyle(titleColor)','.foregroundStyle(RegularStaffTheme.accent)')
    trial('color-local-back')
    trial('color-default',1,'var titleColor = RegularStaffTheme.text','var titleColor = RegularStaffTheme.accent')
finally:
    trial('default-back')
