// Executable Swift tests for the macOS 26+ dictation backend.
//
// Compiled together with ink_dictation_speech.swift using:
//   swiftc -D INK_DICTATION_SWIFT_TESTS -parse-as-library ...
// Deterministic tests use injected fake drivers/analyzers/audio engines. The
// optional real-module path is enabled only with INKPOINT_SWIFT_REAL_MODULE=1,
// uses only synthesized audio files (never microphone input or owner voice),
// and skips with an explicit reason when zh-CN assets are not installed on the
// runner; it never downloads models or records audio.

import AVFoundation
import CoreMedia
import Foundation
import Speech
import Darwin

struct InkTestError: Error {}

actor InkAsyncGate {
    private var open = false
    private var waiters: [CheckedContinuation<Void, Never>] = []

    func wait() async {
        if open { return }
        await withCheckedContinuation { continuation in
            waiters.append(continuation)
        }
    }

    func openGate() {
        open = true
        let pending = waiters
        waiters.removeAll()
        for continuation in pending {
            continuation.resume()
        }
    }
}

final class InkAsyncSignal: @unchecked Sendable {
    private let lock = NSLock()
    private var signaled = false
    private var waiters: [CheckedContinuation<Void, Never>] = []

    func signal() {
        lock.lock()
        signaled = true
        let pending = waiters
        waiters.removeAll()
        lock.unlock()
        for continuation in pending {
            continuation.resume()
        }
    }

    func wait() async {
        lock.lock()
        if signaled {
            lock.unlock()
            return
        }
        lock.unlock()
        await withCheckedContinuation { continuation in
            lock.lock()
            if signaled {
                lock.unlock()
                continuation.resume()
            } else {
                waiters.append(continuation)
                lock.unlock()
            }
        }
    }
}

func inkAwaitWithTimeout<T>(
    _ seconds: Double,
    _ operation: @escaping @Sendable () async -> T
) async -> T? {
    await withTaskGroup(of: T?.self) { group in
        group.addTask { await operation() }
        group.addTask {
            try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
            return nil
        }
        let first = await group.next() ?? nil
        group.cancelAll()
        return first
    }
}

actor InkStringLog {
    private var items: [String] = []

    func add(_ item: String) {
        items.append(item)
    }

    func snapshot() -> [String] {
        return items
    }
}

final class InkTestProgressRecorder: @unchecked Sendable {
    private let lock = NSLock()
    private var values: [Double?] = []
    let fractionSignal = InkAsyncSignal()
    let anySignal = InkAsyncSignal()

    func record(_ fraction: Double?) {
        lock.lock()
        values.append(fraction)
        lock.unlock()
        anySignal.signal()
        if fraction != nil { fractionSignal.signal() }
    }

    func snapshot() -> [Double?] {
        lock.lock()
        defer { lock.unlock() }
        return values
    }
}

final class FakeInstallationSession: InkInstallationSession, @unchecked Sendable {
    private let driver: FakeAssetDriver
    private let localeId: String
    private let gate: InkAsyncGate?
    private let error: Error?

    init(
        driver: FakeAssetDriver,
        localeId: String,
        gate: InkAsyncGate?,
        error: Error?
    ) {
        self.driver = driver
        self.localeId = localeId
        self.gate = gate
        self.error = error
    }

    func progressSnapshot() -> (
        indeterminate: Bool,
        totalUnitCount: Int64,
        fractionCompleted: Double
    ) {
        return driver.progressSnapshot()
    }

    func downloadAndInstall() async throws {
        driver.noteDownloadStarted(localeId: localeId)
        if let gate {
            await gate.wait()
        }
        if let error {
            throw error
        }
        if Task.isCancelled {
            throw CancellationError()
        }
        driver.markInstalled(localeId: localeId)
    }
}

final class FakeAssetDriver: InkAssetDriver, @unchecked Sendable {
    private let lock = NSLock()
    var supported: [Locale] = [Locale(identifier: "zh_CN"), Locale(identifier: "en_US")]
    var installed: [Locale] = []
    var inventory: InkInventoryState = .supported
    var reserved: [Locale] = []
    var reserveResult = true
    var reserveError: Error?
    var releaseResult = true
    var installError: Error?
    var installGate: InkAsyncGate?
    var progressIndeterminate = false
    var progressTotal: Int64 = 100
    var progressFraction: Double = 0.5

    private(set) var reserveCalls = 0
    private(set) var releaseCalls = 0
    private(set) var installRequestCalls = 0
    private(set) var releasedLocales: [String] = []
    let downloadStarted = InkAsyncSignal()

    init() {}

    func setInstallGate(_ gate: InkAsyncGate?) {
        lock.lock()
        installGate = gate
        lock.unlock()
    }

    func setInstallError(_ error: Error?) {
        lock.lock()
        installError = error
        lock.unlock()
    }

    func setInstalled(_ locales: [Locale]) {
        lock.lock()
        installed = locales
        if !locales.isEmpty { inventory = .installed }
        lock.unlock()
    }

    func setProgress(indeterminate: Bool, total: Int64, fraction: Double) {
        lock.lock()
        progressIndeterminate = indeterminate
        progressTotal = total
        progressFraction = fraction
        lock.unlock()
    }

    func progressSnapshot() -> (
        indeterminate: Bool,
        totalUnitCount: Int64,
        fractionCompleted: Double
    ) {
        lock.lock()
        defer { lock.unlock() }
        return (progressIndeterminate, progressTotal, progressFraction)
    }

    func noteDownloadStarted(localeId: String) {
        _ = localeId
        downloadStarted.signal()
    }

    func markInstalled(localeId: String) {
        lock.lock()
        installed.append(Locale(identifier: localeId))
        inventory = .installed
        lock.unlock()
    }

    func summary() -> (reserve: Int, release: Int, install: Int, released: [String]) {
        lock.lock()
        defer { lock.unlock() }
        return (reserveCalls, releaseCalls, installRequestCalls, releasedLocales)
    }

    func supportedLocales() async -> [Locale] {
        lock.lock()
        defer { lock.unlock() }
        return supported
    }

    func installedLocales() async -> [Locale] {
        lock.lock()
        defer { lock.unlock() }
        return installed
    }

    func inventoryStatus(locale: Locale) async -> InkInventoryState {
        _ = locale
        lock.lock()
        defer { lock.unlock() }
        return inventory
    }

    func reservedLocales() async -> [Locale] {
        lock.lock()
        defer { lock.unlock() }
        return reserved
    }

    func reserve(locale: Locale) async throws -> Bool {
        lock.lock()
        reserveCalls += 1
        let error = reserveError
        let result = reserveResult
        let already = reserved.contains { inkNormalizeLocale($0.identifier) == inkNormalizeLocale(locale.identifier) }
        if error == nil && result && !already {
            reserved.append(locale)
        }
        lock.unlock()
        if let error { throw error }
        if already { return false }
        return result
    }

    func release(locale: Locale) async -> Bool {
        lock.lock()
        releaseCalls += 1
        let result = releaseResult
        let key = inkNormalizeLocale(locale.identifier)
        reserved.removeAll { inkNormalizeLocale($0.identifier) == key }
        releasedLocales.append(key)
        lock.unlock()
        return result
    }

    func makeInstallationRequest(locale: Locale) async throws -> InkInstallationSession? {
        lock.lock()
        installRequestCalls += 1
        let gate = installGate
        let error = installError
        lock.unlock()
        return FakeInstallationSession(
            driver: self,
            localeId: locale.identifier,
            gate: gate,
            error: error
        )
    }
}

final class HangingPrepareAnalyzer: InkSpeechAnalyzerHandle, @unchecked Sendable {
    private let lock = NSLock()
    private let release = InkAsyncGate()
    private(set) var prepareCalls = 0
    private(set) var startCalls = 0
    private(set) var cancelCalls = 0

