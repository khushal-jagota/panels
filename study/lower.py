#!/usr/bin/python3
"""Correct the web compiler's trailing-closure emission in conditional clauses."""
from pathlib import Path
import os, re, subprocess, sys
args=sys.argv[1:]
subprocess.run([os.environ['CACHE']+'/bin/lower',*args],check=True)
if '--workspace' in args:
    tree=Path(args[args.index('--workspace')+1])/'Sources/Regular'
    for f in tree.glob('*.swift'):
        code=f.read_text()
        result=re.sub(r'\.(allSatisfy|contains|first|last) (\{ \$0\.\w+ \})(?= else \{)',r'.\1(\2)',code)
        if result!=code: f.write_text(result)
