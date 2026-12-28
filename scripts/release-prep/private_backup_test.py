"""Run in an isolated Linux network namespace with one or more application_schema.json files."""
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile

here = Path(__file__).resolve().parent
# Stops the script with SIGKILL before the line that argv names, or lists the lines when it names none.
STOP = '''
import os, runpy, signal, sys
script, stop, watcher_too, *arguments = sys.argv[1:]
sys.argv = [script, *arguments]
sys.path.insert(0, os.path.dirname(script))
import private_backup
main, seen = os.getpid(), []
def trace(frame, event, _):
    if os.path.dirname(frame.f_code.co_filename) != os.path.dirname(script) or os.getpid() != main:
        return None
    line = f'{os.path.basename(frame.f_code.co_filename)}:{frame.f_lineno}'
    if event == 'line' and line not in seen:
        seen.append(line)
        if line == stop:
            if watcher_too:
                for pid in open(f'/proc/{main}/task/{main}/children').read().split():
                    os.kill(int(pid), signal.SIGKILL)
            os.kill(main, signal.SIGKILL)
    return trace
sys.settrace(trace)
runpy.run_path(script, run_name='__main__')
sys.settrace(None)
print('LINES', *seen)
'''


def make_source(folder, schema):
    files = folder / 'files/conversations'
    files.mkdir(parents=True)
    db = sqlite3.connect(folder / 'planner.db')
    for sql in json.loads(Path(schema).read_text())['statements']:
        if sql.startswith('CREATE TABLE'):
            db.execute(sql)
    db.execute("INSERT INTO manager_schedules(id,actor_kind,actor_id,name,timing,note) VALUES('1','chief','a','test','{}','test')")
    db.commit()
    db.close()
    sqlite3.connect(folder / 'planner.db.vps-metrics.sqlite3').close()
    return files


def is_gone_or_clean(root):
    data = root / 'data'
    # Before the watcher starts, the folder holds nothing but its mark.
    if not data.exists() or not {entry.name for entry in data.iterdir()} - {'.unfinished'}:
        return True
    db = sqlite3.connect(data / 'planner.db')
    try:
        return db.execute('SELECT count(*) FROM manager_schedules').fetchone() == (0,)
    finally:
        db.close()


for path in sys.argv[1:]:
    with tempfile.TemporaryDirectory() as folder:
        # The two-argument form always reads the live home, so the test runs a copy that names fictional data.
        checkout = Path(folder).resolve()
        live = checkout / 'live'
        make_source(live, path)
        scripts = checkout / 'scripts/release-prep'
        scripts.mkdir(parents=True)
        shutil.copy(here / 'private_backup.py', scripts)
        script = scripts / 'copy_and_sanitize.py'
        text = (here / script.name).read_text()
        named = 'LIVE = "/home/vps/Deployments/Panels/current/data"'
        assert text.count(named) == 1
        script.write_text(text.replace(named, f'LIVE = {str(live)!r}'))
        base = checkout / '.release-checks'

        def measure(name, stop='', watcher_too=''):
            root = checkout / name
            root.mkdir()
            command = [sys.executable, '-I', '-c', STOP, script, stop, watcher_too, root, root / 'copy-evidence.json']
            # The watcher holds the output open, so this returns after it finished.
            return root, subprocess.run(command, capture_output=True, text=True)

        assert not base.exists()
        root, full = measure('full')
        assert full.returncode == 0, full.stderr
        assert (root / 'copy-evidence.json').exists() and is_gone_or_clean(root)
        lines = full.stdout.split('LINES ')[1].split()

        def stop_at(line):
            root, stopped = measure(f'stop-{line}', line)
            assert stopped.returncode == -9, (line, stopped.stderr)
            return line, is_gone_or_clean(root)

        with ThreadPoolExecutor(4) as pool:
            left = [line for line, passed in pool.map(stop_at, lines) if not passed]
        assert not left, f'A copy that is not clean stayed after a stop at {left}'
        # A power cut stops the watcher too. The next run removes that copy first.
        root, _ = measure('power', next(line for line in lines if line.startswith('copy_and') and
                          'removed = {}' in text.splitlines()[int(line.split(':')[1]) - 1]), 'yes')
        assert not is_gone_or_clean(root)
        assert measure('after')[1].returncode == 0
        assert not root.exists() and not list(base.iterdir())
        print(f'Passed {len(lines)} stops for', path)

        source = base / 'source'
        target = base / 'trial'
        files = make_source(source, path)
        command = [sys.executable, '-I', script, target, target / 'report', source]
        for invalid in [command[:-1], [*command[:-1], 'bad']]:
            assert subprocess.run(invalid, capture_output=True).returncode
            assert not target.exists()
        (files / 'link').symlink_to(source)
        failure = subprocess.run(command, capture_output=True)
        assert failure.returncode and b'Link in conversation directories' in failure.stderr, failure.stderr
        assert not target.exists()
        (files / 'link').unlink()
        (files / 'file').write_text('kept')
        subprocess.run(command, check=True, stdout=subprocess.DEVNULL)
        assert (target / 'data/files/conversations/file').read_text() == 'kept'
        assert json.loads((target / 'report').read_text())['sanitized_rows']['manager_schedules'] == 1
        assert sqlite3.connect(source / 'planner.db').execute('SELECT count(*) FROM manager_schedules').fetchone() == (1,)
        assert subprocess.run(command, capture_output=True).returncode
        assert (target / 'report').exists()
        print('Passed for', path)
