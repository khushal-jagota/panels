"""Small read-only backup steps for a private release rehearsal."""
import os
from pathlib import Path
import shutil
import sqlite3
import stat
import time


def check_capacity(folder):
    available = int(next(line.split()[1] for line in Path('/proc/meminfo').read_text().splitlines()
                         if line.startswith('MemAvailable:')))
    if available < 3 * 1024**2 or shutil.disk_usage(folder).free < 40 * 1024**3:
        raise RuntimeError('Low memory or disk space. Stop the rehearsal.')


def backup(source, target):
    started = time.monotonic()

    def pause(status, remaining, total):
        if time.monotonic() - started > 600:
            raise TimeoutError('Backup exceeded the read window')
        if remaining:
            check_capacity(target.parent)
            time.sleep(0.005)

    target.touch(mode=0o600, exist_ok=False)
    src = sqlite3.connect(source.as_uri() + '?mode=ro', uri=True)
    dst = sqlite3.connect(target)
    try:
        # Keep one read snapshot. Otherwise each write can restart a multi-step backup.
        src.execute('BEGIN')
        src.execute('SELECT count(*) FROM sqlite_schema').fetchone()
        src.backup(dst, pages=256, progress=pause, sleep=0.05)
    finally:
        dst.close()
        src.close()


def copy_files(source, target):
    # Open relative to directory handles. Never follow a link, even during a rename.
    target.mkdir(mode=0o700)
    def fail(error):
        raise error

    if source.resolve(strict=True) != source:
        raise ValueError('Redirected conversation folder')
    for folder, dirs, files, fd in os.fwalk(source, follow_symlinks=False, onerror=fail):
        at = target / Path(folder).relative_to(source)
        for name in dirs:
            if os.path.islink(Path(folder) / name):
                raise ValueError('Link in conversation directories')
            (at / name).mkdir(mode=0o700)
        for name in files:
            flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
            with os.fdopen(os.open(name, flags, dir_fd=fd), 'rb') as src:
                if not stat.S_ISREG(os.fstat(src.fileno()).st_mode):
                    raise ValueError('Expected a regular conversation file')
                with (at / name).open('xb') as dst:
                    shutil.copyfileobj(src, dst, 1024**2)
