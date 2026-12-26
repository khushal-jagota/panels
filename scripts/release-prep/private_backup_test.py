"""Run in an isolated Linux network namespace with one or more application_schema.json files."""
import json
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile

here = Path(__file__).resolve().parent
base = here.parents[1] / '.release-checks'
base.mkdir(mode=0o700, exist_ok=True)
for path in sys.argv[1:]:
    with tempfile.TemporaryDirectory(dir=base) as folder:
        source = Path(folder)
        target = source.with_name(source.name + '-trial')
        files = source / 'files/conversations'
        files.mkdir(parents=True)
        db = sqlite3.connect(source / 'planner.db')
        for sql in json.loads(Path(path).read_text())['statements']:
            if sql.startswith('CREATE TABLE'):
                db.execute(sql)
        db.execute("INSERT INTO manager_schedules(id,actor_kind,actor_id,name,timing,note) VALUES('1','chief','a','test','{}','test')")
        db.commit()
        db.close()
        sqlite3.connect(source / 'planner.db.vps-metrics.sqlite3').close()
        command = [sys.executable, '-I', here / 'copy_and_sanitize.py', target, target / 'report', source]
        try:
            for invalid in [command[:-1], [*command[:-1], 'bad']]:
                assert subprocess.run(invalid, capture_output=True).returncode
                assert not target.exists()
            (files / 'link').symlink_to(source)
            failure = subprocess.run(command, capture_output=True)
            assert failure.returncode and b'Link in conversation directories' in failure.stderr, failure.stderr
            shutil.rmtree(target)
            (files / 'link').unlink()
            (files / 'file').write_text('kept')
            subprocess.run(command, check=True, stdout=subprocess.DEVNULL)
            assert (target / 'data/files/conversations/file').read_text() == 'kept'
            assert json.loads((target / 'report').read_text())['sanitized_rows']['manager_schedules'] == 1
            assert sqlite3.connect(source / 'planner.db').execute('SELECT count(*) FROM manager_schedules').fetchone() == (1,)
            assert subprocess.run(command, capture_output=True).returncode
            print('Passed for', path)
        finally:
            shutil.rmtree(target, ignore_errors=True)
