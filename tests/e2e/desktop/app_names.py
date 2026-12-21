import os, sys, json, plistlib, subprocess, time
from pathlib import Path
from urllib.parse import unquote,urlparse
assert sys.platform == 'darwin' and os.environ['RUNNER_ENVIRONMENT'] == 'github-hosted'
out, phase, pid = sys.argv[1:]
out=Path(out)
if phase == 'check':
    rows=[json.loads((out/(stage+'.json')).read_text()) for stage in ['old','updated','again']]
    assert len({r['pin']['GUID'] for r in rows})==1
    assert len({r['pin']['slot'] for r in rows})==1
    assert len({r['pid'] for r in rows})==3
    for r in rows:
        name='Personnel' if r['phase']=='old' else 'Regular Staff'
        path='/Applications/'+name+'.app'
        assert r['copies']==[path],r
        assert r['finder'].removesuffix('.app')==name and r['dock']==name,r
        assert r['pin']['label']==name and r['pin']['path']==path,r
        assert r['loginPath']==path and r['loginName'].removesuffix('.app')==name and r['hidden']=='false',r
        assert r['savedServer']=={'address':'http://127.0.0.1:18769'},r
        assert r['savedWindow']==rows[0]['savedWindow'],r
        assert r['windowSize']=='932, 592' and r['windowPosition']=='41, 58',r
    print('PASS: one app, original Dock tile and slot, one enabled login item, saved server and window settings across two relaunches')
    sys.exit(0)
def run(*args):
    return subprocess.check_output(args, text=True, timeout=25).strip()
def apple(script):
    return run('osascript','-e',script)
def shot(name):
    time.sleep(1.6)
    run('screencapture','-x',str(out/(phase+'-'+name+'.png')))
name='Personnel' if phase in ['old','setup'] else 'Regular Staff'
app=Path('/Applications')/(name+'.app')
identity='com.khushaljagota.panels.desktop'
dock='tell application "System Events" to tell list 1 of process "Dock" to '
item='(first UI element whose name is "'+name+'")'
events='tell application "System Events" to '
window=events+'tell (first process whose unix id is '+pid+') to '
if phase=='setup':
    apple(events+'make login item at end with properties {path:"'+str(app)+'", hidden:false}')
    apple(dock+'perform action "AXShowMenu" of '+item)
    time.sleep(.8)
    apple(dock+'click menu item "Keep in Dock" of menu 1 of menu item "Options" of menu 1 of '+item)
    apple(events+'key code 53')
    time.sleep(3)
    shot('pinned')
    sys.exit(0)
copies=[]
for f in Path('/Applications').glob('*.app'):
    try: meta=plistlib.loads((f/'Contents/Info.plist').read_bytes())
    except (OSError,plistlib.InvalidFileException):continue
    if meta.get('CFBundleIdentifier')==identity:copies.append(str(f))
pins=plistlib.loads(subprocess.check_output(['defaults','export','com.apple.dock','-']))['persistent-apps']
def relevant(t):
    data=t.get('tile-data',{})
    return data.get('bundle-identifier')==identity or data.get('file-label') in ['Personnel','Panels','Regular Staff'] or '/Personnel.app' in str(data.get('file-data'))
matches=[(index,tile) for index,tile in enumerate(pins) if relevant(tile)]
print('Dock records:',[(i,t.get('GUID'),t['tile-data'].get('file-label'),t['tile-data'].get('bundle-identifier'),t['tile-data'].get('file-data')) for i,t in enumerate(pins)],flush=True)
assert len(matches)==1,matches
index,tile=matches[0]
data=tile['tile-data']
settings=Path.home()/'Library/Application Support/Panels'
record=dict(phase=phase,pid=pid,copies=copies,
 version=run('plutil','-extract','CFBundleShortVersionString','raw','-o','-',str(app/'Contents/Info.plist')),
 pin=dict(GUID=tile['GUID'],slot=index,label=data['file-label'],path=unquote(urlparse(data['file-data']['_CFURLString']).path).rstrip('/')),
 loginName=apple(events+'get name of every login item'),loginPath=apple(events+'get path of every login item'),
 hidden=apple(events+'get hidden of every login item'),dock=apple(dock+'get name of '+item),
 finder=apple('tell application "Finder" to get displayed name of (POSIX file "'+str(app)+'" as alias)'),
 savedServer=json.loads((settings/'server.json').read_text()),savedWindow=json.loads((settings/'window.json').read_text()),
 windowSize=apple(window+'get size of window 1'),windowPosition=apple(window+'get position of window 1'))
print(json.dumps(record),flush=True)
(out/(phase+'.json')).write_text(json.dumps(record,indent=2))
apple(window+'set frontmost to true')
time.sleep(1)
x,y=map(int,apple(dock+'get position of '+item).split(','))
run('osascript','-l','JavaScript','-e','ObjC.import("CoreGraphics"); $.CGEventPost(0, $.CGEventCreateMouseEvent(null,5,$.CGPointMake('+str(x+18)+','+str(y+18)+'),0))')
shot('dock')
run('open','-R',str(app))
time.sleep(1)
apple('tell application "Finder" to activate')
shot('finder')
run('open','x-apple.systempreferences:com.apple.LoginItems-Settings.extension')
time.sleep(3)
shot('login')
apple('tell application "System Settings" to quit')
apple(window+'set frontmost to true')
time.sleep(1)
