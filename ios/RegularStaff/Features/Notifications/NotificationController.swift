import Foundation
import Observation
#if canImport(UIKit)
import UIKit
#endif
import UserNotifications

@MainActor @Observable final class NotificationController {
    static let shared = NotificationController()
    var authorization: UNAuthorizationStatus = .notDetermined
    var pendingOpen: NotificationOpen?
    private(set) var verifiedMove: URL?
    var routingError: String?
    var registrationMessage = "Server delivery is not connected yet."
    var requestingPermission = false
    /// Turned off is the phone's own choice, not one home's: it holds after a new start, an
    /// update of the app and a change of home.
    private(set) var turnedOff: Bool
    private(set) var changing = false
    private var deviceToken: String?
    /// The Apple token behind `registeredDevice`, which can hold an address instead.
    private var registeredToken: String?
    private var registeredDevice: NativePushRegistration?
    private var registeredPassID: String?
    private var registeredServer: URL?
    private var registeredConnection: UUID?
    private var lastConnection: UUID?
    private var registering = false
    /// A stop finished while a registration was on its way. The home can handle the two in
    /// either order, so one more registration follows.
    private var registerAgain = false
    private var registeringConnection: UUID?
    /// Only a person who opened the app can wait for the proof.
    private var opened = false
    /// The one wait after which the app registers again by itself. It runs only while the app is open.
    private var retry: Task<Void, Never>?
    /// The push service still owes an answer, so a fault of the home does not end the retries.
    private var retryDue = false
    private let sleep: @Sendable (Double) async throws -> Void
    private static let waitsForApple = "Waiting for Apple to confirm this iPhone. Keep the app open for a moment."
    private static let notConfirmed = "Apple did not confirm this iPhone yet. Open the app again later."
    private(set) var homeStillNotifies = false
    private(set) var leftHomeStillNotifies: URL?
    private var stopping = Set<URL>()
    private let defaults: UserDefaults
    private static let registrationsKey = "regularstaff.push.registrations"
    private static let turnedOffKey = "regularstaff.push.turnedOff"
    private var liveActivityTokens = LiveActivityTokens()
    private var registrationVersion: Int?
    private var reportScope = UUID()
    private var reports = ReviewActivityReports()
    private var reporting = false
    private var observedGeneration = 0
    var refreshInventory: ((Int) -> Void)?
    var leaveCards: (() -> Void)?
    var endLiveActivities: (() -> Void)?
    private var client: APIClient?
    private let notificationAuthorization: () async -> UNAuthorizationStatus
    private let bundleIdentifier: () -> String?
    private let registrationEnabled: Bool
    private let environment: String
    private let replyOutbox: Outbox
    private let passes: PushPassKeeper
    private let session: URLSession
    private let selectedServer: () -> URL?
    private let takeDeliveredProof: () async -> String?
    private let postLocalNotification: (UNNotificationRequest) async throws -> Void
    private let removeLocalNotifications: ([String]) -> Void
    private static let replyAlertsKey = "regularstaff.push.replyAlerts"
    private var posting = Set<String>()
    var visibleConversationID: String?

    init(registrationEnabled: Bool = (Bundle.main.object(forInfoDictionaryKey: "RegularStaffAPNsRegistrationEnabled") as? String) == "YES",
         environment: String = Bundle.main.object(forInfoDictionaryKey: "RegularStaffAPNsEnvironment") as? String ?? "development",
         replyOutbox: Outbox? = nil,
         defaults: UserDefaults = .standard,
         passStorage: PushPassStorage = .shared,
         pushServiceSession: URLSession = .shared,
         notificationAuthorization: @escaping () async -> UNAuthorizationStatus = {
             await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
         },
         bundleIdentifier: @escaping () -> String? = { Bundle.main.bundleIdentifier },
         selectedServer: @escaping () -> URL? = { AppStore.configuredBaseURL },
         takeDeliveredProof: @escaping () async -> String? = { await NotificationController.deliveredProof() },
         now: @escaping @MainActor () -> Date = { .now },
         sleep: @escaping @Sendable (Double) async throws -> Void = { try await Task.sleep(for: .seconds($0)) },
         removeLocalNotifications: @escaping ([String]) -> Void = { ids in
             let center = UNUserNotificationCenter.current()
             center.removePendingNotificationRequests(withIdentifiers: ids)
             center.removeDeliveredNotifications(withIdentifiers: ids)
         },
         postLocalNotification: @escaping (UNNotificationRequest) async throws -> Void = { request in
             try await UNUserNotificationCenter.current().add(request)
         }) {
        self.notificationAuthorization = notificationAuthorization
        self.bundleIdentifier = bundleIdentifier
        self.registrationEnabled = registrationEnabled
        self.environment = environment
        self.replyOutbox = replyOutbox ?? .shared
        self.defaults = defaults
        passes = PushPassKeeper(storage: passStorage, session: pushServiceSession, now: now)
        self.sleep = sleep
        session = pushServiceSession
        turnedOff = defaults.bool(forKey: Self.turnedOffKey)
        self.selectedServer = selectedServer
        self.takeDeliveredProof = takeDeliveredProof
        self.removeLocalNotifications = removeLocalNotifications
        self.postLocalNotification = postLocalNotification
    }

