"""Walks the first start like a person: reads the screen, moves the mouse and types. Nothing runs in the app."""
import csv, io, json, os, re, socket, subprocess as sp, sys, time
from concurrent.futures import ThreadPoolExecutor
from PIL import Image, ImageChops, ImageOps
out = sys.argv[1]
password = sys.stdin.read()
system = os.environ['SYSTEM']
fedora = system.startswith('fedora')
SIZE = (1280, 800)
cmd = 'qemu-system-x86_64 -enable-kvm -cpu host -smp 4 -m 8G -vga virtio -display none -usb -device usb-tablet -nic user,model=virtio-net-pci -drive file=disk,if=virtio,format=raw,cache=unsafe -qmp unix:monitor,server=on,wait=off -serial file:console -serial file:observed'.split()
cmd += ['-kernel', 'vmlinuz', '-initrd', 'initrd.img', '-append', 'root=/dev/vda rw rootfstype=ext4 console=tty0 console=ttyS0,115200 rd.luks=0 rd.md=0'] if fedora else ['-cdrom', 'seed.iso']
vm = sp.Popen(cmd)
time.sleep(3)
s = socket.socket(socket.AF_UNIX); s.connect('monitor'); f = s.makefile('rb'); f.readline()
def q(name, **args):
    s.sendall(json.dumps(dict(execute=name, arguments=args)).encode() + b'\n')
    while True:
        r = json.loads(f.readline())
        if 'error' in r: raise ValueError(r)
        if 'return' in r: return r['return']
q('qmp_capabilities')
def key(k, t=.15):
    q('human-monitor-command', **{'command-line': 'sendkey ' + k + ' 60'}); time.sleep(t)
NAMES = {' ': 'spc', '.': 'dot', '/': 'slash', '-': 'minus', ',': 'comma', '?': 'shift-slash', '\n': 'ret'}
def typeit(text):
    for c in text: key(NAMES.get(c) or ('shift-' + c.lower() if c.isupper() else c))
def move(x, y):
    q('input-send-event', events=[dict(type='abs', data=dict(axis=a, value=int(v * 32767 / d))) for a, v, d in zip('xy', (x, y), SIZE)])
def click(at, count=1):
    print('  click', at, count, flush=True)
    move(at[0] - 3, at[1]); time.sleep(.15); move(*at); time.sleep(.35)
    for down in [True, False] * count:
        q('input-send-event', events=[dict(type='btn', data=dict(button='left', down=down))]); time.sleep(.05)
def frame():
    global SIZE
    at = time.time()
    q('screendump', filename=os.path.abspath('frame.ppm'))
    im = Image.open('frame.ppm').convert('RGB'); im.load(); SIZE = im.size
    return at, im
plain = lambda t: re.sub(r'[^a-z0-9]', '', t.lower().replace('’', "'"))
def pills(im):
    """Boxes of coloured or dark buttons: light words on them are lost when the whole screen is read."""
    red, green, blue = im.split()
    low = ImageChops.darker(ImageChops.darker(red, green), blue); high = ImageChops.lighter(ImageChops.lighter(red, green), blue)
    boxes = []
    masks = ((ImageChops.subtract(high, low).point(lambda v: 255 * (v > 80)), 0), (high.point(lambda v: 255 * (v < 90)), 0), (low.point(lambda v: 255 * (v > 205)), 1))
    for mask, light in masks:
        w, h = im.width // 4, im.height // 4
        small = mask.resize((w, h), Image.BOX).point(lambda v: 255 * (v > 110)).tobytes(); seen = bytearray(w * h)
        for start in range(w * h):
            if not small[start] or seen[start]: continue
            seen[start] = 1; todo = [start]; n = 0; x0 = y0 = 9999; x1 = y1 = 0
            while todo:
                i = todo.pop(); x, y = i % w, i // w; n += 1
                x0, x1, y0, y1 = min(x0, x), max(x1, x), min(y0, y), max(y1, y)
                for j in ((i - 1) if x else -1, (i + 1) if x < w - 1 else -1, i - w, i + w):
                    if 0 <= j < w * h and small[j] and not seen[j]: seen[j] = 1; todo.append(j)
            bw, bh = x1 - x0 + 1, y1 - y0 + 1
            if 9 <= bw <= 130 and 5 <= bh <= 17 and n > bw * bh * .45: boxes.append((x0 * 4, y0 * 4, x1 * 4 + 4, y1 * 4 + 4, light))
    return low, sorted(boxes, key=lambda b: abs((b[3] - b[1]) - 36))[:16]