    func prepareToAnalyze(in format: AVAudioFormat?) async throws {
        _ = format
        lock.lock()
        prepareCalls += 1
        lock.unlock()
        await release.wait()
        throw InkTestError()
    }

    func start(inputSequence: AsyncStream<AnalyzerInput>) async throws {
        _ = inputSequence
        lock.lock()
        startCalls += 1
        lock.unlock()
    }

    func finalizeAndFinishThroughEndOfInput() async throws {}

    func cancelAndFinishNow() async {
        lock.lock()
        cancelCalls += 1
        lock.unlock()
        await release.openGate()
    }

    func counts() -> (prepare: Int, start: Int, cancel: Int) {
        lock.lock()
        defer { lock.unlock() }
        return (prepareCalls, startCalls, cancelCalls)
    }
}

final class ThrowingAnalyzer: InkSpeechAnalyzerHandle, @unchecked Sendable {
    private let lock = NSLock()
    private(set) var prepareCalls = 0

    func prepareToAnalyze(in format: AVAudioFormat?) async throws {
        _ = format
        lock.lock()
        prepareCalls += 1
        lock.unlock()
        throw InkTestError()
    }

    func start(inputSequence: AsyncStream<AnalyzerInput>) async throws {
        _ = inputSequence
    }

    func finalizeAndFinishThroughEndOfInput() async throws {}
    func cancelAndFinishNow() async {}
}

final class PausedProgressState: @unchecked Sendable {
    private let lock = NSLock()
    let started = DispatchSemaphore(value: 0)
    let resume = DispatchSemaphore(value: 0)
    let destroyed = DispatchSemaphore(value: 0)
    private var calls = 0
    private var active = 0
    private var destroyCount = 0
    private var violation = false

    func callback() {
        lock.lock()
        calls += 1
        active += 1
        if destroyCount > 0 { violation = true }
        lock.unlock()
        started.signal()
        resume.wait()
        lock.lock()
        if destroyCount > 0 { violation = true }
        active -= 1
        lock.unlock()
    }

    func destroy() {
        lock.lock()
        if active > 0 { violation = true }
        destroyCount += 1
        lock.unlock()
        destroyed.signal()
    }

    func values() -> (calls: Int, active: Int, destroys: Int, violation: Bool) {
        lock.lock()
        defer { lock.unlock() }
        return (calls, active, destroyCount, violation)
    }
}

private func inkTestPausedProgressCallback(
    _ context: UnsafeMutableRawPointer?,
    _ fraction: Double,
    _ hasFraction: Int32
) {
    _ = fraction
    _ = hasFraction
    guard let context else { return }
    let state = Unmanaged<PausedProgressState>.fromOpaque(context).takeUnretainedValue()
    state.callback()
}

private func inkTestPausedProgressDestroy(_ context: UnsafeMutableRawPointer?) {
    guard let context else { return }
    let state = Unmanaged<PausedProgressState>.fromOpaque(context).takeUnretainedValue()
    state.destroy()
}

final class ProgressDestroyCounter: @unchecked Sendable {
    private let lock = NSLock()
    private var callbacks = 0
    private var destroys = 0

    func callback() {
        lock.lock()
        callbacks += 1
        lock.unlock()
    }

    func destroy() {
        lock.lock()
        destroys += 1
        lock.unlock()
    }

    func values() -> (callbacks: Int, destroys: Int) {
        lock.lock()
        defer { lock.unlock() }
        return (callbacks, destroys)
    }
}

private func inkTestCountedProgressCallback(
    _ context: UnsafeMutableRawPointer?,
    _ fraction: Double,
    _ hasFraction: Int32
) {
    _ = fraction
    _ = hasFraction
    guard let context else { return }
    Unmanaged<ProgressDestroyCounter>.fromOpaque(context).takeUnretainedValue().callback()
}

private func inkTestCountedProgressDestroy(_ context: UnsafeMutableRawPointer?) {
    guard let context else { return }
    Unmanaged<ProgressDestroyCounter>.fromOpaque(context).takeUnretainedValue().destroy()
}

final class PausedEventState: @unchecked Sendable {
    private let lock = NSLock()
    let started = DispatchSemaphore(value: 0)
    let resume = DispatchSemaphore(value: 0)
    let destroyed = DispatchSemaphore(value: 0)
    private var events = 0
    private var active = 0
    private var destroys = 0
    private var violation = false

    func event() {
        lock.lock()
        events += 1
        active += 1
        if destroys > 0 { violation = true }
        lock.unlock()
        started.signal()
        resume.wait()
        lock.lock()
        if destroys > 0 { violation = true }
        active -= 1
        lock.unlock()
    }

    func destroy() {
        lock.lock()
        if active > 0 { violation = true }
        destroys += 1
        lock.unlock()
        destroyed.signal()
    }

    func values() -> (events: Int, active: Int, destroys: Int, violation: Bool) {
        lock.lock()
        defer { lock.unlock() }
        return (events, active, destroys, violation)
    }
}

private func inkTestPausedEventCallback(
    _ context: UnsafeMutableRawPointer?,
    _ token: UInt64,
    _ type: Int32,
    _ text: UnsafePointer<CChar>?,
    _ level: Double,
    _ code: Int32,
    _ segments: UnsafeRawPointer?,
    _ count: Int
) {
    _ = token
    _ = type
    _ = text
    _ = level
    _ = code
    _ = segments
    _ = count
    guard let context else { return }
    Unmanaged<PausedEventState>.fromOpaque(context).takeUnretainedValue().event()
}

private func inkTestPausedEventDestroy(_ context: UnsafeMutableRawPointer?) {
    guard let context else { return }
    Unmanaged<PausedEventState>.fromOpaque(context).takeUnretainedValue().destroy()
}

enum InkTestAudioBlockStage {
    case none
    case installTap
    case prepare
    case start
}

final class BlockingAudioEngine: InkAudioInputEngine, @unchecked Sendable {
    private let lock = NSLock()
    private let format: AVAudioFormat
    private let blockStage: InkTestAudioBlockStage
    let entered = DispatchSemaphore(value: 0)
    let resume = DispatchSemaphore(value: 0)
    private var installCalls = 0
    private var prepareCalls = 0
    private var startCalls = 0
    private var stopCalls = 0
    private var removeTapCalls = 0
    private var started = false

    init(format: AVAudioFormat, blockStage: InkTestAudioBlockStage) {
        self.format = format
        self.blockStage = blockStage
    }

    var inputFormat: AVAudioFormat {
        return format
    }

    var notificationObject: AnyObject {
        return self
    }

    private func blockIfNeeded(_ stage: InkTestAudioBlockStage) {
        if blockStage == stage {
            entered.signal()
            resume.wait()
        }
    }

    func installTap(handler: @escaping (AVAudioPCMBuffer) -> Void) {
        _ = handler
        lock.lock()
        installCalls += 1
        lock.unlock()
        blockIfNeeded(.installTap)
    }

    func prepare() {
        lock.lock()
        prepareCalls += 1
        lock.unlock()
        blockIfNeeded(.prepare)
    }

    func start() throws {
        lock.lock()
        startCalls += 1
        lock.unlock()
        blockIfNeeded(.start)
        lock.lock()
        started = true
        lock.unlock()
    }

    func stop() {
        lock.lock()
        stopCalls += 1
        started = false
        lock.unlock()
    }

    func removeTap() {
        lock.lock()
        removeTapCalls += 1
        lock.unlock()
    }

    func counts() -> (
        install: Int, prepare: Int, start: Int, stop: Int, removeTap: Int, started: Bool
    ) {
        lock.lock()
        defer { lock.unlock() }
        return (installCalls, prepareCalls, startCalls, stopCalls, removeTapCalls, started)
    }
}

final class CompletingAnalyzer: InkSpeechAnalyzerHandle, @unchecked Sendable {
    private let lock = NSLock()
    private var prepareCalls = 0
    private var startCalls = 0
    private var cancelCalls = 0

