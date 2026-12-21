// macOS 26+ dictation backend using SpeechAnalyzer + DictationTranscriber.
//
// This file is compiled into a standalone dylib with a macOS 26.0 deployment
// target. The Objective-C bridge only dlopen()s it when running on macOS 26 or
// newer, so the main application keeps its macOS 10.13 deployment target and
// never links the Swift runtime on older systems.
//
// The narrow C ABI below is resolved with dlsym() by ink_dictation.m.

import AVFoundation
import Foundation
import Speech
import os.log

// Status codes shared with ink_dictation.h / Rust DictationStatus.
enum InkStatus {
    static let ready: Int32 = 0
    static let permissionRequired: Int32 = 1
    static let microphoneDenied: Int32 = 2
    static let speechDenied: Int32 = 3
    static let unsupported: Int32 = 4
    static let unavailable: Int32 = 5
    static let busy: Int32 = 6
    static let noSpeech: Int32 = 7
    static let timeout: Int32 = 8
    static let failed: Int32 = 9
    static let cancelled: Int32 = 10
    static let localeUnsupported: Int32 = 11
    static let resourcesRequired: Int32 = 12
    static let backendUnavailable: Int32 = 13
    static let noAudioDevice: Int32 = 14
    static let resourceDownloadFailed: Int32 = 15
}

enum InkEventType {
    static let level: Int32 = 1
    static let partial: Int32 = 2
    static let final: Int32 = 3
    static let error: Int32 = 4
}

public typealias InkEventCallback = @convention(c) (
    UnsafeMutableRawPointer?, UInt64, Int32, UnsafePointer<CChar>?, Double, Int32,
    UnsafeRawPointer?, Int
) -> Void
public typealias InkDestroyCallback = @convention(c) (UnsafeMutableRawPointer?) -> Void
public typealias InkCancelProbe = @convention(c) (UnsafeMutableRawPointer?) -> Int32
public typealias InkProgressCallback = @convention(c) (UnsafeMutableRawPointer?, Double, Int32) -> Void

private let kLevelFloorDb = -50.0
private let kLevelThrottleNanos: UInt64 = 50_000_000

private func inkLog(_ message: String) {
    os_log("%{public}@", log: .default, type: .error, "[Dictation][Swift] " + message)
    fputs("[Dictation][Swift] \(message)\n", stderr)
}

private func inkNormalizeLocale(_ identifier: String) -> String {
    return identifier
        .replacingOccurrences(of: "_", with: "-")
        .lowercased()
}

/// Matches only an exact normalized supported locale. Deliberately never falls
/// back to another region (for example zh-CN must not become zh-TW).
private func inkMatchSupportedLocale(
    _ identifier: String,
    supported: [Locale]
) -> Locale? {
    let wanted = inkNormalizeLocale(identifier)
    guard !wanted.isEmpty else { return nil }
    for locale in supported {
        if inkNormalizeLocale(locale.identifier) == wanted {
            return Locale(identifier: identifier)
        }
    }
    return nil
}

private func inkIsMissingModelError(_ error: Error) -> Bool {
    let ns = error as NSError
    guard ns.domain == SFSpeechError.errorDomain else { return false }
    return ns.code == SFSpeechError.Code.noModel.rawValue
        || ns.code == SFSpeechError.Code.assetLocaleNotAllocated.rawValue
}

private func inkIsBackendUnavailableError(_ error: Error) -> Bool {
    let ns = error as NSError
    guard ns.domain == SFSpeechError.errorDomain else { return false }
    return ns.code == SFSpeechError.Code.insufficientResources.rawValue
        || ns.code == SFSpeechError.Code.tooManyAssetLocalesAllocated.rawValue
        || ns.code == SFSpeechError.Code.cannotAllocateUnsupportedLocale.rawValue
}

private func inkLogErrorMetadata(_ context: String, _ error: Error) {
    let ns = error as NSError
    // System metadata only: never transcript text or user-derived content.
    inkLog("\(context) domain=\(ns.domain) code=\(ns.code)")
}

private func inkStatusForError(_ error: Error, fallback: Int32 = InkStatus.failed) -> Int32 {
    inkLogErrorMetadata("speech error", error)
    if inkIsMissingModelError(error) { return InkStatus.resourcesRequired }
    if inkIsBackendUnavailableError(error) { return InkStatus.backendUnavailable }
    return fallback
}

