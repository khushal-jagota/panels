import Foundation
import os
#if canImport(UIKit)
import SwiftUI
import UIKit
#endif
import XCTest
@testable import Panels

@MainActor final class ResourceRefreshTests: XCTestCase {
    /// Existing refresh tests classify errors but do not prove delayed admission.
    /// This clock-driven check replaces wall-clock waits for each failure class.
    func testConnectionCoverRequiresSustainedRepeatedFailures() {
        var single = ServerConnectionEvidence()
        single.fail(.unreachable, started: 0, now: 0)
        single.evaluate(now: 20)
        XCTAssertFalse(single.isCovered, "One refusal cannot establish a complete outage")
        var evidence = ServerConnectionEvidence()
        evidence.fail(.unreachable, started: 0, now: 0)
        evidence.fail(.unreachable, started: 1, now: 1)
        XCTAssertEqual(evidence.deadline, 5)
        evidence.evaluate(now: 4.99)
        XCTAssertFalse(evidence.isCovered)
        evidence.evaluate(now: 5)
        XCTAssertTrue(evidence.isCovered)
        // "Tailscale is off" covers the app, so it keeps its longer time, also when Tailscale
        // goes off after the home was named.
        evidence.fail(.unreachable, started: 6, now: 6, tunnelMissing: true)
        XCTAssertFalse(evidence.isCovered)
        XCTAssertEqual(evidence.deadline, 8)
        evidence.evaluate(now: 8)
        XCTAssertTrue(evidence.isCovered)
        evidence.continueOffline()
        evidence.pause()
        XCTAssertFalse(evidence.isCovered, "Continue offline lasts through a background return")
        evidence.answered()
        evidence.fail(.unreachable, started: 30, now: 30)
        evidence.fail(.unreachable, started: 31, now: 31)
        evidence.evaluate(now: 38)
        XCTAssertTrue(evidence.isCovered, "Actual contact resets the offline choice for the next outage")

        evidence.answered()
        evidence.fail(.uncertain, started: 0, now: 10)
        evidence.fail(.uncertain, started: 15, now: 25)
        evidence.evaluate(now: 60)
        XCTAssertFalse(evidence.isCovered, "Two timeouts stay quiet regardless of elapsed time")
        evidence.fail(.uncertain, started: 30, now: 40)
        evidence.evaluate(now: 44.99)
        XCTAssertFalse(evidence.isCovered)
        evidence.evaluate(now: 45)
        XCTAssertTrue(evidence.isCovered)
        evidence.answered()
        evidence.fail(.unreachable, started: 50, now: 50)
        evidence.pause()
        evidence.fail(.unreachable, started: 100, now: 100)
        evidence.evaluate(now: 108)
        XCTAssertFalse(evidence.isCovered, "Background time cannot join separate short drops")
    }

    /// Risk: the wrong reason. A LAN or test server, a phone with no network, or a carrier's
    /// 100.64/10 cellular address must never show "Tailscale is off", which covers the app.
    /// The admission timing above is unchanged; this proves only which reason it names.
    func testConnectionLossNamesTheReasonThePhoneCanSee() throws {
        for (interface, address, expected) in [
            ("utun4", [100, 101, 7, 9], true), ("utun0", [100, 64, 0, 1], true), ("utun2", [100, 127, 255, 254], true),
            ("pdp_ip0", [100, 101, 7, 9], false), ("utun4", [100, 128, 0, 1], false), ("utun4", [100, 63, 255, 255], false),
            ("utun4", [0xFD, 0x7A, 0x11, 0x5C, 0xA1, 0xE0] + Array(repeating: 1, count: 10), true),
            ("utun4", [0xFE, 0x80] + Array(repeating: 0, count: 14), false),
        ] as [(String, [UInt8], Bool)] {
            XCTAssertEqual(TailscaleTunnel.isTailscaleAddress(interface: interface, address: address), expected, "\(interface) \(address)")
        }
        for (address, expected) in [
            ("https://home.example-tailnet.ts.net", true), ("https://HOME.Example-Tailnet.TS.NET", true),
            ("https://home.example-tailnet.ts.net.", true), ("https://HOME.example-tailnet.ts.NET.:443/", true),
            ("http://127.0.0.1:8080", false), ("https://ts.net.example.com", false), ("https://home.local", false),
        ] {
            XCTAssertEqual(TailscaleTunnel.serves(URL(string: address)!), expected, address)
        }

        var time: TimeInterval = 0
        var tunnel = false
        func outage(_ url: URL) throws -> ServerConnection {
            let connection = ServerConnection(server: url, now: { time }, tunnelUp: { tunnel })
            connection.begin()
            time = 0
            connection.failed(URLError(.cannotFindHost), attempt: try XCTUnwrap(connection.attempt(server: url)))
            time = 8
            connection.failed(URLError(.cannotFindHost), attempt: try XCTUnwrap(connection.attempt(server: url)))
            return connection
        }
        let tailnet = URL(string: "https://home.example-tailnet.ts.net.")!
        let connection = try outage(tailnet)
        XCTAssertEqual(connection.loss, .tailscaleOff, "A trailing dot is still a Tailscale home")
        XCTAssertTrue(connection.isCovered)
        connection.networkAvailable = false
        XCTAssertEqual(connection.loss, .offline, "No network wins over a missing tunnel")
        XCTAssertFalse(connection.isCovered)
        connection.networkAvailable = true
        XCTAssertEqual(connection.loss, .tailscaleOff, "A network flap keeps a confirmed outage")
        connection.continueOffline()
        XCTAssertFalse(connection.isCovered, "Continue offline puts the Tailscale screen away")
        tunnel = true
        connection.failed(URLError(.timedOut), attempt: try XCTUnwrap(connection.attempt(server: tailnet)))
        XCTAssertEqual(connection.loss, .homeUnreachable, "With the tunnel back, the home itself does not answer")
        connection.answered(try XCTUnwrap(connection.attempt(server: tailnet)))
        XCTAssertNil(connection.loss)

        tunnel = false
        XCTAssertEqual(try outage(URL(string: "http://127.0.0.1:8080")!).loss, .homeUnreachable,
                       "A server outside Tailscale never needs the tunnel")
        let quiet = ServerConnection(server: tailnet, now: { time }, tunnelUp: { tunnel })
        quiet.networkAvailable = false
        XCTAssertEqual(quiet.loss, .offline, "No network needs no failure rule")

        // Failures while the phone has no network say nothing about the home.
        let train = URL(string: "http://127.0.0.1:8080")!
        let away = ServerConnection(server: train, now: { time }, tunnelUp: { tunnel })
        away.begin()
        time = 0
        away.networkAvailable = false
        away.failed(URLError(.notConnectedToInternet), attempt: try XCTUnwrap(away.attempt(server: train)))
        time = 8
        away.failed(URLError(.notConnectedToInternet), attempt: try XCTUnwrap(away.attempt(server: train)))
        away.networkAvailable = true
        XCTAssertNil(away.loss, "A returning network reads as back online, not as a home that does not answer")
        // Failures just before iOS reports the drop do not count after a real offline spell.
        time = 20
        away.failed(URLError(.notConnectedToInternet), attempt: try XCTUnwrap(away.attempt(server: train)))
        away.networkAvailable = false
        time = 40
        away.networkAvailable = true
        time = 48
        away.failed(URLError(.cannotConnectToHost), attempt: try XCTUnwrap(away.attempt(server: train)))
        XCTAssertNil(away.loss, "The failure from before the offline spell was dropped")

        // A home that is really down still gets named through a flapping network.
        let flaky = ServerConnection(server: train, now: { time }, tunnelUp: { tunnel })
        flaky.begin()
        time = 100
        flaky.failed(URLError(.cannotConnectToHost), attempt: try XCTUnwrap(flaky.attempt(server: train)))
        time = 102
        flaky.networkAvailable = false
        time = 102.5
        flaky.networkAvailable = true
        time = 103
        flaky.failed(URLError(.cannotConnectToHost), attempt: try XCTUnwrap(flaky.attempt(server: train)))
        time = 105
        flaky.networkAvailable = false
        time = 105.5
        flaky.networkAvailable = true
        time = 108
        flaky.failed(URLError(.cannotConnectToHost), attempt: try XCTUnwrap(flaky.attempt(server: train)))
        XCTAssertEqual(flaky.loss, .homeUnreachable, "Short flaps keep the outage count")
    }

    /// Risk: a jumpy or wrong banner. A flapping network must not move the page or repeat
    /// "Back online.", a home switch must never say the new home "is back", and "is back"
    /// shows only after "Tell me when it's back".
    func testConnectionBannerSettlesAndNamesOnlyRealReturns() throws {
        var time: TimeInterval = 0
        var tunnel = true
        let home = URL(string: "http://127.0.0.1:8080")!
        let connection = ServerConnection(server: home, now: { time }, tunnelUp: { tunnel })
        connection.begin()
        func at(_ moment: TimeInterval) { time = moment; connection.settleBanner() }

        // A flap shorter than the wait shows nothing.
        at(0); connection.networkAvailable = false
        at(1); connection.networkAvailable = true
        at(5)
        XCTAssertNil(connection.banner, "A one-second flap stays quiet")
        // A real drop shows the banner after the wait, and short returns do not hide it.
        at(10); connection.networkAvailable = false
        at(11)
        XCTAssertNil(connection.banner)
        at(11.5)
        XCTAssertEqual(connection.banner, .offline)
        at(12); connection.networkAvailable = true
        at(13); connection.networkAvailable = false
        at(14); connection.networkAvailable = true
        at(15); connection.networkAvailable = false
        at(16)
        XCTAssertEqual(connection.banner, .offline, "Short returns keep the banner still")
        at(20); connection.networkAvailable = true
        at(22.9)
        XCTAssertEqual(connection.banner, .offline)
        at(23)
        XCTAssertEqual(connection.banner, .backOnline)
        at(26.9)
        XCTAssertEqual(connection.banner, .backOnline)
        at(27)
        XCTAssertNil(connection.banner, "The note clears itself")

        // The home does not answer: "is back" only after Tell me.
        func outage(from start: TimeInterval) throws {
            at(start)
            connection.failed(URLError(.cannotConnectToHost), attempt: try XCTUnwrap(connection.attempt(server: home)))
            at(start + 1)
            connection.failed(URLError(.cannotConnectToHost), attempt: try XCTUnwrap(connection.attempt(server: home)))
            at(start + 4.9)
            XCTAssertNil(connection.banner)
            at(start + 5)
            connection.failed(URLError(.cannotConnectToHost), attempt: try XCTUnwrap(connection.attempt(server: home)))
            XCTAssertEqual(connection.banner, .homeUnreachable)
        }
        try outage(from: 30)
        connection.answered(try XCTUnwrap(connection.attempt(server: home)))
        at(42.5)
        XCTAssertNil(connection.banner, "Without Tell me, the banner just goes")
        try outage(from: 50)
        connection.tellWhenBack = true
        connection.answered(try XCTUnwrap(connection.attempt(server: home)))
        at(62.5)
        XCTAssertEqual(connection.banner, .homeBack)
        XCTAssertFalse(connection.tellWhenBack, "The note uses the choice up")
        at(67)
        XCTAssertNil(connection.banner)

        // Tell me, then the app goes to the background and the home returns meanwhile: back in
        // the app, the first answer still brings the note.
        try outage(from: 300)
        connection.tellWhenBack = true
        connection.pause()
        at(400)
        XCTAssertEqual(connection.banner, .homeUnreachable, "The background keeps the outage and the choice")
        XCTAssertTrue(connection.tellWhenBack)
        connection.begin()
        XCTAssertEqual(connection.banner, .homeUnreachable, "It stays until the home answers")
        XCTAssertTrue(connection.tellWhenBack, "The choice stays until the home answers")
        connection.answered(try XCTUnwrap(connection.attempt(server: home)))
        at(402.9)
        XCTAssertEqual(connection.banner, .homeUnreachable, "The note waits until the app is on the screen, or it comes twice")
        at(403)
        XCTAssertEqual(connection.banner, .homeBack, "The return shows the note he asked for")
        at(408)

        // A home switch clears the outage and the banner, with no "is back" for the new home.
        try outage(from: 470)
        connection.tellWhenBack = true
        connection.configure(server: URL(string: "http://127.0.0.1:9090")!)
        XCTAssertNil(connection.banner)
        XCTAssertNil(connection.loss)
        XCTAssertFalse(connection.tellWhenBack)
        connection.begin()
        at(500)
        XCTAssertNil(connection.banner, "The new home never reads as back")

        // The home answers but its live updates stay away: a short stop says nothing, a long one
        // has the banner, and the return clears it with no note. After an outage the wait starts
        // again, so the banner does not flash while the socket opens.
        let live = ServerConnection(server: home, now: { time }, tunnelUp: { tunnel })
        func liveAt(_ next: TimeInterval) { time = next; live.settleBanner() }
        live.begin()
        time = 1000; live.liveUpdates(arriving: false)
        liveAt(1019)
        live.answered(try XCTUnwrap(live.attempt(server: home)))
        XCTAssertNil(live.banner)
        liveAt(1020); liveAt(1021.5)
        XCTAssertEqual(live.banner, .liveStopped)
        live.liveUpdates(arriving: true)
        liveAt(1024.5)
        XCTAssertNil(live.banner)
        live.liveUpdates(arriving: false)
        live.failed(URLError(.cannotConnectToHost), attempt: try XCTUnwrap(live.attempt(server: home)))
        time = 1040
        live.failed(URLError(.cannotConnectToHost), attempt: try XCTUnwrap(live.attempt(server: home)))
        liveAt(1050)
        XCTAssertEqual(live.banner, .homeUnreachable)
        live.answered(try XCTUnwrap(live.attempt(server: home)))
        liveAt(1051.5)
        XCTAssertEqual(live.banner, .homeUnreachable)
        liveAt(1053)
        XCTAssertNil(live.banner)

        // Tailscale put aside: a banner after Continue offline, then "Back online.".
        let tailnet = URL(string: "https://home.example-tailnet.ts.net")!
        let away = ServerConnection(server: tailnet, now: { time }, tunnelUp: { tunnel })
        away.begin()
        tunnel = false
        time = 200
        away.failed(URLError(.cannotFindHost), attempt: try XCTUnwrap(away.attempt(server: tailnet)))
        time = 208
        away.failed(URLError(.cannotFindHost), attempt: try XCTUnwrap(away.attempt(server: tailnet)))
        time = 212; away.settleBanner()
        XCTAssertTrue(away.isCovered)
        XCTAssertNil(away.banner, "The cover speaks; no banner under it")
        away.continueOffline()
        time = 213.5; away.settleBanner()
        XCTAssertEqual(away.banner, .tailscaleOff)
        tunnel = true
        away.answered(try XCTUnwrap(away.attempt(server: tailnet)))
        time = 216.5; away.settleBanner()
        XCTAssertEqual(away.banner, .backOnline)
    }

