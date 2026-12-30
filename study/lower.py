#!/usr/bin/python3
"""Correct the web compiler's trailing-closure emission in conditional clauses."""
from pathlib import Path
import hashlib, os, re, subprocess, sys
args=sys.argv[1:]
subprocess.run([os.environ['CACHE']+'/bin/lower',*args],check=True)
if '--workspace' in args:
    tree=Path(args[args.index('--workspace')+1])/'Sources/Regular'
    cache=tree.parents[2]/'corrections'
    cache.mkdir(exist_ok=True)
    version=hashlib.sha256(Path(__file__).read_bytes()).digest()
    for f in tree.glob('*.swift'):
        if f.name=="PreviewBundle.swift": continue  # Generated base64 resources are not views.
        code=f.read_text()
        # The correction pass depends only on this script, the filename and lowered text.
        memo=cache/(hashlib.sha256(version+f.name.encode()+b"\0"+code.encode()).hexdigest()+".swift")
        if memo.exists():
            result=memo.read_text()
            if result!=code:f.write_text(result)
            continue
        result=re.sub(r'\.(allSatisfy|contains|first|last) (\{ \$0\.\w+ \})(?= else \{)',r'.\1(\2)',code)
        result=re.sub(r"@Entry var (\w+) = (false|true)\b",r"private struct Key_\1: EnvironmentKey { static let defaultValue = \2 }\n    var \1: Bool { get { self[Key_\1.self] } set { self[Key_\1.self] = newValue } }",result)
        if "let set: PictureSet" in code:
            result=result.replace("_set = StateObject(wrappedValue: set)", "self.set = set")
        result=re.sub(r"(struct \w+: UIViewRepresentable \{)(?=[^{}]*func makeCoordinator\(\) -> (\w+) \{[^{}]+\}\s+func makeUIView\(context: Context\) -> (\w+))",r"\1\n    typealias Coordinator = \2\n    typealias UIViewType = \3",result)
        # WebAssembly has no ObjC runtime. Bind a target action to its Swift method.
        result=result.replace("backgroundColor = UIColor(white:", "backgroundColor = Color(white:")
        result=re.sub(r"backgroundColor = UIColor\(([^()]+)\)",r"backgroundColor = \1",result)
        result=result.replace("@objc private func", "private func")
        result=re.sub(r"action: #selector\((\w+)\(_:\)\)",r"action: self.\1",result)
        result=re.sub(r"(struct \w+: UIViewRepresentable \{)(?=[^{}]*func makeUIView\(context: Context\) -> (\w+))",r"\1\n    typealias Coordinator = Void\n    typealias UIViewType = \2",result)
        result=re.sub(r"(struct \w+(?:<[^>]+>)?: UIViewControllerRepresentable \{)(?=[^{}]*func makeCoordinator\(\) -> (\w+))",r"\1\n    typealias Coordinator = \2",result)
        # WebFoundation places attributed text in the SwiftUI module.
        if "AttributedString" in result and "import SwiftUI" not in result:
            result="import SwiftUI\n"+result
        # Synthesis misses properties declared in a single comma-separated let.
        for typ,fields in re.findall(r"struct (\w+): EmbeddedDecodable, Sendable \{\s*let ([^{}\n]+)\s*\}",result):
            names=re.findall(r"(`?\w+`?): String\b",fields)
            if len(names)<2 or ', '.join(n+': String' for n in names)!=fields.strip():continue
            call=', '.join(f'{n}: try _embeddedField(String.self, object, "{n.strip(chr(96))}")' for n in names)
            pat=r'(extension (?:\w+\.)*'+typ+r' \{\s+public static func _embeddedDecodeJSONValue[^{}]+\{\s+guard case \.object)( = value else \{ throw EmbeddedCodableError.typeMismatch \}\s+return Self)\(\)'
            result=re.sub(pat,lambda m:m[1]+'(let object)'+m[2]+'('+call+')',result)
        # SwiftUI infers the tag from a ForEach identity. Web pickers need it explicitly.
        result=re.sub(r'(Picker\([^{}\n]+\{ ForEach\([^{}]+id: \{ \$0 \}\) \{ Text\(\$0(?:\.rawValue)?\))(?= \} \})',r'\1.tag($0)',result)
        # Preserve the type of enumerated pairs across the chart builder.
        result=re.sub(r'Chart\(Array\((\w+(?:\.\w+)*)\.enumerated\(\)\), id: \\\.offset\) \{ (\w+), (\w+) in',r'Chart(Array(\1.enumerated()), id: \.offset) { pair in\n                        let (\2, \3) = pair',result)
        # Web masks lose the alignment of a rectangular width clip.
        result=re.sub(r'\.mask\(alignment: \.(leading|trailing)\) \{ Rectangle\(\)\.frame\(width: ([^{}]+?)\) \}',r'.previewClip("\1", width: \2)',result)
        # UIKit delegates are pure Swift in the browser, without optional ObjC methods.
        result=result.replace('delegate?.textView?(', 'delegate?.textView(')
        # Escaped Swift keywords are also stored properties.
        if 'let `repeat`: Repeat' in result:
            result=result.replace('times: try _embeddedField([String].self, object, "times"))','times: try _embeddedField([String].self, object, "times"), repeat: try _embeddedField(Repeat.self, object, "repeat"))')
        # Preserve inline Text runs instead of falling back to String(describing:).
        result=re.sub(r'Text\("\\\((\w+)\)( +)\\\((Text\([^"\n]*?\))\)"\)',r'(\1 + Text("\2") + \3)',result)
        # Dismiss the browser keyboard when Swift sends the responder action.
        result=result.replace('UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)', 'BrowserKeyboard.dismiss()')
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
        # Restore the dynamic keyed edit when synthesis discarded encode(to:).
        # The field names still come from the selected version's CodingKeys.
        if "extension SaveSkillEdit {" in result:
            result=result.replace('public func _embeddedJSONValue() throws -> EmbeddedJSONValue { .object([:]) }',
                'public func _embeddedJSONValue() throws -> EmbeddedJSONValue { .object([key.rawValue: .string(text), CodingKeys.editedFrom.rawValue: .object([key.rawValue: .string(editedFrom)])]) }',1)
        # Several functions can each have a different local Response.
        # Move those declarations to the enclosing type in source order.
        # Keep each generated decoder with its own local schema.
        if 'extension APIClient' in result:
            locals_ = list(re.finditer(r'^ {8,}struct (\w+): EmbeddedDecodable(?:, Sendable)? \{[^\n]*\}$',result,re.M))
            for i,m in enumerate(locals_):
                name=m[1]
                if sum(t[1]==name for t in locals_)<2 and 'struct ' not in m[0].split('{',1)[1]: continue
                prefix='extension APIClient.'+name
                if prefix+' {' not in result:continue
                key=f.stem+name+'Local'+str(i)
                declaration=m[0].replace('struct '+name+':','struct '+key+':',1)
                result=result.replace(m[0],'        typealias '+name+' = APIClient.'+key,1)
                result=result.replace(prefix+' {','extension APIClient.'+key+' {',1)
                result=result.replace('APIClient.'+name+'.','APIClient.'+key+'.')
                result+='\nextension APIClient {\n'+declaration+'\n}\n'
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
                if any(re.search(r'\b'+t+r'\b',decl) for t in re.findall(r'fileprivate struct (\w+)',result)):
                    decl=decl.replace('struct '+typ,'fileprivate struct '+typ)
                result+='\nextension APIClient {\n'+decl.replace('struct '+typ,'struct '+key)+'\n}\n'
                result=re.sub(r'APIClient\.'+typ+r'\b','APIClient.'+key,result)
                pat=r'extension APIClient\.'+key+r' \{.*?\n\}'
                found=re.findall(pat,result,re.S)
                if len(found)>1 and len(set(found))==1:
                    result=result.replace(found[0],'',len(found)-1)
            for typ in structs:
                for other in structs:
                    result=re.sub(r'(struct '+f.stem+typ+r': EmbeddedDecodable [^\n]*)\b'+other+r'\b',r'\1'+f.stem+other,result)
        # Web navigation needs a non-optional destination even when inactive.
        result=re.sub(r'(navigationDestination\(isPresented: .*?\) \{ )(\w+\?\.content\(\)) \}',r'\1\2 ?? AnyView(EmptyView()) }',result)
        # WebFoundation's compact formatter truncates and ignores precision.
        result=re.sub(r'([\w.]+)\.formatted\(\.number\.notation\(\.compactName\)\.precision\(\.fractionLength\(0\.\.\.1\)\)\)',r'PreviewNumber.compact(\1)',result)
        # Bridge the app's section heading and explicitly unwrap optional rows.
        result=result.replace('Section(quiet: ', 'Section(').replace('Spacer(); detail?.lineLimit(1)', 'Spacer(); if let detail { detail.lineLimit(1) }').replace('{ name; detail }','{ name; if let detail { detail } }')
        # Function-local types can have different schemas with the same name.
        # Pair each one with the extension emitted in declaration order.
        if 'extension APIClient {' in result:
            for i,m in enumerate(list(re.finditer(r'^        struct (\w+): Embedded(?:Decodable|Encodable)(?:, Sendable)? \{(?:[^\n]*\}|.*?\n        \})',result,re.M|re.S))):
                typ=m[1]
                if typ in {f.stem+t for t in structs}:continue
                extension='extension APIClient.'+typ+' {'
                if extension not in result:continue
                key=f.stem+typ+str(i)
                result=result.replace(m[0],'        typealias '+typ+' = APIClient.'+key,1)
                result+='\nextension APIClient {\n'+m[0].replace('struct '+typ,'struct '+key)+'\n}\n'
                result=result.replace(extension,'extension APIClient.'+key+' {',1)
                if 'struct ' in m[0].split('{',1)[1]:
                    result=result.replace('APIClient.'+typ+'.','APIClient.'+key+'.')
        # The generated memberwise decoder loses property-wrapped collections.
        # Include them in declaration order and retain only decodable rows.
        for m in re.finditer(r'struct (\w+): Embedded(?:Codable|Decodable)[^\n]*\{(.*?)(?:\n\}|\} *\n(?=\n|struct ))',code,re.S):
            typ,fields=m.groups()
            if '@ReadableRows' not in fields:continue
            rule=r'(extension '+typ+r' \{.*?guard case .object)(?:\(let object\))?( = value else \{ throw EmbeddedCodableError.typeMismatch \}\s*return Self\()([^\n]*)(\)\n)'
            def include(match):
                args=match[3]
                for field,item in re.findall(r'@ReadableRows var (\w+): \[(\w+)\]',fields):
                    if field+':' in args:continue
                    item=typ+'.'+item if 'struct '+item+':' in fields else item
                    arg=field+': try _embeddedField(['+item+'].self, object, "'+field+'")'
                    rest=fields.split('@ReadableRows var '+field+':')[1]
                    after=next((x for x in re.findall(r'(?:let|var) (\w+):',re.sub(r'struct \w+[^{]*\{[^}]*\}', '',rest)) if x+': try _embeddedField' in args),None)
                    if after:args=args.replace(after+': try _embeddedField',arg+', '+after+': try _embeddedField')
                    else:args+=(', ' if args else '')+arg
                return match[1]+'(let object)'+match[2]+args+match[4]
            result=re.sub(rule,include,result,count=1,flags=re.S)
        # Resolve local coding extensions declared inside types other than APIClient.
        for m in re.finditer(r'^        +struct (\w+): Embedded(?:Decodable|Encodable)(?:, Sendable)? \{[^\n]*\}$',result,re.M):
            typ=m[1]
            ext=re.search(r'extension (\w+)\.'+typ+r' \{',result)
            if not ext or ext[1]=='APIClient':continue
            key=f.stem+typ
            result=result.replace(m[0],'        typealias '+typ+' = '+key).replace(ext[0],'extension '+key+' {')
            result=result.replace(ext[1]+'.'+typ+'.',key+'.')
            result+='\n'+m[0].strip().replace('struct '+typ,'struct '+key)+'\n'
        if 'var lead: AnyView?' in result:result=result.replace('            lead\n','            if let lead { lead }\n')
        if 'struct Counts: EmbeddedDecodable' in result and 'let quarter' not in result:
            args=', '.join(f'{name}: try _embeddedField(Double.self, object, "{name}")' for name in ['day','week','month','quarter'])
            result=re.sub(r'(extension MemoryTokens.Counts \{[^}]*?case .object)( = value else \{ throw EmbeddedCodableError.typeMismatch \}\s*return Self\()\)',r'\1(let object)\2'+args+')',result)
        if 'let `private`: Bool' in result:
            result=result.replace('channelId: try _embeddedField(String.self, object, "channelId"), name: try _embeddedField(String.self, object, "name"), chosen:', 'channelId: try _embeddedField(String.self, object, "channelId"), name: try _embeddedField(String.self, object, "name"), private: try _embeddedField(Bool.self, object, "private"), chosen:')
        result=result.replace("_model = StateObject(wrappedValue: model); _speech = StateObject(wrappedValue: speech)", "self.model=model; self.speech=speech")
        result=result.replace('Text(Image(systemName: "chevron.right"))','Text("›")').replace('Text(Image(systemName: chatOpen ? "chevron.down" : "chevron.up"))','Text(chatOpen ? "⌄" : "⌃")')
        result=result.replace('action: #selector(Coordinator.tapped)','action: coordinator.tapped').replace('selector: #selector(stepReturn)','selector: self.stepReturn').replace('@objc func ','func ')
        if 'UIViewRepresentable where' in result:
            result=re.sub(r'(struct [^\n]+: UIViewRepresentable where [^\n]+ \{)(?=[\s\S]*?func makeUIView\(context: Context\) -> (\w+))',r'\1\n    typealias UIViewType = \2',result)
        # A view modifier with both a state property and a conditional around
        # its content gives SwiftUIWeb a new subtree when geometry arrives.
        # Keep the content mounted. Measure the same rectangle behind it.
        if 'private struct HoldsPagePlace: ViewModifier' in result:
            i=result.index("private struct HoldsPagePlace: ViewModifier")
            j=result.index("\n}",i)
            view=result[i:j].replace("HoldsPagePlace: ViewModifier {","HoldsPagePlace: View {\n    func _installState() { _id._install() }")
            view=view.replace("func body(content: Content) -> some View","var body: some View")
            view=view.replace("if let place {\n            content","if let place {\n            Color.clear").replace("} else { content }","}")
            result=(result[:i]+view+result[j:]).replace("modifier(HoldsPagePlace())","background { HoldsPagePlace() }")
        # The lowerer misses a nullable observed field with a didSet and no
        # initializer. Keep both the observer and the native invalidation.
        if 'class ConversationRowViewport {' in result:
            result=result.replace("    var visible: CGRect? { didSet","    @Published(memberID: 795) var visible: CGRect? = nil { didSet")
        # Give the browser task host a scalar key for composite Hashable
        # requests. The task still gets the original request and layout.
        if 'FocusReplyLayouts.Request(' in result:
            result=result.replace(".task(id: request) {",".task(id: request.hashValue) {")
        # Restore weak reference semantics. A generated Published setter here
        # invalidates the enclosing view even when it only asks for a resource.
        result=re.sub(r'@Published\(memberID: \d+\) private var owner: ResourceOwner\? = nil', 'private weak var owner: ResourceOwner?',result)
        result=result.replace('private var pages: ChatPages?', 'private weak var pages: ChatPages?')
        result=result.replace('    var reviewComposer: ComposerDraft?', '    weak var reviewComposer: ComposerDraft?')
        # Keep subclassing and weak-self patterns lost during lowering. The app always supplies its store.
        if "class ConversationThreadListLayout:" in result:
            result=result.replace("[self]","[weak self]")
            result=re.sub(r"(\[weak self\][^\n{]*? in\s+)self\.",r"\1self?.",result)
        result=result.replace('final class UICollectionView:UIScrollView','class UICollectionView:UIScrollView')
        result=result.replace('Task { [self] in if let self {','Task { [weak self] in if let self {')
        result=result.replace('@Environment(AppStore.self) private var store: AppStore?', '@Environment(AppStore.self) private var store')
        result=result.replace('earlierAskRead = Task { [self] in','earlierAskRead = Task { [weak self] in')
        # WebFoundation has no NSString regular-expression options.
        result=re.sub(r'line\.range\(of: #"(.*?)"#, options: (\.regularExpression|\[\.regularExpression, \.caseInsensitive\])\) != nil',lambda m:'line.firstMatch(of: #/'+('(?i)' if 'caseInsensitive' in m[2] else '')+m[1]+'/#) != nil',result)
        # Web AttributedSubstring exposes attributes directly.
        result=result.replace('text[run.range].swiftUI.', 'text[run.range].')
        if 'struct CardPartView:' in result:result='import UIKit\n'+result
        if 'class SealedFrame {' in result:
            # Fields with observers also invalidate the enclosing view.
            result=result.replace("    private(set) var isShown: Bool { didSet","    @Published(memberID: 796) private(set) var isShown: Bool = false { didSet")
            result=result.replace('view === self.webView { answered = true }','view === self.webView { self.answered = true }')
            result=result.replace('                answersKind = (kind as? String)', '                self.answersKind = (kind as? String)')
        # WASI has no ObjC selectors. Bind target actions directly.
        result=re.sub(r'target: context.coordinator, action: #selector\(Coordinator\.(\w+)\(_:\)\)',r'target: context.coordinator, action: context.coordinator.\1',result)
        result=result.replace('action: #selector(outsideTap)', 'action: { [weak self] _ in self?.outsideTap() }')
        result=result.replace('final class Coordinator: NSObject, UIGestureRecognizerDelegate {\n        var clear:', '@MainActor final class Coordinator: NSObject, UIGestureRecognizerDelegate {\n        var clear:')

        result=result.replace("#selector(interaction.longPress(_:))","{ [weak interaction] in interaction?.longPress($0) }").replace("#selector(copy(_:))", 'Selector.copy')
        result=re.sub(r'(?m)^([ ]*)@Entry var (\w+): ([\w.]+\?)$', r'\1private struct _BrowserKey_\2: EnvironmentKey { static var defaultValue: \3 { nil } }\n\1var \2: \3 { get { self[_BrowserKey_\2.self] } set { self[_BrowserKey_\2.self] = newValue } }',result)
        result=result.replace('onOffset={ [self] in if let self','onOffset={ [weak self] in if let self')
        result=result.replace('func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch:', '@MainActor func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch:')
        result=result.replace('connection.replaceSocket = { [self] in','connection.replaceSocket = { [weak self] in').replace('guard let live = self.live else','guard let live = self?.live else')
        result=result.replace('let task = Task { [self] in\n            let encoded =','let task = Task { [weak self] in\n            let encoded =')
        result=result.replace('guard let path = self.path else', 'guard let path = Optional(self.path) else')
        result=result.replace('@Entry var openRoute = OpenRouteAction { _ in }','@Entry var openRoute: OpenRouteAction = OpenRouteAction { _ in }').replace('@Entry var closeArtifacts = CloseArtifactsAction {}','@Entry var closeArtifacts: CloseArtifactsAction = CloseArtifactsAction {}')
        for action in ['openRoute','closeArtifacts']:
            result=re.sub(r'@Entry var '+action+r': (\w+) = (.*)',r'private struct _Key_'+action+r': EnvironmentKey { static var defaultValue: \1 { \2 } }\n    var '+action+r': \1 { get { self[_Key_'+action+r'.self] } set { self[_Key_'+action+r'.self]=newValue } }',result)
        result=result.replace('#selector(clearImages)', '{ [weak self] in self?.clearImages() }')
        result=result.replace('if let store { ServerConnectionBanner(', 'if let store = Optional(store) { ServerConnectionBanner(')
        # An optional image in a builder only renders when the image exists.
        for name in re.findall(r"static let (\w+) = UIImage\(systemName:[^\n]+\.map \{ Image\(",result):
            result=re.sub(r"(?m)^( +)Self\."+name+r"$",r"\1if let image = Self."+name+" { image }",result)
        # Keep a hand-written nested decoder when synthesis emits a second one.
        for name in re.findall(r"extension ([\w.]+) \{\s+(?://[^\n]*\n\s*)*(?:private enum [^\n]+\n\s*)?init\(from decoder: EmbeddedDecoder\)",result):
            result=re.sub(r"(extension "+re.escape(name)+r" \{\s+(?:public func _embeddedJSONValue[^\n]+\n  )?public static func _embeddedDecodeJSONValue[^\n]*\n(?:  [^\n]+\n)+?)  public init\(from decoder: EmbeddedDecoder\) throws [^\n]+",r"\1",result)
        # Nested comparison extensions inherit the enclosing type's access.
        result=re.sub(r"(?m)^extension (\w+)\.(\w+) \{(?=\n  static var _comparesInputs)",r"fileprivate extension \1.\2 {",result)
        if 'struct AvatarColour:' in result:
            result=result.replace('try String(from: decoder)','try decoder.singleValueContainer().decode(String.self)')
            for field in ('avatar','avatarDefault'):
                anchor='try _embeddedField(Avatar.self, object, "'+field+'"))'
                additions=', colour: try _embeddedField(String.self, object, "colour")'
                if field=='avatarDefault':additions+=', colourDefault: try _embeddedField(String.self, object, "colourDefault")'
                result=result.replace(anchor,anchor[:-1]+additions+')')
        # WebFoundation lacks the Foundation regex compare option. Use Swift Regex.
        result=re.sub(r'html\.prefix\(20_000\)\.range\(of: #"(.*?)"#, options: \[\.regularExpression, \.caseInsensitive\]\) != nil',r'html.prefix(20_000).firstMatch(of: #\x2f(?i)\1\x2f#) != nil'.replace(r'\x2f','/'),result)
        if 'struct SealedHTMLView<' in result:
            # Older WebKit hosts report only the beginning of a touch.
            result=result.replace('touched: frame.touchBegan)', 'touched: { if $0 { frame.touchBegan() } })')
            # UIKit's reading offset and WKWebView hosting belong to the browser bridge.
            i=result.index('class ReadingPlaceView: UIView')
            j=result.index('extension SealedPage {',i)
            result=result[:i]+'class ReadingPlaceView: UIView { func noteReadingPlace(next: CGFloat) {} }\n'+result[j:]
            result=result.replace('import UIKit.UIGestureRecognizerSubclass','import UIKit')
            result=re.sub(r'(?m)^\s*try! String\(contentsOf: Bundle.main.url.*$',r'        PreviewBundle.resource(name, kind)',result)
            # Older revisions turn a light Swift color back into a CSS string via UIColor.
            # SwiftUIWeb exposes this conversion on ShapeStyle.
            result=re.sub(r'        let traits = UITraitCollection\(userInterfaceStyle:[^\n]+\n        func css\(_ color: Color\) -> String \{[^{}]*?\n        \}',
                          '        func css(_ color: Color) -> String { color._swiftUIWebCSSValue }',result)
            # Give the constraint solver smaller expressions without dropping any modifiers.
            for anchor, name in [('        .task(id: "', 'pageContent'),
                                 ('        .asksToOpen(Binding(', 'loadingPage'),
                                 ('        .onChange(of: answersScope', 'preparedPage'),
                                 ('        .fullScreenCover(', 'trackedPage')]:
                begin=result.index('    var body: some View {')
                end=result.index(anchor,begin)
                value=result[begin:end].replace('    var body:', '    private var '+name+':',1)
                result=result[:begin]+value+'    }\n    var body: some View {\n        '+name+'\n'+result[end:]
            result=result.replace('answersScope != nil { pageReply }', 'answersScope != nil, let pageReply { pageReply }')
        result=re.sub(r'(?m)^import Security$', '// Offline Security API in BrowserPlatform', result)
        result=re.sub(r'(?m)^import CryptoKit$', '// SHA256 from the browser digest adapter',result)
        result=re.sub(r'(?m)^import AVFoundation$', 'import SwiftUIWebAVFoundation',result)
        # SwiftUIWeb emits conformance extensions for local payloads at type scope.
        for item in re.finditer(r'(?m)^([ ]{12,})struct (\w+): EmbeddedDecodable \{\n([^{}]+?)\n\1\}',result):
            match=re.search(r'(?m)^extension (\w+)\.'+item[2]+r' \{',result)
            if match:
                result=result.replace(item[0],'')+'\nextension '+match[1]+' {\n'+item[0]+'\n}\n'
        # If the web decoder already calls the author's initializer, the
        # extra object initializer cannot reconstruct derived let properties.
        result=re.sub(r'  fileprivate init\(_embeddedObject object: \[String: EmbeddedJSONValue\]\) throws \{\n(?:    self\.[^\n]+\n)+  \}\n(?=  public static func _embeddedDecodeJSONValue[^\n]*try Self\(from: EmbeddedDecoder\(value\)\))','',result)
        result=re.sub(r'(struct \w+: UIViewControllerRepresentable \{)(?=[^{}]*func makeUIViewController\(context: Context\) -> (\w+) \{)',r'\1\n    typealias Coordinator = Void\n    typealias UIViewControllerType = \2',result)
        result=result.replace('extension Section where Parent ==', 'extension Section where Header ==')
        result=result.replace('    typealias Coordinator = Coordinator\n','')
        if "UIViewControllerRepresentable {" in result:
            for decl in re.finditer(r'(?m)^((?:private )?struct \w+[^\n]*: UIViewControllerRepresentable \{)([\s\S]*?)^\}',result):
                text=decl[2]
                match=re.search(r'func makeUIViewController\(context: Context\) -> (\w+)',text)
                if match and 'typealias UIViewControllerType' not in text:
                    names='\n    typealias UIViewControllerType = '+match[1]
                    if 'func makeCoordinator(' not in text:names+='\n    typealias Coordinator = Void'
                    result=result.replace(decl[1],decl[1]+names)
            result=result.replace('    typealias Coordinator = Void\n    typealias UIViewControllerType = DataScannerViewController','    typealias UIViewControllerType = DataScannerViewController')
        result=result.replace('struct RingRefreshControl: UIViewRepresentable {','struct RingRefreshControl: UIViewRepresentable {\n    typealias UIViewType = RefreshIndicatorInstaller\n    typealias Coordinator = Void')
        result=result.replace('#selector(Coordinator.refresh(_:))','context.coordinator.refresh').replace('#selector(Coordinator.swipedFromEdge(_:))','context.coordinator.swipedFromEdge')
        result=result.replace("view === self.webView { self.canGo", "let self, view === self.webView { self.canGo")
        result=result.replace("if hasForm, case .agent? = answersGo { pageReply }","if hasForm, case .agent? = answersGo, let pageReply { pageReply }")
        result=result.replace("[self = Optional(self), view = Optional(view)] in if let view, let self,", "[weak self, weak view] in if let view, let self,")
        if "struct SharePortrait:" in result:result=result.replace("#if os(iOS)", "#if os(iOS) || os(WASI)")
        result=result.replace("@ViewBuilder buttons: () -> some View","@ViewBuilder buttons: @escaping () -> some View")
        # WebAssembly cannot register an iOS application delegate. Its app
        # entry point is the browser. The notification controller still runs.
        result=result.replace("#if canImport(UIKit)\nfinal class RegularStaffNotificationDelegate", "#if os(iOS) && canImport(UIKit)\nfinal class RegularStaffNotificationDelegate")
        # Set the test connection state in the same file as its private
        # setter. There is no navigation socket in this offline fixture.
        if 'final class AppStore {' in result and 'var viewState = ViewState.opening' in result:
            result += "\nextension AppStore { func previewConnected() async { viewState = .current; await readView(from: client) } }\n"
        # DOMViewRepresentable is the framework's bridge for bitmap drawing.
        result=result.replace('Image(decorative: ', 'BrowserBitmap(decorative: ')
        result=result.replace('import PhotosUI','import SwiftUIWebPhotosUI')
        result=result.replace('import CoreGraphics','import SwiftUI')
        result=re.sub(r'^import (os|ObjectiveC|Network|CoreImage|CoreTransferable|VisionKit|QuickLook|Intents)$', '// Browser platform adapters',result,flags=re.M)
        if 'NSMutableString(string:' in result:
            for name in re.findall(r'(\w+) = NSMutableString\(string:',result):
                result=result.replace(name+' as String',name+'.string')
        if 'proof.number' in result and 'var left: [String: Int]?' in result:
            result=result.replace('left: [String: Int]?', 'left: [String: Int64]?').replace('Optional<[String: Int]>.self, object, "left"', 'Optional<[String: Int64]>.self, object, "left"')
        result=re.sub(r'Task \{ \[self\] in(?=[^\n]*\n[^\n]*\n\s*guard let self,)', 'Task { [weak self] in',result)
        # WebFoundation uses a value for the configuration. Route every URLSession
        # operation into the local transport. It cannot reach the real home.
        result=result.replace('let configuration = URLSessionConfiguration.default','var configuration = URLSessionConfiguration.default')
        for operation in ['data','download','upload','bytes','webSocketTask']:
            result=result.replace('session.'+operation+'(for:', 'session.offline'+operation.capitalize()+'(for:')
        result=result.replace('session.webSocketTask(with:', 'session.offlineWebSocket(with:').replace('let task: URLSessionWebSocketTask','let task: OfflineWebSocket')
        result=result.replace("URLSession.shared.data(for:", "URLSession.shared.offlineData(for:")
        result=result.replace("entry.restoring = Task { [self] in", "entry.restoring = Task { [weak self] in")
        result=result.replace("entry.fallback = Task { [self] in", "entry.fallback = Task { [weak self] in").replace("if let clock = self.fallbackClock", "if let clock = self?.fallbackClock")
        # Preserve visibility of generated local decoders.
        result=re.sub(r'(extension \w+ \{\n)  fileprivate static func _embeddedDecodeJSONValue',r'\1  static func _embeddedDecodeJSONValue',result)
        result=result.replace('frame.onAnswers = { [self] in self.sendPress()', 'frame.onAnswers = { [weak self] in self?.sendPress()')
        result=result.replace('frame.onShown = { [self] in self.follow()', 'frame.onShown = { [weak self] in self?.follow()')
        result=result.replace('fileprivate struct AnyDetail:', 'struct AnyDetail:')
        # Evaluate actor-isolated default values inside their actor.
        result=result.replace("init(composer: ComposerDraft = ComposerDraft(), savedWork:", "init(composer supplied: ComposerDraft? = nil, savedWork:").replace("self.composer = composer\n        self.savedWork = savedWork", "let composer = supplied ?? ComposerDraft()\n        self.composer = composer\n        self.savedWork = savedWork")
        result=result.replace('reads: ReviewMessageReads = ReviewMessageReads()) async {','reads given: ReviewMessageReads? = nil) async {\n        let reads = given ?? ReviewMessageReads()')
        if 'import SwiftData' in result:
            result=result.replace('import SwiftData','// In-memory browser store')
            result=re.sub(r'@Attribute\([^)]*\) |@Model ', '',result)
            result=result.replace('#Predicate', 'Predicate')
            result=re.sub(r'^\s*#Index[^\n]*', '',result,flags=re.M)
            if 'PersistentModel' in result:
                result=re.sub(r'@Published\(memberID: \d+\) ', '', result)
                result=re.sub(r'_([A-Za-z0-9]+) = Published\(wrappedValue: (.*?), memberID: \d+\)',r'self.\1 = \2',result)
        result=re.sub(r'\[self\](?=[^\n]*\n(?:[^\n]*\n){0,2}[^\n]*\b(?:guard|if)[^\n]*let self\b)', '[weak self]',result)
        result=result.replace('skipStores: @escaping (AppStore,','skipStores: @escaping @MainActor (AppStore,').replace('let skipStores: (AppStore,','let skipStores: @MainActor (AppStore,')
        result=result.replace('import ImageIO','// Image identification uses the browser adapter')
        result=re.sub(r'Task \{ \[self\] in(?=(?:(?!\n        \}).){0,360}?guard let self\b)', 'Task { [weak self] in',result,flags=re.S)
        # Reuse the custom encoder's row expression, which the embedded
        # synthesizer dropped together with the original encode method.
        if 'extension ReviewSkipList {' in result:
            original=(Path(args[args.index('--root')+1])/'Sources/Regular'/f.name).read_text()
            rows=re.search(r'(let rows = keys\.map \{ key in.*?\n        \})\n        try c.encode\(rows, forKey: \.entries\)',original,re.S)
            if rows:
                result=result.replace('{ .object(["entries": try self.entries._embeddedJSONValue()]) }','{\n        '+rows[1]+'\n        return .object(["entries": try rows._embeddedJSONValue()])\n    }')
            result=re.sub(r'extension ReviewSkipList \{\n  fileprivate enum CodingKeys:[^\n]*\n\}', '',result)
        # WebFoundation does not supply the Objective-C error bridge. Without it
        # the type check passes but the Swift backend aborts when emitting SIL.
        result=re.sub(r'\b(\w+) as NSError\b',r'browserNSError(\1)',result)
        # JS-safe counters need 53 bits. Int is only 32 bits on this target.
        if '9_007_199_254_740_991' in result:
            result=re.sub(r'\b((?:move_)?number: (?:try _embeddedField\()?)Int\b',r'\1Int64',result)
        result=result.replace('Swift.EmbeddedEncodable','Swift.Encodable')
        result=result.replace('let config = URLSessionConfiguration.ephemeral', 'var config = URLSessionConfiguration.ephemeral')
        # SwiftUIWeb erases ViewModifier.Content. For a plain chain on content,
        # keep the concrete child type across the call. Otherwise nested views
        # can lose onAppear and state changes, e.g. photos and the reply draft.
        # Keep the protocol entry point and the app's original expression.
        chain = re.compile(
            r'struct (\w+): ViewModifier \{\n(?:    @Environment\([^\n]+\n)*'
            r'    func body\(content: Content\) -> some View \{\n'
            r'        content\.[^{}\n]+(?:\n +\.[^{}\n]+)*\n    \}\n\}')
        for match in list(chain.finditer(result)):
            name = match[1]
            call = '{ modifier(' + name + '()) }'
            if call not in result: continue
            signature = 'func body(content: Content) -> some View {'
            method = signature + ' _typedBody(content: content) }\n' + \
                     '    func _typedBody<V: View>(content: V) -> some View {'
            result = result.replace(match[0], match[0].replace(signature, method))
            result = result.replace(call, '{ ' + name + '()._typedBody(content: self) }')
        if result!=code:f.write_text(result)
        tmp=memo.with_suffix('.next')
        tmp.write_text(result)
        tmp.replace(memo)