private final class InkResultBox<T>: @unchecked Sendable {
    private let lock = NSLock()
    private var value: T?
    func set(_ newValue: T) {
        lock.lock()
        value = newValue
        lock.unlock()
    }
    func get() -> T? {
        lock.lock()
        defer { lock.unlock() }
        return value
    }
}

private func inkRunBlocking<T>(
    timeout: TimeInterval? = nil,
    _ operation: @escaping @Sendable () async -> T
) -> T? {
    let semaphore = DispatchSemaphore(value: 0)
    let box = InkResultBox<T>()
    Task.detached(priority: .userInitiated) {
        let result = await operation()
        box.set(result)
        semaphore.signal()
    }
    if let timeout {
        if semaphore.wait(timeout: .now() + timeout) == .timedOut {
            return nil
        }
    } else {
        semaphore.wait()
    }
    return box.get()
}

private let inkSupportedLocaleCheck = { () async -> [Locale] in
    await DictationTranscriber.supportedLocales
}

private func inkCheckLocaleStatus(_ identifier: String) async -> Int32 {
    let supported = await inkSupportedLocaleCheck()
    guard !supported.isEmpty else { return InkStatus.backendUnavailable }
    guard inkMatchSupportedLocale(identifier, supported: supported) != nil else {
        return InkStatus.localeUnsupported
    }
    // Supported locales that are not installed yet are valid locale matches;
    // resourceStatus reports them as resourcesRequired instead of conflating
    // them with an unavailable backend.
    return InkStatus.ready
}

private func inkVerifyPrepare(
    module: DictationTranscriber,
    format: AVAudioFormat
) async -> Int32 {
    let analyzer = SpeechAnalyzer(modules: [module])
    do {
        try await analyzer.prepareToAnalyze(in: format)
        await analyzer.cancelAndFinishNow()
        return InkStatus.ready
    } catch {
        inkLogErrorMetadata("resource verify prepare failed", error)
        if inkIsMissingModelError(error) { return InkStatus.resourcesRequired }
        if inkIsBackendUnavailableError(error) { return InkStatus.backendUnavailable }
        return InkStatus.backendUnavailable
    }
}

private func inkResourceStatus(_ identifier: String) async -> Int32 {
    let supported = await inkSupportedLocaleCheck()
    guard !supported.isEmpty else { return InkStatus.backendUnavailable }
    guard inkMatchSupportedLocale(identifier, supported: supported) != nil else {
        return InkStatus.localeUnsupported
    }
    let locale = Locale(identifier: identifier)
    let module = DictationTranscriber(
        locale: locale,
        preset: .progressiveShortDictation
    )
    let inventoryStatus = await AssetInventory.status(forModules: [module])
    if inventoryStatus == .unsupported {
        return InkStatus.localeUnsupported
    }
    let installedLocales = await DictationTranscriber.installedLocales
    let wantedLocale = inkNormalizeLocale(identifier)
    let requestedLocale = inkNormalizeLocale(Locale(identifier: identifier).identifier)
    let installedMatch = installedLocales.contains { installedLocale in
        let installed = inkNormalizeLocale(installedLocale.identifier)
        return installed == wantedLocale || installed == requestedLocale
    }
    let statusSaysInstalled = inventoryStatus == .installed
    if statusSaysInstalled || installedMatch {
        // AssetInventory.status and installedLocales disagreed on macOS 27
        // (status=.supported while installedLocales listed the locale). When
        // either side indicates installed assets, verify the actual module can
        // prepare before claiming the locale is usable or declaring it missing.
        var format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [module])
        if format == nil {
            format = await module.availableCompatibleAudioFormats.first
        }
        guard let format else {
            return InkStatus.backendUnavailable
        }
        return await inkVerifyPrepare(module: module, format: format)
    }
    // Supported but missing assets: do not call prepare or AssetInventory
    // download here; only an explicit settings action may trigger a download.
    return InkStatus.resourcesRequired
}

private final class InkProgressBox: @unchecked Sendable {
    private let callback: InkProgressCallback?
    private let context: UnsafeMutableRawPointer?
    init(callback: InkProgressCallback?, context: UnsafeMutableRawPointer?) {
        self.callback = callback
        self.context = context
    }
    func emit(fraction: Double?) {
        guard let callback else { return }
        if let fraction, fraction.isFinite {
            let clamped = max(0.0, min(1.0, fraction))
            callback(context, clamped, 1)
        } else {
            callback(context, -1.0, 0)
        }
    }
}

