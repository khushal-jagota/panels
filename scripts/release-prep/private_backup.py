"""Small read-only backup steps for a private release rehearsal."""
import atexit
import fcntl
import os
from pathlib import Path
import shutil
import signal
import sqlite3
import stat
import time
import uuid


def check_capacity(folder):
    available = int(next(line.split()[1] for line in Path('/proc/meminfo').read_text().splitlines()
                         if line.startswith('MemAvailable:')))
    if available < 3 * 1024**2 or shutil.disk_usage(folder).free < 40 * 1024**3:
        raise RuntimeError('Low memory or disk space. Stop the rehearsal.')


# It stays in the copy until the copy is clean, so a copy that holds it must go.
UNFINISHED = '.unfinished'


def remove_copy(data):
    # The mark goes last, so that a stop in here leaves the rest marked.
    for entry in data.iterdir():
        if entry.name != UNFINISHED:
            shutil.rmtree(entry) if entry.is_dir() and not entry.is_symlink() else entry.unlink()
    shutil.rmtree(data)
    try:
        data.parent.rmdir()
    except OSError:
        pass  # The caller has other files there.


def watch_copy(data, records):
    """Remove the new empty folder `data` when this process ends, unless the returned call ran first."""
    mark = data / UNFINISHED
    held = os.open(mark, os.O_CREAT | os.O_EXCL | os.O_RDWR, 0o600)
    fcntl.flock(held, fcntl.LOCK_EX)
    # After a power cut only this record tells the next run where the copy is.
    records.mkdir(mode=0o700, exist_ok=True)
    record = records / f'{uuid.uuid4()}{UNFINISHED}'
    record.write_text(str(data))
    watched, alive = os.pipe()
    watcher = os.fork()
    if watcher == 0:
        # A stop can reach the whole process group or unit, and this process must still remove the copy.
        os.setsid()
        for number in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
            signal.signal(number, signal.SIG_IGN)
        os.close(alive)
        try:
            os.read(watched, 1)
            if mark.exists():
                remove_copy(data)
            record.unlink(missing_ok=True)
        finally:
            os._exit(0)
    os.close(watched)

    def end():
        os.close(alive)
        os.waitpid(watcher, 0)
    atexit.register(end)
    return mark.unlink


def remove_unfinished_copies(records):
    for record in records.glob(f'*{UNFINISHED}'):
        try:
            data = Path(record.read_text())
            held = os.open(data / UNFINISHED, os.O_RDWR)
        except FileNotFoundError:
            record.unlink(missing_ok=True)
            continue
        try:
            fcntl.flock(held, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            continue  # Another run makes this copy now.
        else:
            remove_copy(data)
            record.unlink(missing_ok=True)
        finally:
            os.close(held)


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
