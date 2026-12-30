"""Exclude whole files on a retry. Never reuse an object from a broken revision."""
import re,shutil
from pathlib import Path
# Outer screen -> (all possibly affected destinations, extra files that import it).
shared={
 'PictureStrip': (['Review','Review draft','Chat','Files','Staff member','Worker'],[]),
 'ConversationThreadList': (['Chat','Manager','The Boss','Worker'],['ConversationThread']),
 'ReviewView': (['Review','Review draft'],['ReviewMessageCard']),
}
# These roots have no callers outside the study router.
roots={
 'AppearanceSettingsView':'Appearance','NotificationSettingsView':'Notifications',
 'UsageView':'Usage','VPSView':'Diagnostics','DevicesView':'Devices',
 'WorkerTypesView':'Task types','SchedulesView':'Schedules','StaffView':'Managers and staff',
 'ArchivedManagersView':'Archived','ConnectionsView':'Connections','ConnectionServiceView':'Album',
 'MemoryPage':'Memory','MachinesView':'Machines','BackendsView':'Backends',
 'ArtifactViewerView':'Files','ChiefView':'The Boss','OrchestratorView':'Manager',
 'TicketView':'Worker','SettingsView':'Settings','WorkerTypeView':'Design',
}
def failed(errors):
    result=set()
    for msg in errors:
        m=re.match(r'(\w+)\.swift:\d+:\d+:',msg)
        if m and m[1] in (shared|roots):result.add(m[1])
    return result
def plan(failures):
    skipped=set(failures)
    affected=set()
    for name in failures:
        if name in shared:
            destinations,others=shared[name]
            affected.update(destinations)
            skipped.update(others)
        else:affected.add(roots[name])
    return skipped,sorted(affected)
def configure(targets,fixture,manifest):
    skipped,_=plan(targets)
    destination=fixture/'Sources/Regular'
    router=destination/'Preview.swift'
    code=router.read_text()
    for name in sorted(targets):
        if name in shared:
            shutil.copyfile(Path('study/isolation',name+'.swift'),destination/('Unavailable'+name+'.swift'))
        else:
            code,count=re.subn(r'(?m)^(\s*case [^\n]+?: )'+name+r'\(.*$',r'\1Unsupported("'+name+'.swift failed to compile")',code)
            if count!=1: raise ValueError('Cannot isolate '+name)
    router.write_text(code)
    manifest.write_text(''.join(f+'\n' for f in Path('study/files').read_text().splitlines() if Path(f).stem not in skipped))
