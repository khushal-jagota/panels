import Foundation

/// The erase after Remove, in an order that is safe to interrupt. A marker file is written
/// first, and the home's address and the device id go next, so a kill at any point leaves an
/// app that cannot reach the home. The marker leaves only when every step succeeded; while it
/// is there, the next launch runs the whole erase again. Every step can run twice.
struct DeviceErasePlan {
    struct Step {
        let name: String
        let run: @MainActor () async throws -> Void
    }

    static let defaultMarker = URL.applicationSupportDirectory.appendingPathComponent("PanelsDeviceRemoved")
    let marker: URL
    /// The first step must forget the home's address and the device id.
    let steps: [Step]

    var pending: Bool { FileManager.default.fileExists(atPath: marker.path) }

    /// True when everything was erased. False keeps the marker for the next launch. A marker
    /// that cannot be saved is a failure too, though every step still runs, address and id first.
    func run() async -> Bool {
        var erased = true
        do {
            try FileManager.default.createDirectory(at: marker.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Data().write(to: marker, options: .atomic)
        } catch { erased = false }
        for step in steps {
            do { try await step.run() } catch { erased = false }
        }
        if erased { try? FileManager.default.removeItem(at: marker) }
        return erased && !pending
    }
}
