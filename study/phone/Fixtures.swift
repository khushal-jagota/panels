import SwiftUI
import Foundation

struct SettingsWorker: Identifiable {
    let label: String
    let stages: [String]
    let words: SettingsModelWords
    var workerType: String { label }
    var id: String { label }

    static let samples = [
        SettingsWorker(label: "Writing", stages: ["Brief", "Draft", "Publish"], words: SettingsModelWords(model: "Ember", effort: "high")),
        SettingsWorker(label: "Research", stages: ["Brief", "Findings"], words: SettingsModelWords(model: "Cedar", effort: nil)),
        SettingsWorker(label: "Design", stages: ["Brief", "Sketch", "Test", "Deliver"], words: SettingsModelWords(model: "Birch", effort: nil))
    ]
}

struct TypeDetail: View {
    let name: String
    var body: some View {
        List {
            if let worker = SettingsWorker.samples.first(where: { $0.label == name }) {
                Section { SettingsModelValue(words: worker.words) }
                Section("Stages") {
                    ForEach(worker.stages, id: \.self) { stage in Text(stage) }
                }
            }
        }.regularStaffNavigationTitle(name).regularStaffScreen()
    }
}

struct ReviewUnreadMessage: Identifiable {
    let sequence: Int
    let text: String
    var id: Int { sequence }
}

final class ReviewMessageDecision: ObservableObject {
    let messages = [ReviewUnreadMessage(sequence: 1, text: "The lake poster is ready. Does the sky need more color?")]
    @Published var draft = ""
    @Published var result = ""
    var holdsDraft: Bool { !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    func finish(_ line: String) {
        result = line
        if line != "Skipped" { draft = "" }
    }
}

struct ReviewSample: View {
    @StateObject private var decision = ReviewMessageDecision()
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Text("Lake poster").font(.title2)
                if decision.result.isEmpty {
                    ReviewMessageCard(decision: decision)
                } else {
                    Text(decision.result)
                    Button("Return to card") { decision.result = "" }
                }
            }.padding(20)
        }.regularStaffNavigationTitle("Review").regularStaffScreen()
    }
}

struct ReviewMessageContent: View {
    let message: ReviewUnreadMessage
    @State private var enlarged = false
    var body: some View {
        VStack(alignment: .leading, spacing: RegularStaffTheme.Space.md) {
            Text(message.text).font(.system(size: 15))
            Button { enlarged.toggle() } label: {
                ZStack {
                    Color(red: 0.99, green: 0.79, blue: 0.58)
                    Circle().fill(Color.yellow).frame(width: 62, height: 62).offset(x: 42, y: -25)
                    Ellipse().fill(Color(red: 0.16, green: 0.43, blue: 0.44))
                        .frame(width: 420, height: 160).offset(x: -90, y: 80)
                    Ellipse().fill(Color(red: 0.09, green: 0.25, blue: 0.34))
                        .frame(width: 400, height: 140).offset(x: 110, y: 96)
                    VStack { Spacer(); Color(red: 0.34, green: 0.62, blue: 0.7).frame(height: 40) }
                }.frame(width: enlarged ? 276 : 205, height: enlarged ? 198 : 154)
                    .clipShape(RoundedRectangle(cornerRadius: 12))
            }.buttonStyle(.plain).accessibilityLabel("Lake poster")
        }
    }
}

extension RegularStaffTheme {
    static let ink = Color.white
    static let accent = Color(red: 71/255, green: 97/255, blue: 160/255)
    enum Web {
        static let strong = RegularStaffTheme.text
        static let button = Color(red: 236/255, green: 231/255, blue: 222/255)
        static let cardFill = RegularStaffTheme.raised
        static let cardRadius: CGFloat = 12
    }
    enum Radius { static let lg: CGFloat = 12 }
}
extension View {
    func regularStaffCard(_ fill: Color, radius: CGFloat) -> some View {
        background(fill, in: RoundedRectangle(cornerRadius: radius))
    }
}
