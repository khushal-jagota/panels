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
        # WebAssembly has no ObjC runtime. Bind a target action to its Swift method.
        result=result.replace("backgroundColor = UIColor(white:", "backgroundColor = Color(white:")
        result=result.replace("@objc private func", "private func")
        result=re.sub(r"action: #selector\((\w+)\(_:\)\)",r"action: self.\1",result)
        result=re.sub(r"(struct \w+: UIViewRepresentable \{)(?=[^{}]*func makeUIView\(context: Context\) -> (\w+))",r"\1\n    typealias Coordinator = Void\n    typealias UIViewType = \2",result)
        if result!=code: f.write_text(result)
        result=re.sub(r"(struct \w+(?:<[^>]+>)?: UIViewControllerRepresentable \{)(?=[^{}]*func makeCoordinator\(\) -> (\w+))",r"\1\n    typealias Coordinator = \2",result)
        if result!=code:f.write_text(result)
        # WebFoundation places attributed text in the SwiftUI module.
        if "AttributedString" in result and "import SwiftUI" not in result:
            result="import SwiftUI\n"+result
        if result!=code:f.write_text(result)
