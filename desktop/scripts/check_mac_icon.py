"""Check the real signed bundle and export its icon beside two native Mac icons."""
import hashlib
import html
import json
import os
from pathlib import Path
import plistlib
import subprocess
import sys
import tempfile
import time

app, expected_icon, output = map(Path, sys.argv[1:])
output.mkdir(parents=True, exist_ok=True)


def info(bundle):
    with (bundle / 'Contents/Info.plist').open('rb') as source:
        return plistlib.load(source)


def icon(bundle):
    name = info(bundle)['CFBundleIconFile']
    if not name.endswith('.icns'):
        name += '.icns'
    path = bundle / 'Contents/Resources' / name
    assert path.is_file(), f'Missing bundle icon: {path}'
    return path


def sha256(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


product = json.loads((Path(__file__).resolve().parents[1] / 'package.json').read_text())['productName']
metadata = info(app)
# Check the actual install name and the helper path that Electron derives from it.
assert app.name == product + '.app'
for key in ['CFBundleName', 'CFBundleDisplayName']:
    assert metadata[key] == product, (key, metadata[key])
assert metadata['CFBundleExecutable'] == 'Panels'
assert (app / f'Contents/Frameworks/{product} Helper.app/Contents/MacOS/{product} Helper').is_file()
assert metadata['CFBundleIdentifier'] == 'com.khushaljagota.panels.desktop'
bundle_icon = icon(app)
assert sha256(bundle_icon) == sha256(expected_icon), 'Signed bundle icon differs from committed icon'
# macOS 26 and later draw the asset catalog's icon, named in CFBundleIconName.
assert metadata.get('CFBundleIconName') == 'Panels', metadata.get('CFBundleIconName')
bundle_catalog = app / 'Contents/Resources/Assets.car'
assert bundle_catalog.is_file(), f'Missing asset catalog: {bundle_catalog}'
assert sha256(bundle_catalog) == sha256(expected_icon.parent / 'Assets.car'), 'Signed asset catalog differs from committed one'

def macos(script, language='JavaScript'):
    """Run one osascript and keep its answer or its refusal, so a missing permission is reported, not hidden."""
    flags = ['-l', 'JavaScript'] if language == 'JavaScript' else []
    try:
        done = subprocess.run(['osascript', *flags, '-e', script], capture_output=True, text=True, timeout=30)
    except subprocess.TimeoutExpired:
        return {'error': 'timed out'}
    return {'value': done.stdout.strip()} if done.returncode == 0 else {'error': done.stderr.strip()}


def screenshot(name):
    try:
        done = subprocess.run(['screencapture', '-x', str(output / name)], capture_output=True, text=True, timeout=30)
    except subprocess.TimeoutExpired:
        return {'error': 'timed out'}
    return {'value': name} if done.returncode == 0 else {'error': done.stderr.strip()}


def visible_names(pid):
    """The names macOS shows for the running signed app: Finder, the Dock, the app menu and About.

    Evidence for the review of the visible name, not a gate: UI scripting needs permissions that a
    hosted runner can lack, and each refusal is kept in the report.
    """
    names = {
        # Finder and Spotlight show this name for the bundle.
        'finder': macos('ObjC.import("AppKit"); $.NSFileManager.defaultManager.displayNameAtPath('
                        + json.dumps(str(app)) + ').js'),
        # A saved Dock tile can keep a different name from the running process.
        'dock': macos('tell application "System Events" to tell list 1 of process "Dock" to '
                      f'get name of first UI element whose name is "Panels" or name is {json.dumps(product)}', 'AppleScript'),
        'process': macos(f'ObjC.import("AppKit"); $.NSRunningApplication.runningApplicationWithProcessIdentifier({pid}).localizedName.js'),
    }
    macos(f'ObjC.import("AppKit"); $.NSRunningApplication.runningApplicationWithProcessIdentifier({pid}).activateWithOptions(1)')
    time.sleep(2)
    process = f'(first process whose unix id is {pid})'
    names['menu_bar'] = macos(f'tell application "System Events" to tell {process} to get name of menu bar item 2 of menu bar 1', 'AppleScript')
    names['app_menu'] = macos(f'tell application "System Events" to tell {process} to get name of every menu item of menu 1 of menu bar item 2 of menu bar 1', 'AppleScript')
    names['menu_bar_screen'] = screenshot('menu-bar.png')
    # The app asks to move to Applications first. Not Now leaves the app where it is.
    names['move_dialog'] = macos(f'tell application "System Events" to tell {process}\n'
                                 'click button "Not Now" of window 1\n'
                                 'end tell', 'AppleScript')
    time.sleep(2)
    names['about'] = macos(f'tell application "System Events" to tell {process}\n'
                           'click menu item 1 of menu 1 of menu bar item 2 of menu bar 1\n'
                           'delay 2\n'
                           'get value of every static text of window 1\n'
                           'end tell', 'AppleScript')
    names['about_screen'] = screenshot('about.png')
    print('Visible names:', json.dumps(names, indent=2))
    return names


# Launch only this app, with private state, and stop that exact process afterward.
# A Chromium helper can finish writing after the parent exits. The hosted runner owns any remainder.
with tempfile.TemporaryDirectory(prefix='panels-icon-', ignore_cleanup_errors=True) as state:
    with (output / 'launch.log').open('w') as log:
        process = subprocess.Popen(
            [str(app / 'Contents/MacOS/Panels')], stdout=log, stderr=subprocess.STDOUT,
            env={**os.environ, 'PANELS_DESKTOP_USER_DATA': state},
        )
        try:
            time.sleep(3)
            if process.poll() is not None:
                log.flush()
                raise AssertionError('Regular Staff exited before the process name check:\n' + (output / 'launch.log').read_text()[-4000:])
            executable = subprocess.check_output(
                ['ps', '-p', str(process.pid), '-o', 'comm='], text=True,
            ).strip()
            assert Path(executable).name == 'Panels', executable
            visible = visible_names(process.pid)
        finally:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=15)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()