private func inkDownloadResources(
    _ identifier: String,
    _ progress: InkProgressBox
) async -> Int32 {
    let supported = await inkSupportedLocaleCheck()
    guard !supported.isEmpty else { return InkStatus.backendUnavailable }
    guard inkMatchSupportedLocale(identifier, supported: supported) != nil else {
        return InkStatus.localeUnsupported
    }
    let locale = Locale(identifier: identifier)
    let module = DictationTranscriber(
        locale: locale,
        preset: .progressiveShortDictation
    )
    // Use assets directly when they are already installed; never request a
    // download through AssetInventory in that case.
    let existing = await inkResourceStatus(identifier)
    if existing == InkStatus.ready {
        return InkStatus.ready
    }
    if existing == InkStatus.localeUnsupported || existing == InkStatus.backendUnavailable {
        return existing
    }
    do {
        let request = try await AssetInventory.assetInstallationRequest(supporting: [module])
        guard let request else {
            let after = await inkResourceStatus(identifier)
            if after == InkStatus.ready { return InkStatus.ready }
            if after == InkStatus.localeUnsupported || after == InkStatus.backendUnavailable {
                return after
            }
            return InkStatus.resourceDownloadFailed
        }
        progress.emit(fraction: nil)
        let progressObject = request.progress
        let monitor = Task.detached(priority: .utility) {
            var lastFraction: Double?
            var lastIndeterminate: Bool?
            while !Task.isCancelled {
                let indeterminate = progressObject.isIndeterminate || progressObject.totalUnitCount <= 0
                if indeterminate {
                    if lastIndeterminate != true {
                        progress.emit(fraction: nil)
                        lastIndeterminate = true
                        lastFraction = nil
                    }
                } else {
                    let fraction = progressObject.fractionCompleted
                    if fraction.isFinite {
                        let clamped = max(0.0, min(1.0, fraction))
                        if let last = lastFraction {
                            if abs(clamped - last) >= 0.01 {
                                progress.emit(fraction: clamped)
                                lastFraction = clamped
                            }
                        } else {
                            progress.emit(fraction: clamped)
                            lastFraction = clamped
                        }
                    }
                    lastIndeterminate = false
                }
                try? await Task.sleep(nanoseconds: 200_000_000)
            }
        }
        do {
            try await request.downloadAndInstall()
        } catch {
            monitor.cancel()
            _ = await monitor.result
            inkLogErrorMetadata("asset download failed", error)
            return InkStatus.resourceDownloadFailed
        }
        monitor.cancel()
        _ = await monitor.result
        let after = await inkResourceStatus(identifier)
        if after == InkStatus.ready { return InkStatus.ready }
        if after == InkStatus.localeUnsupported || after == InkStatus.backendUnavailable {
            return after
        }
        return InkStatus.resourceDownloadFailed
    } catch {
        inkLogErrorMetadata("asset installation request failed", error)
        if inkIsBackendUnavailableError(error) { return InkStatus.backendUnavailable }
        return InkStatus.resourceDownloadFailed
    }
}

// MARK: - Session

private final class InkSwiftSession: @unchecked Sendable {
    private let token: UInt64
    private let localeIdentifier: String
    private var eventCallback: InkEventCallback?
    private var destroyCallback: InkDestroyCallback?
    private var context: UnsafeMutableRawPointer?
    private let cancelProbe: InkCancelProbe?
    private let cancelContext: UnsafeMutableRawPointer?
    private let lock = NSRecursiveLock()
    private let audioLock = NSLock()
    private let eventQueue = DispatchQueue(label: "dev.md-editor.dictation.swift.events")

    private var closed = false
    private var cancelled = false
    private var stopped = false
    private var terminal = false
    private var destroyed = false

    private var analyzer: SpeechAnalyzer?
    private var transcriber: DictationTranscriber?
    private var engine: AVAudioEngine?
    private var converter: AVAudioConverter?
    private var outputFormat: AVAudioFormat?
    private var continuation: AsyncStream<AnalyzerInput>.Continuation?
    private var resultsTask: Task<Void, Never>?
    private var finalizeTask: Task<Void, Never>?
    private var configObserver: NSObjectProtocol?

