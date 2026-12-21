"""Private proof helper for a disposable hosted Mac.

pin: add a Login Item and keep the running app in the Dock, as a user does.
probe: record the Dock pin, Login Items, helper processes and installed copies,
with screenshots. The last line of output is `STATE <json>`.
"""
import json, os, pathlib, plistlib, subprocess, sys, time

assert os.environ.get('RUNNER_ENVIRONMENT') == 'github-hosted' and sys.platform == 'darwin'
out, label, action = sys.argv[1:4]
IDENTIFIER = 'com.khushaljagota.panels.desktop'
evidence = pathlib.Path(out)
probe = pathlib.Path(os.environ['RUNNER_TEMP']) / 'login_probe'


def run(*args, timeout=20):
    try:
        done = subprocess.run(args, capture_output=True, text=True, timeout=timeout)
        print('$', ' '.join(args)[:160], '->', done.returncode, done.stdout.strip()[:400], done.stderr.strip()[:200], flush=True)
        return done.stdout.strip()
    except Exception as error:
        print('$', ' '.join(args)[:160], 'failed', error, flush=True)
        return ''


def apple(script):
    return run('osascript', '-e', script)


def js(script):
    return run('osascript', '-l', 'JavaScript', '-e', 'ObjC.import("AppKit"); ObjC.import("CoreGraphics"); ' + script)


def shot(name):
    time.sleep(1.2)
    run('screencapture', '-x', str(evidence / f'{label}-{name}.png'))


def pins():
    data = plistlib.loads(subprocess.check_output(['defaults', 'export', 'com.apple.dock', '-']))
    tiles = [entry.get('tile-data', {}) for entry in data.get('persistent-apps', [])]
    return [{'label': tile.get('file-label'), 'url': tile.get('file-data', {}).get('_CFURLString')}
            for tile in tiles if tile.get('bundle-identifier') == IDENTIFIER]


def installed():
    copies = []
    for folder in ['/Applications', str(pathlib.Path.home() / 'Applications')]:
        if not os.path.isdir(folder):
            continue
        for name in sorted(os.listdir(folder)):
            info = pathlib.Path(folder, name, 'Contents', 'Info.plist')
            if name.endswith('.app') and info.exists():
                with open(info, 'rb') as handle:
                    plist = plistlib.load(handle)
                if plist.get('CFBundleIdentifier') == IDENTIFIER:
                    copies.append({'path': f'{folder}/{name}', 'version': plist.get('CFBundleShortVersionString')})
    return copies


dock = 'tell application "System Events" to tell list 1 of process "Dock" to '
item = '(first UI element whose name is "Panels" or name is "Personnel")'

if action == 'pin':
    bundle = sys.argv[4]
    stale = len(sys.argv) > 5 and sys.argv[5] == 'stale'
    apple(f'tell application "System Events" to make login item at end with properties {{path:"{bundle}", hidden:false}}')
    if stale:
        # A pin saved by an older build keeps the label "Panels" in the Dock preferences.
        tile = ('<dict><key>tile-data</key><dict><key>bundle-identifier</key><string>' + IDENTIFIER + '</string>'
                '<key>file-label</key><string>Panels</string><key>file-type</key><integer>41</integer>'
                '<key>file-data</key><dict><key>_CFURLString</key>'
                f'<string>file://{bundle}/</string><key>_CFURLStringType</key><integer>15</integer></dict>'
                '</dict><key>tile-type</key><string>file-tile</string></dict>')
        run('defaults', 'write', 'com.apple.dock', 'persistent-apps', '-array-add', tile)
        run('killall', 'Dock')
        time.sleep(5)
        print('STATE ' + json.dumps({'pin_method': 'saved pin labeled Panels', 'pins': pins()}), flush=True)
        sys.exit(0)
    apple(dock + 'perform action "AXShowMenu" of ' + item)
    time.sleep(0.8)
    apple(dock + 'click menu item "Keep in Dock" of menu 1 of menu item "Options" of menu 1 of ' + item)
    apple('tell application "System Events" to key code 53')
    time.sleep(5)
    method = 'Dock menu'
    if not pins():
        # The Dock menu needs Accessibility access. Write the same saved tile and restart the Dock.
        method = 'Dock preferences'
        tile = ('<dict><key>tile-data</key><dict><key>file-data</key><dict><key>_CFURLString</key>'
                f'<string>file://{bundle}/</string><key>_CFURLStringType</key><integer>15</integer></dict>'
                '</dict></dict>')
        run('defaults', 'write', 'com.apple.dock', 'persistent-apps', '-array-add', tile)
        run('killall', 'Dock')
        time.sleep(4)
    print('STATE ' + json.dumps({'pin_method': method, 'pins': pins()}), flush=True)
    sys.exit(0)

assert action == 'probe'
if not probe.exists():
    run('clang', '-Wno-deprecated-declarations', '-fobjc-arc', '-framework', 'AppKit', '-framework', 'CoreServices',
        str(pathlib.Path(__file__).with_name('login_probe.m')), '-o', str(probe), timeout=120)
resolved = json.loads(run(str(probe)) or '[]')
login_paths = apple('tell application "System Events" to get path of every login item')
ax_names = apple(dock + 'get name of every UI element')
helpers = []
for line in run('ps', '-axo', 'command=').splitlines():
    if '/Contents/Frameworks/' in line and ' Helper' in line and line.startswith('/Applications/'):
        app_path = line.split('/Contents/Frameworks/')[0]
        helper = line.split('/Contents/Frameworks/')[1].split('.app/')[0]
        kind = next((part.split('=', 1)[1] for part in line.split() if part.startswith('--type=')), '')
        helpers.append({'app': app_path, 'helper': helper, 'type': kind})
main = [line for line in run('ps', '-axo', 'pid=,command=').splitlines()
        if '/Contents/MacOS/Panels' in line and line.strip().split(None, 1)[1].startswith('/Applications/')]
spotlight = run('mdfind', f'kMDItemCFBundleIdentifier == "{IDENTIFIER}"').splitlines()
bundle = next((copy['path'] for copy in installed()), '')
finder_name = apple(f'tell application "Finder" to get displayed name of (POSIX file "{bundle}" as alias)') if bundle else ''

coords = apple(dock + 'get position of ' + item)
if coords:
    x, y = map(int, coords.split(','))
    js(f'$.CGEventPost(0, $.CGEventCreateMouseEvent(null, 5, $.CGPointMake({x + 18}, {y + 18}), 0))')
shot('dock')
js('$.CGEventPost(0, $.CGEventCreateMouseEvent(null, 5, $.CGPointMake(400, 300), 0))')
run('open', 'x-apple.systempreferences:com.apple.LoginItems-Settings.extension')
time.sleep(4)
shot('login-items')
apple('tell application "System Settings" to quit')
if bundle:
    apple(f'tell application "Finder" to reveal POSIX file "{bundle}"')
    apple('tell application "Finder" to activate')
    shot('finder')
    apple('tell application "Finder" to close every window')
print('STATE ' + json.dumps({
    'pins': pins(), 'login_items': login_paths, 'login_resolved': resolved, 'dock_names': ax_names,
    'helpers': helpers, 'main_processes': main, 'installed': installed(), 'spotlight': spotlight,
    'finder_name': finder_name,
}), flush=True)
