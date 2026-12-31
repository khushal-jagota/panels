import Foundation
import UniformTypeIdentifiers
import WebKit

/// Each server has its own host, so pages from different servers never share storage.
@MainActor final class ArtifactPageSource: NSObject, WKURLSchemeHandler {
    static let scheme = "panels-artifact"
    private let client: APIClient
    private let target: ArtifactTarget
    private let server: String
    private let remotePage: URL
    private var running: Set<ObjectIdentifier> = []
    /// No program asked first when the home last said so. Otherwise the agent of this copy can be one that asks.
    let isClosed: Bool
    /// The copy has no login and no way to the home. Its styles and pictures come from the copy.
    private static let closedPolicy = "default-src \(scheme): data: blob:; style-src 'unsafe-inline' \(scheme): data: blob:; script-src 'none'; connect-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'"

    init?(client: APIClient, target: ArtifactTarget, isClosed: Bool) {
        guard let remotePage = try? client.artifactURL(target) else { return nil }
        self.isClosed = isClosed; self.client = client; self.target = target; self.remotePage = remotePage
        server = LocalStore.server(client.baseURL)
    }

    var pageURL: URL {
        var parts = URLComponents(url: remotePage, resolvingAgainstBaseURL: false)!
        parts.scheme = Self.scheme; parts.port = nil
        parts.host = "s" + ArtifactCopies.hash(server).prefix(16)
        return parts.url!
    }

    func remote(_ url: URL) -> URL {
        guard url.scheme == Self.scheme, let local = URLComponents(url: url, resolvingAgainstBaseURL: false),
              var remote = URLComponents(url: client.baseURL, resolvingAgainstBaseURL: false) else { return url }
        remote.percentEncodedPath = local.percentEncodedPath
        remote.percentEncodedQuery = local.percentEncodedQuery
        remote.percentEncodedFragment = local.percentEncodedFragment
        return remote.url ?? url
    }

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        guard let url = task.request.url, (task.request.httpMethod ?? "GET") == "GET" else {
            task.didFailWithError(URLError(.notConnectedToInternet)); return
        }
        let id = ObjectIdentifier(task)
        running.insert(id)
        Task { @MainActor in
            defer { running.remove(id) }
            let data = await ArtifactCopies.shared.data(server: server, id: target.id, path: url.path)
            guard running.contains(id) else { return }
            guard let data else { task.didFailWithError(URLError(.notConnectedToInternet)); return }
            let type = UTType(filenameExtension: (url.path as NSString).pathExtension)?.preferredMIMEType ?? "application/octet-stream"
            var headers = ["Content-Type": type.hasPrefix("text/") ? type + "; charset=utf-8" : type, "Content-Length": String(data.count)]
            if isClosed { headers["Content-Security-Policy"] = Self.closedPolicy }
            task.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers)!)
            task.didReceive(data)
            task.didFinish()
        }
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {
        running.remove(ObjectIdentifier(task))
    }
}
