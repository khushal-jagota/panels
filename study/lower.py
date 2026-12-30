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
        # Synthesis misses properties declared in a single comma-separated let.
        for typ,fields in re.findall(r"struct (\w+): EmbeddedDecodable, Sendable \{\s*let ([^{}\n]+)\s*\}",result):
            names=re.findall(r"(`?\w+`?): String\b",fields)
            if len(names)<2 or ', '.join(n+': String' for n in names)!=fields.strip():continue
            call=', '.join(f'{n}: try _embeddedField(String.self, object, "{n.strip(chr(96))}")' for n in names)
            pat=r'(extension (?:\w+\.)*'+typ+r' \{\s+public static func _embeddedDecodeJSONValue[^{}]+\{\s+guard case \.object)( = value else \{ throw EmbeddedCodableError.typeMismatch \}\s+return Self)\(\)'
            result=re.sub(pat,lambda m:m[1]+'(let object)'+m[2]+'('+call+')',result)
        if result!=code:f.write_text(result)
        # SwiftUI infers the tag from a ForEach identity. Web pickers need it explicitly.
        result=re.sub(r'(Picker\([^{}\n]+\{ ForEach\([^{}]+id: \{ \$0 \}\) \{ Text\(\$0(?:\.rawValue)?\))(?= \} \})',r'\1.tag($0)',result)
        if result!=code:f.write_text(result)
        # Preserve the type of enumerated pairs across the chart builder.
        result=re.sub(r'Chart\(Array\((\w+(?:\.\w+)*)\.enumerated\(\)\), id: \\\.offset\) \{ (\w+), (\w+) in',r'Chart(Array(\1.enumerated()), id: \.offset) { pair in\n                        let (\2, \3) = pair',result)
        if result!=code:f.write_text(result)
        # UIKit delegates are pure Swift in the browser, without optional ObjC methods.
        result=result.replace('delegate?.textView?(', 'delegate?.textView(')
        if result!=code:f.write_text(result)
        # Escaped Swift keywords are also stored properties.
        if 'let `repeat`: Repeat' in result:
            result=result.replace('times: try _embeddedField([String].self, object, "times"))','times: try _embeddedField([String].self, object, "times"), repeat: try _embeddedField(Repeat.self, object, "repeat"))')
        if result!=code:f.write_text(result)
        # Preserve inline Text runs instead of falling back to String(describing:).
        result=re.sub(r'Text\("\\\((\w+)\)( +)\\\((Text\([^"\n]*?\))\)"\)',r'(\1 + Text("\2") + \3)',result)
        if result!=code:f.write_text(result)
