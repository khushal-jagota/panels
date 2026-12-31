#!/usr/bin/env python3
"""The old name of regular_staff_install.py. Old guides still name this file, so it starts the new one."""

import os
import subprocess
import sys
import tempfile
import urllib.request

ADDRESS = "https://raw.githubusercontent.com/regularstaff/regular-staff/main/scripts/regular_staff_install.py"

with tempfile.TemporaryDirectory() as folder:
    path = os.path.join(folder, "regular_staff_install.py")
    with urllib.request.urlopen(ADDRESS, timeout=30) as answer, open(path, "wb") as script:
        script.write(answer.read())
    installer = subprocess.Popen([sys.executable, path, *sys.argv[1:]])
    # Ctrl-C reaches the installer itself, which then puts everything back.
    while installer.returncode is None:
        try:
            installer.wait()
        except KeyboardInterrupt:
            pass
sys.exit(installer.returncode)
