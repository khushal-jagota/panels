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
        # Dismiss the browser keyboard when Swift sends the responder action.
        result=result.replace('UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)', 'BrowserKeyboard.dismiss()')
        if result!=code:f.write_text(result)
        # Synthesis writes file-scope extensions for function-local payloads.
        # Move the type and extension together, using the enclosing method
        # for disambiguation when more than one method calls its body Body.
        for method,typ in [('setAgentProgramMode','Body'),('saveSkill','Edit')]:
            if 'func '+method+'(' not in result:continue
            local=re.search(r'^        struct '+typ+r': EmbeddedEncodable \{(?:[^\n]*\}|.*?\n        \})',result,re.M|re.S)
            if not local:continue
            name=method[0].upper()+method[1:]+typ
            result=result.replace(local[0],'').replace('extension APIClient.'+typ+' {','extension '+name+' {').replace(typ+'(',name+'(')
            result+='\n'+local[0].strip().replace('struct '+typ,'struct '+name)+'\n'
        if result!=code:f.write_text(result)
        # Give local response types a namespace visible to generated decoders.
        if 'extension APIClient {' in result:
            structs={}
            for m in re.finditer(r'^        struct (\w+): EmbeddedDecodable \{[^\n]*\}$',result,re.M):
                typ=m[1]
                if 'extension APIClient.'+typ+' {' not in result:continue
                if typ in structs and structs[typ]!=m[0]:continue
                structs[typ]=m[0]
            for typ,decl in structs.items():
                key=f.stem+typ
                result=result.replace(decl,'        typealias '+typ+' = APIClient.'+key)
                result+='\nextension APIClient {\n'+decl.replace('struct '+typ,'struct '+key)+'\n}\n'
                result=re.sub(r'APIClient\.'+typ+r'\b','APIClient.'+key,result)
                pat=r'extension APIClient\.'+key+r' \{.*?\n\}'
                found=re.findall(pat,result,re.S)
                if len(found)>1 and len(set(found))==1:
                    result=result.replace(found[0],'',len(found)-1)
            for typ in structs:
                for other in structs:
                    result=re.sub(r'(struct '+f.stem+typ+r': EmbeddedDecodable [^\n]*)\b'+other+r'\b',r'\1'+f.stem+other,result)
        if result!=code:f.write_text(result)
        # Web navigation needs a non-optional destination even when inactive.
        result=re.sub(r'(navigationDestination\(isPresented: .*?\) \{ )(\w+\?\.content\(\)) \}',r'\1\2 ?? AnyView(EmptyView()) }',result)
        if result!=code:f.write_text(result)
        # WebFoundation's compact formatter truncates and ignores precision.
        result=re.sub(r'([\w.]+)\.formatted\(\.number\.notation\(\.compactName\)\.precision\(\.fractionLength\(0\.\.\.1\)\)\)',r'PreviewNumber.compact(\1)',result)
        if result!=code:f.write_text(result)
        # Bridge the app's section heading and explicitly unwrap optional rows.
        result=result.replace('Section(quiet: ', 'Section(').replace('Spacer(); detail?.lineLimit(1)', 'Spacer(); if let detail { detail.lineLimit(1) }').replace('{ name; detail }','{ name; if let detail { detail } }')
        if result!=code:f.write_text(result)
