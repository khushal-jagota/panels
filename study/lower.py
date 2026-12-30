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
        result=re.sub(r"@Entry var (\w+) = (false|true)\b",r"private struct Key_\1: EnvironmentKey { static let defaultValue = \2 }\n    var \1: Bool { get { self[Key_\1.self] } set { self[Key_\1.self] = newValue } }",result)
        if "let set: PictureSet" in code:
            result=result.replace("_set = StateObject(wrappedValue: set)", "self.set = set")
        result=re.sub(r"(struct \w+: UIViewRepresentable \{)(?=[^{}]*func makeCoordinator\(\) -> (\w+) \{[^{}]+\}\s+func makeUIView\(context: Context\) -> (\w+))",r"\1\n    typealias Coordinator = \2\n    typealias UIViewType = \3",result)
        if result!=code: f.write_text(result)