    func prepareToAnalyze(in format: AVAudioFormat?) async throws {
        _ = format
        lock.lock()
        prepareCalls += 1
        lock.unlock()
    }

    func start(inputSequence: AsyncStream<AnalyzerInput>) async throws {
        _ = inputSequence
        lock.lock()
        startCalls += 1
        lock.unlock()
    }

    func finalizeAndFinishThroughEndOfInput() async throws {}

    func cancelAndFinishNow() async {
        lock.lock()
        cancelCalls += 1
        lock.unlock()
    }

    func counts() -> (prepare: Int, start: Int, cancel: Int) {
        lock.lock()
        defer { lock.unlock() }
        return (prepareCalls, startCalls, cancelCalls)
    }
}

final class TestCallbackState: @unchecked Sendable {
    let lock = NSLock()
    var events = 0
    var destroys = 0
    var session: InkSwiftSession?
    let eventSignal = DispatchSemaphore(value: 0)
    var onEvent: (() -> Void)?

    func recordEvent() {
        lock.lock()
        events += 1
        let hook = onEvent
        lock.unlock()
        hook?()
        eventSignal.signal()
    }

    func recordDestroy() {
        lock.lock()
        destroys += 1
        lock.unlock()
    }

    func values() -> (events: Int, destroys: Int) {
        lock.lock()
        defer { lock.unlock() }
        return (events, destroys)
    }
}

private func inkTestSessionEvent(
    _ context: UnsafeMutableRawPointer?,
    _ token: UInt64,
    _ type: Int32,
    _ text: UnsafePointer<CChar>?,
    _ level: Double,
    _ code: Int32,
    _ segments: UnsafeRawPointer?,
    _ count: Int
) {
    _ = token
    _ = type
    _ = text
    _ = level
    _ = code
    _ = segments
    _ = count
    guard let context else { return }
    let state = Unmanaged<TestCallbackState>.fromOpaque(context).takeUnretainedValue()
    state.recordEvent()
}

private func inkTestSessionDestroy(_ context: UnsafeMutableRawPointer?) {
    guard let context else { return }
    let state = Unmanaged<TestCallbackState>.fromOpaque(context).takeUnretainedValue()
    state.recordDestroy()
}

@main
struct InkDictationSwiftTests {
    static var failures = 0

    static func check(_ condition: @autoclosure () -> Bool, _ message: String) {
        if condition() {
            print("PASS: \(message)")
        } else {
            failures += 1
            print("FAIL: \(message)")
        }
    }

    static func main() async {
        setvbuf(stdout, nil, _IONBF, 0)
        testLocaleMatching()
        await testMetadataOnlyStatus()
        await testDownloadLifecycleSuccessAndProgress()
        await testDownloadFailureReleasesNewReservation()
        await testCancelPreservesPreexistingReservation()
        await testCancelAndTimeoutReleaseNewReservationAndRetry()
        await testCancelWhileNewRequestUsesLocaleKeepsReservation()
        await testLifecycleMutualExclusionAndFastStatus()
        await testRunCancellableBlockingCancelsTask()
        testFinalSegmentMergeByRange()
        testLevelComputation()
        testAudioConversion()
        await testPrepareCountAndTimeoutCancellation()
        await testSerialGateOrdering()
        await testReentrantCancelFromProgressCallback()
        await testReentrantCancelAndSingleDestroy()
        await testPausedProgressCallbackTimeoutConverges()
        await testPausedProgressCallbackCancelConverges()
        await testEventCallbackDestroyCoordination()
        await testCancelBeforeRegisterAndBoundedTombstones()
        await testEngineTimeoutSerialized(stage: .installTap, expectedPrepare: 0, expectedStart: 0, expectedStop: 0)
        await testEngineTimeoutSerialized(stage: .prepare, expectedPrepare: 1, expectedStart: 0, expectedStop: 0)
        await testEngineTimeoutSerialized(stage: .start, expectedPrepare: 1, expectedStart: 1, expectedStop: 1)
        await testSessionCleanupReferencesPrunedAcrossCycles()
        await testRealModuleSyntheticFileIfAvailable()

        if failures == 0 {
            print("SWIFT_TESTS_PASSED")
            exit(0)
        } else {
            print("SWIFT_TESTS_FAILED failures=\(failures)")
            exit(1)
        }
    }

    static func testLocaleMatching() {
        let supported = [Locale(identifier: "zh_CN"), Locale(identifier: "en_US")]
        check(inkMatchSupportedLocale("zh-CN", supported: supported) != nil, "zh-CN exact match")
        check(inkMatchSupportedLocale("en-US", supported: supported) != nil, "en-US exact match")
        check(inkMatchSupportedLocale("zh-TW", supported: supported) == nil, "zh-CN never falls back to zh-TW")
        check(inkMatchSupportedLocale("ja-JP", supported: supported) == nil, "unsupported locale rejected")
        check(inkMatchSupportedLocale("", supported: supported) == nil, "empty locale rejected")
    }

    static func testMetadataOnlyStatus() async {
        let driver = FakeAssetDriver()
        driver.inventory = .supported
        driver.installed = []
        let coordinator = InkResourceCoordinator(driver: driver)
        var status = await coordinator.resourceStatus("zh-CN")
        check(status == InkStatus.resourcesRequired, "metadata missing -> resourcesRequired")
        let summary0 = driver.summary()
        check(summary0.reserve == 0 && summary0.release == 0 && summary0.install == 0, "passive status never reserves/downloads")

        driver.installed = [Locale(identifier: "zh_CN")]
        status = await coordinator.resourceStatus("zh-CN")
        check(status == InkStatus.ready, "macOS 27 .supported + installedLocales zh_CN -> ready")
        let summary1 = driver.summary()
        check(summary1.reserve == 0 && summary1.install == 0, "metadata ready does not download")

        driver.installed = []
        driver.inventory = .unsupported
        let unsupported = await coordinator.resourceStatus("zh-CN")
        check(unsupported == InkStatus.localeUnsupported, "inventory unsupported -> localeUnsupported")
        let locale = await coordinator.localeStatus("xx-YY")
        check(locale == InkStatus.localeUnsupported, "unsupported locale status")
    }

    static func testDownloadLifecycleSuccessAndProgress() async {
        let driver = FakeAssetDriver()
        driver.setProgress(indeterminate: false, total: 100, fraction: 0.42)
        let gate = InkAsyncGate()
        driver.setInstallGate(gate)
        let coordinator = InkResourceCoordinator(driver: driver)
        let recorder = InkTestProgressRecorder()
        let box = InkProgressBox(handler: { recorder.record($0) })
        let task = Task.detached { () -> Int32 in
            coordinator.startDownloadBlocking(
                requestId: 10,
                localeId: "zh-CN",
                timeoutMs: 5000,
                progress: box
            )
        }
        _ = await inkAwaitWithTimeout(2.0) { await driver.downloadStarted.wait() }
        let progressSeen = await inkAwaitWithTimeout(2.0) { await recorder.fractionSignal.wait() }
        check(progressSeen != nil, "determinate progress callback delivered while download pending")
        let values = recorder.snapshot()
        check(values.contains(where: { $0 == nil }) && values.contains(where: { $0 == 0.42 }), "download reports waiting nil and determinate 0.42 progress")
        await gate.openGate()
        let result = await task.value
        check(result == InkStatus.ready, "successful download returns ready")
        let summary = driver.summary()
        check(summary.reserve == 1, "download reserves locale once")
        check(summary.release == 0, "successful download keeps reservation")
        check(summary.install == 1, "one installation request created")
        check(driver.installed.contains { inkNormalizeLocale($0.identifier) == "zh-cn" }, "driver installed locale")
    }

