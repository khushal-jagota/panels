import AVFoundation
import SwiftUI
import VisionKit

/// The first screen before any home is saved: the scanner, then Connecting, then the waiting
/// step with its reason when the home cannot be used yet. "Type an address instead" stays in reach on the
/// scanner, for a technical person or a phone without camera access. A scanned code goes to
/// `scanned`, which asks before it connects. A typed address connects at once.
struct FirstConnectionView: View {
    let connection: FirstConnection
    /// True when the person is asked about the home.
    let scanned: (URL) -> Bool
    /// The address form, empty from the scanner or holding the address being tried.
    @State private var typing: TypedAddress?

    private struct TypedAddress: Identifiable {
        let initial: String
        var id: String { initial }
    }

    var body: some View {
        Group {
            switch connection.phase {
            case .scanning:
                ScanCodeScreen(found: scanned, typeAddress: { typing = TypedAddress(initial: "") })
            case .connecting(let home):
                ConnectingScreen(home: home)
            case .waiting(let home, let problem):
                WaitingScreen(home: home, problem: problem, scanAgain: connection.scanAgain,
                              editAddress: { typing = TypedAddress(initial: home.absoluteString) })
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(PanelsTheme.surface.ignoresSafeArea())
        .foregroundStyle(PanelsTheme.text)
        .sheet(item: $typing) { typed in
            ServerAddressSheet(initialAddress: typed.initial) { connection.connect(to: $0); return nil }
        }
    }
}

private struct ScanCodeScreen: View {
    let found: (URL) -> Bool
    let typeAddress: () -> Void
    @State private var camera = CameraAccess.current
    @State private var notACode = false

    var body: some View {
        VStack(spacing: 16) {
            VStack(spacing: 8) {
                Text("Scan the code on your Mac").font(.title2.weight(.semibold))
                Text("On your Mac, open Regular Staff, then Settings, and choose Add iPhone.")
                    .foregroundStyle(PanelsTheme.muted)
            }
            .multilineTextAlignment(.center)
            .padding(.horizontal, 24)
            .padding(.top, 32)

            // A square for the camera. A message with large text makes it taller.
            ZStack {
                Color.black.aspectRatio(1, contentMode: .fit).overlay {
                    if camera == .ready {
                        CodeScanner(read: { text in
                            if let home = ConnectLink.homeAddress(fromScanned: text) {
                                notACode = false
                                // Only a scan that opens the question plays the success haptic.
                                if found(home) { Haptics.play(.success) }
                            } else {
                                notACode = true
                            }
                        }, failed: { camera = .unavailable })
                    } else if camera == .unknown {
                        Color.black.task { camera = await CameraAccess.request() }
                    }
                }
                if camera == .denied {
                    VStack(spacing: 12) {
                        Text("Regular Staff needs the camera to scan the code.")
                        Button("Allow camera in Settings") {
                            if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
                        }
                        .buttonStyle(.bordered)
                    }
                    .padding(24)
                } else if camera == .unavailable {
                    VStack(spacing: 12) {
                        Text("The camera is not available here.")
                        Button("Type an address", action: typeAddress).buttonStyle(.bordered)
                    }
                    .padding(24)
                }
            }
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
            .background(.black)
            .foregroundStyle(.white)
            .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
            .padding(.horizontal, 24)
            .accessibilityIdentifier("first-connection.scanner")

            Text(notACode ? "That is not a Regular Staff code. Scan the code from Add iPhone." : " ")
                .font(.footnote)
                .foregroundStyle(PanelsTheme.muted)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 24)

            Spacer(minLength: 0)
            Button("Type an address instead", action: typeAddress)
                .buttonStyle(.plain)
                .foregroundStyle(PanelsTheme.muted)
                .multilineTextAlignment(.center)
                .frame(minHeight: 44)
                .padding(.bottom, 12)
                .accessibilityIdentifier("first-connection.type-address")
        }
        .scrollsWhenTall()
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in
            // The person can allow the camera in Settings and come back.
            // The camera can also come back after a call or another app used it.
            if camera == .denied || camera == .unavailable { camera = CameraAccess.current }
        }
    }
}

