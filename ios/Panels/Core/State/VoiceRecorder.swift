import AVFoundation
import Foundation
import Observation

/// One recorder for chat composers and Review notes. Recordings are saved on the phone
/// before they are sent, and their words join the draft where the User spoke.
@MainActor @Observable final class VoiceRecorder {
    /// `saved`: the recording is on disk and waits for its words.
    enum Phase { case idle, recording, saved, failed }
    var phase = Phase.idle
    var starting = false
    /// Shows the compact ring bar for the first ~3 seconds after Stop while waiting online.
    var showingRing = false
    /// A saved recording is transcribing only while the outbox's request for it is in flight.
    var transcribing: Bool { phase == .saved && work.map { outbox.transcriptionsInFlight.contains($0.id) } == true }
    var startedAt = Date()
    var level: Float = 0
    var savedDuration: TimeInterval = 0
    var error: String?
    private var recorder: AVAudioRecorder?
    private var fixtureRecording = false
    /// The recording this app is making now. Two boxes on the same draft must not take
    /// a live recording for an interrupted one.
    private static var recordingID: String?
    private var work: PendingWork?
    private var api: APIClient?
    /// The client bound when this recorder started or restored, so Stop can proceed without reading the view environment.
    var boundAPI: APIClient? { api }
    private var restoredDraftID: String?
    private var recordedDuration: TimeInterval = 0
    @ObservationIgnored private let awake: KeepAwake
    @ObservationIgnored private let outbox: Outbox
    @ObservationIgnored private var meterTask: Task<Void, Never>?
    @ObservationIgnored private var ringTask: Task<Void, Never>?
    /// The composers that show this recorder now. The page and its own full conversation
    /// share one recorder, so it keeps going while either shows it. When the last composer
    /// goes, the recording is preserved and sent.
    @ObservationIgnored private var shownBy = Set<UUID>()
    @ObservationIgnored private var tracksVisibility = false

    init(awake: KeepAwake = .shared, outbox: Outbox = .shared) {
        self.awake = awake
        self.outbox = outbox
    }

    var formattedDuration: String {
        let total = max(0, Int(savedDuration.rounded()))
        return "\(total / 60):\(String(format: "%02d", total % 60))"
    }

    func shown(by composer: UUID) {
        tracksVisibility = true
        shownBy.insert(composer)
    }

    func hidden(by composer: UUID) {
        shownBy.remove(composer)
        if shownBy.isEmpty { preserve() }
    }

    func restore(api: APIClient, draftID: String?, savedWork: [PendingWork]) {
        guard recorder == nil, !fixtureRecording, let draftID else { return }
        let previousWorkID = work?.id
        let previousPhase = phase
        let draftChanged = restoredDraftID != nil && restoredDraftID != draftID
        restoredDraftID = draftID
        self.api = api
        work = savedWork.last { $0.kind == .voice && $0.draftID == draftID && $0.state != .sent }
        guard var saved = work else {
            endRing()
            phase = .idle
            savedDuration = 0
            let emptyID = [previousWorkID, savedWork.last { $0.kind == .voice && $0.draftID == draftID && $0.state == .sent }?.id]
                .compactMap { $0 }
                .first { outbox.takeEmptyVoice($0) }
            if emptyID != nil {
                error = "No speech heard. Try again."
                Haptics.play(.warning)
            } else if draftChanged || previousPhase == .failed {
                error = nil
            }
            return
        }
        if saved.state == .recording, saved.id != Self.recordingID {
            // An interrupted recording is kept and transcribed like any other.
            saved.state = .waiting
            if saved.audioDuration == nil { saved.audioDuration = Self.fileDuration(saved.audioFile) }
            do { try outbox.save(saved, server: LocalStore.server(api.baseURL)); work = saved }
            catch { self.error = error.localizedDescription }
            Task { await outbox.drain(api: api) }
        }
        savedDuration = saved.audioDuration ?? Self.fileDuration(saved.audioFile) ?? 0
        // A saved recording waits for its words. Only a refusal or exhausted retries offers Retry.
        if saved.state == .failed {
            endRing()
            phase = .failed
            error = saved.note.isEmpty ? nil : saved.note
        } else {
            phase = .saved
            error = nil
        }
    }

