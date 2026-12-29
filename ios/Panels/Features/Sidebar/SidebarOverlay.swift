import SwiftUI
import Observation
import QuartzCore
import UIKit

/// Motion clocks start on the first drawn frame so late frames skip nothing; page-opening choices
/// close with SidebarCardClose, which keeps moving while the page builds.
@MainActor @Observable final class SidebarPresentation {
    private(set) var offset: CGFloat = 0
    private(set) var opacity: Double = 1
    private(set) var shown = false
    private(set) var open = false

    @ObservationIgnored private var motion: Motion?
    @ObservationIgnored private var dragStart: CGFloat = 0
    @ObservationIgnored private var dragging = false
    @ObservationIgnored private lazy var ticker = FrameTicker { [weak self] now, frame in self?.step(now, frame: frame) }

    private struct Motion {
        enum Kind { case slide, fade }
        let kind: Kind
        let from: Double
        let to: Double
        var start: CFTimeInterval?
        var timing: RegularStaffTiming { kind == .slide ? .move : .state }
    }

    func progress(width: CGFloat) -> CGFloat { width > 0 ? min(1, offset / width) : 0 }

    // MARK: Finger

    func beginDrag() {
        stop()
        dragStart = offset
        dragging = true
        opacity = 1
        shown = true
    }

    func drag(_ translation: CGFloat, width: CGFloat) {
        guard dragging else { return }
        offset = SidebarMotion.position(dragStart + translation, width: width)
    }

    @discardableResult func endDrag(velocity: CGFloat, width: CGFloat, reduceMotion: Bool) -> Bool {
        guard dragging else { return false }
        dragging = false
        let opens = SidebarMotion.opens(offset: offset, velocity: velocity, width: width)
        open = opens
        let target = opens ? width : 0
        if reduceMotion {
            if opens { offset = target; finish() } else { start(.fade, to: 0) }
            return opens
        }
        start(.slide, to: target)
        return opens
    }

    // MARK: Button, dim and choice

    /// The button, a tap on the dim and a choice end any drag under way, so a second
    /// finger's tap and the first finger's drag do not both move the panel.
    func show(width: CGFloat, reduceMotion: Bool) {
        dragging = false
        open = true
        shown = true
        if reduceMotion {
            opacity = shownOpacity
            offset = width
            start(.fade, to: 1)
        } else {
            opacity = 1
            start(.slide, to: width)
        }
    }

    func hide(reduceMotion: Bool) {
        dragging = false
        guard shown else { return }
        open = false
        if reduceMotion {
            start(.fade, to: 0)
        } else {
            opacity = 1
            start(.slide, to: 0)
        }
    }

    func reset() {
        stop()
        dragging = false
        open = false
        settleClosed()
    }

    func fit(width: CGFloat) {
        guard open, !dragging else { return }
        stop()
        offset = width
        opacity = 1
    }

    // MARK: Frames

    private var shownOpacity: Double { motion == nil && offset == 0 ? 0 : opacity }

    private func start(_ kind: Motion.Kind, to target: Double) {
        if motion?.kind == kind && motion?.to == target { return }
        let from = kind == .slide ? offset : opacity
        guard from != target else { finish(); return }
        motion = Motion(kind: kind, from: from, to: target)
        ticker.start()
    }

    private func stop() {
        motion = nil
        ticker.stop()
    }

    func step(_ now: CFTimeInterval, frame: CFTimeInterval) {
        guard var motion else { return ticker.stop() }
        let start = motion.start ?? now - frame
        if motion.start == nil {
            motion.start = start
            self.motion = motion
        }
        let time = now - start
        let progress = motion.timing.progress(at: time)
        let value = progress == 1 ? motion.to : motion.from + (motion.to - motion.from) * progress
        switch motion.kind {
        case .slide: offset = value
        case .fade: opacity = value
        }
        if progress == 1 { finish() }
    }

    private func finish() {
        stop()
        if !open { settleClosed() }
    }

    private func settleClosed() {
        offset = 0
        opacity = 1
        shown = false
    }
}

@MainActor private final class FrameTicker: NSObject {
    private var link: CADisplayLink?
    private var requestedAt: CFTimeInterval = 0
    private let tick: @MainActor (CFTimeInterval, CFTimeInterval) -> Void

    init(tick: @escaping @MainActor (CFTimeInterval, CFTimeInterval) -> Void) { self.tick = tick }

    func start() {
        guard link == nil else { return }
        requestedAt = CACurrentMediaTime()
        let link = CADisplayLink(target: self, selector: #selector(frame(_:)))
        link.preferredFrameRateRange = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
        link.add(to: .main, forMode: .common)
        self.link = link
    }

    func stop() {
        link?.invalidate()
        link = nil
    }

    @objc private func frame(_ link: CADisplayLink) {
        // Ignore display link callbacks from before the panel mounted; a late one would start the
        // slide clock in the past.
        guard link.timestamp > requestedAt else { return }
        tick(max(CACurrentMediaTime(), link.targetTimestamp), link.targetTimestamp - link.timestamp)
    }
}

/// The close always ends: at the slide's end, when the app leaves the foreground, or at a
/// timeout.
@MainActor final class SidebarCardClose {
    private(set) var steps: SidebarCardCloseSteps!
    private var views: [UIView] = []
    private var animators: [UIViewPropertyAnimator] = []
    private var observers: [NSObjectProtocol] = []