    private var permissionAllowsDelivery: Bool {
        if authorization == .authorized || authorization == .provisional { return true }
#if canImport(UIKit)
        if authorization == .ephemeral { return true }
#endif
        return false
    }

    private var wantsDelivery: Bool { permissionAllowsDelivery && !turnedOff }

    func turnOff() async {
        guard !changing else { return }
        changing = true
        defer { changing = false }
        turnedOff = true
        defaults.set(true, forKey: Self.turnedOffKey)
        endRetries()
        dropRegistration()
        // The app can close during the wait below.
        retireLeftPasses()
        Task { await sendPassDeletes() }
        endLiveActivities?()
        // A stop from before the last Turn on can still be on its way. It would hide this one.
        while let client, stopping.contains(where: { Self.same($0, client.baseURL) }) {
            try? await Task.sleep(for: .milliseconds(50))
        }
        await stopLeftHomes()
    }

    func turnOn() async {
        guard !changing else { return }
        changing = true
        defer { changing = false }
        turnedOff = false
        homeStillNotifies = false
        defaults.removeObject(forKey: Self.turnedOffKey)
        if authorization == .notDetermined { await requestPermission() }
        else if let client { await refresh(using: client) }
    }

    private func dropRegistration() {
        registeredToken = nil
        registeredDevice = nil
        registeredPassID = nil
        registeredServer = nil
        registeredConnection = nil
        registrationVersion = nil
        reportScope = UUID()
        reports = ReviewActivityReports()
    }

    func refresh(using client: APIClient) async {
        if let registeredServer {
            self.registeredServer = SettingsServerAddress.latest(registeredServer, in: defaults)
        }
        let changed = self.client?.baseURL != client.baseURL
        let connection = SettingsServerAddress.connection(to: client.baseURL, in: defaults)
        // A home that moved keeps its cards, and so does the first refresh after a start. A refresh
        // can still use the old address after the move is saved.
        let sameHome = if let connection, let lastConnection { connection == lastConnection }
            else { self.client.map { SettingsServerAddress.latest($0.baseURL, in: defaults) == SettingsServerAddress.latest(client.baseURL, in: defaults) } ?? true }
        if !sameHome {
            leaveCards?()
            liveActivityTokens = LiveActivityTokens(pushToStart: liveActivityTokens.pushToStart)
        }
        if let connection { lastConnection = connection }
        if changed || !sameHome {
            reportScope = UUID()
            registrationVersion = nil
            reports = ReviewActivityReports()
            observedGeneration = 0
            homeStillNotifies = false
        }
        self.client = client
        // A later change of home must find the address after a move.
        let known = registrations
        if changed, known.contains(where: { $0.connection != nil }) { registrations = known }
        retireLeftPasses()
        guard !NativeBuildGate.requiresUpdate(client.baseURL) else {
            Task { await stopLeftHomes() }
            return
        }
        refreshInventory?(observedGeneration)
        defer { Task { await stopLeftHomes() } }
        authorization = await notificationAuthorization()
        if turnedOff { return }
        if permissionAllowsDelivery {
#if canImport(UIKit)
            UIApplication.shared.registerForRemoteNotifications()
#endif
            opened = true
            await lookForDeliveredProof()
            // The home can have lost the registration meanwhile.
            await registerTokenIfPossible(renewing: registeredPassID != nil)
            await reportLiveActivityIfPossible()
            return
        }
        endRetries()
        retirePasses { _ in true }
        if registrationEnabled, !registering, let registeredDevice, let registeredServer {
            // Remove the last successful registration when permission is revoked.
            // Use its original server, even if Settings selected another one.
            registering = true
            defer { registering = false }
            do {
                try await NativePushAPI(client: APIClient(baseURL: registeredServer, session: client.session)).unregister(registeredDevice)
                registrations.removeAll { $0.home == registeredServer }
                dropRegistration()
                registrationMessage = "This device is disconnected from notifications."
            } catch { registrationMessage = "Could not disconnect this device: \(error.localizedDescription)" }
        }
    }

    // MARK: Proof of this iPhone

    func receivedProof(_ proof: String) async {
        guard passes.waitsForProof else { return }
        passes.take(proof: proof)
        registerAgain = registerAgain || registering
        await registerTokenIfPossible(renewing: registeredPassID != nil)
    }

