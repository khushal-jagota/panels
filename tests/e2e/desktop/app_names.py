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
bundle='/Applications/Panels.app'
dock='tell application "System Events" to tell list 1 of process "Dock" to '
item='(first UI element whose name is "Panels" or name is "Personnel")'
if label=='old':
    apple('tell application "System Events" to make login item at end with properties {path:"/Applications/Panels.app", hidden:false}')
    apple(dock+'perform action "AXShowMenu" of '+item)
    time.sleep(.6)
    apple(dock+'get name of every menu item of menu 1 of '+item)
    apple(dock+'click menu item "Keep in Dock" of menu 1 of menu item "Options" of menu 1 of '+item)
    apple('tell application "System Events" to key code 53')
    time.sleep(2)
run('defaults','read','com.apple.dock','persistent-apps')
run('mdls','-name','kMDItemDisplayName',bundle)
run('mdfind','kMDItemCFBundleIdentifier == "com.khushaljagota.panels.desktop"')
apple('tell application "System Events" to get name of every login item')
apple('tell application "Finder" to get displayed name of (POSIX file "/Applications/Panels.app" as alias)')
js('$.NSRunningApplication.runningApplicationWithProcessIdentifier('+pid+').localizedName.js')
js('$.NSRunningApplication.runningApplicationWithProcessIdentifier('+pid+').activateWithOptions(1)')
apple(dock+'get name of every UI element')
coords=apple(dock+'get position of '+item)
if coords:
    x,y=map(int,coords.split(','))
    js('ObjC.import("CoreGraphics"); $.CGWarpMouseCursorPosition($.CGPointMake('+str(x+18)+','+str(y+18)+'))')
shot('dock')
run('sh','-c','db="$(getconf DARWIN_USER_DIR)com.apple.dock.launchpad/db/db"; test ! -f "$db" || sqlite3 "$db" "select title, bundleid from apps where bundleid like \'%panels%\'"')