    /// Risk: after a return to the app, an outage that goes on leaves and comes back, or an old
    /// count shows a wrong reason.
    func testAReturnToTheAppKeepsTheOutageUntilTheHomeAnswers() throws {
        var time: TimeInterval = 0
        var tunnel = true
        let home = URL(string: "https://home.example-tailnet.ts.net")!
        let connection = ServerConnection(server: home, now: { time }, tunnelUp: { tunnel })
        func fail(at moment: TimeInterval) throws {
            time = moment
            connection.failed(URLError(.cannotConnectToHost), attempt: try XCTUnwrap(connection.attempt(server: home)))
        }
        func leaveAndReturn(at moment: TimeInterval) { connection.pause(); time = moment; connection.begin() }
        connection.begin()
        try fail(at: 0); try fail(at: 20)
        XCTAssertEqual(connection.loss, .homeUnreachable)
        leaveAndReturn(at: 100)
        XCTAssertEqual(connection.banner, .homeUnreachable)
        try fail(at: 101)
        XCTAssertEqual(connection.banner, .homeUnreachable, "The first try failed, so nothing changes on the screen")
        connection.answered(try XCTUnwrap(connection.attempt(server: home)))
        XCTAssertNil(connection.loss)

        tunnel = false
        try fail(at: 200); try fail(at: 220)
        XCTAssertTrue(connection.isCovered)
        leaveAndReturn(at: 300)
        XCTAssertTrue(connection.isCovered, "The screen waits for the first try")
        connection.answered(try XCTUnwrap(connection.attempt(server: home)))
        XCTAssertFalse(connection.isCovered, "It leaves when that try works")
        try fail(at: 400); try fail(at: 420)
        connection.continueOffline()
        leaveAndReturn(at: 500)
        try fail(at: 501)
        XCTAssertEqual(connection.loss, .tailscaleOff)
        XCTAssertFalse(connection.isCovered, "Continue offline lasts through a return")
        tunnel = true
        leaveAndReturn(at: 600)
        try fail(at: 601)
        XCTAssertNil(connection.loss, "Tailscale is on again, so its old count says nothing about the home")
        try fail(at: 606)
        XCTAssertEqual(connection.loss, .homeUnreachable)
        tunnel = false
        leaveAndReturn(at: 700)
        try fail(at: 701)
        XCTAssertNil(connection.loss, "Tailscale went off, and the home's old count must not cover the app at once")
    }

    /// Risk: the app asks a server that is down without a pause, or keeps waiting after a return.
    /// The clock stands still here, so each wait is read, not slept.
    func testTheOwnerWaitsLongerAfterEachLossAndStartsAgainOnAReturn() async throws {
        let home = URL(string: "http://127.0.0.1:8080")!
        var time: TimeInterval = 0
        let connection = ServerConnection(server: home, now: { time })
        func lose() async throws {
            let attempt = await connection.nextTry(server: home)
            // A removed device or a refused certificate is no outage, and waits all the same.
            connection.lost(APIError(status: 410, message: ""), attempt: try XCTUnwrap(attempt))
        }
        connection.begin()
        XCTAssertEqual(connection.state, .connecting)
        var waits: [TimeInterval?] = []
        for _ in 0..<5 {
            try await lose()
            waits.append(connection.nextTryAt)
            XCTAssertEqual(connection.state, .lost)
            connection.tryNow()
        }
        XCTAssertEqual(waits, [1, 2, 4, 8, 8], "One try now does not start the waits again")
        let attempt = await connection.nextTry(server: home)
        let old = try XCTUnwrap(attempt)
        connection.begin()
        connection.lost(URLError(.cannotConnectToHost), attempt: old)
        XCTAssertNil(connection.nextTryAt, "A try from before the return changes nothing")
        XCTAssertEqual(connection.state, .connecting)
        try await lose()
        XCTAssertEqual(connection.nextTryAt, 1)
        // The network returns: the first wait again, and the old socket goes even if it looks open.
        connection.tryNow()
        let good = await connection.nextTry(server: home)
        connection.connected(good)
        XCTAssertTrue(connection.isConnected)
        var replaced = 0
        connection.replaceSocket = { replaced += 1 }
        connection.networkAvailable = false
        XCTAssertEqual(replaced, 0)
        connection.networkAvailable = true
        XCTAssertEqual(replaced, 1)
        connection.networkAvailable = true
        XCTAssertEqual(replaced, 1, "Another path with a network, such as Wi-Fi to cellular, changes nothing")
        XCTAssertEqual(connection.state, .lost)
        XCTAssertNil(connection.nextTryAt)
        // The app left the screen offline and returned with a network. iOS says so a moment later,
        // and the connection from after the return stays.
        connection.networkAvailable = false
        connection.pause(); time = 100; connection.begin()
        let fresh = await connection.nextTry(server: home)
        connection.connected(fresh)
        connection.networkAvailable = true
        XCTAssertEqual(replaced, 1, "A return must not connect twice")
        XCTAssertTrue(connection.isConnected)
        let elsewhere = await connection.nextTry(server: URL(string: "http://127.0.0.1:9090")!)
        XCTAssertNil(elsewhere, "The old home's socket stays closed")
    }