    /// Apple brings the proof as a silent alert, which a closed app finds here.
    nonisolated static func deliveredProof() async -> String? {
        await withCheckedContinuation { continuation in
            UNUserNotificationCenter.current().getDeliveredNotifications { notifications in
                let found = notifications.compactMap { notification in
                    PushProof.value(in: notification.request.content.userInfo).map { (id: notification.request.identifier, proof: $0) }
                }
                UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: found.map(\.id))
                continuation.resume(returning: found.first?.proof)
            }
        }
    }

    private var canAskForProof: Bool {
#if canImport(UIKit)
        opened && UIApplication.shared.applicationState != .background
#else
        opened
#endif
    }

    private func lookForDeliveredProof() async {
        if passes.waitsForProof, let proof = await takeDeliveredProof() { passes.take(proof: proof) }
    }

    // MARK: Retry

    /// The next opening registers again, so nothing waits in the background.
    func leftScreen() {
        opened = false
        retry?.cancel()
        retry = nil
    }

    private func endRetries() {
        retry?.cancel()
        retry = nil
        retryDue = false
    }

    private func scheduleRetry() {
        guard canAskForProof, wantsDelivery, client != nil, let deviceToken else { return }
        retryDue = true
        retry?.cancel()
        let left = passes.waitLeft(for: deviceToken), sleep = sleep
        retry = Task {
            do { try await sleep(left > 0 ? left : 60) } catch { return }
            guard !Task.isCancelled else { return }
            // The registration below cancels a wait that is still there, and this one is over.
            retry = nil
            guard canAskForProof else { return }
            await lookForDeliveredProof()
            await registerTokenIfPossible(renewing: true)
        }
    }

    private func showWaitForProof() {
        registrationMessage = Self.waitsForApple
        Task {
            try? await Task.sleep(for: .seconds(20))
            guard registrationMessage == Self.waitsForApple else { return }
            registrationMessage = Self.notConfirmed
        }
    }

    // MARK: Homes this iPhone left

    /// It is saved before the token leaves the phone, so a lost answer or the end of the app
    /// cannot hide a registration.
    private var registrations: [HomePushRegistration] {
        get {
            let saved = defaults.data(forKey: Self.registrationsKey).flatMap { try? JSONDecoder().decode([HomePushRegistration].self, from: $0) } ?? []
            let inUse = connectionInUse
            return saved.map { registration in
                let home = registration.connection == nil ? SettingsServerAddress.latest(registration.home, in: defaults)
                    : registration.connection == inUse ? client?.baseURL ?? registration.home : registration.home
                return HomePushRegistration(home: home, device: registration.device, deviceID: registration.deviceID, told: registration.told,
                                            passID: registration.passID, connection: registration.connection)
            }
        }
        set { defaults.set(try? JSONEncoder().encode(newValue), forKey: Self.registrationsKey) }
    }

    private static func same(_ home: URL, _ other: URL?) -> Bool {
        other.map { LocalStore.origin($0) == LocalStore.origin(SettingsServerAddress.latest(home)) } ?? false
    }

    private func remember(_ registration: HomePushRegistration) {
        registrations = registrations.filter { !Self.same($0, home: registration.home, connection: registration.connection) } + [registration]
    }

    /// Two connections decide. Without them, only the address can.
    private static func same(_ registration: HomePushRegistration, home: URL?, connection: UUID?) -> Bool {
        guard let known = registration.connection else { return same(registration.home, home) }
        // Each registration of a direct home has the same Apple token.
        if registration.passID == nil, sameAddress(registration.home, home) { return true }
        return connection.map { $0 == known } ?? sameAddress(registration.home, home)
    }

    /// What a home says about its ID does not change this.
    private static func sameAddress(_ home: URL, _ other: URL?) -> Bool {
        other.map { LocalStore.origin($0) == LocalStore.origin(home) } ?? false
    }

    private var connectionInUse: UUID? { client.flatMap { SettingsServerAddress.connection(to: $0.baseURL, in: defaults) } }

    private func inUse(_ registration: HomePushRegistration) -> Bool {
        Self.same(registration, home: client?.baseURL, connection: connectionInUse)
    }

    /// Each pass of a home that must not send any more goes on the delete list. The next
    /// registration then makes a new pass.
    private func retirePasses(where leaves: (_ connection: UUID) -> Bool) {
        let retired = (try? passes.retire(where: leaves)) ?? []
        if retired.contains(where: { $0.id == registeredPassID }) { registeredToken = nil }
        // The registration that is under way can still end well, but its pass is gone.
        if registering, retired.contains(where: { $0.connection == registeringConnection }) { registerAgain = true }
    }

    private func retireLeftPasses() {
        let inUse = connectionInUse
        retirePasses { turnedOff || (inUse != nil && $0 != inUse) }
        // The next home never gets the token or the address of the last one.
        if let inUse, let registeredConnection, registeredConnection != inUse { dropRegistration() }
    }

    /// It needs no home, so a delete that waits also goes out after Remove.
    func sendPassDeletes() async { await passes.sendDeletes() }

    /// A home whose pass is deleted cannot send, also when it did not answer.
    private func canStillSend(_ registration: HomePushRegistration) -> Bool {
        registration.passID.map { passes.canStillSend($0) } ?? true
    }

    func waitsForPushService(_ home: URL?) -> Bool {
        registrations.contains { Self.sameAddress($0.home, home) && $0.passID.map { passes.waitsForDelete($0) } == true }
    }

    /// While notifications are off on this iPhone, the home in use gets the stop request too. A
    /// registration that is under way there gets it when it ends, so the stop comes last.
    private func stopLeftHomes() async {
        guard registrationEnabled, let client else { return }
        retireLeftPasses()
        let deletes = Task { await sendPassDeletes() }
        guard !NativeBuildGate.requiresUpdate(client.baseURL) else { return }
        let left = registrations.filter { registration in
            (!inUse(registration) || (turnedOff && !registering)) && !stopping.contains(registration.home)
        }
        for registration in left { stopping.insert(registration.home) }
        await withTaskGroup(of: (HomePushRegistration, Bool).self) { group in
            for registration in left {
                group.addTask { (registration, await NativePushAPI.stop(registration, session: client.session)) }
            }
            for await (registration, stopped) in group {
                if registration.passID != nil { await deletes.value }
                stopping.remove(registration.home)
                if turnedOff, inUse(registration) { homeStillNotifies = !stopped && canStillSend(registration) }
                if !turnedOff, inUse(registration) {
                    // The person came back to this home meanwhile. Register again after the stop.
                    await registerAfterStop()
                } else if stopped {
                    registrations.removeAll { $0.home == registration.home && $0.connection == registration.connection }
                    // Both addresses can be the same home, which then forgot this iPhone's only
                    // token. Register again after the stop.
                    await registerAfterStop()
                } else if !registration.told, canStillSend(registration), permissionAllowsDelivery, !inUse(registration),
                          !Self.sameAddress(registration.home, client.baseURL), registrations.contains(registration) {
                    var next = registration
                    next.told = true
                    remember(next)
                    leftHomeStillNotifies = registration.home
                }
            }
        }
    }

    private func registerAfterStop() async {
        registeredServer = nil
        registerAgain = registering
        await registerTokenIfPossible()
    }

    func toldAboutLeftHome() { leftHomeStillNotifies = nil }

    func requestPermission() async {
        guard !requestingPermission else { return }
        requestingPermission = true
        defer { requestingPermission = false }
        do {
            _ = try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])
            if let client { await refresh(using: client) }
        } catch { registrationMessage = error.localizedDescription }
    }

    /// A push-to-start launch has no scene and no foreground refresh, so the device must register
    /// itself against the selected server.
    func resumeWithoutScene() async {
        let selected = registrationEnabled && client == nil ? selectedServer() : nil
        if let selected {
            client = APIClient(baseURL: selected, session: session)
            lastConnection = connectionInUse
        }
        retireLeftPasses()
        Task { await sendPassDeletes() }
        guard selected != nil else { return }
        authorization = await notificationAuthorization()
#if canImport(UIKit)
        if wantsDelivery { UIApplication.shared.registerForRemoteNotifications() }
#endif
    }

    func liveActivityTokensChanged(_ tokens: LiveActivityTokens) {
        liveActivityTokens = tokens
        observedGeneration = max(observedGeneration, max(tokens.observedGeneration, tokens.activities.compactMap(\.generation).max() ?? 0))
        reports.append(tokens, observedGeneration: observedGeneration)
        Task { await reportLiveActivityIfPossible() }
    }

    private func reportLiveActivityIfPossible() async {
        guard !reporting else { return }
        reporting = true
        defer { reporting = false }
        while registrationEnabled, let client, let device = registeredDevice, let token = registeredToken, token == deviceToken,
              registeredServer == client.baseURL, let version = registrationVersion,
              let report = reports.next() {
            let scope = reportScope
            do {
                var snapshot = report.snapshot
                if let registeredPassID {
                    let pass = try await passes.renewCards(ofPass: registeredPassID, snapshot)
                    guard scope == reportScope else { continue }
                    if pass.id != registeredPassID {
                        reports.finish(success: false)
                        registeredToken = nil
                        Task { await registerTokenIfPossible() }
                        break
                    }
                    snapshot.pushToStart = snapshot.pushToStart == nil ? nil : pass.cardStart?.address
                    snapshot.updateToken = snapshot.updateToken == nil ? nil : pass.cardUpdate?.address
                }
                let response = try await NativePushAPI(client: client).reportLiveActivity(device, snapshot,
                    registrationVersion: version, revision: report.revision, observedGeneration: report.observedGeneration)
                guard scope == reportScope else { continue }
                reports.finish(success: true)
                if let generation = ReviewActivityInventory.accepted(response.generation), generation > observedGeneration {
                    observedGeneration = generation
                    // This must enumerate ActivityKit again, including when its last snapshot was empty.
                    refreshInventory?(observedGeneration)
                }
            } catch is PushPassKeeper.Refused {
                // It would fail again, and a newer report can have a good token.
                if scope == reportScope { reports.finish(success: true) }
            } catch {
                guard scope == reportScope else { continue }
                reports.finish(success: false)
                if error is PushService.Unavailable { scheduleRetry() }
                break // Explicit refresh retries. No concurrent request can overtake this one.
            }
        }
    }

    func receivedDeviceToken(_ token: Data) {
        let next = token.map { String(format: "%02x", $0) }.joined()
        if next != deviceToken {
            reportScope = UUID()
            registrationVersion = nil
            reports = ReviewActivityReports()
        }
        deviceToken = next
        Task { await registerTokenIfPossible() }
    }

    func forget() {
        forgetHomes()
#if canImport(UIKit)
        UIApplication.shared.unregisterForRemoteNotifications()
#endif
        UNUserNotificationCenter.current().removeAllDeliveredNotifications()
        UNUserNotificationCenter.current().removeAllPendingNotificationRequests()
    }

    /// Each other home that has the token gets one request to stop, from memory, and the erase
    /// does not wait for it.
    func forgetHomes() {
        endRetries()
        let others = registrations.filter { !inUse($0) }
        let session = client?.session ?? .shared
        for registration in others {
            Task {
                _ = await NativePushAPI.stop(registration, session: session)
                // The person can use this home again by now, also at another address.
                await registerAfterStop()
            }
        }
        deviceToken = nil; registeredToken = nil; registeredDevice = nil; registeredPassID = nil; registeredServer = nil; registeredConnection = nil; lastConnection = nil; registrationVersion = nil
        defaults.removeObject(forKey: Self.registrationsKey); leftHomeStillNotifies = nil
        defaults.removeObject(forKey: Self.turnedOffKey); turnedOff = false; homeStillNotifies = false
        defaults.removeObject(forKey: Self.replyAlertsKey)
        client = nil; pendingOpen = nil; routingError = nil
        reportScope = UUID(); reports = ReviewActivityReports(); observedGeneration = 0; leaveCards?()
        liveActivityTokens = LiveActivityTokens()
        registrationMessage = "Server delivery is not connected yet."
    }

    /// After `forgetHomes`, so that no registration makes a new pass. It throws when the Keychain
    /// still holds a pass of a home.
    func forgetPasses() throws {
        try passes.retire { _ in true }
        Task { await sendPassDeletes() }
    }

    func registrationFailed(_ error: Error) {
        registrationMessage = registrationEnabled
            ? "Apple could not register this device. Check your connection and try again."
            : "Server delivery is not connected yet."
    }

    func receivedTap(_ open: NotificationOpen?, notificationID: String? = nil) {
        guard notificationID != NotificationActions.homeBack else { return }
        guard let open else {
            routingError = "This notification has no supported Regular Staff destination. Open Review or the Sidebar to find the item."
            return
        }
        // Retained until the shell exists, including a launch from a terminated app.
        pendingOpen = open
    }

    func receivedReply(_ reply: NotificationReply?, text: String, notificationID: String) async {
        guard let reply else {
            await reportUnsentReply("This notification cannot receive a reply. Open the conversation in Regular Staff.", notificationID: notificationID)
            return
        }
        // A text reply can launch the app without a SwiftUI scene, so it must read the selected
        // server itself.
        guard let selected = selectedServer() else {
            await reportUnsentReply("Connect to your Regular Staff home before you reply.", notificationID: notificationID)
            return
        }
        let session = client?.session ?? .shared
        let saved = SettingsServerAddress.selection()
        var address = selected
        let currentReply = NotificationRouting.origin(SettingsServerAddress.latest(reply.serverURL).absoluteString)
            == NotificationRouting.origin(selected.absoluteString)
        // A reply from a newly moved server can arrive before the foreground sees the move.
        // Start at the saved address. The notification cannot direct a request.
        if !currentReply, let saved, saved.address == selected, saved.location != nil {
            do {
                address = try await SettingsServerAddress.resolve(saved, session: HomeLocation.probeSession(session))
                if address != selected { verifiedMove = address }
            } catch {
                await reportUnsentReply(NotificationReplies.ReplyError.anotherServer.localizedDescription, notificationID: notificationID)
                return
            }
        }
        let replyID: String
        do {
            replyID = try replyOutbox.enqueueNotificationReply(reply, text: text, notificationID: notificationID,
                                                               api: APIClient(baseURL: address, session: session))
        } catch {
            let target = NotificationRouting.origin(SettingsServerAddress.latest(reply.serverURL).absoluteString)
                == NotificationRouting.origin(address.absoluteString) ? reply : nil
            await reportUnsentReply("Reply not saved: \(error.localizedDescription)", notificationID: notificationID, reply: target)
            return
        }
        // Save a reply from the selected home before any network wait. The outbox survives a timeout.
        if currentReply, let saved, saved.address == selected, saved.location != nil {
            do {
                address = try await SettingsServerAddress.resolve(saved, session: HomeLocation.probeSession(session))
                if address != selected { verifiedMove = address }
            } catch { return }
        }
        guard !NativeBuildGate.requiresUpdate(address) else { return }
        let api = client.flatMap { $0.baseURL == address ? $0 : nil } ?? APIClient(baseURL: address, session: session)
        // Persist first: iOS grants a short action-handling window, not a repeating background
        // worker.
        await withTaskGroup(of: Void.self) { group in
            group.addTask { await self.replyOutbox.deliverNotificationReply(replyID, api: api) }
            group.addTask { try? await Task.sleep(for: .seconds(NotificationActions.backgroundAttemptSeconds)) }
            _ = await group.next()
            group.cancelAll()
        }
        await syncReplyAlerts(for: address)
    }

    private func reportUnsentReply(_ error: String, notificationID: String, reply: NotificationReply? = nil) async {
        routingError = error
        try? await postLocalNotification(Self.replyAlert(.notSaved, id: notificationID, server: selectedServer(), reply: reply))
    }

    enum ReplyFailure {
        case refused, unconfirmed, notSaved

        var enabled: Bool { self != .unconfirmed }
    }

    /// Keep attempts after dismissal so a relaunch cannot repeat an alert. Keep their IDs
    /// after deletion from the outbox until Notification Center has been cleared too.
    private var replyAlerts: [String: [String: String]] {
        get { defaults.dictionary(forKey: Self.replyAlertsKey) as? [String: [String: String]] ?? [:] }
        set { defaults.set(newValue, forKey: Self.replyAlertsKey) }
    }

    private func showingConversation(_ id: String) -> Bool {
        guard visibleConversationID == id else { return false }
#if canImport(UIKit)
        let window = UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first
        if window?.rootViewController?.presentedViewController != nil { return false }
#endif
        return true
    }

    func syncReplyAlerts(for url: URL) async {
        let server = LocalStore.server(url)
        guard let rows = try? replyOutbox.store.outgoing.failedReplies(server: server) else { return }
        let known = replyAlerts[server] ?? [:]
        let stale = Set(known.keys).subtracting(rows.map(\.id))
        if !stale.isEmpty {
            removeLocalNotifications(stale.map { "reply-failed-" + $0 })
            replyAlerts[server] = known.filter { !stale.contains($0.key) }
        }
        for row in rows {
            let failure: ReplyFailure = row.possiblyArrived ? .unconfirmed : .refused
            guard failure.enabled, replyAlerts[server]?[row.id] != row.refusalAttempt,
                  let conversation = row.conversationID, let work = replyOutbox.work(server, id: row.id),
                  let owner = work.owner, let name = work.notificationName,
                  work.state.rawValue == row.state, work.completed == row.completed, posting.insert(row.id).inserted else { continue }
            defer { posting.remove(row.id) }
            if !row.refusalHasPush && !turnedOff && !showingConversation(conversation) {
                let reply = NotificationReply(serverURL: url, conversationID: conversation, messageID: row.id, owner: owner, name: name)
                let request = Self.replyAlert(failure, id: row.id, server: url, reply: reply)
                let identifier = request.identifier
                do { try await postLocalNotification(request) } catch { continue }
                guard let current = try? replyOutbox.store.outgoing.summary(server: server, id: row.id),
                      current.state == row.state, current.refusalAttempt == row.refusalAttempt else {
                    removeLocalNotifications([identifier])
                    continue
                }
            }
            replyAlerts[server, default: [:]][row.id] = row.refusalAttempt
        }
    }

    nonisolated static func replyAlert(_ failure: ReplyFailure, id: String, server: URL?, reply: NotificationReply?) -> UNNotificationRequest {
        let content = UNMutableNotificationContent()
        let name = reply?.name ?? "Regular Staff"
        content.body = name
        switch failure {
        case .refused: content.title = "Reply not delivered"
        case .unconfirmed: content.title = "Reply may not have arrived"
        case .notSaved:
            content.title = "Reply not saved"
            content.body = "Write it again in \(name)."
        }
        content.sound = .default
        if let server {
            content.userInfo = ["server_url": server.absoluteString, "route": "/#/review"]
            if let reply {
                content.userInfo["failed_reply_conversation"] = reply.conversationID
                switch reply.owner {
                case .chief: content.userInfo["route"] = "/#/agents/chief-of-staff"
                case .manager(let id): content.userInfo["route"] = "/#/workspace/manager/\(id)"
                case .ticket(let id): content.userInfo["route"] = "/#/workspace/\(id)"
                }
            }
        }
        let identifier = failure == .notSaved ? id + ".reply-not-saved" : "reply-failed-" + id
        return UNNotificationRequest(identifier: identifier, content: content, trigger: nil)
    }

    func consumeOpen(for serverURL: URL) -> NotificationDestination? {
        guard let open = pendingOpen else { return nil }
        pendingOpen = nil
        guard NotificationRouting.origin(serverURL.absoluteString) == open.serverURL else {
            routingError = "This notification belongs to another Regular Staff server. Select that server in Settings, then find the item in Review or the Sidebar."
            return nil
        }
        return open.destination
    }

    private func registerTokenIfPossible(renewing: Bool = false) async {
        guard registrationEnabled else {
            registrationMessage = "Server delivery is not connected yet."
            return
        }
        // A home that removed this iPhone gets nothing, and no new ID is made for it.
        guard let deviceToken, let client, !registering, !NativeBuildGate.requiresUpdate(client.baseURL), !DeviceRemoval.isRemoved(from: client.baseURL),
              wantsDelivery else { return }
        guard ["development", "production"].contains(environment), let bundleID = bundleIdentifier() else {
            registrationMessage = "Push configuration is incomplete."
            return
        }
        guard renewing || deviceToken != registeredToken || client.baseURL != registeredServer || registrationVersion == nil else { return }
        registering = true
        retry?.cancel()
        retry = nil
        registerAgain = false
        registeringConnection = nil
        registrationMessage = "Connecting this device…"
        guard let id = try? NativeClientIdentity.deviceID() else {
            registering = false
            registrationMessage = "Could not register this device. Unlock this iPhone and try again."
            return
        }
        var connection: UUID?
        func current() -> Bool {
            self.deviceToken == deviceToken && self.client?.baseURL == client.baseURL && wantsDelivery
                && (connection == nil || connectionInUse == nil || connectionInUse == connection)
        }
        var registration: HomePushRegistration?
        func startAgain() async {
            registering = false
            await registerTokenIfPossible(renewing: registeredPassID != nil)
            // A registration of an earlier start can still need its stop.
            if let registration { await stopIfLeft(registration) } else { await stopLeftHomes() }
        }
        do {
            // A home that does not answer gets nothing, because one that uses the push service must
            // not get the Apple token.
            let way = try await NativePushAPI(client: client).way()
            guard current() else { return await startAgain() }
            connection = connectionInUse
            // A home that does not state its ID gets no pass, because it can be another home.
            if way == .service, connection == nil || SettingsServerAddress.selection(in: defaults)?.location == nil { throw URLError(.badServerResponse) }
            // Only the home in use can have a pass.
            retirePasses { way != .service || $0 != connection }
            Task { await sendPassDeletes() }
            var pass: PushPass?, renewed = false
            if way == .service, let connection {
                registeringConnection = connection
                (pass, renewed) = try await passes.renew(for: connection, appleToken: deviceToken, canAsk: canAskForProof)
                guard current() else { return await startAgain() }
            }
            guard way != .off else {
                endRetries()
                dropRegistration()
                registering = false
                registrationMessage = "This home sends no iPhone notifications."
                return
            }
            guard let address = pass == nil ? deviceToken : pass?.alert?.address else { throw PushService.Unavailable() }
            let device = NativePushRegistration(deviceToken: address, bundleId: bundleID, environment: environment)
            let sent = HomePushRegistration(home: client.baseURL, device: device, deviceID: id, passID: pass?.id, connection: connection)
            registration = sent
            remember(sent)
            let version = try await NativePushAPI(client: client).registerForLiveActivity(device, messageKey: pass?.messageKey)
            guard current() else { return await startAgain() }
            if let pass, !renewed, version == 1 {
                // The home did not know this address any more, so the service can have lost the pass.
                try passes.forgetRenewal(ofPass: pass.id)
                return await startAgain()
            }
            reportScope = UUID()
            registrationVersion = version
            reports = ReviewActivityReports()
            reports.append(liveActivityTokens, observedGeneration: observedGeneration)
            registeredToken = deviceToken
            registeredDevice = device
            registeredPassID = pass?.id
            registeredServer = registerAgain ? nil : client.baseURL
            registeredConnection = connection
            registrationMessage = "This device is registered for notifications."
            registering = false
            endRetries()
            await reportLiveActivityIfPossible()
        } catch let wait as PushPassKeeper.WaitsForProof {
            registering = false
            if wait.asked { showWaitForProof() } else { registrationMessage = Self.notConfirmed }
            scheduleRetry()
        } catch {
            registering = false
            if error is PushPassKeeper.Refused { retryDue = false }
            else if error is PushService.Unavailable { scheduleRetry() }
            else if retryDue {
                passes.countFault()
                scheduleRetry()
            }
            let words = ServerActionFailure.message(error)
            registrationMessage = words == error.localizedDescription ? "Could not register this device: " + words : words
        }
        // A token or server may change while registration is in flight. Refresh
        // that new pair, but leave failures to the explicit retry/next foreground.
        // A stop that finished meanwhile gets a registration after it.
        if turnedOff || registerAgain || self.deviceToken != deviceToken || self.client?.baseURL != client.baseURL {
            await startAgain()
        }
    }

    /// A registration that was under way during a change of home can land after the stop.
    private func stopIfLeft(_ registration: HomePushRegistration) async {
        guard client != nil, turnedOff || !inUse(registration) else { return }
        var next = registration
        next.told = registrations.first { Self.same($0, home: registration.home, connection: registration.connection) }?.told ?? registration.told
        remember(next)
        await stopLeftHomes()
    }
}