private struct ConnectingScreen: View {
    let home: URL

    var body: some View {
        VStack(spacing: 16) {
            Text("Connecting").font(.title2.weight(.semibold))
            HStack(spacing: 8) {
                ProgressView()
                Text("Connecting to your Regular Staff on \(HomeCheck.name(home))")
                    .foregroundStyle(PanelsTheme.muted)
            }
        }
        .multilineTextAlignment(.center)
        .padding(24)
        .frame(maxHeight: .infinity)
        .scrollsWhenTall()
        .accessibilityIdentifier("first-connection.connecting")
    }
}

/// The waiting step, with what stops the connection. For Tailscale it is the same step as on the
/// Mac: one button, and a plain line that the app carries on by itself.
private struct WaitingScreen: View {
    let home: URL
    let problem: HomeCheck.Problem
    let scanAgain: () -> Void
    let editAddress: () -> Void

    private var title: String {
        switch problem {
        case .tailscaleOff: "Now Tailscale on this iPhone"
        case .offline: "This iPhone is offline"
        case .refused: "This iPhone was not accepted"
        case .unreachable: "Your Regular Staff does not answer"
        case .updateNeeded: NativeBuildGate.message
        }
    }
    private var detail: String? {
        switch problem {
        case .tailscaleOff: "This iPhone reaches your Regular Staff through Tailscale, as your Mac does. Get it and sign in with the account on your Mac. It will ask to add a VPN: that is how Tailscale links your devices. Tap Allow."
        case .offline: "Connect it to Wi-Fi or mobile data."
        case .refused, .unreachable: problem.text(for: home)
        case .updateNeeded: nil
        }
    }

    var body: some View {
        VStack(spacing: 16) {
            Spacer(minLength: 0)
            Text(title).font(.title2.weight(.semibold))
            if let detail {
                Text(detail)
                    .foregroundStyle(PanelsTheme.muted)
            }
            // An update opens a new launch, so nothing waits here.
            if problem != .updateNeeded {
                HStack(spacing: 8) {
                    ProgressView()
                    Text("Regular Staff is waiting, and carries on by itself \(problem == .tailscaleOff ? "when Tailscale is on" : "when it can connect").")
                        .font(.footnote)
                        .foregroundStyle(PanelsTheme.muted)
                }
                .accessibilityElement(children: .combine)
            }
            Spacer(minLength: 0)
            if problem == .tailscaleOff {
                Link(destination: Self.appStore) {
                    Text("Get Tailscale").frame(maxWidth: .infinity, minHeight: 32)
                }
                .buttonStyle(.borderedProminent)
                .foregroundStyle(PanelsTheme.ink)
                .accessibilityIdentifier("first-connection.get-tailscale")
            } else if problem == .refused {
                Button(action: TailscaleApp.open) {
                    Text("Open Tailscale").frame(maxWidth: .infinity, minHeight: 32)
                }
                .buttonStyle(.borderedProminent)
                .foregroundStyle(PanelsTheme.ink)
                .accessibilityIdentifier("first-connection.open-tailscale")
            } else if problem == .updateNeeded {
                Link(destination: URL(string: "itms-beta://")!) {
                    Text("Open TestFlight").frame(maxWidth: .infinity, minHeight: 32)
                }
                .buttonStyle(.borderedProminent)
                .foregroundStyle(PanelsTheme.ink)
                .accessibilityIdentifier("first-connection.open-testflight")
            }
            if problem != .updateNeeded {
                Text("Waiting for \(HomeCheck.name(home))")
                    .font(.footnote)
                    .foregroundStyle(PanelsTheme.muted)
            }
            // Side by side, or one below the other when the text is large.
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 24) { otherWays }
                VStack(spacing: 8) { otherWays }
            }
            .buttonStyle(.plain)
            .foregroundStyle(PanelsTheme.muted)
        }
        .multilineTextAlignment(.center)
        .padding(24)
        .scrollsWhenTall()
        .accessibilityIdentifier("first-connection.tailscale")
    }

    @ViewBuilder private var otherWays: some View {
        Group {
            Button("Scan a different code", action: scanAgain)
            Button("Edit the address", action: editAddress)
                .accessibilityIdentifier("first-connection.edit-address")
        }
        .frame(minHeight: 44)
    }

    /// The App Store page shows Open when Tailscale is already installed, so one button serves both.
    static let appStore = URL(string: "https://apps.apple.com/app/tailscale/id1470499037")!
}

