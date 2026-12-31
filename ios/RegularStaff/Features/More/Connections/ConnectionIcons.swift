import SwiftUI
import UIKit

/// The list of services and their icons. A release of the home brings both, so one read is enough
/// while the app stays on that home.
@MainActor @Observable final class ConnectionCatalog {
    private(set) var index: ConnectionServiceIndex?
    private(set) var failure: String?
    /// The sidebar card opened the page, which then lights the stopped rows once.
    var showsStopped = false
    /// GitHub did not confirm the end of a login. The row of its account is gone, so the page says it.
    var loginNotEnded = false
    private var sheets: [ColorScheme: CGImage] = [:]
    @ObservationIgnored private var icons: [String: UIImage] = [:]
    @ObservationIgnored private var reading: Task<Void, Never>?
    @ObservationIgnored private var readingSheets: Set<ColorScheme> = []
    private static let side = 48.0

    func ways(_ service: String, using client: APIClient) async throws -> [String] {
        await load(using: client)
        guard let index else { throw APIError(status: 0, message: failure ?? "Could not load the services.") }
        return index.byID[service]?.ways ?? []
    }
    func load(using client: APIClient) async {
        if index != nil { return }
        if let reading { return await reading.value }
        let task = Task {
            do {
                let list = try await client.connectionServices()
                let index = await Task.detached { ConnectionServiceIndex(list) }.value
                guard !Task.isCancelled else { return }
                self.index = index; failure = nil
            } catch { if !Task.isCancelled { failure = ServerReadFailure(error).message } }
        }
        reading = task
        await task.value
        if reading == task { reading = nil }
    }
    func reset() {
        reading?.cancel(); reading = nil
        index = nil; failure = nil; sheets = [:]; icons = [:]; readingSheets = []
    }

    func icon(_ service: String, _ scheme: ColorScheme) -> UIImage? {
        guard let place = index?.byID[service]?.icon, place.count == 2, let sheet = sheets[scheme] else { return nil }
        let key = service + (scheme == .dark ? "|dark" : "|light")
        if let icon = icons[key] { return icon }
        guard let image = sheet.cropping(to: CGRect(x: place[0], y: place[1], width: Self.side, height: Self.side)) else { return nil }
        let icon = UIImage(cgImage: image)
        icons[key] = icon
        return icon
    }
    func loadIcons(_ scheme: ColorScheme, using client: APIClient) async {
        await load(using: client)
        guard index != nil, sheets[scheme] == nil, readingSheets.insert(scheme).inserted else { return }
        defer { readingSheets.remove(scheme) }
        guard let url = try? client.url("/assets/connections/icons-\(scheme == .dark ? "dark" : "light").webp"),
              let request = try? client.request(url),
              let (data, response) = try? await client.data(for: request),
              (try? APIClient.validate(response, data: data)) != nil,
              let sheet = await Task.detached(operation: { UIImage(data: data)?.preparingForDisplay()?.cgImage }).value else { return }
        sheets[scheme] = sheet
    }
}

/// The icon of a service. A service without one shows its first letter.
struct ConnectionIcon: View {
    let service: String
    let name: String
    var size: CGFloat = 22
    @Environment(AppStore.self) private var store
    @Environment(\.colorScheme) private var scheme
    @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1

    var body: some View {
        let side = size * min(scale, 1.6)
        Group {
            if service == "imessage" {
                MemoryMacIcon(source: .imessage, size: size)
            } else if let icon = store.connectionCatalog.icon(service, scheme) {
                Image(uiImage: icon).resizable().interpolation(.high)
            } else {
                Text(name.prefix(1).uppercased()).font(.system(size: side * 0.55, weight: .bold)).foregroundStyle(RegularStaffTheme.muted)
                    .frame(width: side, height: side).background(RegularStaffTheme.Item.control)
            }
        }
        .frame(width: side, height: side)
        .clipShape(RoundedRectangle(cornerRadius: side * 0.27))
        .accessibilityHidden(true)
        .task(id: scheme) { await store.connectionCatalog.loadIcons(scheme, using: store.client) }
    }
}