report = {
    'bundle': str(app),
    'identity': {key: metadata[key] for key in [
        'CFBundleName', 'CFBundleDisplayName', 'CFBundleExecutable', 'CFBundleIdentifier', 'CFBundleIconFile',
        'CFBundleIconName',
    ]},
    'iconSha256': sha256(bundle_icon),
    'processExecutable': executable,
    'visibleNames': visible,
    'scope': 'Bundle identity, real process check, and the names macOS shows for the running app (Finder, Dock, app menu, About) with screenshots where the runner allows them.',
}
(output / 'identity.json').write_text(json.dumps(report, indent=2) + '\n')

sources = {
    'Regular Staff': bundle_icon,
    'Finder': icon(Path('/System/Library/CoreServices/Finder.app')),
    'TextEdit': icon(Path('/System/Applications/TextEdit.app')),
}
sizes = [16, 32, 128, 512, 1024]
for name, source in sources.items():
    full = output / f'{name}.png'
    subprocess.run(['sips', '-s', 'format', 'png', str(source), '--out', str(full)], check=True)
    for size in sizes:
        subprocess.run(['sips', '-z', str(size), str(size), str(full), '--out', str(output / f'{name}-{size}.png')], check=True)

rows = []
for size in sizes:
    images = ''.join(f'<td><img src="{name}-{size}.png" width="{size}" height="{size}" alt="{name} at {size}px"></td>' for name in sources)
    rows.append(f'<tr><th>{size}px</th>{images}</tr>')
(output / 'index.html').write_text('''<!doctype html><meta charset="utf-8"><title>Regular Staff signed icon comparison</title>
<style>body{font:16px system-ui;background:#25272a;color:#eee;padding:24px}table{border-collapse:collapse}td,th{padding:16px;text-align:center;border-bottom:1px solid #555}img{display:block}pre{white-space:pre-wrap}</style>
<h1>Regular Staff signed icon comparison</h1><p>Regular Staff comes from the signed DMG. Finder and TextEdit come from this hosted Mac.</p>
<p>Each image uses its stated pixel dimensions. The smaller images show Dock scale; the full image shows margins and shadow.</p>
<table><thead><tr><th>Size</th><th>Regular Staff</th><th>Finder</th><th>TextEdit</th></tr></thead><tbody>'''
    + ''.join(rows) + '</tbody></table><h2>Verified identity</h2><pre>' + html.escape(json.dumps(report, indent=2)) + '</pre>')
print(json.dumps(report, indent=2))