    private init() {}

    static func start(panelOffset: CGFloat, dim: CGFloat, ready: @escaping () -> Bool = { true },
                      switchPage: @escaping () -> Void, end: @escaping () -> Void) -> SidebarCardClose? {
        guard panelOffset > 0,
              let window = UIApplication.shared.connectedScenes.compactMap({ ($0 as? UIWindowScene)?.keyWindow }).first else { return nil }
        let visible = window.safeAreaInsets.left + panelOffset
        let frame = CGRect(x: 0, y: 0, width: visible, height: window.bounds.height)
        guard let panel = window.resizableSnapshotView(from: frame, afterScreenUpdates: false, withCapInsets: .zero) else { return nil }
        let close = SidebarCardClose()
        close.steps = SidebarCardCloseSteps(switchPage: switchPage, end: {
            close.stopWatching()
            end()
        })
        panel.frame = frame
        // This layer's shadow matches the live SwiftUI panel, whose shadow radius is twice a
        // layer's.
        let traits = window.rootViewController?.traitCollection ?? window.traitCollection
        panel.layer.shadowColor = UIColor(RegularStaffTheme.Web.sidebarShadow).resolvedColor(with: traits).cgColor
        panel.layer.shadowOpacity = Float(dim)
        panel.layer.shadowRadius = 10.5
        panel.layer.shadowOffset = CGSize(width: 18, height: 0)
        panel.accessibilityElementsHidden = true
        window.addSubview(panel)
        close.views.append(panel)
        let slide = RegularStaffTiming.move.animator()
        slide.addAnimations { panel.frame.origin.x = -visible }
        // A UIKit animator's completion also runs when its slide is interrupted, at a position
        // other than the end.
        slide.addCompletion { _ in
            close.removeViews()
            close.steps.slideEnded()
        }
        slide.startAnimation()
        close.animators.append(slide)
        // Commit the slide now, so it moves even if the rest of this turn runs long.
        CATransaction.flush()
        // The shade is not committed with the slide, or the page darkens twice. Its colour fades,
        // not its alpha, so it keeps blocking a second tap.
        let shade = UIView(frame: window.bounds)
        let scrim = UIColor(RegularStaffTheme.Web.sidebarShade).resolvedColor(with: traits)
        shade.backgroundColor = scrim.withAlphaComponent(scrim.cgColor.alpha * dim)
        shade.accessibilityElementsHidden = true
        window.insertSubview(shade, belowSubview: panel)
        close.views.append(shade)
        let fade = RegularStaffTiming.move.animator()
        fade.addAnimations { shade.backgroundColor = scrim.withAlphaComponent(0) }
        fade.startAnimation()
        close.animators.append(fade)
        // A display link pauses in the background and an animation may never call its completion,
        // so leaving the foreground cuts the close short.
        for name in [UIApplication.willResignActiveNotification, UIApplication.didEnterBackgroundNotification] {
            close.observers.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { _ in
                MainActor.assumeIsolated { close.cutShort() }
            })
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + slide.duration + timeoutMargin) { close.cutShort() }
        close.arrive(ready: ready, frames: readyFrames)
        return close
    }

    private func arrive(ready: @escaping () -> Bool, frames: Int) {
        NextFrame.run { [self] in
            if ready() || frames == 0 { steps.frameArrived() } else { arrive(ready: ready, frames: frames - 1) }
        }
    }

    func dropSwitch() { steps.dropSwitch() }

    private func cutShort() {
        removeViews()
        steps.cutShort()
    }

    private func removeViews() {
        for animator in animators where animator.state == .active { animator.stopAnimation(true) }
        animators = []
        views.forEach { $0.removeFromSuperview() }
        views = []
    }

    private func stopWatching() {
        observers.forEach(NotificationCenter.default.removeObserver)
        observers = []
    }

    static let readyFrames = 6
    static let timeoutMargin: TimeInterval = 0.5
}

/// The page's heavy parts wait for the slide's end and a frame drawn after the switch, so they
/// never mount in the switch's frame.
@MainActor final class SidebarCardCloseSteps {
    private var switchPage: (() -> Void)?
    private var end: (() -> Void)?
    private var slideOver = false
    private var switchDrawn = false
    private let nextFrame: (@escaping () -> Void) -> Void

    init(switchPage: @escaping () -> Void, end: @escaping () -> Void,
         nextFrame: @escaping (@escaping () -> Void) -> Void = { NextFrame.run($0) }) {
        self.switchPage = switchPage
        self.end = end
        self.nextFrame = nextFrame
    }