def lines(im):
    """Lines of the screen as (words, boxes), read normal and inverted."""
    gray = ImageOps.grayscale(im).resize((im.width * 2, im.height * 2), Image.LANCZOS)
    def read(i):
        g = gray if i == 0 else ImageOps.invert(gray)
        name = f'ocr{i}.png'; g.save(name, compress_level=1)
        tsv = sp.run(['tesseract', name, 'stdout', '--psm', '11', 'tsv'], capture_output=True, text=True, env={**os.environ, 'OMP_THREAD_LIMIT': '1'}).stdout
        rows = {}
        for r in csv.DictReader(io.StringIO(tsv), delimiter='\t', quoting=csv.QUOTE_NONE):
            if r['level'] == '5' and plain(r['text'] or ''):
                x, y, w, h = (int(r[k]) // 2 for k in ('left', 'top', 'width', 'height'))
                rows.setdefault((r['block_num'], r['par_num'], r['line_num']), []).append((r['text'], x, y, w, h))
        return list(rows.values())
    low, boxes = pills(im)
    def button(item):
        n, (x0, y0, x1, y1, light) = item
        crop = ImageOps.autocontrast(low.crop((x0 + 4, y0 + 2, x1 - 4, y1 - 2)))
        if not light: crop = ImageOps.invert(crop)
        name = f'pill{n}.png'; ImageOps.expand(crop.resize((crop.width * 3, crop.height * 3), Image.LANCZOS), 30, 255).save(name)
        said = sp.run(['tesseract', name, 'stdout', '--psm', '7'], capture_output=True, text=True, env={**os.environ, 'OMP_THREAD_LIMIT': '1'}).stdout.split()
        said = [w for w in said if plain(w)]
        step = (x1 - x0) // max(1, len(said))
        return [(w, x0 + i * step, y0, step, y1 - y0) for i, w in enumerate(said)]
    with ThreadPoolExecutor(4) as pool:
        whole = [pool.submit(read, i) for i in (0, 1)]; small = list(pool.map(button, enumerate(boxes)))
    return whole[0].result() + whole[1].result() + [row for row in small if row]
def find(rows, phrase, alone=False):
    """Centers of a phrase, from the top of the screen. `alone` asks for a line with nothing else."""
    want, hits = plain(phrase), []
    for row in rows:
        for i in range(len(row)):
            text = ''
            for j in range(i, len(row)):
                text += plain(row[j][0])
                if text == want:
                    if not alone or (i == 0 and j == len(row) - 1):
                        x0, y0 = row[i][1], min(w[2] for w in row[i:j + 1])
                        x1, y1 = row[j][1] + row[j][3], max(w[2] + w[4] for w in row[i:j + 1])
                        hits.append(((x0 + x1) // 2, (y0 + y1) // 2))
                    break
                if not want.startswith(text): break
    return sorted(hits, key=lambda p: (p[1] // 12, p[0]))
def words(rows): return ' / '.join(' '.join(w[0] for w in row) for row in rows[:len(rows)])
guest = lambda: open('observed', errors='ignore').read()
def fact(name):
    found = re.findall(r'^FACT (\d+) ' + name + r'=(.*?)\r?$', guest(), re.M)
    return found[-1][1] if found else ''
steps, number = [], 0
def shot(name, title, seconds=None, im=None):
    global number
    number += 1
    im = im or frame()[1]
    file = f'{number:02d}-{name}.png'; im.save(f'{out}/{file}')
    text = words(lines(im))
    steps.append(dict(file=file, title=title, seconds=None if seconds is None else round(seconds, 1), text=text))
    json.dump(steps, open(f'{out}/steps.json', 'w'), indent=1)
    print(f'SHOT {file} {seconds if seconds is None else round(seconds, 1)}s | {title} | {text[:420]}', flush=True)
def until(phrases, seconds, bad=(), each=None, alone=False):
    """Waits for one of the phrases. Returns it, its places, the time of the picture and the picture."""
    end, n = time.time() + seconds, 0
    while time.time() < end:
        at, im = frame(); rows = lines(im)
        for p in phrases:
            if hits := find(rows, p, alone): return p, hits, at, im
        for p in bad:
            if find(rows, p): raise RuntimeError('The screen says: ' + p)
        if each: each(im, rows)
        n += 1
        if n % 12 == 0: move(640 + n % 5, 795 - n % 24 // 12)
        time.sleep(.4)
    raise RuntimeError('Did not see ' + ' or '.join(phrases))
def until_fact(name, test, seconds):
    end = time.time() + seconds
    while time.time() < end:
        if test(fact(name)): return
        time.sleep(1)
    raise RuntimeError(f'Guest: {name} is {fact(name)!r}')
def step(name, title, act, phrases, seconds=60, settle=2.5, **more):
    """Does one thing, waits for the next screen, keeps its time and its picture."""
    began = time.time(); act()
    found = until(phrases, seconds, **more)
    time.sleep(settle)
    shot(name, title, found[2] - began)
    return found
def press(phrase, seconds=30, alone=True, pick=0):
    _, hits, _, _ = until([phrase], seconds, alone=alone); click(hits[pick]); move(1275, 400)

def install():
    key('esc', 1); key('esc', 1); key('meta_l', 2.5); typeit('files'); time.sleep(4); key('ret', 6)
    key('ctrl-l', 1); typeit('/home/tester/Downloads'); time.sleep(1); key('ret', 4)
    at, im = frame(); rows = lines(im)
    shot('download', 'The downloaded file in Files', im=im)
    named = [w for row in rows for w in row if plain(w[0]).startswith('regular') and w[2] > 60]
    if not named: raise RuntimeError('No file in Files')
    x, y, w, h = named[0][1:]
    began = time.time(); click((x + w // 2, y + h // 2), 2); move(1275, 400)
    pressed, answered, seen, turns, asked = 0, 0, '', 0, 0
    while fact('package') in ('', 'none'):
        turns += 1; move(1200 + turns % 7 * 5, 420)
        if time.time() - began > 600: raise RuntimeError('The app was not installed')
        at, im = frame(); rows = lines(im); text = plain(words(rows) + ' ' + words(lines(im.crop((420, 190, 860, 620)))))
        if ('authentic' in text or 'password' in text) and time.time() - answered > 25:
            time.sleep(1.5); shot('password', 'The system asks for the password', time.time() - (pressed or began)); answered = time.time()
            typeit(password); time.sleep(.3); key('ret', 2); seen = ''
        elif 'thirdparty' in text and (no := find(rows, 'Ignore', alone=True)) and asked < 3:
            asked += 1; time.sleep(1); shot('third-party', 'The system asks about other software', at - began); click(no[-1])
        elif not answered or time.time() - answered > 40:
            hits = [h for p in ('Install', 'Install anyway', 'Install Package') for h in find(rows, p, alone=True)]
            if hits and time.time() - pressed > 20:
                time.sleep(2); im = frame()[1]; hits = [h for p in ('Install', 'Install anyway', 'Install Package') for h in find(lines(im), p, alone=True)] or hits
                shot('store', 'The software app shows the file', at - began, im)
                # A dialog lies over the page, so its button is the lowest one.
                click(hits[-1] if pressed else hits[0]); move(1275, 400); pressed = time.time()
            elif text[:300] != seen:
                seen = text[:300]; print('  store:', words(rows)[:700], flush=True); im.save(f'{out}/debug-{turns:03d}.png')
        time.sleep(1)
    done = time.time(); time.sleep(6)
    shot('installed', 'Installed', done - (answered or began))
    for _ in range(3): key('alt-f4', 1.2)
def open_app(name, title, phrases, seconds=90):
    key('esc', .8); key('meta_l', 2.5); typeit('regular staff')
    until(['Regular Staff'], 30); time.sleep(2)
    shot(name + '-menu', 'The app in the menu')
    return step(name, title, lambda: key('ret'), phrases, seconds)

def walk():
    open_app('hello', 'First screen', ['Set up'])
    step('where', 'Where Regular Staff lives', lambda: press('Set up'), ['Where should Regular Staff live?', 'should Regular Staff live'])
    if system.startswith('debian'): return
    print('  cache at the choice:', fact('cache'), flush=True)
    began = time.time()
    _, hits, _, _ = until(['This computer'], 20); click(min(hits, key=lambda h: h[0])); move(1275, 400)
    saved = {}
    def progress(im, rows):
        for part in ('Downloading', 'Checking', 'Installing'):
            for row in rows:
                text = ' '.join(w[0] for w in row)
                if plain(text).startswith(plain(part)) and len(row) > 1 and part not in saved:
                    saved[part] = 1; shot('progress-' + part.lower(), 'Setting up: ' + text, time.time() - began, im)
        if find(rows, 'Setting up this computer') and 'first' not in saved:
            saved['first'] = 1; shot('progress', 'Setting up this computer', time.time() - began, im)
    p, _, at, _ = until(['Choose your agents'], 1200, bad=['Setup stopped'], each=progress)
    shot('agents-first', 'Choose your agents, at once', at - began)
    began = time.time()
    until(['Ready'], 120, alone=True); ready = time.time() - began; time.sleep(3)
    shot('agents', 'Choose your agents, with the test agent ready', ready)
    step('model', 'Choose a model', lambda: press('Continue'), ['Choose a model for The Boss', 'Choose a model'])
    step('look', 'Choose a look', lambda: press('Continue'), ['Choose a look for The Boss', 'Choose a look'])
    step('packages', 'Add packages', lambda: press('Continue'), ['Add packages'])
    rows = lines(frame()[1])
    code = find(rows, 'Coding')[0]
    adds = [h for h in find(rows, 'Add', alone=False) if abs(h[1] - code[1]) < 45 and h[0] > code[0]]
    click(adds[0]); time.sleep(2); shot('packages-coding', 'Coding is added')
    step('github', 'Connect GitHub', lambda: press('Continue'), ['Connect GitHub'])
    p, *_ = step('after-github', 'After Skip', lambda: press('Skip'), ['first task', 'Start without them'], 90)
    if p == 'Start without them': step('task', 'Give a first task', lambda: press(p), ['first task'])
    try: at = until(['Customers cannot change', 'Customers cannot'], 20)[1][0]
    except RuntimeError: x, y = until(['first task'], 5)[1][0]; at = (x, y + 90); print('  the example was not read', flush=True)
    click(at); time.sleep(.5)
    typeit('Say hello and tell me what you can do.'); time.sleep(1.5); shot('task-written', 'The first task is written')
    step('reply', 'The first reply', lambda: press('Continue'), ['This is the test agent', 'the test agent'], 240, settle=6)
    time.sleep(45); shot('reply-later', 'The app 45 seconds later')
    print('  first open:', words(lines(frame()[1]))[:900], flush=True)
def again():
    for _ in range(4):
        rows = lines(frame()[1])
        if find(rows, 'Report problem') or find(rows, 'program problem detected'): shot('system-problem', 'The system says that a program had a problem'); print('  crash:', fact('crash'), flush=True); key('esc', 2); continue
        key('alt-f4', 6)
        if fact('app') == '': break
    until_fact('app', lambda v: v == '', 40)
    print('  app closed, home:', fact('home'), flush=True); time.sleep(3)
    began = time.time()
    while fact('lookups').isdigit() and int(fact('lookups')) < 8 and time.time() - began < 3000: move(640 + int(time.time()) % 9, 790); time.sleep(20)
    print('  lookups left at GitHub:', fact('lookups'), 'waited', round(time.time() - began), flush=True)
    p, hits, _, _ = open_app('again', 'The app opened again', ['the test agent', 'Ask for an update'], 120)
    if p == 'Ask for an update': step('again-open', 'The conversation after Open', lambda: press('Open', alone=False, pick=-1), ['the test agent'], 30)
    for wait in (30, 60):
        time.sleep(wait); at, im = frame(); rows = lines(im); shot(f'again-{wait}', f'The app after {wait} more seconds', im=im)
        text = plain(words(rows))
        for wrong in ("can't check", 'cannot check', 'could not check', 'cannot reach'):
            if plain(wrong) in text: raise RuntimeError('The app says: ' + wrong)
    print('  lookups left at GitHub:', fact('lookups'), flush=True)
    click((until(['File'], 20, alone=False)[1])[0]); time.sleep(1.5); shot('menu-file', 'The File menu')
    step('update-check', 'Check for Updates', lambda: press('Check for Updates', alone=False), ['No update available', 'could not check', 'cannot check', "Can't check"], 90, settle=3)
    print('  lookups left at GitHub:', fact('lookups'), flush=True)
    if not find(lines(frame()[1]), 'No update available'): raise RuntimeError('The check by hand did not say: No update available')
failed = None
try:
    end = time.time() + 2400
    while 'DESKTOP\n' not in guest().replace('\r', ''):
        if 'SETUP_FAILED' in guest() or time.time() > end: raise RuntimeError('The desktop did not start')
        time.sleep(2)
    time.sleep(35); frame(); shot('desktop', 'A fresh desktop')
    install(); walk()
    if not system.startswith('debian'): again()
except Exception as error:
    failed = error; print('FAULT', type(error).__name__, error, flush=True)
    try: shot('fault', 'FAULT: ' + str(error))
    except Exception as e: print('no picture', e)
finally:
    text = guest(); open(f'{out}/guest.txt', 'w').write(text)
    print(text[-6000:] if failed else '\n'.join(l for l in text.splitlines() if l.startswith(('SYSTEM', 'POLICY', 'SETUP', 'FACT'))), flush=True)
    if vm.poll() is None: q('quit'); vm.wait(timeout=30)
sys.exit(1 if failed else 0)