extension View {
    /// Fills the screen, and scrolls when large text makes the content taller than it.
    func scrollsWhenTall() -> some View {
        GeometryReader { space in
            ScrollView { frame(maxWidth: .infinity, minHeight: space.size.height) }
                .scrollBounceBehavior(.basedOnSize)
        }
    }
}

private enum CameraAccess: Equatable {
    case unknown, ready, denied, unavailable

    @MainActor static var current: CameraAccess {
        guard DataScannerViewController.isSupported else { return .unavailable }
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .notDetermined: return .unknown
        case .authorized: return DataScannerViewController.isAvailable ? .ready : .unavailable
        default: return .denied
        }
    }

    @MainActor static func request() async -> CameraAccess {
        _ = await AVCaptureDevice.requestAccess(for: .video)
        return current
    }
}

/// VisionKit's live scanner, reading QR codes only. It reports a code each time it comes into view.
private struct CodeScanner: UIViewControllerRepresentable {
    let read: (String) -> Void
    /// The scanner could not start, so the screen offers typing instead of a black square.
    let failed: () -> Void

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let scanner = DataScannerViewController(
            recognizedDataTypes: [.barcode(symbologies: [.qr])],
            qualityLevel: .balanced,
            isHighlightingEnabled: true
        )
        scanner.delegate = context.coordinator
        return scanner
    }

    /// The scanner starts once it is in the view tree. A start before the view is on screen
    /// can fail, so it tries once more on the next pass before it offers typing.
    func updateUIViewController(_ scanner: DataScannerViewController, context: Context) {
        context.coordinator.read = read
        Self.start(scanner, retry: true, failed: failed)
    }

    private static func start(_ scanner: DataScannerViewController, retry: Bool, failed: @escaping () -> Void) {
        guard !scanner.isScanning else { return }
        do { try scanner.startScanning() } catch {
            DispatchQueue.main.async { [weak scanner] in
                guard let scanner else { return }
                if retry { start(scanner, retry: false, failed: failed) } else { failed() }
            }
        }
    }

    static func dismantleUIViewController(_ scanner: DataScannerViewController, coordinator: Coordinator) {
        scanner.stopScanning()
    }

    func makeCoordinator() -> Coordinator { Coordinator(read: read) }

    @MainActor final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        var read: (String) -> Void
        /// Codes in view now. A code reports once while it stays in view, and again after it
        /// leaves and comes back, so Cancel does not block a second try.
        private var inView: Set<String> = []

        init(read: @escaping (String) -> Void) { self.read = read }

        func dataScanner(_ dataScanner: DataScannerViewController, didAdd addedItems: [RecognizedItem], allItems: [RecognizedItem]) {
            for case .barcode(let code) in addedItems {
                if let text = code.payloadStringValue, inView.insert(text).inserted { read(text) }
            }
        }

        func dataScanner(_ dataScanner: DataScannerViewController, didRemove removedItems: [RecognizedItem], allItems: [RecognizedItem]) {
            let still = Set(allItems.compactMap { item -> String? in
                if case .barcode(let code) = item { code.payloadStringValue } else { nil }
            })
            inView.formIntersection(still)
        }
    }
}