    var ended: Bool { end == nil }

    func frameArrived() { runSwitch() }

    func dropSwitch() {
        guard switchPage != nil else { return }
        switchPage = nil
        switchDrawn = true
        release()
    }

    func slideEnded() {
        slideOver = true
        runSwitch()
        release()
    }

    /// The app left the foreground, or the timeout passed. A waiting switch runs now, and the
    /// close ends without waiting for frames, which a paused screen does not draw.
    func cutShort() {
        slideOver = true
        if let switchPage {
            self.switchPage = nil
            switchPage()
        }
        switchDrawn = true
        release()
    }

    private func runSwitch() {
        guard let switchPage else { return }
        self.switchPage = nil
        switchPage()
        nextFrame { [self] in
            switchDrawn = true
            release()
        }
    }

    private func release() {
        guard slideOver, switchDrawn, let end else { return }
        self.end = nil
        end()
    }
}

@MainActor final class NextFrame: NSObject {
    private let action: () -> Void
    private let called = CACurrentMediaTime()
    private init(_ action: @escaping () -> Void) { self.action = action }

    static func run(_ action: @escaping () -> Void) {
        // The link keeps its target until it is invalidated.
        CADisplayLink(target: NextFrame(action), selector: #selector(fire(_:))).add(to: .main, forMode: .common)
    }

    @objc private func fire(_ link: CADisplayLink) {
        // A new CADisplayLink can fire at once for a frame begun before the call, so that frame
        // must be skipped.
        guard link.timestamp > called else { return }
        link.invalidate()
        action()
    }
}

extension EnvironmentValues {
    @Entry var sidebarPageArriving = false
}

struct AfterSidebarClose<Content: View>: View {
    @Environment(\.sidebarPageArriving) private var arriving
    @State private var mounted = false
    /// The height that stays free for the content, so that a page keeps its scroll position.
    var room: CGFloat = 0
    @ViewBuilder let content: () -> Content

    var body: some View {
        if mounted || !arriving {
            content().onAppear { mounted = true }
        } else if room > 0 {
            Color.clear.frame(height: room)
        }
    }
}

/// Only this view reads the offset, so a moving finger redraws the Sidebar, not the shell.
struct SidebarOverlay: View {
    let presentation: SidebarPresentation
    let width: CGFloat
    let current: AppDestination
    let reviewBadge: Int
    let select: (AppDestination) -> Void
    let openSettings: () -> Void
    let openConnections: (ConnectionAccount?) -> Void
    let close: () -> Void
    let beginDrag: () -> Void
    let drag: (CGFloat) -> Void
    let endDrag: (CGFloat) -> Void

    var body: some View {
        let shown = presentation.progress(width: width)
        ZStack(alignment: .leading) {
            RegularStaffTheme.Web.sidebarShade.opacity(shown).ignoresSafeArea()
                .onTapGesture { close() }
                .accessibilityAddTraits(.isButton)
                .accessibilityLabel("Close sidebar")
            SidebarView(width: width, current: current, reviewBadge: reviewBadge,
                        opening: presentation.offset < width, select: select, openSettings: openSettings,
                        openConnections: openConnections)
                .frame(width: width)
                .background(RegularStaffTheme.Web.ground.ignoresSafeArea())
                .shadow(color: RegularStaffTheme.Web.sidebarShadow.opacity(shown), radius: 21, x: 18)
                .offset(x: presentation.offset - width)
        }
        .opacity(presentation.opacity)
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isModal)
        .accessibilityIdentifier("sidebar-layer")
        .gesture(SidebarPan(began: beginDrag, changed: drag, ended: endDrag))
        .accessibilityAction(.escape) { close() }
    }
}

/// The drag claims only mostly sideways moves, so the lists keep vertical drags. Its claim
/// cancels the touch, so a card under it does not open.
private struct SidebarPan: UIGestureRecognizerRepresentable {
    let began: () -> Void
    let changed: (CGFloat) -> Void
    let ended: (CGFloat) -> Void

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let recognizer = UIPanGestureRecognizer()
        recognizer.maximumNumberOfTouches = 1
        recognizer.delegate = context.coordinator
        return recognizer
    }

    func handleUIGestureRecognizerAction(_ recognizer: UIPanGestureRecognizer, context: Context) {
        let translation = recognizer.translation(in: recognizer.view).x
        switch recognizer.state {
        case .began: began(); changed(translation)
        case .changed: changed(translation)
        case .ended: ended(recognizer.velocity(in: recognizer.view).x)
        case .cancelled, .failed: ended(0)
        default: break
        }
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
            guard let pan = recognizer as? UIPanGestureRecognizer else { return false }
            let velocity = pan.velocity(in: pan.view)
            return abs(velocity.x) > abs(velocity.y)
        }

        func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
            other.view is UIScrollView
        }
    }
}