    static func testDownloadFailureReleasesNewReservation() async {
        let driver = FakeAssetDriver()
        driver.setInstallError(InkTestError())
        let coordinator = InkResourceCoordinator(driver: driver)
        let result = await withCheckedContinuation { continuation in
            Task.detached {
                let value = coordinator.startDownloadBlocking(
                    requestId: 11,
                    localeId: "zh-CN",
                    timeoutMs: 5000,
                    progress: InkProgressBox(handler: { _ in })
                )
                continuation.resume(returning: value)
            }
        }
        check(result == InkStatus.resourceDownloadFailed, "failed download maps resourceDownloadFailed")
        let summary = driver.summary()
        check(summary.reserve == 1 && summary.release == 1, "failed newly-reserved locale is released")
        check(summary.released == ["zh-cn"], "released exact normalized locale")
    }

    static func testCancelPreservesPreexistingReservation() async {
        let driver = FakeAssetDriver()
        driver.reserved = [Locale(identifier: "zh_CN")]
        driver.progressIndeterminate = true
        let coordinator = InkResourceCoordinator(driver: driver)
        let gate = InkAsyncGate()
        driver.setInstallGate(gate)
        let task = Task.detached { () -> Int32 in
            coordinator.startDownloadBlocking(
                requestId: 12,
                localeId: "zh-CN",
                timeoutMs: 5000,
                progress: InkProgressBox(handler: { _ in })
            )
        }
        let started = await inkAwaitWithTimeout(2.0) { await driver.downloadStarted.wait() }
        check(started != nil, "download reached installation request")
        let cancelled = coordinator.cancelDownloadRequest(12)
        check(cancelled, "cancel by request id returns true")
        let result = await task.value
        check(result == InkStatus.cancelled, "cancelled download returns cancelled")
        let summary = driver.summary()
        check(summary.reserve == 0 && summary.release == 0, "preexisting/shared reservation is never released")
        await gate.openGate()
    }

    static func testCancelAndTimeoutReleaseNewReservationAndRetry() async {
        let driver = FakeAssetDriver()
        let coordinator = InkResourceCoordinator(driver: driver)
        let gate = InkAsyncGate()
        driver.setInstallGate(gate)
        let task = Task.detached { () -> Int32 in
            coordinator.startDownloadBlocking(
                requestId: 20,
                localeId: "zh-CN",
                timeoutMs: 5000,
                progress: InkProgressBox(handler: { _ in })
            )
        }
        _ = await inkAwaitWithTimeout(2.0) { await driver.downloadStarted.wait() }
        check(coordinator.cancelDownloadRequest(20), "cancel reported active request")
        let cancelResult = await task.value
        check(cancelResult == InkStatus.cancelled, "cancel wakes blocking download")
        var summary = driver.summary()
        check(summary.release == 1 && summary.released == ["zh-cn"], "cancel releases newly added locale")
        // Keep the old system-download task suspended while a new request retries;
        // late completion of the old request must not disturb the new request.
        driver.setInstallGate(nil)
        let retry = await withCheckedContinuation { continuation in
            Task.detached {
                continuation.resume(returning: coordinator.startDownloadBlocking(
                    requestId: 21,
                    localeId: "zh-CN",
                    timeoutMs: 5000,
                    progress: InkProgressBox(handler: { _ in })
                ))
            }
        }
        check(retry == InkStatus.ready, "retry after cancel succeeds")
        summary = driver.summary()
        check(summary.reserve == 2 && summary.release == 1, "retry re-reserves only for new request")
        await gate.openGate()
        try? await Task.sleep(nanoseconds: 50_000_000)
        check(coordinator.cancelDownloadRequest(20) == false, "late old completion cannot cancel/overwrite new state")

        // Timeout path.
        let driver2 = FakeAssetDriver()
        let coordinator2 = InkResourceCoordinator(driver: driver2)
        let gate2 = InkAsyncGate()
        driver2.setInstallGate(gate2)
        let timed = await withCheckedContinuation { continuation in
            Task.detached {
                continuation.resume(returning: coordinator2.startDownloadBlocking(
                    requestId: 30,
                    localeId: "zh-CN",
                    timeoutMs: 80,
                    progress: InkProgressBox(handler: { _ in })
                ))
            }
        }
        check(timed == InkStatus.timeout, "download timeout returns timeout")
        let timeoutSummary = driver2.summary()
        check(timeoutSummary.release == 1 && timeoutSummary.released == ["zh-cn"], "timeout releases newly added locale")
        await gate2.openGate()
        driver2.setInstallGate(nil)
        let retryTimeout = await withCheckedContinuation { continuation in
            Task.detached {
                continuation.resume(returning: coordinator2.startDownloadBlocking(
                    requestId: 31,
                    localeId: "zh-CN",
                    timeoutMs: 5000,
                    progress: InkProgressBox(handler: { _ in })
                ))
            }
        }
        check(retryTimeout == InkStatus.ready, "retry after timeout succeeds")
    }

    static func testCancelWhileNewRequestUsesLocaleKeepsReservation() async {
        let driver = FakeAssetDriver()
        let coordinator = InkResourceCoordinator(driver: driver)
        let gate1 = InkAsyncGate()
        driver.setInstallGate(gate1)
        let task1 = Task.detached { () -> Int32 in
            coordinator.startDownloadBlocking(
                requestId: 40,
                localeId: "zh-CN",
                timeoutMs: 5000,
                progress: InkProgressBox(handler: { _ in })
            )
        }
        _ = await inkAwaitWithTimeout(2.0) { await driver.downloadStarted.wait() }

        // A second request for the same locale starts while the first owns the
        // newly-added reservation. It must reuse it without releasing it when
        // the first request is cancelled.
        driver.setInstallGate(nil)
        let task2 = Task.detached { () -> Int32 in
            coordinator.startDownloadBlocking(
                requestId: 41,
                localeId: "zh-CN",
                timeoutMs: 5000,
                progress: InkProgressBox(handler: { _ in })
            )
        }
        let result2 = await task2.value
        check(result2 == InkStatus.ready, "new request while old active succeeds")
        check(coordinator.cancelDownloadRequest(40), "cancel old request after new succeeds")
        let result1 = await task1.value
        check(result1 == InkStatus.cancelled, "old request cancelled")
        let summary = driver.summary()
        check(summary.reserve == 1, "same locale second request did not reserve again")
        check(summary.release == 0, "cancelling old request does not release locale used by new request")
        await gate1.openGate()
    }

    static func testLifecycleMutualExclusionAndFastStatus() async {
        let driver = FakeAssetDriver()
        let coordinator = InkResourceCoordinator(driver: driver)
        let gate = InkAsyncGate()
        driver.setInstallGate(gate)
        let task = Task.detached { () -> Int32 in
            coordinator.startDownloadBlocking(
                requestId: 50,
                localeId: "zh-CN",
                timeoutMs: 5000,
                progress: InkProgressBox(handler: { _ in })
            )
        }
        _ = await inkAwaitWithTimeout(2.0) { await driver.downloadStarted.wait() }
        let start = Date()
        let status = await coordinator.resourceStatus("zh-CN")
        let elapsed = Date().timeIntervalSince(start)
        check(status == InkStatus.resourcesRequired && elapsed < 0.5, "metadata status remains fast while download hangs")

        // Starting a session cancels app-initiated downloads and keeps the
        // same-locale reservation while the session owns it.
        let began = await inkAwaitWithTimeout(2.0) {
            await coordinator.beginSession(localeKey: "zh-cn")
        }
        check(began == true, "session lifecycle begins after cancelling download")
        let downloadResult = await task.value
        check(downloadResult == InkStatus.cancelled, "download cancelled by session start")
        let summary = driver.summary()
        check(summary.release == 0, "reservation kept for active session locale")
        await gate.openGate()

        let busy = await withCheckedContinuation { continuation in
            Task.detached {
                continuation.resume(returning: coordinator.startDownloadBlocking(
                    requestId: 51,
                    localeId: "en-US",
                    timeoutMs: 100,
                    progress: InkProgressBox(handler: { _ in })
                ))
            }
        }
        check(busy == InkStatus.busy, "download blocked while dictation session active")
        await coordinator.endSessionAndSettle(localeKey: "zh-cn")
        let summaryAfter = driver.summary()
        check(summaryAfter.release == 1, "reservation released after session ends")
        let after = await withCheckedContinuation { continuation in
            Task.detached {
                continuation.resume(returning: coordinator.startDownloadBlocking(
                    requestId: 52,
                    localeId: "en-US",
                    timeoutMs: 5000,
                    progress: InkProgressBox(handler: { _ in })
                ))
            }
        }
        check(after == InkStatus.ready, "new download allowed after session ends")
    }