    func start(api: APIClient, draftID: String?) async {
        guard phase == .idle, !starting, let draftID else { return }
        if tracksVisibility, shownBy.isEmpty { return }
        starting = true
        defer { starting = false }
#if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--conversation-fixture-speech"),
           ProcessInfo.processInfo.arguments.contains("--conversation-stub") {
            do {
                let id = UUID().uuidString
                let file = "voice-\(id).m4a"
                let url = LocalStore.directory.appendingPathComponent(file)
                try FileManager.default.createDirectory(at: LocalStore.directory, withIntermediateDirectories: true)
                try Data("fixture-audio".utf8).write(to: url)
                var saved = PendingWork(id: id, created: .now, kind: .voice, audioFile: file, draftID: draftID)
                saved.state = .recording
                try outbox.save(saved, server: LocalStore.server(api.baseURL))
                self.work = saved; self.api = api; self.fixtureRecording = true
                Self.recordingID = id; startedAt = Date(); level = 0.4; savedDuration = 0; phase = .recording; error = nil
                awake.hold(self)
                Haptics.play(.press)
            } catch {
                self.error = "Recording could not start. Use the keyboard."
                Haptics.play(.error)
            }
            return
        }
#endif
        guard await AVAudioApplication.requestRecordPermission() else {
            error = "Microphone access is off. Use the keyboard or enable access in Settings."
            Haptics.play(.error)
            return
        }
        if tracksVisibility, shownBy.isEmpty { return }
        var savedWork: PendingWork?
        var audioURL: URL?
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.record, mode: .default)
            // iOS mutes haptics while recording unless the session allows them.
            try session.setAllowHapticsAndSystemSoundsDuringRecording(true)
            try session.setActive(true)
            let id = UUID().uuidString
            let file = "voice-\(id).m4a"
            let url = LocalStore.directory.appendingPathComponent(file)
            audioURL = url
            try FileManager.default.createDirectory(at: LocalStore.directory, withIntermediateDirectories: true)
            var saved = PendingWork(id: id, created: .now, kind: .voice, audioFile: file, draftID: draftID)
            saved.state = .recording
            try outbox.save(saved, server: LocalStore.server(api.baseURL))
            savedWork = saved
            let recorder = try AVAudioRecorder(url: url, settings: [
                AVFormatIDKey: kAudioFormatMPEG4AAC,
                AVSampleRateKey: 44100,
                AVNumberOfChannelsKey: 1,
                AVEncoderBitRateKey: 64000,
            ])
            recorder.isMeteringEnabled = true
            guard recorder.record() else { throw APIError(status: 0, message: "Recording could not start. Use the keyboard.") }
            self.work = saved; self.api = api; self.restoredDraftID = draftID
            self.recorder = recorder; Self.recordingID = id
            startedAt = Date(); savedDuration = 0; recordedDuration = 0; level = 0; phase = .recording; error = nil
            awake.hold(self)
            startMetering()
            Haptics.play(.press)
        } catch {
            // Remove an empty recording item so a failed start never locks the draft.
            if let savedWork {
                try? outbox.store.remove(server: LocalStore.server(api.baseURL), kind: "outbox", id: savedWork.id)
            }
            if let audioURL { try? FileManager.default.removeItem(at: audioURL) }
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            self.work = nil; self.recorder = nil; Self.recordingID = nil
            phase = .idle; level = 0
            self.error = "Recording could not start. Use the keyboard."
            Haptics.play(.error)
        }
    }

    func preserve() {
        awake.release(self)
        stopMetering()
        guard recorder != nil || fixtureRecording else { return }
        let recorded = recorder.map { max($0.currentTime, recordedDuration) }
        recordedDuration = 0
        recorder?.stop(); recorder = nil; fixtureRecording = false; Self.recordingID = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        guard var work, let api else { return }
        let elapsed = recorded.flatMap { $0 > 0 ? $0 : nil } ?? Self.fileDuration(work.audioFile) ?? max(1, Date().timeIntervalSince(startedAt))
        work.state = .waiting
        work.audioDuration = elapsed
        savedDuration = elapsed
        do { try outbox.save(work, server: LocalStore.server(api.baseURL)); self.work = work }
        catch { self.error = error.localizedDescription }
        phase = .saved
        Task { await outbox.drain(api: api) }
    }

    @discardableResult
    func stop(api: APIClient) async -> String? {
        preserve()
        beginRing()
        return await transcribe(api: api)
    }

    /// Synchronous first half of Stop for callers that need the saved/ring state immediately,
    /// followed by `transcribe(api:)` in an async task.
    func finishRecordingForStop() {
        preserve()
        beginRing()
    }

    @discardableResult
    func transcribe(api: APIClient) async -> String? {
        guard let work else { return nil }
        let itemID = work.id
        phase = .saved; error = nil
        let server = LocalStore.server(api.baseURL)
        if outbox.work(server, id: itemID)?.state == .failed {
            beginRing()
            await outbox.retry(itemID, api: api)
        }
        await outbox.drain(api: api)
        // Apply the outcome only if the recorder still holds this same item (or none) and is not recording a new one.
        guard phase != .recording, !starting, self.work == nil || self.work?.id == itemID else { return nil }
        let current = outbox.work(server, id: itemID)
        if current == nil || current?.state == .sent {
            endRing()
            phase = .idle
            self.work = nil
            savedDuration = 0
            if outbox.takeEmptyVoice(itemID) {
                error = "No speech heard. Try again."
                Haptics.play(.warning)
            }
            return ""
        }
        // Still waiting: the outbox transcribes it when the server answers.
        if current?.state == .failed {
            endRing()
            phase = .failed
            error = current?.note.isEmpty == true ? nil : current?.note
        }
        return nil
    }

    /// Only an explicit discard removes audio. Leaving the composer always preserves it.
    func cancel() {
        awake.release(self)
        stopMetering()
        endRing()
        let hadAudio = recorder != nil || fixtureRecording
        if hadAudio { recorder?.stop(); recorder = nil; fixtureRecording = false; Self.recordingID = nil }
        if hadAudio { try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation) }
        guard let work, let api else { phase = .idle; level = 0; savedDuration = 0; error = nil; return }
        do {
            try outbox.store.remove(server: LocalStore.server(api.baseURL), kind: "outbox", id: work.id)
            if let file = work.audioFile, (try? outbox.store.outgoing.audioIsUnowned(file)) == true {
                try? FileManager.default.removeItem(at: LocalStore.directory.appendingPathComponent(file))
            }
            self.work = nil; phase = .idle; level = 0; savedDuration = 0; error = nil
        } catch { self.error = error.localizedDescription }
    }

    private func beginRing() {
        ringTask?.cancel()
        showingRing = true
        ringTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(3))
            guard !Task.isCancelled else { return }
            self?.showingRing = false
        }
    }

    private func endRing() {
        ringTask?.cancel()
        ringTask = nil
        showingRing = false
    }

    private func startMetering() {
        stopMetering()
        meterTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(60))
                guard !Task.isCancelled, let self, let recorder = self.recorder, self.phase == .recording else { break }
                if !recorder.isRecording {
                    self.preserve()
                    break
                }
                self.recordedDuration = max(self.recordedDuration, recorder.currentTime)
                recorder.updateMeters()
                let power = recorder.averagePower(forChannel: 0)
                self.level = max(0, min(1, (power + 50) / 50))
            }
        }
    }

    private func stopMetering() {
        meterTask?.cancel()
        meterTask = nil
        level = 0
    }

    private static func fileDuration(_ file: String?) -> TimeInterval? {
        guard let file else { return nil }
        let url = LocalStore.directory.appendingPathComponent(file)
        guard let player = try? AVAudioPlayer(contentsOf: url), player.duration > 0 else { return nil }
        return player.duration
    }

#if DEBUG
    /// Marks a saved `.recording` item as live in this recorder for unit tests without a microphone.
    func simulateRecording(work: PendingWork, api: APIClient) {
        self.work = work; self.api = api; self.fixtureRecording = true
        Self.recordingID = work.id; startedAt = work.created; phase = .recording; error = nil
    }
#endif
}
