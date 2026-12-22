import Foundation

/// Asks a home whether it answers and whether it still knows this iPhone, before the app uses it.
/// The home that the app uses now stays until this says that the new one is ready.
enum HomeCheck {
    /// Why this iPhone cannot use the home now.
    enum Problem: Equatable, Sendable {
        case offline, tailscaleOff
        /// Tailscale is signed in with an account that the home does not accept.
        case refused
        case unreachable
        /// The home needs a newer app than this one.
        case updateNeeded
    }
    enum Answer: Equatable, Sendable {
        /// `newDeviceID` is there when the home removed this iPhone before. It answers the new id
        /// as a new iPhone. The app takes that id and erases nothing.
        case ready(newDeviceID: String?, location: HomeLocation? = nil)
        case failed(Problem)
    }
    private enum Reply { case answers(HomeLocation?), removed, failed(Problem) }

    /// The home's host, with its port when the address names one.
    static func name(_ home: URL) -> String {
        guard let host = home.host() else { return home.absoluteString }
        return home.port.map { "\(host):\($0)" } ?? host
    }

    static func ask(_ home: URL, session: URLSession = .shared,
                    tunnelUp: @Sendable () -> Bool = { ConnectionTestHooks.tunnelUp ?? TailscaleTunnel.isUp() }) async -> Answer {
        guard let id = try? NativeClientIdentity.deviceID() else { return .failed(.unreachable) }
        switch await reply(from: home, id: id, session: session, tunnelUp: tunnelUp) {
        case .answers(let proof): return .ready(newDeviceID: nil, location: proof)
        case .failed(let problem): return .failed(problem)
        case .removed:
            let fresh = UUID().uuidString
            switch await reply(from: home, id: fresh, session: session, tunnelUp: tunnelUp) {
            case .answers(let proof): return .ready(newDeviceID: fresh, location: proof)
            case .failed(let problem): return .failed(problem)
            case .removed: return .failed(.unreachable)
            }
        }
    }

    /// This request goes past `APIClient`, because there the refusal of a removed iPhone starts the erase.
    private static func reply(from home: URL, id: String, session: URLSession, tunnelUp: () -> Bool) async -> Reply {
        var request = URLRequest(url: home.appending(path: "api/meta"), cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: RequestLimits.homeCheck)
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        do {
            request.setValue(try NativeClientIdentity.header(id: id), forHTTPHeaderField: "X-Panels-Client")
            let (data, response) = try await session.data(for: request, delegate: DirectRequest.shared)
            if DeviceRemoval.isRefusal(response, data: data, from: home) { return .removed }
            // Only a home that the app opens keeps this for later. Here it is one answer about one home.
            if NativeBuildGate.isRefusal(response, data: data), DeviceRemoval.answered(by: home, response: response.url) { return .failed(.updateNeeded) }
            let status = (response as? HTTPURLResponse)?.statusCode
            if status == 401 || status == 403 { return .failed(.refused) }
            if status == 200, DeviceRemoval.answered(by: home, response: response.url),
               (try? JSONSerialization.jsonObject(with: data)) is [String: Any] {
                let proof = HomeLocation.Answer.header(response)?.active(at: home)
                if home.scheme == "https", (response as? HTTPURLResponse)?.value(forHTTPHeaderField: "x-panels-server-location") != nil,
                   proof == nil { return .failed(.unreachable) }
                return .answers(proof)
            }
            return .failed(.unreachable)
        } catch {
            if [.notConnectedToInternet, .dataNotAllowed, .internationalRoamingOff].contains((error as? URLError)?.code) { return .failed(.offline) }
            return .failed(TailscaleTunnel.serves(home) && !tunnelUp() ? .tailscaleOff : .unreachable)
        }
    }
}

extension HomeCheck.Problem {
    /// What is wrong and what to do about it.
    func text(for home: URL) -> String {
        switch self {
        case .offline: "This iPhone is offline. Connect it to Wi-Fi or mobile data."
        case .tailscaleOff: "Tailscale is off on this iPhone. Turn it on, and sign in with the account on your Mac."
        case .refused: "\(HomeCheck.name(home)) did not accept this iPhone. Open Tailscale and sign in with the account on your Mac."
        case .unreachable: "\(HomeCheck.name(home)) does not answer. Check that Regular Staff runs there and that the address is right."
        case .updateNeeded: NativeBuildGate.message + "."
        }
    }
}