    private var tapInstalled = false
    private var engineStarted = false
    private var acceptingAudio = false
    private var lastLevelTicks: UInt64 = 0
    private var finalText = ""

    init(
        token: UInt64,
        localeIdentifier: String,
        eventCallback: InkEventCallback,
        destroyCallback: InkDestroyCallback,
        context: UnsafeMutableRawPointer?,
        cancelProbe: InkCancelProbe?,
        cancelContext: UnsafeMutableRawPointer?
    ) {
        self.token = token
        self.localeIdentifier = localeIdentifier
        self.eventCallback = eventCallback
        self.destroyCallback = destroyCallback
        self.context = context
        self.cancelProbe = cancelProbe
        self.cancelContext = cancelContext
    }

    private func destroyOnce() {
        lock.lock()
        if destroyed {
            lock.unlock()
            return
        }
        destroyed = true
        let callback = destroyCallback
        let ctx = context
        destroyCallback = nil
        context = nil
        lock.unlock()
        if let callback {
            callback(ctx)
        }
    }

    private func isCancelledByProbe() -> Bool {
        guard let cancelProbe else { return false }
        return cancelProbe(cancelContext) != 0
    }

    private func isClosedLocked() -> Bool {
        return closed || cancelled
    }

    /// Suppresses any late event/callback while setup is unwinding a failure.
    private func invalidateBeforeReady() {
        lock.lock()
        closed = true
        cancelled = true
        terminal = true
        lock.unlock()
    }

    private func setup() async -> Int32 {
        guard !isCancelledByProbe() else { return InkStatus.cancelled }
        let supported = await inkSupportedLocaleCheck()
        guard !supported.isEmpty else { return InkStatus.backendUnavailable }
        guard inkMatchSupportedLocale(localeIdentifier, supported: supported) != nil else {
            return InkStatus.localeUnsupported
        }
        guard !isCancelledByProbe() else { return InkStatus.cancelled }
        let locale = Locale(identifier: localeIdentifier)
        let module = DictationTranscriber(locale: locale, preset: .progressiveShortDictation)
        let speechAnalyzer = SpeechAnalyzer(modules: [module])
        var analyzerFormat = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [module])
        if analyzerFormat == nil {
            analyzerFormat = await module.availableCompatibleAudioFormats.first
        }
        guard let analyzerFormat else {
            return InkStatus.backendUnavailable
        }
        lock.lock()
        if isClosedLocked() {
            lock.unlock()
            return InkStatus.cancelled
        }
        self.transcriber = module
        self.analyzer = speechAnalyzer
        self.outputFormat = analyzerFormat
        lock.unlock()

        do {
            try await speechAnalyzer.prepareToAnalyze(in: analyzerFormat)
        } catch {
            let status = inkStatusForError(error, fallback: InkStatus.backendUnavailable)
            invalidateBeforeReady()
            await speechAnalyzer.cancelAndFinishNow()
            return status
        }
        guard !isCancelledByProbe() else {
            invalidateBeforeReady()
            await speechAnalyzer.cancelAndFinishNow()
            return InkStatus.cancelled
        }
        lock.lock()
        if isClosedLocked() {
            lock.unlock()
            invalidateBeforeReady()
            await speechAnalyzer.cancelAndFinishNow()
            return InkStatus.cancelled
        }
        lock.unlock()

        let audioEngine = AVAudioEngine()
        let inputNode = audioEngine.inputNode
        let inputFormat = inputNode.outputFormat(forBus: 0)
        if inputFormat.sampleRate <= 0 || inputFormat.channelCount == 0 {
            return InkStatus.noAudioDevice
        }
        guard let audioConverter = AVAudioConverter(from: inputFormat, to: analyzerFormat) else {
            return InkStatus.backendUnavailable
        }
        audioConverter.downmix = true
        audioConverter.sampleRateConverterQuality = AVAudioQuality.high.rawValue

        let (stream, inputContinuation) = AsyncStream<AnalyzerInput>.makeStream()
        lock.lock()
        if isClosedLocked() {
            lock.unlock()
            inputContinuation.finish()
            return InkStatus.cancelled
        }
        lock.unlock()

        audioLock.lock()
        self.engine = audioEngine
        self.converter = audioConverter
        self.continuation = inputContinuation
        audioLock.unlock()

