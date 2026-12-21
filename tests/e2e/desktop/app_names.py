import os, sys, subprocess, time, pathlib
assert os.environ['RUNNER_ENVIRONMENT']=='github-hosted' and sys.platform=='darwin'
out, label, pid=sys.argv[1:]
def run(*args):
    print(args[0], args[-1][:80], flush=True)
    try:
        p=subprocess.run(args, capture_output=True,text=True,timeout=14)
        print(p.stdout.strip(),p.stderr.strip(),flush=True)
        return p.stdout.strip()
    except Exception as e:
        print(e)
        return ''
def apple(s):
    return run('osascript','-e',s)
def js(s):
    return run('osascript','-l','JavaScript','-e','ObjC.import("AppKit"); '+s)
def shot(name):
    time.sleep(1.3)
    run('screencapture','-x',str(pathlib.Path(out)/(label+'-'+name+'.png')))
bundle='/Applications/Personnel.app' if os.path.isdir('/Applications/Personnel.app') else '/Applications/Panels.app'
def click(x,y):
    js('ObjC.import("CoreGraphics"); for (const n of [1,2]) $.CGEventPost(0, $.CGEventCreateMouseEvent(null,n,$.CGPointMake('+str(x)+','+str(y)+'),0))')
if label=='enable':
    for i in range(4):
        run('open','x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=com.khushaljagota.panels.desktop')
        time.sleep(5)
        shot('settings'+str(i))
        if apple('tell application "System Events" to tell process "System Settings" to get name of window 1')=='Personnel':
            click(819,125)
            time.sleep(.8)
            click(785,207)
            shot('allowed')
            break
        js('ObjC.import("CoreGraphics"); $.CGEventPost(0,$.CGEventCreateMouseEvent(null,5,$.CGPointMake(701,535),0));for (let i=0;i<18;i++) $.CGEventPost(0, $.CGEventCreateScrollWheelEvent(null,0,1,-30))')
        shot('list')
        apple('tell application "System Settings" to quit')
        time.sleep(2)
    apple('tell application "System Settings" to quit')
    apple('tell application "Finder" to activate')
    time.sleep(1)
    sys.exit(0)
if label in ['updated','fresh']:
    shot('notification')
    run('sh','-c','ps -axo comm | grep -i Notification')
    click(968,10)
    shot('center')
    apple('tell application "System Events" to key code 53')
if label=='old':
    run('clang','-Wno-deprecated-declarations','-fobjc-arc','-framework','AppKit','-framework','CoreServices','tests/e2e/desktop/login_probe.m','-o',os.environ['RUNNER_TEMP']+'/probe')
if label!='fresh':
    run(os.environ['RUNNER_TEMP']+'/probe')
if label in ['baseline','updated','again']:
    apple('tell application "System Events" to get path of every login item')
    run('sh','-c','defaults read com.apple.dock persistent-apps | tail -38')


dock='tell application "System Events" to tell list 1 of process "Dock" to '
item='(first UI element whose name is "Panels" or name is "Personnel")'
if label in ['old','fresh']:
    apple('tell application "System Events" to make login item at end with properties {path:"'+bundle+'" , hidden:false}')
    apple(dock+'perform action "AXShowMenu" of '+item)
    time.sleep(.6)
    apple(dock+'get name of every menu item of menu 1 of '+item)
    apple(dock+'click menu item "Keep in Dock" of menu 1 of menu item "Options" of menu 1 of '+item)
    apple('tell application "System Events" to key code 53')
    time.sleep(2)
run('sh','-c','defaults read com.apple.dock persistent-apps | grep -i -A16 -B2 panels.desktop')
run('sh','-c','ps -axo command | grep "^/Applications/.* Helper" | cut -c1-120')
run('mdls','-name','kMDItemDisplayName',bundle)
run('mdfind','kMDItemCFBundleIdentifier == "com.khushaljagota.panels.desktop"')
apple('tell application "System Events" to get name of every login item')
apple('tell application "Finder" to get displayed name of (POSIX file "'+bundle+'"  as alias)')
js('$.NSRunningApplication.runningApplicationWithProcessIdentifier('+pid+').localizedName.js')
js('$.NSRunningApplication.runningApplicationWithProcessIdentifier('+pid+').activateWithOptions(1)')
apple(dock+'get name of every UI element')
coords=apple(dock+'get position of '+item)
if coords:
    x,y=map(int,coords.split(','))
    js('ObjC.import("CoreGraphics"); $.CGEventPost(0, $.CGEventCreateMouseEvent(null,5,$.CGPointMake('+str(x+18)+','+str(y+18)+'),0))')
shot('dock')
run('sh','-c','db="$(getconf DARWIN_USER_DIR)com.apple.dock.launchpad/db/db"; test ! -f "$db" || sqlite3 "$db" "select title, bundleid from apps where bundleid like \'%panels%\'"')
if label in ['updated','fresh','again']:
    js('ObjC.import("CoreGraphics"); $.CGEventPost(0, $.CGEventCreateMouseEvent(null,5,$.CGPointMake(270,330),0))')
    target='tell application "System Events" to tell (first process whose unix id is '+pid+') to '
    apple(target+'click menu item 1 of menu 1 of menu bar item 2 of menu bar 1')
    shot('about')
    apple(target+'get value of every static text of window 1')
    apple('tell application "System Events" to keystroke "w" using command down')
    apple('tell application "Finder" to activate')
    time.sleep(1)
    apple('tell application "System Events"\nkey down command\nkey code 48\ndelay 1\ndo shell script "screencapture -x '+str(pathlib.Path(out)/(label+'-switcher.png'))+'"\nkey up command\nend tell')
    run('open','x-apple.systempreferences:com.apple.LoginItems-Settings.extension')
    time.sleep(3)
    shot('login')
    run('open','x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=com.khushaljagota.panels.desktop')
    time.sleep(6)
    shot('notifications')
    apple('tell application "System Settings" to quit')
    apple('tell application "Finder" to reveal POSIX file "'+bundle+'"')
    apple('tell application "Finder" to activate')
    shot('finder')
    run('mdimport',bundle)
    apple('tell application "System Events" to key code 49 using command down')
    time.sleep(.8)
    apple('tell application "System Events" to keystroke "Personnel"')
    time.sleep(8)
    apple('tell application "System Events" to key code 125')
    shot('spotlight')
    apple('tell application "System Events" to key code 53')
    run('open','-a','Launchpad')
    time.sleep(1)
    apple('tell application "System Events" to keystroke "Personnel"')
    shot('launchpad')
    apple('tell application "System Events" to key code 53')
    apple('tell application "System Events" to key code 53')
if label in ['updated','again']:
    import plistlib
    dockfile=subprocess.check_output(['defaults', 'export', 'com.apple.dock', '-'])
    pins=plistlib.loads(dockfile)['persistent-apps']
    mine=[p['tile-data'] for p in pins if p.get('tile-data',{}).get('bundle-identifier')=='com.khushaljagota.panels.desktop']
    print('Saved pin:',[(p['file-label'],p['file-data']) for p in mine],flush=True)
    assert len(mine)==1 and mine[0]['file-label']=='Personnel'
    assert mine[0]['file-data']['_CFURLString'].rstrip('/')=='file:///Applications/Personnel.app'
    assert apple('tell application "System Events" to get path of every login item') == '/Applications/Personnel.app'
