import Foundation

/// A button that a Manager saved on its page. The app only names it. The home reads what it does.
struct SavedButton: Equatable, Sendable {
    let name: String
    let label: String
    /// What the person types first.
    let ask: String?
    /// A question before a serious step.
    let confirm: String?
    /// The word on the button of the box.
    let go: String
    /// The saved button as the app got it. The home refuses a press if it changed.
    let saved: PageJSON
    private var step: PageJSON { saved["do"] }

    init(_ saved: PageJSON) {
        self.saved = saved
        name = saved["name"].text; label = saved["label"].text
        ask = saved["ask"].string; confirm = saved["confirm"].string
        go = saved["box_button"].string ?? (saved["do"].kind == "create_ticket" ? "Create" : "Send")
    }

    var question: String? {
        confirm ?? (ask == nil ? label.replacing(/(?:…|\.{3})\s*$/, with: "").replacing(/\?$/, with: "") + "?" : nil)
    }

    /// All that a press sends, with the answer in its place, as `sentLines` on the web.
    func sends(_ answer: String) -> [ConnectionRequestData.Field] {
        guard case .object(var all) = step else { return [] }
        let kind = all.removeValue(forKey: "kind"), ticket = all.removeValue(forKey: "ticket")
        if kind?.string == "send_message" { all["message"] = .string("\(all.removeValue(forKey: "text")?.text ?? "")\n\n(Button: \(label))") }
        if case .object(let ticket) = ticket { all.merge(ticket) { step, _ in step } }
        func filled(_ value: PageJSON) -> PageJSON {
            switch value {
            case .string(let text): .string(text.replacing("{answer}", with: answer.isEmpty ? "…" : answer))
            case .array(let list): .array(list.map(filled))
            case .object(let object): .object(object.mapValues(filled))
            default: value
            }
        }
        return ConnectionRequestData(input: (try? JSONEncoder().encode(filled(.object(all)))).map { String(decoding: $0, as: UTF8.self) }).fields
    }

    /// The saved action that a press in HTML names, if its button shows the saved words.
    static func pressed(_ press: SealedPage.Act, in saved: [SavedButton]) -> SavedButton? {
        guard let action = saved.first(where: { $0.name == press.name }), plain(press.words).contains(plain(action.label)) else { return nil }
        return action
    }
    private static func plain(_ text: String) -> String {
        text.replacing(/…|\.{3}/, with: "").split(whereSeparator: \.isWhitespace).joined(separator: " ").lowercased()
    }
}

/// What a press did, in the words that the person sees.
struct PressAnswer: Decodable, Equatable, Sendable {
    let done: String
    let what: String
    var opensChat: Bool?
}

struct PressBody: Encodable, Equatable, Sendable {
    let pressId: String
    let answer: String
    /// The button that the person saw.
    let action: PageJSON
}