        let results = Task.detached(priority: .userInitiated) { [weak self] in
            guard let self else { return }
            await self.consumeResults(module: module)
        }
        lock.lock()
        self.resultsTask = results
        lock.unlock()

        func abortSetup(_ status: Int32) async -> Int32 {
            invalidateBeforeReady()
            inputContinuation.finish()
            results.cancel()
            stopAudioAndFinishStream()
            await speechAnalyzer.cancelAndFinishNow()
            _ = await results.result
            return status
        }

        do {
            try await speechAnalyzer.start(inputSequence: stream)
        } catch {
            let status = inkStatusForError(error, fallback: InkStatus.failed)
            return await abortSetup(status)
        }
        guard !isCancelledByProbe() else { return await abortSetup(InkStatus.cancelled) }
        lock.lock()
        if isClosedLocked() {
            lock.unlock()
            return await abortSetup(InkStatus.cancelled)
        }
        lock.unlock()

        guard !isCancelledByProbe() else { return await abortSetup(InkStatus.cancelled) }
        audioLock.lock()
        guard !isClosedLocked() else {
            audioLock.unlock()
            return await abortSetup(InkStatus.cancelled)
        }
        acceptingAudio = true
        audioLock.unlock()
        inputNode.installTap(onBus: 0, bufferSize: 1024, format: inputFormat) { [weak self]
            buffer, _ in
            self?.handleTapBuffer(buffer)
        }
        tapInstalled = true
        audioEngine.prepare()
        guard !isCancelledByProbe() else { return await abortSetup(InkStatus.cancelled) }
        do {
            try audioEngine.start()
        } catch {
            inkLogErrorMetadata("audio engine start failed", error)
            let hasDevice = AVCaptureDevice.default(for: .audio) != nil
            return await abortSetup(hasDevice ? InkStatus.failed : InkStatus.noAudioDevice)
        }
        engineStarted = true
        guard !isCancelledByProbe() else { return await abortSetup(InkStatus.cancelled) }
        lock.lock()
        if isClosedLocked() {
            lock.unlock()
            return await abortSetup(InkStatus.cancelled)
        }
        lock.unlock()