    static func testRunCancellableBlockingCancelsTask() async {
        let cancelledSignal = InkAsyncSignal()
        let result = await withCheckedContinuation { continuation in
            Task.detached {
                let value: Bool? = inkRunCancellableBlocking(timeout: 0.05) {
                    do {
                        try await Task.sleep(nanoseconds: 5_000_000_000)
                    } catch {
                        cancelledSignal.signal()
                    }
                    return true
                }
                continuation.resume(returning: value)
            }
        }
        check(result == nil, "blocking helper returns nil on timeout")
        let cancelled = await inkAwaitWithTimeout(1.0) { await cancelledSignal.wait() }
        check(cancelled != nil, "timed-out detached task is actually cancelled")
    }

    static func testFinalSegmentMergeByRange() {
        var segments: [InkTranscriptSegment] = []
        segments = inkMergeFinalSegment(segments, rangeStart: 0, rangeEnd: 1.0, text: "你好")
        segments = inkMergeFinalSegment(segments, rangeStart: 0, rangeEnd: 1.2, text: "你好世界")
        check(inkFinalText(from: segments) == "你好世界", "cumulative revision replaces prefix")
        segments = inkMergeFinalSegment(segments, rangeStart: 1.2, rangeEnd: 2.0, text: "测试")
        check(inkFinalText(from: segments) == "你好世界测试", "new non-overlapping segment appends once")
        segments = inkMergeFinalSegment(segments, rangeStart: 0, rangeEnd: 2.1, text: "你好世界，测试")
        check(inkFinalText(from: segments) == "你好世界，测试", "full-range revised final replaces old text")
        var splitSegments: [InkTranscriptSegment] = []
        splitSegments = inkMergeFinalSegment(splitSegments, rangeStart: 0, rangeEnd: 1.2, text: "你好世界")
        splitSegments = inkMergeFinalSegment(splitSegments, rangeStart: 1.2, rangeEnd: 2.0, text: "测试")
        splitSegments = inkMergeFinalSegment(splitSegments, rangeStart: 1.2, rangeEnd: 1.9, text: "修订")
        check(inkFinalText(from: splitSegments) == "你好世界修订", "overlapping mid-range revision keeps prefix and replaces overlap")
        let once = inkFinalText(from: splitSegments)
        splitSegments = inkMergeFinalSegment(splitSegments, rangeStart: 1.2, rangeEnd: 1.9, text: "修订")
        check(inkFinalText(from: splitSegments) == once, "duplicate final segment is idempotent")
    }