#if canImport(UIKit)
final class RegularStaffNotificationDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        let reply = UNTextInputNotificationAction(identifier: NotificationActions.reply, title: "Reply",
            options: [.authenticationRequired], textInputButtonTitle: "Send", textInputPlaceholder: "Reply")
        center.setNotificationCategories(Set([NotificationActions.messageCategory, NotificationActions.earlierMessageCategory].map {
            UNNotificationCategory(identifier: $0, actions: [reply], intentIdentifiers: [])
        }))
        // iOS can prepare the process before the first unlock and launch it after.
        OpenedApp.start.openIfReadable(unlocked: application.isProtectedDataAvailable)
        // A push-to-start can launch the app with no scene. The tokens must reach the server then too.
        OpenedApp.start.whenOpen { _ in
            NotificationController.shared.refreshInventory = { ReviewLiveActivityController.shared.refreshInventory(minimumGeneration: $0) }
            NotificationController.shared.leaveCards = { ReviewLiveActivityController.shared.leaveCards() }
            NotificationController.shared.endLiveActivities = { ReviewLiveActivityController.shared.endAll() }
            ReviewLiveActivityController.shared.watch { NotificationController.shared.liveActivityTokensChanged($0) }
            Task { await NotificationController.shared.resumeWithoutScene() }
        }
        return true
    }
    func applicationProtectedDataDidBecomeAvailable(_ application: UIApplication) {
        OpenedApp.start.openIfReadable(unlocked: true)
    }
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        NotificationController.shared.receivedDeviceToken(deviceToken)
    }
    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        NotificationController.shared.registrationFailed(error)
    }
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                           withCompletionHandler completionHandler: @escaping @Sendable (UNNotificationPresentationOptions) -> Void) {
        let proof = PushProof.value(in: notification.request.content.userInfo)
        Task { @MainActor in
            completionHandler(proof == nil ? [.banner, .list, .sound] : [])
            if let proof { await NotificationController.shared.receivedProof(proof) }
        }
    }
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                           withCompletionHandler completionHandler: @escaping @Sendable () -> Void) {
        let isDefaultTap = response.actionIdentifier == UNNotificationDefaultActionIdentifier
        // UIKit's notification response completion must run on the main thread; completing
        // off-main crashed on resume.
        let content = response.notification.request.content
        // The extension could not open an alert that arrived before the first unlock.
        let opened: [AnyHashable: Any]? = LockedAlert.open(content.userInfo)
        let userInfo = opened ?? content.userInfo
        let open = isDefaultTap ? NotificationRouting.parse(userInfo) : nil
        let proof = PushProof.value(in: content.userInfo)
        let text = response.actionIdentifier == NotificationActions.reply ? (response as? UNTextInputNotificationResponse)?.userText : nil
        let reply = text == nil ? nil : NotificationRouting.reply(userInfo, title: content.title)
        let notificationID = response.notification.request.identifier
        Task { @MainActor in
            let start = OpenedApp.start
            start.openIfReadable(unlocked: UIApplication.shared.isProtectedDataAvailable)
            if let proof { start.whenOpen { _ in Task { await NotificationController.shared.receivedProof(proof) } } }
            else if isDefaultTap { start.whenOpen { _ in NotificationController.shared.receivedTap(open, notificationID: notificationID) } }
            if let text {
                if start.opened != nil {
                    await NotificationController.shared.receivedReply(reply, text: text, notificationID: notificationID)
                } else {
                    // Before the first unlock the outbox cannot save the reply, so the person hears it.
                    try? await UNUserNotificationCenter.current().add(NotificationController.replyAlert(.notSaved, id: notificationID, server: reply?.serverURL, reply: reply))
                }
            }
            completionHandler()
        }
    }
}
#endif