        let observer = NotificationCenter.default.addObserver(
            forName: .AVAudioEngineConfigurationChange,
            object: audioEngine,
            queue: nil
        ) { [weak self] _ in
            self?.handleConfigurationChange()
        }
        lock.lock()
        self.configObserver = observer
        lock.unlock()
        return InkStatus.ready
    }

    private func handleConfigurationChange() {
        lock.lock()
        let active = !closed && !cancelled && !terminal && !stopped
        lock.unlock()
        if !active { return }
        let hasDevice = AVCaptureDevice.default(for: .audio) != nil
        finishWithErrorCode(hasDevice ? InkStatus.failed : InkStatus.noAudioDevice)
    }

    private func handleTapBuffer(_ buffer: AVAudioPCMBuffer) {
        var levelToEmit: Double?
        audioLock.lock()
        guard acceptingAudio, !isClosedLocked(), let converter, let outputFormat,
            let continuation, buffer.frameLength > 0
        else {
            audioLock.unlock()
            return
        }
        // Measure the hardware/input buffer so the level meter works regardless
        // of the analyzer's preferred PCM format (DictationTranscriber uses
        // 16 kHz mono Int16 on current macOS).
        let level = inkComputeLevel(buffer)
        let now = clock_gettime_nsec_np(CLOCK_UPTIME_RAW)
        let previous = lastLevelTicks
        if previous == 0 || now >= previous + kLevelThrottleNanos {
            lastLevelTicks = now
            levelToEmit = level
        }
        let inputRate = buffer.format.sampleRate
        let outputRate = outputFormat.sampleRate
        let ratio = inputRate > 0 ? outputRate / inputRate : 1.0
        var loops = 0
        while loops < 8 {
            loops += 1
            let capacity = AVAudioFrameCount(ceil(Double(buffer.frameLength) * ratio)) + 512
            guard let outBuffer = AVAudioPCMBuffer(
                pcmFormat: outputFormat,
                frameCapacity: max(capacity, 512)
            ) else { break }
            var consumed = false
            var conversionError: NSError?
            let status = converter.convert(to: outBuffer, error: &conversionError) {
                _, outStatus in
                if consumed {
                    outStatus.pointee = .noDataNow
                    return nil
                }
                consumed = true
                outStatus.pointee = .haveData
                return buffer
            }
            if let conversionError {
                inkLogErrorMetadata("audio conversion failed", conversionError)
                break
            }
            if outBuffer.frameLength > 0 {
                continuation.yield(AnalyzerInput(buffer: outBuffer))
            }
            if status == .inputRanDry || status == .endOfStream || status == .error {
                break
            }
        }
        audioLock.unlock()
        if let levelToEmit {
            enqueueEvent(type: InkEventType.level, text: nil, level: levelToEmit, code: 0)
        }
    }

    private func consumeResults(module: DictationTranscriber) async {
        do {
            for try await result in module.results {
                lock.lock()
                let suppressed = isClosedLocked() || terminal
                lock.unlock()
                if suppressed { break }
                let text = String(result.text.characters)
                if result.isFinal {
                    if !text.isEmpty {
                        lock.lock()
                        if !isClosedLocked() {
                            finalText = inkMergeFinalText(finalText, text)
                        }
                        lock.unlock()
                    }
                    continue
                }
                if text.isEmpty { continue }
                lock.lock()
                let shouldEmitPartial = !closed && !cancelled && !terminal && !stopped
                lock.unlock()
                if shouldEmitPartial {
                    enqueueEvent(type: InkEventType.partial, text: text, level: 0, code: 0)
                }
            }
        } catch {
            lock.lock()
            let suppressed = isClosedLocked() || terminal
            lock.unlock()
            if !suppressed {
                finishWithError(error)
            }
            return
        }
        lock.lock()
        let unexpectedEnd = !closed && !cancelled && !terminal && !stopped
        lock.unlock()
        if unexpectedEnd {
            finishWithErrorCode(InkStatus.failed)
        }
    }

    private func stopCapture() {
        lock.lock()
        if closed || cancelled || stopped || terminal {
            lock.unlock()
            return
        }
        stopped = true
        let speechAnalyzer = analyzer
        let results = resultsTask
        lock.unlock()
        stopAudioAndFinishStream()
        guard let speechAnalyzer else { return }
        let task = Task.detached(priority: .userInitiated) { [weak self] in
            guard let self else { return }
            do {
                try await speechAnalyzer.finalizeAndFinishThroughEndOfInput()
            } catch {
                self.finishWithError(error)
                return
            }
            _ = await results?.result
            self.emitFinalIfNeeded()
        }
        lock.lock()
        finalizeTask = task
        lock.unlock()
    }

    private func emitFinalIfNeeded() {
        lock.lock()
        let canEmit = !closed && !cancelled && !terminal
        let text = finalText
        if canEmit { terminal = true }
        lock.unlock()
        if canEmit {
            removeConfigObserver()
            enqueueEvent(type: InkEventType.final, text: text, level: 0, code: 0)
        }
    }

    private func finishWithError(_ error: Error) {
        finishWithErrorCode(inkStatusForError(error))
    }

    private func finishWithErrorCode(_ code: Int32) {
        lock.lock()
        let canEmit = !closed && !cancelled && !terminal
        if canEmit { terminal = true }
        lock.unlock()
        guard canEmit else { return }
        stopAudioAndFinishStream()
        removeConfigObserver()
        enqueueEvent(type: InkEventType.error, text: nil, level: 0, code: code)
        if let speechAnalyzer = analyzer {
            Task.detached { await speechAnalyzer.cancelAndFinishNow() }
        }
    }

    private func enqueueEvent(type: Int32, text: String?, level: Double, code: Int32) {
        eventQueue.async { [weak self] in
            guard let self else { return }
            // Recursive monitor: cancel/release waits for any in-flight callback
            // and suppresses all later ones. Re-entrant cancel from the Rust
            // callback is safe because the lock is recursive and Rust keeps a
            // temporary strong reference to its callback context.
            self.lock.lock()
            guard !self.closed, !self.destroyed, let callback = self.eventCallback else {
                self.lock.unlock()
                return
            }
            let ctx = self.context
            if let text {
                text.withCString { pointer in
                    callback(ctx, self.token, type, pointer, level, code, nil, 0)
                }
            } else {
                callback(ctx, self.token, type, nil, level, code, nil, 0)
            }
            self.lock.unlock()
        }
    }

    private func removeConfigObserver() {
        lock.lock()
        let observer = configObserver
        configObserver = nil
        lock.unlock()
        if let observer {
            NotificationCenter.default.removeObserver(observer)
        }
    }

    private func stopAudioAndFinishStream() {
        audioLock.lock()
        acceptingAudio = false
        audioLock.unlock()
        if tapInstalled, let audioEngine = engine {
            audioEngine.inputNode.removeTap(onBus: 0)
            tapInstalled = false
        }
        if engineStarted, let audioEngine = engine {
            audioEngine.stop()
            engineStarted = false
        }
        audioLock.lock()
        if let inputContinuation = continuation {
            continuation = nil
            inputContinuation.finish()
        }
        converter = nil
        audioLock.unlock()
    }

    private func cancel() {
        lock.lock()
        cancelled = true
        closed = true
        stopped = true
        terminal = true
        let speechAnalyzer = analyzer
        let results = resultsTask
        let finalize = finalizeTask
        lock.unlock()
        stopAudioAndFinishStream()
        removeConfigObserver()
        finalize?.cancel()
        results?.cancel()
        if let speechAnalyzer {
            Task.detached { await speechAnalyzer.cancelAndFinishNow() }
        }
        destroyOnce()
    }

    func startSync() -> Int32 {
        guard !isCancelledByProbe() else { return InkStatus.cancelled }
        let box = InkResultBox<Int32>()
        let semaphore = DispatchSemaphore(value: 0)
        let task = Task.detached(priority: .userInitiated) { [self] in
            let status = await self.setup()
            box.set(status)
            semaphore.signal()
        }
        if semaphore.wait(timeout: .now() + 20) == .timedOut {
            lock.lock()
            cancelled = true
            closed = true
            terminal = true
            lock.unlock()
            task.cancel()
            destroyOnce()
            return InkStatus.timeout
        }
        let status = box.get() ?? InkStatus.failed
        if status != InkStatus.ready {
            lock.lock()
            cancelled = true
            closed = true
            terminal = true
            lock.unlock()
            stopAudioAndFinishStream()
            removeConfigObserver()
            if let speechAnalyzer = analyzer {
                Task.detached { await speechAnalyzer.cancelAndFinishNow() }
            }
            destroyOnce()
            return status
        }
        return status
    }

    func stopCaptureExternal() {
        stopCapture()
    }

    func cancelExternal() {
        cancel()
    }

    func prepareForRelease() {
        lock.lock()
        let active = !closed || !destroyed
        lock.unlock()
        if active {
            cancel()
        } else {
            stopAudioAndFinishStream()
            removeConfigObserver()
        }
        destroyOnce()
    }

    deinit {
        lock.lock()
        closed = true
        cancelled = true
        let speechAnalyzer = analyzer
        lock.unlock()
        stopAudioAndFinishStream()
        removeConfigObserver()
        if let speechAnalyzer {
            Task.detached { await speechAnalyzer.cancelAndFinishNow() }
        }
        destroyOnce()
    }
}