    /// A healthy response or heartbeat must defeat older failures, and an old
    /// server or foreground run must never regain authority over the cover.
    func testConnectionContactAndRequestGenerationBoundOutageEvidence() async throws {
        var time: TimeInterval = 0
        let url = URL(string: "https://refresh.invalid")!
        let connection = ServerConnection(server: url, now: { time })
        connection.begin()
        let old = try XCTUnwrap(connection.attempt(server: url))
        let response = HTTPURLResponse(url: url, statusCode: 503, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
        connection.answered(old, response: response)
        time = 10
        connection.failed(URLError(.cannotConnectToHost), attempt: old)
        connection.failed(URLError(.cannotConnectToHost), attempt: old)
        XCTAssertNil(connection.loss, "An actual HTTP error clears earlier outage evidence")
        let current = try XCTUnwrap(connection.attempt(server: url))
        connection.failed(URLError(.cannotConnectToHost), attempt: current)
        time = 19
        let next = try XCTUnwrap(connection.attempt(server: url))
        connection.failed(URLError(.cannotConnectToHost), attempt: next)
        XCTAssertEqual(connection.loss, .homeUnreachable)
        connection.answered(next, response: HTTPURLResponse(url: URL(string: "https://elsewhere.invalid")!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        XCTAssertEqual(connection.loss, .homeUnreachable, "A response from another origin cannot clear this server's outage")
        RefreshProtocol.state.withLock { $0 = RefreshFixture(); $0.supportsVersions = false }
        let api = APIClient(baseURL: url, session: RefreshProtocol.session, serverConnection: connection)
        do {
            _ = try await api.responseData("/api/resource-versions")
            XCTFail("The fixture must refuse this endpoint")
        } catch { XCTAssertEqual((error as? APIError)?.status, 404) }
        XCTAssertNil(connection.loss, "The shared transport announces HTTP contact before validation throws")
        let beforeHeartbeat = try XCTUnwrap(connection.attempt(server: url))
        connection.failed(URLError(.cannotConnectToHost), attempt: beforeHeartbeat)
        time = 28
        connection.failed(URLError(.cannotConnectToHost), attempt: try XCTUnwrap(connection.attempt(server: url)))
        XCTAssertEqual(connection.loss, .homeUnreachable)
        connection.answered(next)
        XCTAssertNil(connection.loss, "A heartbeat proves current server contact")
        connection.pause(); connection.begin()
        time = 40
        connection.failed(URLError(.cannotConnectToHost), attempt: current)
        connection.failed(URLError(.cannotConnectToHost), attempt: next)
        XCTAssertNil(connection.loss)
        connection.failed(URLError(.cannotConnectToHost), attempt: try XCTUnwrap(connection.attempt(server: url)))
        connection.begin() // The next run starts before the prior run's defer pauses it.
        time = 49
        connection.failed(URLError(.cannotConnectToHost), attempt: try XCTUnwrap(connection.attempt(server: url)))
        XCTAssertNil(connection.loss, "A new foreground run discards an unfinished outage even without an earlier pause")
        connection.configure(server: URL(string: "https://other.invalid")!)
        connection.begin()
        XCTAssertNil(connection.attempt(server: url))
        for code in [URLError.cancelled, .secureConnectionFailed, .badServerResponse, .cannotDecodeRawData] {
            XCTAssertNil(ServerConnectionFailure(URLError(code)))
        }
        XCTAssertNil(ServerConnectionFailure(APIError(status: 503, message: "reachable")))
    }

    func testOnlyUnreachableTransportFailuresRequireTailscaleState() {
        // The two mobile data codes were in one of the app's lists and not in the other.
        for code in [URLError.cannotFindHost, .dnsLookupFailed, .cannotConnectToHost, .notConnectedToInternet,
                     .dataNotAllowed, .internationalRoamingOff] {
            XCTAssertTrue(ServerReadFailure(URLError(code)).isServerUnreachable, "\(code)")
            XCTAssertTrue(ServerReadFailure(NSError(domain: NSURLErrorDomain, code: code.rawValue)).isServerUnreachable)
        }
        for code in [URLError.timedOut, .networkConnectionLost, .cancelled, .secureConnectionFailed, .badServerResponse] {
            XCTAssertFalse(ServerReadFailure(URLError(code)).isServerUnreachable, "\(code)")
        }
        // Individual reads show no connection state: a passing transport failure leaves no local note.
        for code in [URLError.timedOut, .cannotConnectToHost, .cannotFindHost, .dnsLookupFailed, .networkConnectionLost, .notConnectedToInternet,
                     .dataNotAllowed, .internationalRoamingOff, .cancelled] {
            XCTAssertNil(ServerReadFailure.note(URLError(code)), "\(code)")
            XCTAssertNil(ServerReadFailure.note(NSError(domain: NSURLErrorDomain, code: code.rawValue)), "\(code)")
        }
        // A failure that will not pass by itself shows on a screen with nothing loaded.
        for code in [URLError.secureConnectionFailed, .serverCertificateUntrusted, .clientCertificateRequired,
                     .appTransportSecurityRequiresSecureConnection, .badURL, .unsupportedURL, .badServerResponse, .cannotDecodeRawData] {
            XCTAssertNotNil(ServerReadFailure.note(NSError(domain: NSURLErrorDomain, code: code.rawValue)), "\(code)")
        }
        // Risk: a dropped live socket fails below the web request layer, and the page showed its raw system error.
        let drops: [any Error] = [POSIXError(.ENOTCONN), NSError(domain: NSPOSIXErrorDomain, code: Int(ECONNABORTED)),
                                  LiveSocketError.closed(code: 4002), LiveSocketError.sequenceGap]
        for drop in drops {
            XCTAssertNil(ServerReadFailure.note(drop), "\(drop)")
            XCTAssertFalse(ServerReadFailure.isPassing(drop), "The outbox's resend rule does not change: \(drop)")
        }
        XCTAssertNotNil(ServerReadFailure.note(LiveSocketError.malformed))
        XCTAssertNotNil(ServerReadFailure.note(POSIXError(.ENOSPC)))
        let failure = ServerReadFailure(APIError(status: 503, message: "Request failed on the reachable server."))
        XCTAssertFalse(failure.isServerUnreachable)
        XCTAssertEqual(failure.message, "Request failed on the reachable server.")
        XCTAssertEqual(failure.note, "Request failed on the reachable server.", "A server that refused the read still says why")
        XCTAssertFalse(ServerReadFailure(NSError(domain: NSPOSIXErrorDomain, code: URLError.cannotFindHost.rawValue)).isServerUnreachable)
    }

    /// Risk: Tailscale Serve answers 502 while the home restarts. The page showed the raw HTTP
    /// text, the banner took it as contact, and a second press sent the action again. The other
    /// tests know only network errors and the home's own errors.
    @MainActor func testAnAnswerFromTheProxyIsALossAndTheHomesOwnErrorIsNot() throws {
        let url = URL(string: "https://refresh.invalid")!
        func response(_ status: Int, _ headers: [String: String] = [:]) -> HTTPURLResponse {
            HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: headers)!
        }
        func error(_ response: HTTPURLResponse, _ body: String = "") -> (any Error)? {
            do { try APIClient.validate(response, data: Data(body.utf8)); return nil } catch { return error }
        }
        var time: TimeInterval = 0
        let connection = ServerConnection(server: url, now: { time })
        connection.begin()
        for status in [502, 503, 504] {
            let lost = try XCTUnwrap(error(response(status)))
            XCTAssertNil(ServerReadFailure.note(lost), "\(status)")
            XCTAssertFalse(ServerReadFailure(lost).isServerUnreachable, "The open chat does not start again")
            XCTAssertEqual(ServerActionFailure.message(lost), "Not confirmed. It may be done.")
            XCTAssertFalse(ServerReadFailure.isPassing(lost), "An answer from the proxy is not a network fault")
            let contact = connection.contact
            connection.answered(connection.attempt(server: url), response: response(status))
            XCTAssertEqual(connection.contact, contact, "The proxy is not contact with the home")
            connection.failed(lost, attempt: connection.attempt(server: url))
            time += 8
        }
        XCTAssertEqual(connection.loss, .homeUnreachable)

        // A home that stops says so in a 503. Each other 503 is a refusal, and its text shows.
        let json = ["Content-Type": "application/json; charset=utf-8"]
        let stopping = try XCTUnwrap(error(response(503, json), #"{"detail":"the server is shutting down"}"#))
        XCTAssertNil(ServerReadFailure.note(stopping))
        XCTAssertEqual(ServerActionFailure.message(stopping), "Not confirmed. It may be done.")
        let machine = try XCTUnwrap(error(response(503, json), #"{"detail":"The selected machine is unavailable."}"#))
        XCTAssertEqual(ServerReadFailure.note(machine), "The selected machine is unavailable.")
        XCTAssertEqual(ServerActionFailure.message(machine), "The selected machine is unavailable.")
        let updating = try XCTUnwrap(error(response(503, json), #"{"error":{"message":"Owner update in progress."}}"#))
        XCTAssertEqual(ServerActionFailure.message(updating), "Owner update in progress.")
        let voice = try XCTUnwrap(error(response(504, json), #"{"error":{"message":"The transcription took too long."}}"#))
        XCTAssertEqual(ServerReadFailure.note(voice), "The transcription took too long.")
        XCTAssertEqual(ServerActionFailure.message(voice), "The transcription took too long.")
        XCTAssertFalse(response(503, ["Cache-Control": "no-store"]).homeDidNotAnswer, "The busy answer for a chat preview")
        XCTAssertFalse(response(500).homeDidNotAnswer)
        connection.answered(connection.attempt(server: url), response: response(504, json))
        XCTAssertNil(connection.loss, "The home's own error is contact")
    }

    /// Risk: a second press after a lost answer restarts a Worker twice, or ends the new
    /// conversation. No other test covers a press that waits for what the home recorded.
    @MainActor func testAPressAfterALostAnswerReadsFirstAndNeverSendsTwice() async throws {
        let action = ConfirmedAction()
        var sends = 0, checks = 0
        var send: Result<Void, any Error> = .failure(URLError(.timedOut))
        var check: Result<Bool, any Error> = .failure(URLError(.cannotConnectToHost))
        func press() async -> String? {
            do { _ = try await action.run(recorded: { checks += 1; return try check.get() }, send: { sends += 1; try send.get() }); return nil }
            catch { return ServerActionFailure.message(error) }
        }
        let first = await press()
        XCTAssertEqual(first, "Not confirmed. It may be done.")
        XCTAssertEqual([checks, sends], [0, 1])
        let unanswered = await press()
        XCTAssertEqual(unanswered, "Not confirmed. It may be done.", "A check with no answer proves nothing")
        XCTAssertEqual([checks, sends], [1, 1], "A check with no answer sends nothing")
        check = .success(true)
        let recorded = await press()
        XCTAssertNil(recorded)
        XCTAssertEqual([checks, sends], [2, 1], "The home already did it")
        // A change that never left the phone needs no check.
        send = .failure(URLError(.cannotConnectToHost))
        let unsent = await press()
        XCTAssertEqual(unsent, "Not done: can't reach Regular Staff.")
        send = .success(())
        let done = await press()
        XCTAssertNil(done)
        XCTAssertEqual([checks, sends], [2, 3])
    }

    /// Risk: the Tailscale state reads the navigation view and settings failures. An
    /// unreachable server shows it without dropping the saved view, other failures do
    /// not, and a recovered read clears it.
    func testUnreachableReadsKeepSavedViewAndClearOnRecovery() async throws {
        RefreshProtocol.state.withLock { $0 = RefreshFixture() }
        let store = AppStore(baseURL: URL(string: "https://refresh.invalid")!, session: RefreshProtocol.session, liveTransport: RefreshProtocol.live)
        await store.refresh()
        XCTAssertNotNil(store.review)
        RefreshProtocol.state.withLock { $0.failure = .cannotFindHost }
        await store.refresh()
        XCTAssertTrue(store.serverUnreachable)
        XCTAssertTrue(store.errors["Navigation"]?.isServerUnreachable == true)
        XCTAssertNotNil(store.review, "The unavailable screen must not delete the saved view")
        XCTAssertNil(store.errors["Navigation"]?.note, "Review and Workspace show no note for a server they cannot reach")
        RefreshProtocol.state.withLock { $0.failure = .badServerResponse }
        await store.refresh()
        XCTAssertFalse(store.serverUnreachable, "Other request failures retain the current refresh behavior")
        XCTAssertNotNil(store.errors["Navigation"])
        RefreshProtocol.state.withLock { $0.failure = nil }
        await store.refresh()
        XCTAssertFalse(store.serverUnreachable)
        XCTAssertTrue(store.errors.isEmpty)
    }

    // Risk: names copied from a Ticket never reflect a machine rename. This reuses
    // the URLProtocol host and the real shared resource read, with no connected server.
    func testSharedMachineReadPublishesRenameWithoutTicketReload() async throws {
        RefreshProtocol.state.withLock { $0 = RefreshFixture() }
        let store = AppStore(baseURL: URL(string: "https://refresh.invalid")!, session: RefreshProtocol.session, liveTransport: RefreshProtocol.live)
        await store.readSettings(probing: false)
        XCTAssertEqual(TicketMachine.name("macos", machineId: "mac", machines: store.machines), "Mac 1")
        XCTAssertEqual(store.executorHealth("studio")?.activityKnown, true)
        XCTAssertEqual(store.executorHealth("mac")?.activityKnown, false)
        XCTAssertNil(store.executorHealth(nil))
        XCTAssertEqual(RefreshProtocol.state.withLock { $0.paths.filter { $0 == "/api/executor/health" }.count }, 2)
        let handle = store.resources.handle(ChiefResources.machines)
        XCTAssertEqual(handle.key, "/api/machines")
        RefreshProtocol.state.withLock { $0.machineName = "Studio"; $0.paths = [] }
        await store.readSettings(probing: false)
        XCTAssertEqual(TicketMachine.name("macos", machineId: "mac", machines: store.machines), "Studio")
        XCTAssertEqual(TicketMachine.unknownActivityText("macos", machineId: "mac", machines: store.machines), "Current activity on Studio is unknown.")
        XCTAssertEqual(RefreshProtocol.state.withLock { $0.paths.filter { $0 == "/api/machines" }.count }, 1)
    }

    // Risk: a sheet that opens during another screen's read finds no list, clears the saved
    // reasoning level, or a Ticket's list is kept under a machine that it left.
    func testReadersOfOneMachineShareOneFilledModelList() async throws {
        RefreshProtocol.state.withLock { $0 = RefreshFixture() }
        let store = AppStore(baseURL: URL(string: "https://refresh.invalid")!, session: RefreshProtocol.session, liveTransport: RefreshProtocol.live)
        defer { store.resources.stop() }
        let readers = (0..<8).map { index in
            Task { @MainActor in
                let list = store.modelCatalog(.ticket("t_\(index)"), machineID: "mac")
                list.acquire(); defer { list.release() }
                await list.refresh()
                return list.value != nil
            }
        }
        var seen: [Bool] = []
        for reader in readers { seen.append(await reader.value) }
        XCTAssertEqual(seen, Array(repeating: true, count: 8), "Each reader finds the list when its own wait ends")
        XCTAssertEqual(RefreshProtocol.state.withLock { $0.paths.filter { $0 == "/api/conversation/backends" }.count }, 1)
        let list = store.modelCatalog(machineID: "mac")
        XCTAssertEqual(list.key, "/api/conversation/backends?machine_id=mac")
        XCTAssertEqual(list.entry.revision, "1", "The list and its revision come from one answer")
        XCTAssertFalse(list.isStale)
        let home = store.modelCatalog(machineID: nil).key
        XCTAssertEqual(home, "/api/conversation/backends")
        XCTAssertEqual(store.modelCatalog(.ticket("t_1"), machineID: "75a49e78-97de-4e28-8dc5-79646761c46f").key, home, "Settings and a chat at home use one list")
        XCTAssertEqual(store.modelCatalog(.ticket("t 1"), machineID: nil).key, home + "?ticket_id=t%201")
    }

    // Risk: a name or a sheet that failed offline stays empty until it opens again, a failed
    // read says that the backend is missing, or a new home shows the last home's models.
    func testModelListReadsAgainAfterReconnectAndForANewHome() async throws {
        RefreshProtocol.state.withLock { $0 = RefreshFixture(); $0.pullStreams = true; $0.backendsFailure = .notConnectedToInternet }
        let store = AppStore(baseURL: URL(string: "https://refresh.invalid")!, session: RefreshProtocol.session, liveTransport: RefreshProtocol.live)
        let run = Task { await store.run() }
        defer { run.cancel() }
        try await until { store.followsChanges }
        // A new name each run, so no saved list from an earlier run answers.
        let machine = UUID().uuidString
        let list = store.modelCatalog(machineID: machine)
        list.acquire(); defer { list.release() }
        await list.refresh()
        XCTAssertNil(list.value)
        XCTAssertNotNil(list.failure)
        XCTAssertNil(ModelListNote.of(loaded: true, failed: list.failure != nil, selected: nil), "Only the error is shown")
        XCTAssertEqual(ModelListNote.of(loaded: true, failed: false, selected: nil), .unavailable)
        RefreshProtocol.state.withLock { $0.backendsFailure = nil }
        try XCTUnwrap(RefreshProtocol.state.withLock { $0.socket }).close()
        try await until(within: .seconds(5)) { list.value?.backends.first?.choices.first?.name == "refresh.invalid" }
        XCTAssertNil(list.failure)

        let change = await store.changeHome(to: URL(string: "https://other.refresh.invalid")!)
        XCTAssertEqual(change, .changed)
        let next = store.modelCatalog(machineID: machine)
        XCTAssertNil(next.value, "The last home's models are gone")
        next.acquire(); defer { next.release() }
        try await until(within: .seconds(5)) { next.value?.backends.first?.choices.first?.name == "other.refresh.invalid" }
    }

#if canImport(UIKit)
    // Khushal's rule: a tap on a backend saves nothing. Only the choice of a model saves. The
    // real sheet is mounted, because its pickers could write to the chat or the server.
    func testABackendTapInTheModelSheetSavesAndSendsNothing() async throws {
        RefreshProtocol.state.withLock { $0 = RefreshFixture() }
        let store = AppStore(baseURL: URL(string: "https://refresh.invalid")!, session: RefreshProtocol.session, liveTransport: RefreshProtocol.live)
        let model = ConversationModel()
        model.backendKey = "claude"; model.selectedModel = "claude-model"; model.reasoningEffort = "high"
        let window = UIWindow(windowScene: try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene))
        defer { window.isHidden = true; store.resources.stop() }
        window.rootViewController = UIHostingController(rootView: ConversationModelSheet(model: model, owner: .chief).environment(store))
        window.makeKeyAndVisible()
        func segments(_ view: UIView) -> UISegmentedControl? {
            view as? UISegmentedControl ?? view.subviews.lazy.compactMap { segments($0) }.first
        }
        try await until { segments(window)?.numberOfSegments == 2 && segments(window)?.selectedSegmentIndex == 0 }
        let reads = RefreshProtocol.state.withLock { $0.paths }
        let picker = try XCTUnwrap(segments(window))
        picker.selectedSegmentIndex = 1
        picker.sendActions(for: .valueChanged)
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertEqual(segments(window)?.selectedSegmentIndex, 1, "The sheet took the tap")
        window.rootViewController = nil // Closed without Use.
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertEqual([model.backendKey, model.selectedModel, model.reasoningEffort], ["claude", "claude-model", "high"])
        XCTAssertEqual(RefreshProtocol.state.withLock { $0.paths }, reads, "No request follows the tap")
    }
#endif

    func testHealthFailureDoesNotCoverSuccessfulOrdinaryReads() async throws {
        RefreshProtocol.state.withLock { $0 = RefreshFixture(); $0.healthFailure = .cannotFindHost }
        let store = AppStore(baseURL: URL(string: "https://refresh.invalid")!, session: RefreshProtocol.session, liveTransport: RefreshProtocol.live)
        await store.refresh()
        XCTAssertNotNil(store.chief)
        XCTAssertTrue(store.errors.isEmpty)
        XCTAssertTrue(store.resources.handle(ChiefResources.executorHealth("mac")).failure?.isServerUnreachable == true)
        XCTAssertFalse(store.serverUnreachable, "Health remains diagnostic while navigation and settings succeed")
    }

    func testVersionedLiveTransportDoesNotDoubleNetworkFailures() async throws {
        RefreshProtocol.state.withLock { $0 = RefreshFixture(); $0.failure = .timedOut }
        let api = APIClient(baseURL: URL(string: "https://refresh.invalid")!, session: RefreshProtocol.session)
        let shared = ResourceOwner(api: api)
        let handle = shared.handle(ChiefResources.settings)
        await handle.refresh()
        XCTAssertNotNil(handle.failure)
        XCTAssertNil(handle.error, "A timeout leaves no note on screen")
        XCTAssertEqual(RefreshProtocol.state.withLock { $0.paths }, ["/api/resource-body"], "A timeout gets one request, not another ordinary GET")
        RefreshProtocol.state.withLock { $0.paths = []; $0.failure = nil; $0.supportsVersions = false }
        await handle.refresh()
        XCTAssertEqual(handle.value?.label, "Chief 1")
        XCTAssertEqual(RefreshProtocol.state.withLock { $0.paths }, ["/api/resource-body", "/api/workers/chief-of-staff/settings"], "Only explicit unsupported endpoints use fallback")
        RefreshProtocol.state.withLock { $0.paths = []; $0.supportsVersions = true }
        let body = try await ResourceTransport.live.read(api, ChiefResources.settings.key, true)
        let object = try JSONSerialization.jsonObject(with: body.data)
        XCTAssertEqual(body.data, try JSONSerialization.data(withJSONObject: object, options: [.fragmentsAllowed, .sortedKeys]))
        shared.stop()
    }

    func testRefreshReadsOneScopedViewAndSettingsFollowVersions() async throws {
        RefreshProtocol.state.withLock { $0 = RefreshFixture() }
        let store = AppStore(baseURL: URL(string: "https://refresh.invalid")!, session: RefreshProtocol.session, liveTransport: RefreshProtocol.live)
        let chief = store.resources.handle(ChiefResources.settings)
        let updates = store.updateResource
        chief.acquire(); updates.acquire()
        defer { chief.release(); updates.release(); store.resources.stop() }
        await store.refresh()
        XCTAssertTrue(store.errors.isEmpty)
        XCTAssertEqual(store.chief?.label, "Chief 1")
        XCTAssertEqual(store.updateStatus?.title, "Not checked for updates")
        XCTAssertEqual(store.updateStatus?.appSha, "running")
        XCTAssertFalse(RefreshProtocol.state.withLock { $0.readKeys.contains("/api/deployment-status") })
        await LocalStore.shared.flushCache()
        let cached = try XCTUnwrap(LocalStore.shared.record(server: "https://refresh.invalid", kind: "cache", id: ResourceCacheEnvelope.identity(chief.key))?.payload)
        let saved = try JSONDecoder().decode(ResourceCacheEnvelope.self, from: cached)
        XCTAssertEqual(saved.epoch, RefreshProtocol.state.withLock { $0.epoch })
        XCTAssertEqual((try JSONSerialization.jsonObject(with: saved.data) as? [String: Any])?["future_field"] as? String, "preserved")
        // Without a foreground stream, one view snapshot replaces the Review, manager and ticket list reads.
        store.setNavigationDemand("workspace", [ViewWindowRequest(section: "rail_parents", limit: 60), ViewWindowRequest(section: "rail_tickets", owner: .chief, limit: 30)])
        RefreshProtocol.state.withLock { $0.paths = [] }
        await store.refresh()
        let paths = RefreshProtocol.state.withLock { $0.paths }
        XCTAssertEqual(paths.filter { $0 == "/api/navigation/view/snapshot" }.count, 1)
        XCTAssertTrue(Set(paths).isDisjoint(with: ["/api/review", "/api/managers", "/api/tickets", "/api/workers"]))
        XCTAssertEqual(RefreshProtocol.state.withLock { $0.sections }, ["rail_parents", "rail_tickets"])
        XCTAssertTrue(store.workspaceLoaded)
        XCTAssertNotNil(store.review)
        // A change wake probes versions: unchanged versions read no body.
        RefreshProtocol.state.withLock { $0.paths = [] }
        await store.readSettings(probing: true)
        XCTAssertFalse(RefreshProtocol.state.withLock { $0.paths.contains("/api/resource-body") })
        RefreshProtocol.state.withLock { $0.paths = []; $0.revision = "2" }
        await store.readSettings(probing: true)
        XCTAssertEqual(RefreshProtocol.state.withLock { $0.paths.filter { $0 == "/api/resource-body" }.count }, 1)
        XCTAssertEqual(store.chief?.label, "Chief 2")
        // Epoch changes invalidate even an identical revision token.
        RefreshProtocol.state.withLock { $0.paths = []; $0.epoch = "restarted" }
        await store.readSettings(probing: true)
        XCTAssertEqual(RefreshProtocol.state.withLock { $0.paths.filter { $0 == "/api/resource-body" }.count }, 1)
        // Failed probes / unsupported version API preserve ordinary reads.
        RefreshProtocol.state.withLock { $0.paths = []; $0.supportsVersions = false }
        chief.entry.lastAttempt = .distantPast; updates.entry.lastAttempt = .distantPast
        await store.readSettings(probing: true)
        XCTAssertTrue(store.errors.isEmpty)
        XCTAssertTrue(RefreshProtocol.state.withLock { $0.paths.contains("/api/workers/chief-of-staff/settings") })
        XCTAssertTrue(RefreshProtocol.state.withLock { $0.paths.contains("/api/updates") })
    }

    /// Risk: the phone follows the events stream instead of reading after each change.
    /// Patches must apply in order without a read, a gap must open a fresh stream rather
    /// than guess, a new scope must open its own stream unless the stream already carries
    /// it, and a record's reload identity must move only with that record.
    func testViewStreamAppliesPatchesResnapshotsAfterGapAndFollowsScope() async throws {
        RefreshProtocol.state.withLock { $0 = RefreshFixture() }
        let store = AppStore(baseURL: URL(string: "https://refresh.invalid")!, session: RefreshProtocol.session, liveTransport: RefreshProtocol.live)
        let run = Task { await store.run() }
        defer { run.cancel() }
        let original = try RefreshFixture.records(working: false, ticketBUpdated: 1)
        func stamp(_ id: String, in records: [ViewRecord]) -> String? { records.first { $0.key == RecordKey(kind: "ticket", id: id) }?.stamp }

        // Stream 1: snapshot 1, then a patch changing A's conversation and B's record, then a gap.
        try await until { store.view?.contentVersion == "2" }
        XCTAssertEqual(store.presentation?.ticketsById["A"]?.signal.activity, .working, "The patch applied without a read")
        XCTAssertEqual(store.ticketStamp("A"), stamp("A", in: original), "A conversation mark does not reload A's page")
        XCTAssertNotEqual(store.ticketStamp("B"), stamp("B", in: original), "B's own change reloads B's page")
        XCTAssertEqual(store.presentation?.ticketsById["B"]?.title, "B\u{2028}two", "A line separator inside a frame does not split it")
        XCTAssertNotNil(store.managerStamp("m"))
        // Persist the reduced patch, not the initial frame. Restoration grants no runtime authority.
        await store.saveNavigationDisplay()
        await LocalStore.shared.flushCache()
        let restored = AppStore(baseURL: URL(string: "https://refresh.invalid")!, session: RefreshProtocol.session, liveTransport: RefreshProtocol.live)
        XCTAssertEqual(restored.view?.contentVersion, "2")
        XCTAssertEqual(restored.presentation?.ticketsById["B"]?.title, "B\u{2028}two")
        XCTAssertNil(restored.presentation?.ticketsById["A"]?.signal.activity)
        let savedView = try XCTUnwrap(restored.view)
        XCTAssertEqual(savedView.mode, "saved")
        let checkpoint = ViewCheckpoint(viewId: savedView.viewId, scopeGeneration: savedView.scopeGeneration,
            orderingGeneration: savedView.orderingGeneration, coverage: savedView.coverage, previousCoverage: savedView.coverage,
            contentVersion: savedView.contentVersion, authority: savedView.authority)
        if case .success = NavigationViewFrames.apply(savedView, .checkpoint(checkpoint)) {
            XCTFail("Restored display cannot seed stream admission")
        }
        // The gap opens stream 2, whose first frame is a fresh snapshot.
        try await until { store.view?.contentVersion == "7" }
        XCTAssertTrue(store.followsChanges)
        var events = RefreshProtocol.state.withLock { $0.events }
        XCTAssertEqual(events.count, 2)
        XCTAssertEqual(events.map(\.generation), [0, 0])
        XCTAssertFalse(RefreshProtocol.state.withLock { $0.paths.contains("/api/navigation/view/snapshot") })

        // A Ticket the stream already carries waits for the next stream: no read in front of its page's own.
        store.setNavigationDemand("ticket:A", selected: ViewOwner(kind: "ticket", id: "A"))
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertEqual(RefreshProtocol.state.withLock { $0.events.count }, 2)
        // When Ticket A then leaves the stream's windows, a stream with A selected opens,
        // so the page keeps following its record.
        try await until { RefreshProtocol.state.withLock { $0.events.count } == 3 }
        XCTAssertEqual(RefreshProtocol.state.withLock { $0.events.last?.selected }, "ticket:A")
        try await until { store.view?.contentVersion == "8" }
        XCTAssertNotNil(store.ticketStamp("A"))
        // An owner outside the view opens a stream for the new scope; the last view stays meanwhile.
        store.setNavigationDemand("ticket:Z", selected: ViewOwner(kind: "ticket", id: "Z"))
        XCTAssertEqual(store.view?.contentVersion, "8")
        try await until { store.view?.scopeGeneration == 2 }
        events = RefreshProtocol.state.withLock { $0.events }
        XCTAssertEqual(events.count, 4)
        XCTAssertEqual(events.last?.generation, 2)
        XCTAssertEqual(events.last?.selected, "ticket:Z")
        // A withdrawal narrows only the next stream.
        store.withdrawNavigationDemand("ticket:Z")
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertEqual(RefreshProtocol.state.withLock { $0.events.count }, 4)
    }

    /// Risk: a quiet view only receives checkpoints, so its fresh time stops at the last
    /// content change and a waiting ask the stream confirmed seconds ago is refused offline
    /// an hour later. A checkpoint on the active stream refreshes the time.
    func testCheckpointKeepsTheViewFresh() async throws {
        RefreshProtocol.state.withLock { $0 = RefreshFixture(); $0.checkpointStreams = true }
        let store = AppStore(baseURL: URL(string: "https://refresh.invalid")!, session: RefreshProtocol.session, liveTransport: RefreshProtocol.live)
        let run = Task { await store.run() }
        defer { run.cancel() }
        try await until { store.view?.contentVersion == "1" && store.view?.mode == "current" }
        let snapshotAt = try XCTUnwrap(store.viewFreshAt)
        try await until { (store.viewFreshAt ?? .distantPast) > snapshotAt }
        XCTAssertEqual(store.view?.contentVersion, "1", "The checkpoint changed no content")
    }

    /// SwiftUI starts the next run before the cancelled one unwinds, as when the server
    /// address changes. The old run's exit must not stop the new run from opening streams.
    func testCancelledRunUnwindingAfterNewRunKeepsItFollowing() async throws {
        RefreshProtocol.state.withLock { $0 = RefreshFixture(); $0.holdCancellationStreams = true }
        let store = AppStore(baseURL: URL(string: "https://refresh.invalid")!, session: RefreshProtocol.session, liveTransport: RefreshProtocol.live)
        let old = Task { await store.run() }
        defer { old.cancel() }
        // Keep the first stream open, so its own reconnect cannot race the new run.
        try await until {
            RefreshProtocol.state.withLock { $0.events.count } == 1 &&
                store.view?.contentVersion == "2" && store.view?.mode == "current"
        }
        let new = Task { await store.run() }
        defer { new.cancel() }
        try await until { RefreshProtocol.state.withLock { $0.events.count } == 2 }
        old.cancel()
        await old.value
        // Stream 2 holds every frame. A new scope must open without that snapshot.
        store.setNavigationDemand("ticket:Z", selected: ViewOwner(kind: "ticket", id: "Z"))
        try await until { RefreshProtocol.state.withLock { $0.events.last?.selected } == "ticket:Z" }
        XCTAssertEqual(RefreshProtocol.state.withLock { $0.events.count }, 3)
        XCTAssertEqual(store.view?.contentVersion, "2")
        new.cancel()
        await new.value
    }

    /// Risk: a pull while a stream is open must still land fresh data, and the overload of
    /// an earlier version must not return: a replacement stream closes the stream it
    /// replaces once its snapshot lands, so two are open only during that wait.
    func testPullOpensFreshStreamAndClosesTheOldOneWhenItsSnapshotLands() async throws {
        RefreshProtocol.state.withLock { $0 = RefreshFixture(); $0.pullStreams = true }
        var time: TimeInterval = 0
        let url = URL(string: "https://refresh.invalid")!
        let connection = ServerConnection(server: url, now: { time })
        let store = AppStore(baseURL: url, session: RefreshProtocol.session, serverConnection: connection, liveTransport: RefreshProtocol.live)
        let run = Task { await store.run() }
        defer { run.cancel() }
        func open() -> Int { RefreshProtocol.state.withLock { $0.openStreams } }
        func opened() -> Int { RefreshProtocol.state.withLock { $0.events.count } }
        try await until { store.view?.contentVersion == "1" && store.followsChanges }

        let pull = Task { await store.pull() }
        // The new stream opens beside the followed one, which keeps the view live meanwhile.
        try await until { open() == 2 }
        XCTAssertEqual(store.view?.contentVersion, "1")
        await pull.value
        XCTAssertEqual(store.view?.contentVersion, "2", "The pull ends on the new stream's snapshot")
        try await until { open() == 1 }

        // Pulls in quick succession share one new stream.
        async let first: () = store.pull()
        async let second: () = store.pull()
        _ = await (first, second)
        XCTAssertEqual(opened(), 3)
        XCTAssertEqual(store.view?.contentVersion, "3")
        try await until { open() == 1 }

        // Offline, the new stream fails at once: the pull ends then, and the followed stream stays.
        RefreshProtocol.state.withLock { $0.failStreams = true; $0.failure = .cannotFindHost }
        let started = ContinuousClock.now
        await store.pull()
        XCTAssertLessThan(ContinuousClock.now - started, .seconds(5))
        XCTAssertEqual(store.view?.contentVersion, "3")
        XCTAssertEqual(open(), 1)
        XCTAssertEqual(RefreshProtocol.state.withLock { $0.maxOpenStreams }, 2)
        XCTAssertTrue(store.followsChanges)
        time = 9
        await store.pull()
        XCTAssertNil(connection.loss, "Repeated failed replacements cannot cover the healthy followed stream between heartbeats")
    }

    /// Risk: with the connection lost, a pull spins until its limit, or asks the server again
    /// and again. It starts one try, and ends when that try fails.
    func testAPullWithTheConnectionLostStartsOneTryAndEndsWithIt() async throws {
        RefreshProtocol.state.withLock { $0 = RefreshFixture(); $0.pullStreams = true }
        let store = AppStore(baseURL: URL(string: "https://refresh.invalid")!, session: RefreshProtocol.session, liveTransport: RefreshProtocol.live)
        let run = Task { await store.run() }
        defer { run.cancel() }
        func refused() -> Int { RefreshProtocol.state.withLock { $0.refusedSockets } }
        try await until { store.followsChanges }
        RefreshProtocol.state.withLock { $0.refuseSockets = true }
        try XCTUnwrap(RefreshProtocol.state.withLock { $0.socket }).close()
        // Tries after 1, 2 and 4 seconds, and then a wait of 8.
        try await until { refused() == 3 }
        try await until { store.serverConnection.nextTryAt != nil }
        XCTAssertEqual(store.serverConnection.state, .lost)
        XCTAssertEqual(store.viewState, .reopening)
        XCTAssertEqual(store.view?.contentVersion, "1", "The saved view stays on screen")
        let started = ContinuousClock.now
        await store.pull()
        XCTAssertLessThan(ContinuousClock.now - started, .seconds(4))
        XCTAssertEqual(refused(), 4)
        // The view, the change signal and the screens return together on the next try.
        let session = store.connectionSession
        RefreshProtocol.state.withLock { $0.refuseSockets = false; $0.revision = "2" }
        store.serverConnection.tryNow()
        try await until(within: .seconds(3)) { store.followsChanges && store.chief?.label == "Chief 2" }
        XCTAssertEqual(store.connectionSession, session + 1)
        XCTAssertEqual(RefreshProtocol.state.withLock { $0.maxOpenStreams }, 1)
        // The network returns: the store replaces a socket that still looks open.
        let old = try XCTUnwrap(RefreshProtocol.state.withLock { $0.socket })
        store.serverConnection.networkAvailable = false
        store.serverConnection.networkAvailable = true
        try await until(within: .seconds(3)) { store.connectionSession == session + 2 && store.followsChanges }
        XCTAssertFalse(try XCTUnwrap(RefreshProtocol.state.withLock { $0.socket }) === old)
        XCTAssertEqual(RefreshProtocol.state.withLock { $0.maxOpenStreams }, 1)
    }

    /// Risk: a run that ends must not leave the view marked as following. Otherwise the
    /// next open trusts a stream that is gone, and a refresh does not reconnect.
    func testEndedRunClosesItsStreamAndNoLongerReadsAsFollowing() async throws {
        RefreshProtocol.state.withLock { $0 = RefreshFixture(); $0.pullStreams = true }
        let store = AppStore(baseURL: URL(string: "https://refresh.invalid")!, session: RefreshProtocol.session, liveTransport: RefreshProtocol.live)
        let run = Task { await store.run() }
        defer { run.cancel() }
        try await until { store.followsChanges }
        run.cancel()
        await run.value
        XCTAssertEqual(store.viewState, .opening)
        try await until { RefreshProtocol.state.withLock { $0.openStreams } == 0 }
    }

    /// Risk: after a drop the app reads as connected while the change signal still waits on
    /// a retry clock of its own, so Review, Pages and Ticket detail stay old.
    func testChangeSignalReturnsWithTheConnectionAfterADrop() async throws {
        RefreshProtocol.state.withLock { $0 = RefreshFixture(); $0.pullStreams = true }
        let store = AppStore(baseURL: URL(string: "https://refresh.invalid")!, session: RefreshProtocol.session, liveTransport: RefreshProtocol.live)
        let run = Task { await store.run() }
        defer { run.cancel() }
        try await until { store.followsChanges && store.chief?.label == "Chief 1" }
        RefreshProtocol.state.withLock { $0.revision = "2" }
        try XCTUnwrap(RefreshProtocol.state.withLock { $0.socket }).close()
        try await until { !store.followsChanges }
        try await until { store.followsChanges }
        try await until(within: .seconds(1)) { store.chief?.label == "Chief 2" }
        RefreshProtocol.state.withLock { $0.revision = "3" }
        try XCTUnwrap(RefreshProtocol.state.withLock { $0.socket }).change()
        try await until(within: .seconds(4)) { store.chief?.label == "Chief 3" }
    }

    /// Risk: a server that closes each stream after its snapshot starts a loop of full
    /// snapshots. A stream that was current waits one second before the next one opens.
    /// The same holds when it closes the whole connection each time.
    func testAServerThatClosesEveryStreamDoesNotStartALoopOfSnapshots() async throws {
        for wholeConnection in [false, true] {
            RefreshProtocol.state.withLock { $0 = RefreshFixture(); $0.closeStreams = true; $0.closeSockets = wholeConnection }
            let store = AppStore(baseURL: URL(string: "https://refresh.invalid")!, session: RefreshProtocol.session, liveTransport: RefreshProtocol.live)
            let run = Task { await store.run() }
            defer { run.cancel() }
            try await until { RefreshProtocol.state.withLock { $0.events.count } == 1 }
            let first = ContinuousClock.now
            try await until { RefreshProtocol.state.withLock { $0.events.count } == 3 }
            XCTAssertGreaterThan(ContinuousClock.now - first, .seconds(1.8), wholeConnection ? "connection" : "stream")
            run.cancel()
            await run.value
        }
    }

    private func until(within limit: Duration = .seconds(10), _ condition: @MainActor () -> Bool) async throws {
        let deadline = ContinuousClock.now + limit
        while !condition() {
            guard ContinuousClock.now < deadline else { return XCTFail("Timed out") }
            try await Task.sleep(for: .milliseconds(10))
        }
    }

}

private struct RefreshFixture {
    struct EventsRequest { let generation: Int; let selected: String? }
    /// Each fixture marks the sessions made for it. A store from an earlier test that
    /// still opens a stream is not this test's store, so its stream is not counted.
    let token = UUID().uuidString
    var paths: [String] = []
    var readKeys: [String] = []
    var events: [EventsRequest] = []
    var revision = "1"
    var machineName = "Mac 1"
    var epoch = "initial"
    var supportsVersions = true
    var failure: URLError.Code?
    var healthFailure: URLError.Code?
    var backendsFailure: URLError.Code?
    var sections: [String] = []
    var holdCancellationStreams = false
    /// Every events stream sends one snapshot and stays open; streams after the first
    /// delay it, so the replaced stream can be seen still open meanwhile.
    var pullStreams = false
    var openStreams = 0
    var failStreams = false
    /// The first stream sends one snapshot, then a checkpoint with the same content.
    var checkpointStreams = false
    var maxOpenStreams = 0
    /// Every stream sends one snapshot, and then the server closes it.
    var closeStreams = false
    /// With `closeStreams`, the server closes the whole connection instead of the stream.
    var closeSockets = false
    /// The server cannot be reached: each new connection fails, and is counted.
    var refuseSockets = false
    var refusedSockets = 0
    /// The connection in use, so a test can drop it or send a change ping.
    var socket: RefreshLiveConnection?
    static var authority: [String: Any] { ["delivery_session_id": "d", "availability": ["state": "current", "generation": "1", "reason": NSNull()], "permit": ["scope": "s", "runtime_epoch": "r", "installation_id": "i", "generation": "1"]] }
    static func coverage(_ revision: String) -> [String: Any] {
        ["scope": "s", "schema_version": 11, "semantics": "attention-knowledge-v11-recap-freshness", "epoch": "e", "revision": revision]
    }
    static var counts: [String: Any] { ["running_conversations": 0, "out_claims": 0, "review": 0, "unread": 0, "settled": 0] }

    static func recordValues(working: Bool, ticketBUpdated: Double) -> [[String: Any]] {
        func ticket(_ id: String, updated: Double, conversation: String) -> [String: Any] {
            // The server leaves U+2028 unescaped in its JSON; the changed B title carries one.
            ["kind": "ticket", "id": id, "value": ["title": id == "B" && updated == 2 ? "B\u{2028}two" : id, "recap": "", "recap_preview": "", "recap_updated_at": NSNull(), "recap_stage_changed": false, "machine_id": "75a49e78-97de-4e28-8dc5-79646761c46f", "worker_type": "coding", "stage": "plan", "ticket_status": "empty",
                                                    "is_backlogged": false, "created_at": 1, "updated_at": updated, "project_id": NSNull(), "manager_kind": "manager",
                                                    "manager_id": "m", "conversation_id": conversation, "blocked": false, "terminal": false] as [String: Any]]
        }
        let attention: [String: Any] = ["current": ["signal": ["working": working, "message_for_owner": false], "awaiting_answer": false, "last_turn_failed": false],
                                        "durable": ["message_for_owner": false, "last_turn_failed": false]]
        return [
            ["kind": "chief", "id": "chief", "value": ["label": "Chief", "conversation_id": NSNull()]],
            ["kind": "manager", "id": "m", "value": ["title": "M", "created_at": 1, "updated_at": 1, "settled": false, "conversation_id": NSNull(), "recap": "", "recap_preview": "", "project_id": "p"]],
            ticket("A", updated: 1, conversation: "cA"), ticket("B", updated: ticketBUpdated, conversation: "cB"),
            ["kind": "conversation", "id": "cA", "value": ["first_unread_owner_message_at": NSNull(), "owner_read_through_sequence": 0, "attention": attention]],
        ]
    }
    static func records(working: Bool, ticketBUpdated: Double) throws -> [ViewRecord] {
        try APIClient.decoder().decode([ViewRecord].self, from: JSONSerialization.data(withJSONObject: recordValues(working: working, ticketBUpdated: ticketBUpdated)))
    }
    static func windows(_ request: [[String: Any]], members: [[String: Any]] = []) -> [[String: Any]] {
        request.map { window in
            let children = window["section"] as? String == "children"
            return ["window_id": window["section"]!, "request": window, "members": children ? members : [], "total": children ? members.count : 0,
                    "previous": NSNull(), "next": NSNull(), "forward_overlap": NSNull(), "backward_overlap": NSNull()]
        }
    }
    static func frame(_ value: [String: Any]) throws -> Data {
        // Written raw, as the server's json.dumps(ensure_ascii=False) writes it.
        let json = String(decoding: try JSONSerialization.data(withJSONObject: value), as: UTF8.self).replacingOccurrences(of: "\\u2028", with: "\u{2028}")
        return Data("event: \(value["event"]!)\r\ndata: \(json)\r\n\r\n".utf8)
    }

    /// Stream 1: snapshot, patch, gap. Stream 2: a fresh snapshot, delayed so stream 1's
    /// patched state can be observed, then a patch that drops Ticket A from the view.
    /// Later streams: a snapshot. Streams 2+ stay open.
    mutating func events(_ url: URL) throws -> (schedule: [(delay: Double, chunks: [Data])], finish: Bool) {
        let raw = URLComponents(url: url, resolvingAgainstBaseURL: false)!.queryItems!.first { $0.name == "view" }!.value!
        let request = try JSONSerialization.jsonObject(with: Data(raw.utf8)) as! [String: Any]
        let generation = request["scope_generation"] as! Int
        let selected = (request["selected"] as? [String: Any]).map { "\($0["kind"]!):\($0["id"]!)" }
        events.append(EventsRequest(generation: generation, selected: selected))
        let windowRequests = (request["windows"] as! [[String: Any]]) + [["section": "children", "owner": ["kind": "manager", "id": "m"], "group": "all", "child_filter": "all", "anchor": NSNull(), "direction": "after", "limit": 60]]
        let members: [[String: Any]] = [["kind": "ticket", "id": "A"], ["kind": "ticket", "id": "B"]]
        func snapshot(_ version: String, working: Bool, updated: Double) -> [String: Any] {
            ["event": "snapshot", "wire_version": 3, "projection_version": 8, "view_id": "v", "scope_generation": generation, "ordering_generation": "o",
             "coverage": Self.coverage(version), "content_version": version, "mode": "current", "authority": Self.authority,
             "content": ["records": Self.recordValues(working: working, ticketBUpdated: updated), "windows": Self.windows(windowRequests, members: members),
                         "counts": Self.counts] as [String: Any]]
        }
        func patch(from: String, to: String, upserts: [[String: Any]], evictions: [[String: Any]] = [], members: [[String: Any]] = members) -> [String: Any] {
            ["event": "patch", "wire_version": 3, "projection_version": 8, "view_id": "v", "scope_generation": generation, "ordering_generation": "o",
             "coverage": Self.coverage(to), "previous_coverage": Self.coverage(from), "content_version": to, "previous_content_version": from,
             "authority": Self.authority, "upserts": upserts, "evictions": evictions, "windows": Self.windows(windowRequests, members: members),
             "counts": Self.counts]
        }
        if failStreams { throw URLError(.notConnectedToInternet) }
        if checkpointStreams {
            let checkpoint: [String: Any] = ["event": "checkpoint", "wire_version": 3, "projection_version": 8, "view_id": "v", "scope_generation": generation,
                "ordering_generation": "o", "coverage": Self.coverage("2"), "previous_coverage": Self.coverage("1"), "content_version": "1", "authority": Self.authority]
            return ([(0, [try Self.frame(snapshot("1", working: false, updated: 1))]), (0.5, [try Self.frame(checkpoint)])], false)
        }
        if pullStreams {
            let frame = try Self.frame(snapshot(String(events.count), working: false, updated: 1))
            return ([(events.count == 1 ? 0 : 0.3, [frame])], false)
        }
        if closeStreams {
            return ([(0, [try Self.frame(snapshot(String(events.count), working: false, updated: 1))])], true)
        }
        if holdCancellationStreams {
            // No delayed gap or snapshot can advance this cancellation test's phases.
            if events.count == 1 {
                let frame = try Self.frame(snapshot("2", working: true, updated: 2))
                return ([(0, [frame])], false)
            }
            return ([], false)
        }
        switch events.count {
        case 1:
            let changed = Self.recordValues(working: true, ticketBUpdated: 2)
            return ([(0, [try Self.frame(snapshot("1", working: false, updated: 1)),
                          try Self.frame(patch(from: "1", to: "2", upserts: [changed[3], changed[4]])),
                          try Self.frame(patch(from: "5", to: "6", upserts: []))])], true)
        case 2:
            let evictA = try Self.frame(patch(from: "7", to: "7b", upserts: [], evictions: [["kind": "ticket", "id": "A"]], members: [["kind": "ticket", "id": "B"]]))
            return ([(1, [Data(": heartbeat\n\n".utf8), try Self.frame(snapshot("7", working: true, updated: 2))]), (2.5, [evictA])], false)
        default: return ([(0, [try Self.frame(snapshot("8", working: true, updated: 2))])], false)
        }
    }

    mutating func response(_ url: URL) throws -> Data {
        paths.append(url.path)
        if let failure { throw URLError(failure) }
        if url.path == "/api/executor/health", let healthFailure { throw URLError(healthFailure) }
        if url.path == "/api/navigation/view/snapshot" {
            let raw = URLComponents(url: url, resolvingAgainstBaseURL: false)!.queryItems!.first { $0.name == "view" }!.value!
            let request = try JSONSerialization.jsonObject(with: Data(raw.utf8)) as! [String: Any]
            let windows = request["windows"] as! [[String: Any]]
            sections = windows.map { $0["section"] as! String }
            return try JSONSerialization.data(withJSONObject: [
                "event": "snapshot", "wire_version": 3, "projection_version": 8, "view_id": "v", "scope_generation": request["scope_generation"]!, "ordering_generation": "o",
                "coverage": Self.coverage(revision), "content_version": revision, "mode": "current", "authority": Self.authority,
                "content": ["records": [["kind": "chief", "id": "chief", "value": ["label": "Chief", "conversation_id": NSNull()]]],
                            "windows": Self.windows(windows), "counts": Self.counts]] as [String: Any])
        }
        if url.path == "/api/resource-versions" {
            if !supportsVersions { throw APIError(status: 404, message: "Not Found") }
            return try JSONSerialization.data(withJSONObject: ["epoch": epoch, "resources": [["key": "/api/workers/chief-of-staff/settings", "revision": revision]]])
        }
        let key = url.path == "/api/resource-body" ? URLComponents(url: url, resolvingAgainstBaseURL: false)!.queryItems!.first!.value! : url.path
        readKeys.append(key)
        if url.path == "/api/resource-body", !supportsVersions { throw APIError(status: 404, message: "Not Found") }
        let body: Any
        switch key {
        case "/api/workers/chief-of-staff/settings": body = ["future_field": "preserved", "employee_id": "chief", "label": "Chief " + revision, "recap": "", "skill": ["name": "chief", "description": "", "markdown_body": ""], "launch_defaults": ["employee_backend": "codex"]] as [String: Any]
        case "/api/conversation/backends":
            if let backendsFailure { throw URLError(backendsFailure) }
            let cards: [[String: Any]] = ["claude", "codex"].map { backend in
                ["backend_key": backend, "installed": true, "reasoning_effort_options": [], "default_model_id": backend + "-model",
                 "available_models": [["model_id": backend + "-model", "display_name": url.host!, "enabled": true]]]
            }
            let parts = URLComponents(url: url, resolvingAgainstBaseURL: false)!
            let machine = parts.queryItems?.first { $0.name == "machine_id" }?.value
            guard parts.queryItems?.contains(.init(name: "versioned", value: "true")) == true else {
                body = ["backends": cards]; break
            }
            body = ["epoch": epoch, "key": url.path + (machine.map { "?machine_id=" + $0 } ?? ""), "revision": revision, "body": ["backends": cards]] as [String: Any]
        case "/api/meta": body = [String: Any]()
        case "/api/machines": body = ["machines": [["machine_id": "mac", "name": machineName], ["machine_id": "studio", "name": "Second"]]]
        case "/api/updates": body = ["state": "not_checked", "app_sha": "running", "allowed_actions": [], "machines": [], "available_machines": [], "client_versions": [], "interruption": ["stops_agents": false, "agents": [], "machine_ids": []],
                                 "card": ["title": "Not checked for updates", "tone": "done", "detail": NSNull(), "action": NSNull(), "track": false, "impact": NSNull(), "warnings": [], "machines": []]] as [String: Any]
        case "/api/executor/health":
            let present = url.query == "machine_id=studio"
            body = ["mode": "remote", "presence": present ? "present" : "asleep",
                    "connection_state": present ? "ready" : "disconnected"]
        case "/api/review/queue": body = ["available": true, "installation_id": "installed",
                                          "counts": ["new_entries": 0, "skipped_entries": 0, "new_cards": 0, "skipped_cards": 0],
                                          "entries": []] as [String: Any]
        default: throw URLError(.unsupportedURL)
        }
        return try JSONSerialization.data(withJSONObject: url.path == "/api/resource-body" ? ["epoch": epoch, "key": key, "revision": revision, "body": body] : body)
    }
}
private final class RefreshProtocol: URLProtocol, @unchecked Sendable {
    static let state = OSAllocatedUnfairLock(initialState: RefreshFixture())
    /// Live frames come from the fixture's own fake socket, since `URLProtocol` cannot carry one.
    static var live: RefreshLiveTransport { RefreshLiveTransport(token: state.withLock { $0.token }) }
    static var session: URLSession {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [RefreshProtocol.self]
        config.httpAdditionalHeaders = ["X-Refresh-Fixture": state.withLock { $0.token }]
        return URLSession(configuration: config)
    }
    override class func canInit(with request: URLRequest) -> Bool { request.url?.host?.hasSuffix("refresh.invalid") == true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    private let stopped = OSAllocatedUnfairLock(initialState: false)
    override func startLoading() {
        let url = request.url!
        do {
            let data = try Self.state.withLock { try $0.response(url) }
            client?.urlProtocol(self, didReceive: HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        } catch let error as APIError {
            client?.urlProtocol(self, didReceive: HTTPURLResponse(url: url, statusCode: error.status, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(error.message.utf8))
            client?.urlProtocolDidFinishLoading(self)
        } catch { client?.urlProtocol(self, didFailWithError: error) }
    }
    override func stopLoading() { stopped.withLock { $0 = true } }
}

/// These cases exercise shared admission, not a second HTTP host. The controlled
/// transport deliberately completes a canceled read to prove the generation fence.
@MainActor final class ResourceOwnerTests: XCTestCase {
    private func owner(_ fixture: OwnerTransport, cacheStore: LocalStore? = nil, api: APIClient? = nil,
                       deadlineClock: ResourceDeadlineClock = .system) -> ResourceOwner {
        ResourceOwner(api: api ?? APIClient(baseURL: URL(string: "https://owner.invalid")!), transport: ResourceTransport(
            versions: { _, keys in await fixture.probe(keys) },
            read: { api, key, _ in try await fixture.read(api.baseURL.absoluteString, key) }),
            cacheStore: cacheStore ?? LocalStore(url: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).appendingPathComponent("owner.store")),
            deadlineClock: deadlineClock)
    }
    private func until(_ condition: @escaping () async -> Bool) async throws {
        for _ in 0..<200 {
            if await condition() { return }
            try await Task.sleep(for: .milliseconds(5))
        }
        XCTFail("Controlled transport did not reach its boundary")
    }
    func testForegroundAndNetworkReturnResetOnlyActiveReadBackoff() async throws {
        let transport = OwnerTransport(); await transport.failReads()
        let api = APIClient(baseURL: URL(string: "https://refresh.invalid")!, session: RefreshProtocol.session)
        let shared = owner(transport, api: api)
        let active = shared.handle(ResourceRegistration<String>(key: "/api/recovery"))
        let inactive = shared.handle(ResourceRegistration<String>(key: "/api/inactive-recovery"))
        active.acquire(); defer { active.release(); shared.stop() }
        await active.refresh(); await inactive.refresh()
        let inactiveRetry = inactive.entry.retryAt
        shared.start()
        try await until { active.entry.retryAt > Date() }
        await transport.recover()
        shared.start() // The previous foreground run may still be unwinding.
        XCTAssertLessThan(active.entry.retryAt, Date())
        try await until { active.value == "1" && active.error == nil }
        XCTAssertEqual(inactive.entry.retryAt, inactiveRetry)
        await transport.failReads()
        // A read of the older run can still be on its way and answer the first refresh.
        for _ in 0..<5 where active.error == nil { await active.refresh() }
        XCTAssertGreaterThan(active.entry.retryAt.timeIntervalSinceNow, 25)
        await transport.recover(); shared.resumeActiveReads()
        XCTAssertLessThan(active.entry.retryAt, Date())
        try await until { active.error == nil }
        XCTAssertLessThan(active.entry.retryAt, Date())
    }

    func testStartRestoresCacheForDemandWhoseRestoreWasCancelledByStop() async throws {
        let cache = LocalStore(url: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).appendingPathComponent("owner.store"))
        let key = "/api/cancelled-restore", server = "https://refresh.invalid"
        let saved = ResourceCacheEnvelope(schemaIdentity: ResourceCacheEnvelope.schema, server: server,
                                          key: key, data: Data("\"Saved display\"".utf8), epoch: "e", revision: "1")
        try await cache.cacheResponse(server: server, id: ResourceCacheEnvelope.identity(key), data: JSONEncoder().encode(saved))
        let transport = OwnerTransport(); await transport.failReads()
        let shared = owner(transport, cacheStore: cache, api: APIClient(baseURL: URL(string: server)!, session: RefreshProtocol.session))
        let handle = shared.handle(ResourceRegistration<String>(key: key))
        handle.acquire(); let cancelled = handle.entry.restoring
        shared.stop(); await cancelled?.value
        XCTAssertNil(handle.value)
        shared.start(); await handle.entry.restoring?.value
        XCTAssertEqual(handle.value, "Saved display")
        XCTAssertTrue(handle.isStale)
        handle.release(); shared.stop()
    }

    func testBodyNewerThanEarlierProbeIsConfirmedAndAcceptedWithoutAnotherBodyRead() async throws {
        let transport = OwnerTransport(); await transport.holdFirst()
        let shared = owner(transport)
        let lookup = Task { try await shared.read(ResourceRegistration<String>(key: "/api/newer-body")) }
        try await until { await transport.count == 1 }
        await transport.setRevision("2"); await shared.reconcile(waitForReads: false)
        await transport.setRevision("3"); await transport.finishFirst(revision: "3")
        let value = try await lookup.value
        XCTAssertEqual(value, "3")
        let count = await transport.count
        XCTAssertEqual(count, 1, "A coherent body newer than the earlier probe needs confirmation, not another body")
        shared.stop()
    }

    func testNewerBodySurvivesLateOlderProbeDuringConfirmation() async throws {
        let transport = OwnerTransport(); await transport.holdFirst()
        let shared = owner(transport)
        let lookup = Task { try await shared.read(ResourceRegistration<String>(key: "/api/newer-confirmation")) }
        try await until { await transport.count == 1 }
        await transport.setRevision("2"); await shared.reconcile(waitForReads: false)
        await transport.setRevision("4"); await transport.holdProbe()
        await transport.finishFirst(revision: "4")
        try await until { await transport.probeHeld }
        await transport.overrideNextProbeRevision("3")
        await shared.reconcile(waitForReads: false)
        await transport.finishProbe()
        let value = try await lookup.value
        XCTAssertEqual(value, "4")
        let count = await transport.count
        XCTAssertEqual(count, 1, "A late older probe cannot reject a coherently confirmed newer body")
        shared.stop()
    }

    func testReopenWithHeldVersionChecksAndReadsOnlyAChangedBody() async throws {
        let transport = OwnerTransport()
        let shared = owner(transport)
        let handle = shared.handle(ResourceRegistration<String>(key: "/api/reopened"))
        let plain = shared.handle(ResourceRegistration<String>(key: "/api/plain", versioned: false, signalRefreshInterval: 0.01))
        defer { plain.release(); shared.stop() }
        plain.acquire(); handle.acquire()
        try await until { await transport.count == 2 }
        await shared.reconcile()
        try await until { await transport.count == 3 }
        handle.release()
        try await Task.sleep(for: .milliseconds(30))
        let probes = await transport.probeBatches.count
        handle.acquire()
        try await until { await transport.probeBatches.count == probes + 1 }
        for _ in 0..<10 { await Task.yield() }
        let unchangedReads = await transport.readKeys
        XCTAssertEqual(unchangedReads.count, 3, "An open reads neither an unchanged held copy nor a due plain entry")
        handle.release()
        await transport.setRevision("2")
        handle.acquire()
        try await until { let keys = await transport.readKeys; return keys.count == 4 && keys.last == "/api/reopened" }
        try await until { handle.value == "2" }
        handle.release()
    }

    /// Risk: a screen closes after its read was scheduled and before the read started. The
    /// key stayed scheduled, so no later signal could read that resource again.
    func testSignalReadsAScreenThatClosedBeforeItsScheduledReadStarted() async throws {
        let transport = OwnerTransport()
        let shared = owner(transport)
        let handle = shared.handle(ResourceRegistration<String>(key: "/api/closed-early"))
        handle.acquire(); defer { shared.stop() }
        try await until { handle.value == "1" && !handle.isStale }
        await transport.setRevision("2")
        // The check marks the copy stale just before it schedules the read. This release is
        // queued at that moment, so it runs before the scheduled read does.
        withObservationTracking { _ = handle.isStale } onChange: { Task { @MainActor in handle.release() } }
        await shared.reconcile(waitForReads: false)
        for _ in 0..<10 { await Task.yield() }
        XCTAssertEqual(handle.entry.demands, 0)
        let reads = await transport.count
        XCTAssertEqual(reads, 1, "The scheduled read never ran")
        handle.acquire(); defer { handle.release() }
        await shared.reconcile()
        try await until { handle.value == "2" }
    }

    func testInvalidatedCopyIsReadEvenWhenTheCheckReturnsTheHeldRevision() async throws {
        let transport = OwnerTransport()
        let shared = owner(transport)
        let handle = shared.handle(ResourceRegistration<String>(key: "/api/invalidated"))
        handle.acquire(); defer { handle.release(); shared.stop() }
        try await until { handle.value == "1" }
        // A mutation marks the copy stale, and its read fails. The stored revision does not move.
        await transport.failReads()
        shared.invalidate(["/api/invalidated"])
        try await until { handle.failure != nil }
        await transport.recover(); await transport.setBody("changed")
        handle.entry.retryAt = .distantPast
        await shared.reconcile()
        try await until { handle.value == "changed" }
        XCTAssertFalse(handle.isStale)
    }

    func testQueuedRecoveryDoesNotIssueReadsAfterStop() async throws {
        let transport = OwnerTransport()
        let shared = owner(transport, api: APIClient(baseURL: URL(string: "https://refresh.invalid")!, session: RefreshProtocol.session))
        let handle = shared.handle(ResourceRegistration<String>(key: "/api/stopped-recovery"))
        handle.acquire(); await handle.refresh()
        let reads = await transport.count, probes = await transport.probeBatches.count
        shared.start(); shared.resumeActiveReads(); shared.stop()
        for _ in 0..<10 { await Task.yield() }
        let stoppedReads = await transport.count, stoppedProbes = await transport.probeBatches.count
        XCTAssertEqual(stoppedReads, reads)
        XCTAssertEqual(stoppedProbes, probes)
        handle.release()
    }

    func testBothReadAttemptsObsoletedByProbesDoNotStartOutageBackoff() async throws {
        let transport = OwnerTransport(); await transport.holdFirst()
        let shared = owner(transport)
        let registration = ResourceRegistration<String>(key: "/api/changing-body")
        let handle = shared.handle(registration)
        let lookup = Task { try await shared.read(registration) }
        try await until { await transport.count == 1 }
        await transport.setRevision("2"); await shared.reconcile(waitForReads: false)
        await transport.holdFirst(); await transport.finishFirst()
        try await until { await transport.count == 2 }
        await transport.setRevision("3"); await shared.reconcile(waitForReads: false)
        await transport.finishFirst()
        do { _ = try await lookup.value; XCTFail("Both obsolete attempts require a fresh read") }
        catch { XCTAssertTrue(error.localizedDescription.contains("changed during refresh")) }
        XCTAssertLessThan(handle.entry.retryAt, Date())
        XCTAssertEqual(handle.entry.failures, 0)
        await handle.refresh()
        XCTAssertEqual(handle.value, "3", "A fresh retry is immediately available")
        shared.stop()
    }

    func testSharedDemandRejectsStaleBodyAndDoesNotReadInactiveKeys() async throws {
        let transport = OwnerTransport(); await transport.holdFirst()
        let owner = owner(transport)
        let one = owner.handle(ResourceRegistration<String>(key: "/api/example"))
        let two = owner.handle(ResourceRegistration<String>(key: "/api/example"))
        let inactive = owner.handle(ResourceRegistration<String>(key: "/api/inactive"))
        one.acquire(); two.acquire()
        defer { one.release(); two.release(); owner.stop() }
        try await until { await transport.count == 1 }
        XCTAssertTrue(one.entry === two.entry, "Two screens share the same accepted entry")
        let firstRead = try XCTUnwrap(one.entry.task, "The held V1 read")
        await transport.setRevision("2")
        await owner.reconcile(waitForReads: false)
        await transport.finishFirst()
        await one.refresh()
        XCTAssertEqual(two.value, "2")
        // The released V1 read has run to its end, so a stale body would have landed by now.
        await firstRead.value
        XCTAssertEqual(one.value, "2", "A canceled V1 body cannot replace the V2 body")
        let keys = await transport.readKeys
        XCTAssertEqual(keys, ["/api/example", "/api/example"])
        XCTAssertNil(inactive.value)
        one.release(); two.release()
        let before = await transport.count
        await owner.reconcile()
        let after = await transport.count
        XCTAssertEqual(before, after, "A global wake does not fetch an inactive body")
    }
    func testTwoActivePageDocumentsRefreshOnlyTheChangedPageAndList() async throws {
        let transport = OwnerTransport()
        let shared = self.owner(transport)
        let handles = ["/api/headlines", "/api/managers/A/page", "/api/managers/B/page"].map { shared.handle(ResourceRegistration<String>(key: $0)) }
        handles.forEach { $0.acquire() }; defer { handles.forEach { $0.release() }; shared.stop() }
        for handle in handles { await handle.refresh() }
        await transport.clearReads()
        await transport.setRevision("2", keys: ["/api/headlines", "/api/managers/A/page"])
        await shared.reconcile()
        let keys = await transport.readKeys
        XCTAssertEqual(Set(keys), ["/api/headlines", "/api/managers/A/page"])
        XCTAssertEqual(handles[2].value, "1")
    }
    func testBurstCoalescesReconciliationBoundsProbeBatchesAndStartsReadsAtOnce() async throws {
        let transport = OwnerTransport(); await transport.delayReads()
        let owner = self.owner(transport)
        let handles = (0..<65).map { owner.handle(ResourceRegistration<String>(key: "/api/resource/\($0)")) }
        handles.forEach { $0.acquire() }
        defer { handles.forEach { $0.release() }; owner.stop() }
        let first = Task { await owner.reconcile() }
        try await until { await transport.probeBatches.count == 2 }
        await withTaskGroup(of: Void.self) { group in
            for _ in 0..<10 { group.addTask { await owner.reconcile() } }
        }
        await first.value
        let batches = await transport.probeBatches, concurrency = await transport.maxConcurrent
        XCTAssertEqual(batches.count, 4, "A burst retains one active and one pending reconciliation")
        XCTAssertTrue(batches.allSatisfy { $0.count <= 64 })
        XCTAssertGreaterThan(concurrency, 3, "A demanded read never waits behind other reads")
        XCTAssertTrue(handles.allSatisfy { $0.value == "1" })
    }
    // One resource per clock. Advancing before the timer task starts also satisfies its wait.
    @MainActor private final class DeadlineTime {
        var now = Date(timeIntervalSince1970: 1_000)
        private var tick: AsyncStream<Void>.Continuation?
        var clock: ResourceDeadlineClock {
            ResourceDeadlineClock(now: { self.now }, sleepUntil: { date in
                while self.now < date {
                    try Task.checkCancellation()
                    let (ticks, tick) = AsyncStream<Void>.makeStream()
                    self.tick = tick
                    for await _ in ticks { break }
                }
            })
        }
        func advance(_ seconds: TimeInterval) {
            now.addTimeInterval(seconds)
            tick?.finish()
        }
    }

    func testDeadlineResumesAfterDemandReleaseAndReacquisition() async throws {
        let transport = OwnerTransport(), time = DeadlineTime()
        let shared = owner(transport, deadlineClock: time.clock)
        let deadline = time.now.timeIntervalSince1970 + 1
        let handle = shared.handle(ResourceRegistration<String>(key: "/api/deadline", nextRefreshAt: {
            $0 == "1" ? deadline : nil
        }))
        handle.acquire(); await handle.refresh()
        let original = try XCTUnwrap(handle.entry.deadline)
        handle.release()
        guard original.isCancelled else { return XCTFail("Release did not cancel the first deadline") }
        await original.value
        handle.acquire(); defer { handle.release(); shared.stop() }
        await handle.refresh()
        guard handle.entry.nextRefreshAt == deadline else { return XCTFail("Reacquisition lost the original deadline") }
        let resumed = try XCTUnwrap(handle.entry.deadline)
        let count = await transport.count
        await transport.setRevision("2")
        time.advance(1)
        await resumed.value
        let after = await transport.count
        XCTAssertEqual(after, count + 1)
    }

    func testDeadlineCrossedDuringReadFetchesFreshBody() async throws {
        let transport = OwnerTransport(), time = DeadlineTime()
        let shared = owner(transport, deadlineClock: time.clock)
        let midnight = time.now.timeIntervalSince1970 + 1
        let handle = shared.handle(ResourceRegistration<String>(key: "/api/day", nextRefreshAt: {
            $0 == "1" ? midnight : midnight + 86_400
        }))
        await transport.holdFirst()
        handle.acquire(); defer { handle.release(); shared.stop() }
        try await until { await transport.count == 1 }
        time.advance(2)
        await transport.setRevision("2")
        await transport.finishFirst()
        try await until { handle.value == "2" }
        let count = await transport.count
        XCTAssertEqual(count, 2)
        XCTAssertEqual(handle.entry.nextRefreshAt, midnight + 86_400)
    }

    func testRepeatedExpiredDeadlinesBackOffDespiteReconciliationUntilRelease() async throws {
        let transport = OwnerTransport(), time = DeadlineTime()
        let api = APIClient(baseURL: URL(string: "https://refresh.invalid")!, session: RefreshProtocol.session)
        let shared = owner(transport, api: api, deadlineClock: time.clock)
        defer { shared.stop() }
        let handle = shared.handle(ResourceRegistration<String>(key: "/api/skew", nextRefreshAt: { _ in 999 }))
        handle.acquire(); await handle.refresh()
        try await until { handle.entry.nextRefreshAt == 1_030 }
        shared.start() // Foreground recovery also asks for an automatic read outside the probe.
        for (index, delay) in [30.0, 60, 120, 120].enumerated() {
            // Signals and reconnects must not pull the next read forward or postpone it.
            await shared.reconcile()
            await shared.reconcile(includeUnversioned: true)
            await shared.reconcile()
            let count = await transport.count
            XCTAssertEqual(count, index + 2)
            let timer = try XCTUnwrap(handle.entry.deadline)
            guard handle.entry.nextRefreshAt == time.now.timeIntervalSince1970 + delay else {
                return XCTFail("Expected a retry after \(delay) seconds")
            }
            time.advance(delay)
            await timer.value
        }
        let pending = try XCTUnwrap(handle.entry.deadline)
        handle.release()
        time.advance(120)
        await pending.value
        let count = await transport.count
        XCTAssertEqual(count, 6, "No catch-up read after the last release")
    }
    func testServerRoundTripRejectsOldCallbackAndFailedRefreshRetainsContent() async throws {
        let transport = OwnerTransport(); await transport.holdFirst()
        let owner = owner(transport)
        let handle = owner.handle(ResourceRegistration<String>(key: "/api/example"))
        handle.acquire(); defer { handle.release(); owner.stop() }
        try await until { await transport.count == 1 }
        let oldRead = try XCTUnwrap(handle.entry.task, "The held read from the first generation")
        owner.configure(api: APIClient(baseURL: URL(string: "https://other.invalid")!))
        owner.configure(api: APIClient(baseURL: URL(string: "https://owner.invalid")!))
        await transport.setRevision("3"); await handle.refresh()
        await transport.finishFirst()
        // The old generation's read has run to its end, so its callback would have landed by now.
        await oldRead.value
        XCTAssertEqual(handle.value, "3", "A→B→A does not restore an old generation's authority")
        await transport.failReads(); await handle.refresh()
        XCTAssertEqual(handle.value, "3", "A failed refresh retains admitted live content")
        XCTAssertNotNil(handle.failure)
        XCTAssertNil(handle.error, "A read that cannot reach the server keeps the content with no note")
        let invalidOwner = ResourceOwner(api: APIClient(baseURL: URL(string: "https://bad.invalid")!), transport: ResourceTransport(
            versions: { _, _ in throw URLError(.timedOut) },
            read: { _, _, _ in ResourceRead(data: Data("42".utf8), epoch: "e", revision: "r") }))
        let invalid = invalidOwner.handle(ResourceRegistration<String>(key: "/api/bad"))
        await invalid.refresh()
        XCTAssertNil(invalid.value)
        XCTAssertNotNil(invalid.error)
        XCTAssertTrue(invalid.isStale, "An undecodable body cannot acquire freshness")
    }
    /// Risks: body getters used to decode on main, and identical bodies republished.
    /// One real owner host proves decode placement/count and stable lookup cost.
    func testDecodesOnceOffMainRetainsTypedValueAndSkipsUnchangedPublication() async throws {
        let shared = owner(OwnerTransport())
        let state = OSAllocatedUnfairLock(initialState: (count: 0, main: false))
        let registration = ResourceRegistration<String>(key: "/api/typed-cost", decode: { data in
            state.withLock { $0.count += 1; $0.main = $0.main || Thread.isMainThread }
            return try JSONDecoder().decode(String.self, from: data)
        })
        let handle = shared.handle(registration)
        await handle.refresh()
        let publication = handle.entry.publication
        let started = ContinuousClock.now
        for _ in 0..<10_000 {
            XCTAssertTrue(shared.handle(registration) === handle)
            XCTAssertEqual(handle.value, "1")
        }
        print("RESOURCE_HANDLE_LOOKUP_10000 \(started.duration(to: .now))")
        await handle.refresh()
        XCTAssertEqual(handle.entry.publication, publication)
        XCTAssertEqual(state.withLock { $0.count }, 1)
        XCTAssertFalse(state.withLock { $0.main })
        shared.stop()
    }

    /// A body can hang while version probes and an independent short-lived lookup
    /// remain live. The probe records a target instead of canceling the caller.
    func testOneShotSurvivesProbeAndProbeDoesNotWaitForHungBody() async throws {
        let transport = OwnerTransport(); await transport.holdFirst()
        let shared = owner(transport)
        let read = Task { try await shared.read(ResourceRegistration<String>(key: "/api/one-shot")) }
        try await until { await transport.count == 1 }
        await transport.setRevision("2")
        let start = ContinuousClock.now
        await shared.reconcile(waitForReads: false)
        let probeDuration = start.duration(to: .now)
        print("RESOURCE_PROBE_WITH_HELD_BODY \(probeDuration)")
        XCTAssertLessThan(probeDuration, .milliseconds(100))
        await transport.finishFirst()
        let value = try await read.value
        XCTAssertEqual(value, "2")
        let count = await transport.count
        XCTAssertEqual(count, 2, "Only the obsolete response needs one follow-up")
        shared.stop()
    }

    func testLaterProbeDuringDecodeCannotPublishObsoleteBody() async throws {
        let transport = OwnerTransport(), gate = DispatchSemaphore(value: 0)
        let decoding = OSAllocatedUnfairLock(initialState: false)
        let shared = owner(transport)
        let registration = ResourceRegistration<String>(key: "/api/decode-race", decode: { data in
            if data == Data("\"1\"".utf8) {
                decoding.withLock { $0 = true }
                gate.wait()
            }
            return try JSONDecoder().decode(String.self, from: data)
        })
        let lookup = Task { try await shared.read(registration) }
        try await until { decoding.withLock { $0 } }
        await transport.setRevision("2")
        await shared.reconcile(waitForReads: false)
        gate.signal()
        let value = try await lookup.value
        XCTAssertEqual(value, "2")
        XCTAssertEqual(shared.handle(registration).entry.publication, 1, "The obsolete decode never publishes")
        shared.stop()
    }

    func testAutomaticOutageRetriesAreBoundedAndManualRetryRemainsImmediate() async throws {
        let transport = OwnerTransport(); await transport.failReads()
        let shared = owner(transport)
        let handle = shared.handle(ResourceRegistration<String>(key: "/api/offline", versioned: false, signalRefreshInterval: 30))
        handle.acquire(); defer { handle.release(); shared.stop() }
        await handle.refresh()
        let count = await transport.count
        for _ in 0..<20 { await shared.reconcile(includeUnversioned: true) }
        let automaticCount = await transport.count
        XCTAssertEqual(automaticCount, count, "Repeated wakes and reconnects honor the failed-read backoff")
        XCTAssertGreaterThan(handle.entry.retryAt.timeIntervalSinceNow, 25)
        await handle.refresh()
        let manualCount = await transport.count
        XCTAssertEqual(manualCount, count + 1, "A person can retry without waiting for the automatic timer")
    }

    func testObservedNewRevisionMarksRetainedBodyStaleWithoutRepublishingEqualBytes() async throws {
        let transport = OwnerTransport()
        let actual = owner(transport)
        let handle = actual.handle(ResourceRegistration<String>(key: "/api/stale-until-admitted"))
        handle.acquire(); defer { handle.release(); actual.stop() }
        await handle.refresh()
        let publication = handle.entry.publication
        XCTAssertFalse(handle.isStale)
        await transport.setRevision("2"); await transport.setBody("1"); await transport.holdFirst()
        await actual.reconcile(waitForReads: false)
        try await until { await transport.count == 2 }
        XCTAssertTrue(handle.isStale, "A known changed revision revokes freshness while its body is pending")
        XCTAssertEqual(handle.value, "1")
        await transport.finishFirst(); await handle.refresh()
        XCTAssertFalse(handle.isStale)
        XCTAssertEqual(handle.entry.revision, "2")
        XCTAssertEqual(handle.entry.publication, publication, "Equal accepted bytes retain the typed value and publication")
    }

    #if DEBUG
    func testPlainSignalFallbackIsTrailingBoundedAndCatalogsStayQuiet() async throws {
        let transport = OwnerTransport()
        let actual = owner(transport)
        let start = Date(timeIntervalSince1970: 1_000)
        let deadline = start.addingTimeInterval(0.05)
        var now = start
        let (ticks, tick) = AsyncStream<Void>.makeStream()
        defer { tick.finish() }
        actual.fallbackClock = (now: { now }, sleepUntil: { date in
            XCTAssertEqual(date, deadline, "The first read sets the trailing deadline")
            for await _ in ticks { break }
        })
        let volatile = actual.handle(ResourceRegistration<String>(key: "/api/volatile", versioned: false, signalRefreshInterval: 0.05))
        let catalog = actual.handle(ResourceRegistration<String>(key: "/api/catalog", versioned: false))
        volatile.acquire(); catalog.acquire()
        defer { volatile.release(); catalog.release(); actual.stop() }
        await volatile.refresh(); await catalog.refresh()
        await transport.clearReads()
        await transport.setRevision("2")
        await actual.reconcile()
        let fallback = try XCTUnwrap(volatile.entry.fallback)
        now = start.addingTimeInterval(0.049)
        await actual.reconcile()
        XCTAssertEqual(volatile.entry.fallback, fallback, "A second signal keeps the original deadline")
        let earlyReads = await transport.readKeys
        XCTAssertEqual(earlyReads, [])
        now = deadline
        tick.yield()
        await fallback.value
        XCTAssertEqual(volatile.value, "2")
        XCTAssertEqual(catalog.value, "1", "A catalog without signal demand waits for mount/reconnect/manual refresh")
        let reads = await transport.readKeys
        XCTAssertEqual(reads, [volatile.key])
    }
    #endif

    func testTerminalFailureDiscardsBodyButTransientFailureRetainsIt() async throws {
        let transport = OwnerTransport()
        let cache = LocalStore(url: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).appendingPathComponent("owner.store"))
        let actual = owner(transport, cacheStore: cache)
        let handle = actual.handle(ResourceRegistration<String>(key: "/api/terminal", discardOnFailure: {
            ($0 as? APIError)?.message.hasPrefix("Broken Ticket:") == true
        }))
        await handle.refresh(); await cache.flushCache()
        XCTAssertEqual(handle.value, "1")
        let saved = await cache.cachedResponse(server: actual.server, id: ResourceCacheEnvelope.identity(handle.key))
        XCTAssertNotNil(saved)
        await transport.failReads(); await handle.refresh()
        XCTAssertEqual(handle.value, "1")
        await transport.failTerminal(); await handle.refresh()
        XCTAssertNil(handle.value)
        XCTAssertNotNil(handle.error)
        await transport.failTransientOnly()
        handle.acquire()
        await handle.refresh(); await handle.entry.restoring?.value
        XCTAssertNil(handle.value, "Revisiting offline cannot restore the disk body discarded after a terminal failure")
        XCTAssertNotNil(handle.failure)
        handle.release()
        await transport.recover(); await handle.refresh()
        XCTAssertEqual(handle.value, "1", "A successful fresh body can admit content again")
        await transport.failReads(); await handle.refresh()
        XCTAssertEqual(handle.value, "1", "Transient failures still retain the newly accepted content")
        actual.stop()
    }

    func testSharedReadDeduplicatesAndPublishesAcceptedMutation() async throws {
        let transport = OwnerTransport(); await transport.holdFirst()
        let owner = owner(transport)
        let handle = owner.handle(ResourceRegistration<String>(key: "/api/example"))
        async let first: () = handle.refresh()
        async let second: () = handle.refresh()
        try await until { await transport.count == 1 }
        await transport.finishFirst(); _ = await (first, second)
        let count = await transport.count
        XCTAssertEqual(count, 1)
        handle.accept("confirmed")
        XCTAssertEqual(handle.value, "confirmed", "Accepted mutation publication is observable without a second response copy")
        owner.stop()
    }

    /// Risk: a read that began before a change is shown as the answer to it. A Manager's
    /// workspace has no version, so nothing corrects that page later.
    func testChangeDuringAReadIsAnsweredByOneNewerRead() async throws {
        @MainActor final class Answers { var shown: [String?] = [] }
        let transport = OwnerTransport(), answers = Answers()
        let owner = owner(transport)
        let handle = owner.handle(ResourceRegistration<String>(key: "/api/manager", versioned: false))
        func settle() async { for _ in 0..<20 { await Task.yield() } }
        func ask(_ read: @escaping @MainActor () async -> Void) { Task { await read(); answers.shown.append(handle.value) } }
        await transport.holdFirst()
        handle.acquire(); defer { handle.release(); owner.stop() }
        try await until { await transport.count == 1 }
        await transport.setBody("server change")
        for _ in 0..<2 { ask { await handle.refreshAfterServerChange() } }
        await settle()
        var count = await transport.count
        XCTAssertEqual(count, 1, "A signal lets the running read end")
        await transport.holdFirst(); await transport.finishFirst()
        try await until { await transport.count == 2 }
        await settle()
        XCTAssertEqual(answers.shown, [], "The callers wait for the newer read")
        // A later signal asks for one more read, and the first callers do not wait for that one.
        await transport.setBody("later change")
        let later = Task { await handle.refreshAfterServerChange() }
        await settle()
        await transport.holdFirst(); await transport.finishFirst()
        try await until { await transport.count == 3 }
        try await until { await answers.shown.count == 2 }
        XCTAssertEqual(answers.shown, ["server change", "server change"])
        await transport.finishFirst(); await later.value; await settle()
        XCTAssertEqual(handle.value, "later change")
        count = await transport.count
        XCTAssertEqual(count, 3, "Two signals during one read give one more read")

        // A person's action replaces a running read at once, and answers the signal that waits too.
        answers.shown = []
        await transport.holdFirst()
        ask { await handle.refresh() }
        try await until { await transport.count == 4 }
        ask { await handle.refreshAfterServerChange() }
        await settle()
        await transport.setBody("own save"); await transport.holdFirst()
        let save = Task { await handle.refreshNow() }
        try await until { await transport.count == 5 }
        await transport.finishFirst(); await settle()
        XCTAssertEqual(answers.shown, [], "The callers of the stopped read wait for the new one")
        await transport.finishFirst(); await save.value
        try await until { await answers.shown.count == 2 }
        XCTAssertEqual(answers.shown, ["own save", "own save"])
        await settle()
        count = await transport.count
        XCTAssertEqual(count, 5, "One new read answers the person and the signal")
    }

    /// Risk: a Review card opens as late as the slowest read of another screen.
    func testAVersionCheckWaitsForNoReadOfAnotherScreen() async throws {
        @MainActor final class Answer { var came = false }
        let transport = OwnerTransport(), answer = Answer()
        let owner = owner(transport)
        let card = owner.handle(ResourceRegistration<String>(key: "/api/card"))
        let other = owner.handle(ResourceRegistration<String>(key: "/api/other"))
        card.acquire(); other.acquire()
        await card.refresh(); await other.refresh()
        await transport.clearReads(); await transport.holdFirst()
        await transport.setRevision("2", keys: ["/api/other"])
        let check = Task { await card.revalidate(); answer.came = true }
        try await until { await answer.came }
        try await until { await transport.readKeys == ["/api/other"] }
        XCTAssertEqual(other.value, "1", "The other read still runs")
        await transport.finishFirst(); await check.value
        card.release(); other.release(); owner.stop()
    }

    /// A Sidebar choice starts the page's reads before the page builds. The page's own demand,
    /// during the read or after it, takes that read instead of a second one.
    func testOpenedReadAnswersThePageThatMountsAfterTheChoice() async throws {
        let transport = OwnerTransport(); await transport.holdFirst()
        let owner = owner(transport)
        let handle = owner.handle(ResourceRegistration<String>(key: "/api/opened", versioned: false))
        let opened = handle.open()
        XCTAssertFalse(opened.started)
        try await until { await transport.count == 1 }
        XCTAssertTrue(opened.started, "The page switch may run once the read is on its way")
        handle.acquire()
        async let during: () = handle.revalidate()
        await transport.finishFirst(); await during
        await handle.revalidate()
        opened.release()
        var count = await transport.count
        XCTAssertEqual(count, 1)
        XCTAssertNotNil(handle.value, "Releasing the choice's demand keeps the page's read")
        handle.release()
        handle.acquire(); await handle.revalidate()
        count = await transport.count
        XCTAssertEqual(count, 2, "A later demand with no choice reads again")
        handle.release(); owner.stop()
    }
}
private actor OwnerTransport {
    var count = 0
    var readKeys: [String] = []
    private var revision = "1"
    private var body: String?
    private var revisions: [String: String] = [:]
    private var hold = false
    private var delay = false
    private var failure = false
    private var terminal = false
    private var active = 0
    var maxConcurrent = 0
    var probeBatches: [[String]] = []
    private var holdNextProbe = false
    var probeHeld = false
    private var probeOverride: String?
    private var pendingProbe: CheckedContinuation<ResourceVersions, Never>?
    private var savedProbe: ResourceVersions?
    private var held: [(saved: ResourceRead, read: CheckedContinuation<ResourceRead, Never>)] = []
    func holdFirst() { hold = true }
    func delayReads() { delay = true }
    func failReads() { failure = true }
    func failTerminal() { terminal = true }
    func failTransientOnly() { terminal = false; failure = true }
    func recover() { terminal = false; failure = false }
    func setRevision(_ value: String) { revision = value }
    func setBody(_ value: String) { body = value }
    func setRevision(_ value: String, keys: [String]) { for key in keys { revisions[key] = value } }
    func clearReads() { readKeys = [] }
    func holdProbe() { holdNextProbe = true }
    func overrideNextProbeRevision(_ revision: String) { probeOverride = revision }
    func finishProbe() { if let savedProbe { pendingProbe?.resume(returning: savedProbe) }; pendingProbe = nil; savedProbe = nil; probeHeld = false }
    func probe(_ keys: [String]) async -> ResourceVersions {
        probeBatches.append(keys)
        let snapshot = ResourceVersions(epoch: "epoch", resources: keys.map { .init(key: $0, revision: probeOverride ?? revisions[$0] ?? revision) })
        probeOverride = nil
        if holdNextProbe {
            holdNextProbe = false; savedProbe = snapshot; probeHeld = true
            return await withCheckedContinuation { pendingProbe = $0 }
        }
        return snapshot
    }
    func read(_ server: String, _ key: String) async throws -> ResourceRead {
        count += 1; readKeys.append(key)
        active += 1; maxConcurrent = max(maxConcurrent, active)
        defer { active -= 1 }
        if terminal { throw APIError(status: 400, message: "Broken Ticket: invalid") }
        if failure { throw URLError(.timedOut) }
        if delay { try? await Task.sleep(for: .milliseconds(20)) }
        let revision = revisions[key] ?? revision
        let result = ResourceRead(data: Data("\"\(body ?? revision)\"".utf8), epoch: "epoch", revision: revision)
        if hold { hold = false; return await withCheckedContinuation { held.append((result, $0)) } }
        return result
    }
    /// Ends the oldest held read.
    func finishFirst(revision: String? = nil) {
        guard !held.isEmpty else { return }
        let (saved, read) = held.removeFirst()
        read.resume(returning: revision.map { ResourceRead(data: Data("\"\($0)\"".utf8), epoch: "epoch", revision: $0) } ?? saved)
    }
}


/// The fixture's socket. A store from an earlier test holds that test's token, so its
/// subscriptions stay silent and uncounted. Each navigation subscription plays the
/// fixture's schedule of old stream chunks as envelopes.
private struct RefreshLiveTransport: LiveSocketTransport {
    let token: String
    func connect(_ request: URLRequest) -> any LiveSocketConnection { RefreshLiveConnection(token: token) }
}
private final class RefreshLiveConnection: LiveSocketConnection, @unchecked Sendable {
    private struct Open { var sequence = 0; var counted: Set<String> = []; var closed = false }
    private let token: String
    private let open = OSAllocatedUnfairLock(initialState: Open())
    private let frames = AsyncStream<String>.makeStream()
    private var iterator: AsyncStream<String>.Iterator
    init(token: String) { self.token = token; iterator = frames.stream.makeAsyncIterator() }

    func receive() async throws -> String {
        guard let frame = await iterator.next() else { throw URLError(.cancelled) }
        return frame
    }
    func send(_ text: String) async throws {
        let frame = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any])
        switch frame["op"] as? String {
        case "hello":
            let refused = RefreshProtocol.state.withLock { fixture in
                guard fixture.token == token, fixture.refuseSockets else { return false }
                fixture.refusedSockets += 1
                return true
            }
            if refused { throw URLError(.cannotConnectToHost) }
            RefreshProtocol.state.withLock { if $0.token == token { $0.socket = self } }
            emit(sub: nil, kind: "ready", data: #"{"heartbeat_ms":15000}"#)
        case "subscribe": try subscribe(frame)
        case "unsubscribe": release(frame["id"] as! String)
        default: break
        }
    }
    func close() {
        let counted = open.withLock { state -> Set<String> in
            state.closed = true
            defer { state.counted = [] }
            return state.counted
        }
        for _ in counted { RefreshProtocol.state.withLock { $0.openStreams -= 1 } }
        frames.continuation.finish()
    }

    func change() { emit(sub: nil, kind: "change", data: "{}") }
    private func emit(sub: String?, kind: String, data: String) {
        open.withLock { state in
            guard !state.closed else { return }
            state.sequence += 1
            let sub = sub.map { "\"\($0)\"" } ?? "null"
            frames.continuation.yield(#"{"seq":\#(state.sequence),"sub":\#(sub),"kind":"\#(kind)","data":\#(data)}"#)
        }
    }
    private func release(_ id: String) {
        if open.withLock({ $0.counted.remove(id) != nil }) { RefreshProtocol.state.withLock { $0.openStreams -= 1 } }
    }
    private func subscribe(_ frame: [String: Any]) throws {
        let id = frame["id"] as! String
        var query = URLComponents(string: "https://refresh.invalid/api/navigation/view/events")!
        query.queryItems = [URLQueryItem(name: "view", value: (frame["params"] as? [String: String])?["view"])]
        let components = query
        let plan: (schedule: [(delay: Double, chunks: [Data])], finish: Bool)?? = try RefreshProtocol.state.withLock { fixture in
            guard fixture.token == token else { return .some(nil) }
            if fixture.failStreams {
                _ = try? fixture.events(components.url!)
                return nil
            }
            let plan = try fixture.events(components.url!)
            fixture.openStreams += 1; fixture.maxOpenStreams = max(fixture.maxOpenStreams, fixture.openStreams)
            return .some(plan)
        }
        // A refused subscription fails by itself, and the socket stays open.
        guard let plan else { return emit(sub: id, kind: "ended", data: #"{"status":503,"detail":"offline"}"#) }
        // An earlier test's store stays silent.
        guard let (schedule, finish) = plan else { return }
        let closesSocket = RefreshProtocol.state.withLock { $0.closeSockets }
        open.withLock { _ = $0.counted.insert(id) }
        for (index, step) in schedule.enumerated() {
            DispatchQueue.global().asyncAfter(deadline: .now() + step.delay) { [self] in
                guard open.withLock({ $0.counted.contains(id) }) else { return }
                for chunk in step.chunks {
                    let text = String(decoding: chunk, as: UTF8.self)
                    guard let event = text.range(of: "event: "), let data = text.range(of: "\r\ndata: ") else { continue }
                    let name = String(text[event.upperBound..<data.lowerBound])
                    let json = text[data.upperBound...].trimmingCharacters(in: .whitespacesAndNewlines)
                    emit(sub: id, kind: name, data: json)
                }
                if finish, closesSocket { return close() }
                if finish, index == schedule.count - 1 { emit(sub: id, kind: "ended", data: #"{"reason":"closed"}"#) }
            }
        }
    }
}