    static func makeFloatBuffer(format: AVAudioFormat, frames: Int, amplitude: Float) -> AVAudioPCMBuffer {
        let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frames))!
        buffer.frameLength = AVAudioFrameCount(frames)
        if let channels = buffer.floatChannelData {
            for frame in 0..<frames {
                channels[0][frame] = amplitude
            }
        }
        return buffer
    }

    static func testLevelComputation() {
        let floatFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16000, channels: 1, interleaved: false)!
        let loud = makeFloatBuffer(format: floatFormat, frames: 160, amplitude: 0.25)
        let strict = makeFloatBuffer(format: floatFormat, frames: 160, amplitude: 0.0)
        let loudLevel = inkComputeLevel(loud)
        check(loudLevel > 0.5 && loudLevel <= 1.0, "float RMS level is normalized")
        check(inkComputeLevel(strict) == 0.0, "silence level is zero")

        if let int16Format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: false),
           let int16Buffer = AVAudioPCMBuffer(pcmFormat: int16Format, frameCapacity: 160) {
            int16Buffer.frameLength = 160
            if let channels = int16Buffer.int16ChannelData {
                for frame in 0..<160 { channels[0][frame] = 8192 }
            }
            check(inkComputeLevel(int16Buffer) > 0.0, "int16 RMS level is nonzero")
        }
    }

    static func testAudioConversion() {
        guard let inputFormat = AVAudioFormat(
            commonFormat: .pcmFormatFloat32,
            sampleRate: 44100,
            channels: 1,
            interleaved: false
        ) else {
            check(false, "create input format")
            return
        }
        var outputFormat = AVAudioFormat(
            commonFormat: .pcmFormatInt16,
            sampleRate: 16000,
            channels: 1,
            interleaved: false
        )
        if outputFormat == nil {
            outputFormat = AVAudioFormat(
                commonFormat: .pcmFormatFloat32,
                sampleRate: 16000,
                channels: 1,
                interleaved: false
            )
        }
        guard let outputFormat, let converter = AVAudioConverter(from: inputFormat, to: outputFormat) else {
            check(false, "create audio converter")
            return
        }
        converter.downmix = true
        let input = makeFloatBuffer(format: inputFormat, frames: 1024, amplitude: 0.25)
        let outputs = inkConvertAudioBuffer(input, converter: converter, outputFormat: outputFormat)
        let totalFrames = outputs.reduce(0) { $0 + Int($1.frameLength) }
        check(totalFrames >= 360 && totalFrames <= 385, "conversion produces expected resampled frame count")
        let allOutputFormatMatch = outputs.allSatisfy { $0.format == outputFormat }
        check(allOutputFormatMatch, "converted buffers use analyzer output format")
        let outputEnergy = outputs.map { inkComputeLevel($0) }.max() ?? 0
        check(outputEnergy > 0.0, "converted output has nonzero energy")
    }

    static func testPrepareCountAndTimeoutCancellation() async {
        // Metadata checks never construct an analyzer/prepare.
        let driver = FakeAssetDriver()
        driver.installed = [Locale(identifier: "zh_CN")]
        let coordinator = InkResourceCoordinator(driver: driver)
        _ = await coordinator.metadataStatus("zh-CN")
        let throwing = ThrowingAnalyzer()
        let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16000, channels: 1, interleaved: false)!
        let deps = InkSessionDependencies(
            coordinator: coordinator,
            supportedLocales: { [Locale(identifier: "zh_CN")] },
            bestAudioFormat: { _ in format },
            makeAnalyzer: { _ in throwing }
        )
        let state = TestCallbackState()
        let ctx = Unmanaged.passUnretained(state).toOpaque()
        let session = InkSwiftSession(
            token: 100,
            localeIdentifier: "zh-CN",
            eventCallback: inkTestSessionEvent,
            destroyCallback: inkTestSessionDestroy,
            context: ctx,
            cancelProbe: nil,
            cancelContext: nil,
            dependencies: deps
        )
        let failed = session.startSync(timeout: 2.0)
        check(failed == InkStatus.backendUnavailable, "failing prepare maps backendUnavailable")
        check(throwing.prepareCalls == 1, "session start prepares exactly once (metadata checks prepare zero times)")
        let stateValues = state.values()
        check(stateValues.destroys == 1 && stateValues.events == 0, "failed start destroys context once with no events")

        // Timeout during prepare must cancel the analyzer/setup task and suppress late results.
        let hangingDriver = FakeAssetDriver()
        let hangingCoordinator = InkResourceCoordinator(driver: hangingDriver)
        let hanging = HangingPrepareAnalyzer()
        let hangingDeps = InkSessionDependencies(
            coordinator: hangingCoordinator,
            supportedLocales: { [Locale(identifier: "zh_CN")] },
            bestAudioFormat: { _ in format },
            makeAnalyzer: { _ in hanging }
        )
        let timeoutState = TestCallbackState()
        let timeoutCtx = Unmanaged.passUnretained(timeoutState).toOpaque()
        let timeoutSession = InkSwiftSession(
            token: 101,
            localeIdentifier: "zh-CN",
            eventCallback: inkTestSessionEvent,
            destroyCallback: inkTestSessionDestroy,
            context: timeoutCtx,
            cancelProbe: nil,
            cancelContext: nil,
            dependencies: hangingDeps
        )
        let start = Date()
        let timeoutStatus = timeoutSession.startSync(timeout: 0.15)
        let timeoutElapsed = Date().timeIntervalSince(start)
        check(timeoutStatus == InkStatus.timeout, "slow prepare returns timeout status")
        check(timeoutElapsed < 1.5, "timeout returns promptly")
        let cancelled = await inkAwaitWithTimeout(2.0) { () -> Bool in
            while hanging.counts().cancel == 0 {
                try? await Task.sleep(nanoseconds: 10_000_000)
            }
            return true
        }
        check(cancelled == true, "timeout actually cancels analyzer task")
        try? await Task.sleep(nanoseconds: 150_000_000)
        let counts = hanging.counts()
        check(counts.prepare == 1 && counts.start == 0, "timed-out setup never starts analyzer/audio")
        let timeoutValues = timeoutState.values()
        check(timeoutValues.destroys == 1 && timeoutValues.events == 0, "timeout destroys once and blocks late events")
        // A new session can start after timeout cleanup (temporary timeout is not permanent unsupported).
        let retryStatus = timeoutSession.startSync(timeout: 0.05)
        check(retryStatus == InkStatus.busy || retryStatus == InkStatus.cancelled, "torn-down session cannot be restarted")
    }

    static func testSerialGateOrdering() async {
        let gate = InkSerialGate()
        let log = InkStringLog()
        await gate.acquire()
        let first = Task.detached {
            await gate.acquire()
            await log.add("first-acquired")
            await gate.release()
        }
        try? await Task.sleep(nanoseconds: 60_000_000)
        let held = await log.snapshot()
        check(held.isEmpty, "first waiter stays suspended while gate is held")
        let second = Task.detached {
            await gate.acquire()
            await log.add("second-acquired")
            await gate.release()
        }
        try? await Task.sleep(nanoseconds: 60_000_000)
        await gate.release()
        await first.value
        await second.value
        let final = await log.snapshot()
        check(final == ["first-acquired", "second-acquired"], "serial gate hands off in waiter order")
    }

    static func testReentrantCancelFromProgressCallback() async {
        let driver = FakeAssetDriver()
        let coordinator = InkResourceCoordinator(driver: driver)
        let gate = InkAsyncGate()
        driver.setInstallGate(gate)
        final class ProgressCancelState: @unchecked Sendable {
            let lock = NSLock()
            var requested = false
            var insideCancelResult = false
            var calls = 0
        }
        let state = ProgressCancelState()
        let handlerFinished = DispatchSemaphore(value: 0)
        let result = await inkAwaitWithTimeout(3.0) { () -> Int32? in
            await withCheckedContinuation { continuation in
                Task.detached {
                    let value = coordinator.startDownloadBlocking(
                        requestId: 70,
                        localeId: "zh-CN",
                        timeoutMs: 5000,
                        progress: InkProgressBox(handler: { _ in
                            state.lock.lock()
                            state.calls += 1
                            let shouldCancel = !state.requested
                            if shouldCancel { state.requested = true }
                            state.lock.unlock()
                            if shouldCancel {
                                let cancelled = coordinator.cancelDownloadRequest(70)
                                state.lock.lock()
                                state.insideCancelResult = cancelled
                                state.lock.unlock()
                                handlerFinished.signal()
                            }
                        })
                    )
                    continuation.resume(returning: value)
                }
            }
        }
        check(result == InkStatus.cancelled, "cancel requested inside progress callback wakes download without deadlock")
        _ = handlerFinished.wait(timeout: .now() + 2.0)
        state.lock.lock()
        let cancelAccepted = state.insideCancelResult
        let calls = state.calls
        state.lock.unlock()
        check(cancelAccepted && calls >= 1, "reentrant progress cancel returned true once")
        let summary = driver.summary()
        check(summary.release == 1 && summary.released == ["zh-cn"], "reentrant cancel releases newly added reservation")
        await gate.openGate()
    }

    static func testReentrantCancelAndSingleDestroy() async {
        let state = TestCallbackState()
        let ctx = Unmanaged.passUnretained(state).toOpaque()
        let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16000, channels: 1, interleaved: false)!
        let driver = FakeAssetDriver()
        let coordinator = InkResourceCoordinator(driver: driver)
        let deps = InkSessionDependencies(
            coordinator: coordinator,
            supportedLocales: { [Locale(identifier: "zh_CN")] },
            bestAudioFormat: { _ in format },
            makeAnalyzer: { _ in ThrowingAnalyzer() }
        )
        let session = InkSwiftSession(
            token: 102,
            localeIdentifier: "zh-CN",
            eventCallback: inkTestSessionEvent,
            destroyCallback: inkTestSessionDestroy,
            context: ctx,
            cancelProbe: nil,
            cancelContext: nil,
            dependencies: deps
        )
        state.lock.lock()
        state.session = session
        state.onEvent = { [weak session] in
            session?.cancelExternal()
        }
        state.lock.unlock()
        session.testEnqueueEvent(type: InkEventType.partial, text: "x")
        let delivered = await inkAwaitWithTimeout(1.0) {
            let _ = state.eventSignal.wait()
        }
        check(delivered != nil, "event callback delivered")
        try? await Task.sleep(nanoseconds: 80_000_000)
        let values = state.values()
        check(values.events == 1 && values.destroys == 1, "reentrant cancel from callback completes and destroys once")
        session.cancelExternal()
        session.prepareForRelease()
        let after = state.values()
        check(after.destroys == 1, "repeated cancel/release keeps single destroy")
        session.testEnqueueEvent(type: InkEventType.partial, text: "late")
        try? await Task.sleep(nanoseconds: 80_000_000)
        let finalValues = state.values()
        check(finalValues.events == 1, "events after cancel/destroy are suppressed")
    }

    static func testPausedProgressCallbackTimeoutConverges() async {
        let driver = FakeAssetDriver()
        let coordinator = InkResourceCoordinator(driver: driver)
        let gate = InkAsyncGate()
        driver.setInstallGate(gate)
        let state = PausedProgressState()
        let ctx = Unmanaged.passUnretained(state).toOpaque()
        let box = InkProgressBox(
            callback: inkTestPausedProgressCallback,
            context: ctx,
            destroy: inkTestPausedProgressDestroy
        )
        let task = Task.detached { () -> Int32 in
            coordinator.startDownloadBlocking(
                requestId: 75,
                localeId: "zh-CN",
                timeoutMs: 80,
                progress: box
            )
        }
        let entered = await inkAwaitWithTimeout(2.0) { () -> Bool in
            state.started.wait()
            return true
        }
        check(entered == true, "paused progress callback entered")
        let result = await inkAwaitWithTimeout(2.0) { await task.value }
        check(result == InkStatus.timeout, "download timeout completes while progress callback is paused")
        let mid = state.values()
        check(
            mid.calls == 1 && mid.active == 1 && mid.destroys == 0 && !mid.violation,
            "paused progress context stays valid and is not destroyed early"
        )
        state.resume.signal()
        let destroyed = await inkAwaitWithTimeout(2.0) { () -> Bool in
            state.destroyed.wait()
            return true
        }
        check(destroyed == true, "progress context destroy runs after paused callback returns")
        let final = state.values()
        check(
            final.calls == 1 && final.active == 0 && final.destroys == 1 && !final.violation,
            "paused progress context is destroyed exactly once after callback exit"
        )
        let summary = driver.summary()
        check(
            summary.release == 1 && summary.released == ["zh-cn"],
            "timeout with paused progress still releases newly added reservation"
        )
        await gate.openGate()
        try? await Task.sleep(nanoseconds: 80_000_000)
        check(state.values().calls == 1, "no stale progress callback runs after terminal destroy")
    }

    static func testPausedProgressCallbackCancelConverges() async {
        let driver = FakeAssetDriver()
        let coordinator = InkResourceCoordinator(driver: driver)
        let gate = InkAsyncGate()
        driver.setInstallGate(gate)
        let state = PausedProgressState()
        let ctx = Unmanaged.passUnretained(state).toOpaque()
        let box = InkProgressBox(
            callback: inkTestPausedProgressCallback,
            context: ctx,
            destroy: inkTestPausedProgressDestroy
        )
        let task = Task.detached { () -> Int32 in
            coordinator.startDownloadBlocking(
                requestId: 76,
                localeId: "zh-CN",
                timeoutMs: 5000,
                progress: box
            )
        }
        let entered = await inkAwaitWithTimeout(2.0) { () -> Bool in
            state.started.wait()
            return true
        }
        check(entered == true, "paused progress callback entered for explicit cancel")
        check(coordinator.cancelDownloadRequest(76), "explicit cancel by ID accepted while progress callback paused")
        let result = await inkAwaitWithTimeout(2.0) { await task.value }
        check(result == InkStatus.cancelled, "explicit cancel wakes download while progress callback paused")
        let mid = state.values()
        check(mid.calls == 1 && mid.active == 1 && mid.destroys == 0 && !mid.violation, "explicit cancel keeps paused progress context alive")
        state.resume.signal()
        let destroyed = await inkAwaitWithTimeout(2.0) { () -> Bool in
            state.destroyed.wait()
            return true
        }
        check(destroyed == true, "explicit cancel destroys progress context only after callback exit")
        let final = state.values()
        check(final.destroys == 1 && !final.violation, "explicit cancel destroys progress context exactly once")
        await gate.openGate()
        try? await Task.sleep(nanoseconds: 80_000_000)
        check(state.values().calls == 1, "no stale progress callbacks after explicit cancel")
    }

    static func testEventCallbackDestroyCoordination() async {
        let state = PausedEventState()
        let ctx = Unmanaged.passUnretained(state).toOpaque()
        let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16000, channels: 1, interleaved: false)!
        let deps = InkSessionDependencies(
            coordinator: InkResourceCoordinator(driver: FakeAssetDriver()),
            supportedLocales: { [Locale(identifier: "zh_CN")] },
            bestAudioFormat: { _ in format },
            makeAnalyzer: { _ in ThrowingAnalyzer() }
        )
        let session = InkSwiftSession(
            token: 105,
            localeIdentifier: "zh-CN",
            eventCallback: inkTestPausedEventCallback,
            destroyCallback: inkTestPausedEventDestroy,
            context: ctx,
            cancelProbe: nil,
            cancelContext: nil,
            dependencies: deps
        )
        session.testEnqueueEvent(type: InkEventType.partial, text: "paused")
        let entered = await inkAwaitWithTimeout(2.0) { () -> Bool in
            state.started.wait()
            return true
        }
        check(entered == true, "paused event callback entered")
        let cancelStart = Date()
        session.cancelExternal()
        session.prepareForRelease()
        let cancelElapsed = Date().timeIntervalSince(cancelStart)
        check(cancelElapsed < 0.5, "reentrant cancel/release does not block on paused event callback")
        let mid = state.values()
        check(
            mid.events == 1 && mid.active == 1 && mid.destroys == 0 && !mid.violation,
            "event callback keeps context alive while destroy waits for exit"
        )
        state.resume.signal()
        let destroyed = await inkAwaitWithTimeout(2.0) { () -> Bool in
            state.destroyed.wait()
            return true
        }
        check(destroyed == true, "event destroy callback runs after callback returns")
        let final = state.values()
        check(
            final.events == 1 && final.active == 0 && final.destroys == 1 && !final.violation,
            "event context destroyed once only after callback exit"
        )
        session.testEnqueueEvent(type: InkEventType.partial, text: "late")
        try? await Task.sleep(nanoseconds: 80_000_000)
        check(state.values().events == 1 && state.values().destroys == 1, "late events suppressed after destroy")
    }

    static func testCancelBeforeRegisterAndBoundedTombstones() async {
        let driver = FakeAssetDriver()
        driver.setInstalled([Locale(identifier: "zh_CN")])
        let coordinator = InkResourceCoordinator(driver: driver)

        let firstState = ProgressDestroyCounter()
        let firstCtx = Unmanaged.passUnretained(firstState).toOpaque()
        let firstBox = InkProgressBox(
            callback: inkTestCountedProgressCallback,
            context: firstCtx,
            destroy: inkTestCountedProgressDestroy
        )
        check(coordinator.cancelDownloadRequest(90) == false, "cancel for unknown request is recorded but reports no active cancellation")
        let early = coordinator.startDownloadBlocking(
            requestId: 90,
            localeId: "zh-CN",
            timeoutMs: 100,
            progress: firstBox
        )
        check(early == InkStatus.cancelled, "cancel arriving before register fails the delayed download")
        let firstCounts = firstState.values()
        check(firstCounts.callbacks == 0 && firstCounts.destroys == 1, "early-cancelled progress context destroyed exactly once without callbacks")
        check(driver.summary().install == 0 && driver.summary().reserve == 0, "early-cancelled download never reaches installation or reservation")

        let duplicateState = ProgressDestroyCounter()
        let duplicateCtx = Unmanaged.passUnretained(duplicateState).toOpaque()
        let duplicateBox = InkProgressBox(
            callback: inkTestCountedProgressCallback,
            context: duplicateCtx,
            destroy: inkTestCountedProgressDestroy
        )
        let duplicate = coordinator.startDownloadBlocking(
            requestId: 90,
            localeId: "zh-CN",
            timeoutMs: 100,
            progress: duplicateBox
        )
        check(duplicate == InkStatus.cancelled, "duplicated delayed command for a cancelled ID cannot start an orphan")
        let duplicateCounts = duplicateState.values()
        check(duplicateCounts.callbacks == 0 && duplicateCounts.destroys == 1, "duplicate early cancellation destroys its context once")

        let retryState = ProgressDestroyCounter()
        let retryBox = InkProgressBox(
            callback: inkTestCountedProgressCallback,
            context: Unmanaged.passUnretained(retryState).toOpaque(),
            destroy: inkTestCountedProgressDestroy
        )
        let retry = coordinator.startDownloadBlocking(
            requestId: 91,
            localeId: "zh-CN",
            timeoutMs: 100,
            progress: retryBox
        )
        check(retry == InkStatus.ready, "retry with a fresh request ID succeeds")
        check(retryState.values().destroys == 1, "successful download destroys progress context once after finish")

        for requestId in UInt64(1000)..<UInt64(1300) {
            _ = coordinator.cancelDownloadRequest(requestId)
        }
        check(coordinator.cancelledRequestTombstoneCount() <= 256, "cancel-before-register tombstones stay bounded")
        let newestState = ProgressDestroyCounter()
        let newestBox = InkProgressBox(
            callback: inkTestCountedProgressCallback,
            context: Unmanaged.passUnretained(newestState).toOpaque(),
            destroy: inkTestCountedProgressDestroy
        )
        check(
            coordinator.startDownloadBlocking(requestId: 1299, localeId: "zh-CN", timeoutMs: 100, progress: newestBox) == InkStatus.cancelled,
            "newest early-cancel tombstone still blocks its delayed request"
        )
        check(newestState.values().destroys == 1, "bounded tombstone cancellation destroys fresh context once")

        let oldestBox = InkProgressBox(handler: { _ in })
        check(
            coordinator.startDownloadBlocking(requestId: 1000, localeId: "zh-CN", timeoutMs: 100, progress: oldestBox) == InkStatus.ready,
            "oldest evicted tombstone no longer blocks a new request ID"
        )
        let duplicateTerminalBox = InkProgressBox(handler: { _ in })
        check(
            coordinator.startDownloadBlocking(requestId: 1000, localeId: "zh-CN", timeoutMs: 100, progress: duplicateTerminalBox) == InkStatus.cancelled,
            "terminal request ID tombstone blocks orphan duplicate registration"
        )
    }

    static func testEngineTimeoutSerialized(
        stage: InkTestAudioBlockStage,
        expectedPrepare: Int,
        expectedStart: Int,
        expectedStop: Int
    ) async {
        let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16000, channels: 1, interleaved: false)!
        let engine = BlockingAudioEngine(format: format, blockStage: stage)
        let analyzer = CompletingAnalyzer()
        let deps = InkSessionDependencies(
            coordinator: InkResourceCoordinator(driver: FakeAssetDriver()),
            supportedLocales: { [Locale(identifier: "zh_CN")] },
            bestAudioFormat: { _ in format },
            makeAnalyzer: { _ in analyzer },
            makeAudioEngine: { engine }
        )
        let state = TestCallbackState()
        let ctx = Unmanaged.passUnretained(state).toOpaque()
        let session = InkSwiftSession(
            token: 106,
            localeIdentifier: "zh-CN",
            eventCallback: inkTestSessionEvent,
            destroyCallback: inkTestSessionDestroy,
            context: ctx,
            cancelProbe: nil,
            cancelContext: nil,
            dependencies: deps
        )
        let completion = DispatchSemaphore(value: 0)
        let task = Task.detached { () -> Int32 in
            let value = session.startSync(timeout: 0.12)
            completion.signal()
            return value
        }
        let entered = engine.entered.wait(timeout: .now() + 2.0) == .success
        check(entered, "engine \(stage) entered synchronously")
        try? await Task.sleep(nanoseconds: 200_000_000)
        let returnedEarly = completion.wait(timeout: .now() + 0.05) == .success
        check(!returnedEarly, "timeout waits for synchronous engine \(stage) to exit before returning")
        let midCounts = engine.counts()
        check(midCounts.removeTap == 0 && midCounts.stop == 0, "engine \(stage): no concurrent teardown while setup owns config")
        check(state.values().destroys == 0, "engine \(stage): session not destroyed before setup cleanup")
        engine.resume.signal()
        let finished = completion.wait(timeout: .now() + 3.0) == .success
        check(finished, "engine \(stage): startSync returns after synchronous step exits")
        let status = await task.value
        check(status == InkStatus.timeout, "engine \(stage): late synchronous step still reports timeout")
        let counts = engine.counts()
        check(
            counts.install == 1 && counts.prepare == expectedPrepare && counts.start == expectedStart &&
                counts.stop == expectedStop && counts.removeTap == 1 && !counts.started,
            "engine \(stage): late start never publishes/keeps recording and cleans exactly once"
        )
        let analyzerCounts = analyzer.counts()
        check(analyzerCounts.cancel == 1, "engine \(stage): analyzer canceled once")
        let values = state.values()
        check(values.events == 0 && values.destroys == 1, "engine \(stage): session destroyed once without events")
        session.cancelExternal()
        session.prepareForRelease()
        let afterCounts = engine.counts()
        check(
            afterCounts.removeTap == 1 && afterCounts.stop == expectedStop && state.values().destroys == 1,
            "engine \(stage): repeated cancel/release does not duplicate cleanup"
        )
    }

    static func testSessionCleanupReferencesPrunedAcrossCycles() async {
        let driver = FakeAssetDriver()
        let coordinator = InkResourceCoordinator(driver: driver)
        let cycles = 10
        for index in 0..<cycles {
            let gate = InkAsyncGate()
            driver.setInstallGate(gate)
            let requestId = UInt64(400 + index)
            let task = Task.detached { () -> Int32 in
                coordinator.startDownloadBlocking(
                    requestId: requestId,
                    localeId: "zh-CN",
                    timeoutMs: 5000,
                    progress: InkProgressBox(handler: { _ in })
                )
            }
            let reachedInstall = await inkAwaitWithTimeout(2.0) { () -> Bool in
                while driver.summary().install < index + 1 {
                    try? await Task.sleep(nanoseconds: 5_000_000)
                }
                return true
            }
            check(reachedInstall == true, "cycle \(index): download reached installation request")
            let sameLocale = index == cycles - 1
            let began = await coordinator.beginSession(localeKey: sameLocale ? "zh-cn" : "en-us")
            check(began == true, "cycle \(index): session begins after canceling download")
            let result = await task.value
            check(result == InkStatus.cancelled, "cycle \(index): session start cancels active download")
            if sameLocale {
                coordinator.endSession(localeKey: "zh-cn")
                let cleaned = await inkAwaitWithTimeout(2.0) { () -> Bool in
                    while coordinator.sessionCleanupTaskCount() > 0 || driver.summary().release < index + 1 {
                        try? await Task.sleep(nanoseconds: 5_000_000)
                    }
                    return true
                }
                check(cleaned == true, "cycle \(index): production endSession releases cleanup references and reservation")
            } else {
                await coordinator.endSessionAndSettle(localeKey: "en-us")
                check(
                    coordinator.sessionCleanupTaskCount() == 0 && driver.summary().release == index + 1,
                    "cycle \(index): completed cleanup references are pruned and reservation released"
                )
            }
            await gate.openGate()
        }
        check(coordinator.sessionCleanupTaskCount() == 0, "all session cleanup references are released after cycles")
    }

    static func testRealModuleSyntheticFileIfAvailable() async {
        guard ProcessInfo.processInfo.environment["INKPOINT_SWIFT_REAL_MODULE"] == "1" else {
            print(
                "SKIP_REAL_MODULE: optional real-module integration disabled; set INKPOINT_SWIFT_REAL_MODULE=1 to run with installed zh-CN assets and synthesized audio (never downloads or records)"
            )
            return
        }
        let driver = InkSystemAssetDriver()
        let coordinator = InkResourceCoordinator(driver: driver)
        let status = await coordinator.metadataStatus("zh-CN")
        guard status == InkStatus.ready else {
            print("SKIP_REAL_MODULE: zh-CN SpeechAnalyzer assets unavailable (status=\(status)); no download attempted")
            return
        }
        let args = CommandLine.arguments
        if args.count > 1, FileManager.default.fileExists(atPath: args[1]) {
            let speechBox = InkTestEventBox()
            let speechStatus = await InkSwiftSession.testRunSyntheticFile(
                localeId: "zh-CN",
                filePath: args[1],
                eventBox: speechBox
            )
            let speechFinal = speechBox.finalText ?? ""
            check(speechStatus == InkStatus.ready && !speechFinal.isEmpty, "real DictationTranscriber synthetic speech produces final text")
            print("REAL_MODULE_SPEECH_FINAL: \(speechFinal)")
        } else {
            print("SKIP_REAL_MODULE: synthesized Mandarin speech audio file not provided")
        }
        if args.count > 2, FileManager.default.fileExists(atPath: args[2]) {
            let silenceBox = InkTestEventBox()
            let silenceStatus = await InkSwiftSession.testRunSyntheticFile(
                localeId: "zh-CN",
                filePath: args[2],
                eventBox: silenceBox
            )
            let silenceFinal = silenceBox.finalText ?? ""
            check(silenceStatus == InkStatus.ready, "real module silence path finishes cleanly")
            check(silenceFinal.isEmpty, "real module silence path emits empty final (maps to noSpeech upstream)")
        } else {
            print("SKIP_REAL_MODULE: synthesized silence audio file not provided")
        }
    }
}