private func inkMergeFinalText(_ existing: String, _ next: String) -> String {
    if next.isEmpty { return existing }
    if existing.isEmpty { return next }
    if next == existing { return existing }
    if next.hasPrefix(existing) { return next }
    if existing.hasSuffix(next) { return existing }
    // Ordered final fragments that do not overlap are appended.
    return existing + next
}

private func inkComputeLevel(_ buffer: AVAudioPCMBuffer) -> Double {
    let format = buffer.format
    let frames = buffer.frameLength
    guard frames > 0, format.channelCount > 0 else { return 0.0 }
    let stride = max(buffer.stride, 1)
    let channelCount = Int(format.channelCount)
    let frameCount = Int(frames)
    var sumSquares = 0.0
    switch format.commonFormat {
    case .pcmFormatFloat32:
        guard let channels = buffer.floatChannelData else { return 0.0 }
        for channel in 0..<channelCount {
            let samples = channels[channel]
            for frame in 0..<frameCount {
                let sample = Double(samples[frame * stride])
                sumSquares += sample * sample
            }
        }
    case .pcmFormatInt16:
        guard let channels = buffer.int16ChannelData else { return 0.0 }
        for channel in 0..<channelCount {
            let samples = channels[channel]
            for frame in 0..<frameCount {
                let sample = Double(samples[frame * stride]) / 32768.0
                sumSquares += sample * sample
            }
        }
    case .pcmFormatInt32:
        guard let channels = buffer.int32ChannelData else { return 0.0 }
        for channel in 0..<channelCount {
            let samples = channels[channel]
            for frame in 0..<frameCount {
                let sample = Double(samples[frame * stride]) / 2147483648.0
                sumSquares += sample * sample
            }
        }
    default:
        return 0.0
    }
    let count = Double(frames) * Double(format.channelCount)
    guard count > 0 else { return 0.0 }
    let rms = sqrt(sumSquares / count)
    guard rms.isFinite, rms > 0 else { return 0.0 }
    let db = 20.0 * log10(rms)
    guard db.isFinite else { return 0.0 }
    if db <= kLevelFloorDb { return 0.0 }
    if db >= 0.0 { return 1.0 }
    return (db - kLevelFloorDb) / (0.0 - kLevelFloorDb)
}

// MARK: - C ABI

@_cdecl("ink_swift_locale_status")
public func inkSwiftLocaleStatus(_ locale: UnsafePointer<CChar>?) -> Int32 {
    guard let locale else { return InkStatus.localeUnsupported }
    let identifier = String(cString: locale)
    return inkRunBlocking(timeout: 5.0) {
        await inkCheckLocaleStatus(identifier)
    } ?? InkStatus.backendUnavailable
}

@_cdecl("ink_swift_resource_status")
public func inkSwiftResourceStatus(_ locale: UnsafePointer<CChar>?) -> Int32 {
    guard let locale else { return InkStatus.localeUnsupported }
    let identifier = String(cString: locale)
    return inkRunBlocking(timeout: 5.0) {
        await inkResourceStatus(identifier)
    } ?? InkStatus.backendUnavailable
}

@_cdecl("ink_swift_download_resources")
public func inkSwiftDownloadResources(
    _ locale: UnsafePointer<CChar>?,
    _ progressCallback: InkProgressCallback?,
    _ context: UnsafeMutableRawPointer?
) -> Int32 {
    guard let locale else { return InkStatus.localeUnsupported }
    let identifier = String(cString: locale)
    let progress = InkProgressBox(callback: progressCallback, context: context)
    return inkRunBlocking {
        await inkDownloadResources(identifier, progress)
    } ?? InkStatus.resourceDownloadFailed
}

@_cdecl("ink_swift_start")
public func inkSwiftStart(
    _ token: UInt64,
    _ locale: UnsafePointer<CChar>?,
    _ eventCallback: InkEventCallback?,
    _ destroyCallback: InkDestroyCallback?,
    _ context: UnsafeMutableRawPointer?,
    _ cancelProbe: InkCancelProbe?,
    _ cancelContext: UnsafeMutableRawPointer?,
    _ outHandle: UnsafeMutablePointer<UnsafeMutableRawPointer?>?
) -> Int32 {
    outHandle?.pointee = nil
    guard let locale, let eventCallback, let destroyCallback, let outHandle else {
        destroyCallback?(context)
        return InkStatus.failed
    }
    let identifier = String(cString: locale)
    guard !identifier.isEmpty else {
        destroyCallback(context)
        return InkStatus.localeUnsupported
    }
    let session = InkSwiftSession(
        token: token,
        localeIdentifier: identifier,
        eventCallback: eventCallback,
        destroyCallback: destroyCallback,
        context: context,
        cancelProbe: cancelProbe,
        cancelContext: cancelContext
    )
    let status = session.startSync()
    guard status == InkStatus.ready else {
        return status
    }
    outHandle.pointee = Unmanaged.passRetained(session).toOpaque()
    return InkStatus.ready
}

@_cdecl("ink_swift_stop_capture")
public func inkSwiftStopCapture(_ handle: UnsafeMutableRawPointer?) {
    guard let handle else { return }
    let session = Unmanaged<InkSwiftSession>.fromOpaque(handle).takeUnretainedValue()
    session.stopCaptureExternal()
}

@_cdecl("ink_swift_cancel")
public func inkSwiftCancel(_ handle: UnsafeMutableRawPointer?) {
    guard let handle else { return }
    let session = Unmanaged<InkSwiftSession>.fromOpaque(handle).takeUnretainedValue()
    session.cancelExternal()
}

@_cdecl("ink_swift_release")
public func inkSwiftRelease(_ handle: UnsafeMutableRawPointer?) {
    guard let handle else { return }
    let session = Unmanaged<InkSwiftSession>.fromOpaque(handle).takeRetainedValue()
    session.prepareForRelease()
}
