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
private let kDefaultDownloadTimeoutSeconds: TimeInterval = 600.0

func inkLog(_ message: String) {
    os_log("%{public}@", log: .default, type: .error, "[Dictation][Swift] " + message)
    fputs("[Dictation][Swift] \(message)\n", stderr)
}

func inkNormalizeLocale(_ identifier: String) -> String {
    return identifier
        .replacingOccurrences(of: "_", with: "-")
        .lowercased()
}

/// Matches only an exact normalized supported locale. Deliberately never falls
/// back to another region (for example zh-CN must not become zh-TW).
func inkMatchSupportedLocale(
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

func inkLocaleListContains(_ locales: [Locale], identifier: String) -> Bool {
    let wanted = inkNormalizeLocale(identifier)
    let requested = inkNormalizeLocale(Locale(identifier: identifier).identifier)
    return locales.contains { locale in
        let candidate = inkNormalizeLocale(locale.identifier)
        return candidate == wanted || candidate == requested
    }
}

func inkIsMissingModelError(_ error: Error) -> Bool {
    let ns = error as NSError
    guard ns.domain == SFSpeechError.errorDomain else { return false }
    return ns.code == SFSpeechError.Code.noModel.rawValue
        || ns.code == SFSpeechError.Code.assetLocaleNotAllocated.rawValue
}

func inkIsBackendUnavailableError(_ error: Error) -> Bool {
    let ns = error as NSError
    guard ns.domain == SFSpeechError.errorDomain else { return false }
    return ns.code == SFSpeechError.Code.insufficientResources.rawValue
        || ns.code == SFSpeechError.Code.tooManyAssetLocalesAllocated.rawValue
        || ns.code == SFSpeechError.Code.cannotAllocateUnsupportedLocale.rawValue
}

func inkLogErrorMetadata(_ context: String, _ error: Error) {
    let ns = error as NSError
    // System metadata only: never transcript text or user-derived content.
    inkLog("\(context) domain=\(ns.domain) code=\(ns.code)")
}

func inkStatusForError(_ error: Error, fallback: Int32 = InkStatus.failed) -> Int32 {
    inkLogErrorMetadata("speech error", error)
    if inkIsMissingModelError(error) { return InkStatus.resourcesRequired }
    if inkIsBackendUnavailableError(error) { return InkStatus.backendUnavailable }
    return fallback
}

final class InkResultBox<T>: @unchecked Sendable {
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

/// Runs an async operation on a detached task while blocking the calling Rust
/// worker thread. On timeout the underlying task is actually cancelled instead
/// of being abandoned to keep running in the background.
func inkRunCancellableBlocking<T>(
    timeout: TimeInterval? = nil,
    _ operation: @escaping @Sendable () async -> T
) -> T? {
    let semaphore = DispatchSemaphore(value: 0)
    let box = InkResultBox<T>()
    let task = Task.detached(priority: .userInitiated) {
        let result = await operation()
        box.set(result)
        semaphore.signal()
    }
    if let timeout {
        if semaphore.wait(timeout: .now() + timeout) == .timedOut {
            task.cancel()
            return nil
        }
    } else {
        semaphore.wait()
    }
    return box.get()
}

// MARK: - Asset metadata / download coordinator

enum InkInventoryState {
    case unsupported
    case downloading
    case supported
    case installed
}

protocol InkInstallationSession: AnyObject, Sendable {
    func progressSnapshot() -> (
        indeterminate: Bool,
        totalUnitCount: Int64,
        fractionCompleted: Double
    )
    func downloadAndInstall() async throws
}

protocol InkAssetDriver: AnyObject, Sendable {
    func supportedLocales() async -> [Locale]
    func installedLocales() async -> [Locale]
    func inventoryStatus(locale: Locale) async -> InkInventoryState
    func reservedLocales() async -> [Locale]
    func reserve(locale: Locale) async throws -> Bool
    func release(locale: Locale) async -> Bool
    func makeInstallationRequest(locale: Locale) async throws -> InkInstallationSession?
}

private func inkTranscriber(for locale: Locale) -> DictationTranscriber {
    return DictationTranscriber(locale: locale, preset: .progressiveShortDictation)
}

final class InkSystemInstallationSession: InkInstallationSession, @unchecked Sendable {
    private let request: AssetInstallationRequest

    init(request: AssetInstallationRequest) {
        self.request = request
    }

    func progressSnapshot() -> (
        indeterminate: Bool,
        totalUnitCount: Int64,
        fractionCompleted: Double
    ) {
        let progress = request.progress
        return (
            progress.isIndeterminate || progress.totalUnitCount <= 0,
            progress.totalUnitCount,
            progress.fractionCompleted
        )
    }

    func downloadAndInstall() async throws {
        try await request.downloadAndInstall()
    }
}

final class InkSystemAssetDriver: InkAssetDriver {
    func supportedLocales() async -> [Locale] {
        await DictationTranscriber.supportedLocales
    }

    func installedLocales() async -> [Locale] {
        await DictationTranscriber.installedLocales
    }

    func inventoryStatus(locale: Locale) async -> InkInventoryState {
        let status = await AssetInventory.status(forModules: [inkTranscriber(for: locale)])
        if status == .installed { return .installed }
        if status == .supported { return .supported }
        if status == .downloading { return .downloading }
        return .unsupported
    }

    func reservedLocales() async -> [Locale] {
        await AssetInventory.reservedLocales
    }

    func reserve(locale: Locale) async throws -> Bool {
        try await AssetInventory.reserve(locale: locale)
    }

    func release(locale: Locale) async -> Bool {
        await AssetInventory.release(reservedLocale: locale)
    }

    func makeInstallationRequest(locale: Locale) async throws -> InkInstallationSession? {
        let module = inkTranscriber(for: locale)
        guard let request = try await AssetInventory.assetInstallationRequest(supporting: [module]) else {
            return nil
        }
        return InkSystemInstallationSession(request: request)
    }
}

/// Serializes short reservation operations (reserve/release/install-request
/// creation) without ever being held across a multi-minute system download.
actor InkSerialGate {
    private var busy = false
    private var waiters: [CheckedContinuation<Void, Never>] = []

    func acquire() async {
        if !busy {
            busy = true
            return
        }
        await withCheckedContinuation { continuation in
            waiters.append(continuation)
        }
    }

    func release() {
        if waiters.isEmpty {
            busy = false
            return
        }
        let next = waiters.removeFirst()
        next.resume()
    }
}

final class InkProgressBox: @unchecked Sendable {
    private let lock = NSLock()
    private let callback: InkProgressCallback?
    private let context: UnsafeMutableRawPointer?
    private let destroyCallback: InkDestroyCallback?
    private let handler: ((Double?) -> Void)?
    private var activeCallbacks = 0
    private var invalidated = false
    private var destroyed = false

    init(
        callback: InkProgressCallback?,
        context: UnsafeMutableRawPointer?,
        destroy: InkDestroyCallback? = nil
    ) {
        self.callback = callback
        self.context = context
        self.destroyCallback = destroy
        self.handler = nil
    }

    init(handler: @escaping (Double?) -> Void) {
        self.callback = nil
        self.context = nil
        self.destroyCallback = nil
        self.handler = handler
    }

    /// Stops accepting new progress callbacks immediately. Context destruction
    /// is deferred until the last in-flight callback returns (if any).
    func invalidate() {
        lock.lock()
        invalidated = true
        var destroy: (InkDestroyCallback, UnsafeMutableRawPointer?)? = nil
        if activeCallbacks == 0 && !destroyed {
            destroyed = true
            if let destroyCallback {
                destroy = (destroyCallback, context)
            }
        }
        lock.unlock()
        if let destroy {
            destroy.0(destroy.1)
        }
    }

    func emit(fraction: Double?) {
        lock.lock()
        guard !invalidated, !destroyed else {
            lock.unlock()
            return
        }
        activeCallbacks += 1
        let callback = self.callback
        let context = self.context
        let handler = self.handler
        lock.unlock()

        if let handler {
            handler(fraction)
        } else if let callback {
            if let fraction, fraction.isFinite {
                let clamped = max(0.0, min(1.0, fraction))
                callback(context, clamped, 1)
            } else {
                callback(context, -1.0, 0)
            }
        }

        lock.lock()
        activeCallbacks -= 1
        var destroy: (InkDestroyCallback, UnsafeMutableRawPointer?)? = nil
        if activeCallbacks == 0 && invalidated && !destroyed {
            destroyed = true
            if let destroyCallback {
                destroy = (destroyCallback, context)
            }
        }
        lock.unlock()
        if let destroy {
            destroy.0(destroy.1)
        }
    }
}

final class InkDownloadRequest: @unchecked Sendable {
    let id: UInt64
    let localeId: String
    let locale: Locale
    let localeKey: String
    let progress: InkProgressBox
    let done = DispatchSemaphore(value: 0)

    private let condition = NSCondition()
    private var finished = false
    private var result: Int32?
    private var cancelled = false
    private var terminalClaimed = false
    private var newlyReserved = false
    private var reservationEntered = false
    private var reservationSettled = false

    init(id: UInt64, localeId: String, progress: InkProgressBox) {
        self.id = id
        self.localeId = localeId
        self.locale = Locale(identifier: localeId)
        self.localeKey = inkNormalizeLocale(localeId)
        self.progress = progress
    }

    func isCancelled() -> Bool {
        condition.lock()
        defer { condition.unlock() }
        return cancelled || finished
    }

    func markCancelled() {
        condition.lock()
        cancelled = true
        condition.unlock()
    }

    func claimTerminal() -> Bool {
        condition.lock()
        defer { condition.unlock() }
        if terminalClaimed { return false }
        terminalClaimed = true
        return true
    }

    func finish(_ status: Int32) -> Bool {
        condition.lock()
        if finished {
            condition.unlock()
            return false
        }
        finished = true
        result = status
        condition.unlock()
        // Stop new callbacks and release the native progress context once any
        // callback already in flight returns. The app wait may wake before a
        // paused callback finishes; its context stays valid until it does.
        progress.invalidate()
        done.signal()
        return true
    }

    func waitResult() -> Int32? {
        condition.lock()
        defer { condition.unlock() }
        return result
    }

    func emitProgress(_ fraction: Double?) {
        condition.lock()
        if finished || cancelled {
            condition.unlock()
            return
        }
        let box = progress
        condition.unlock()
        box.emit(fraction: fraction)
    }

    func markReservationEntered() {
        condition.lock()
        reservationEntered = true
        condition.unlock()
    }

    /// Returns true only for the first settlement of an entered reservation.
    func markReservationSettledIfNeeded() -> Bool {
        condition.lock()
        defer { condition.unlock() }
        guard reservationEntered, !reservationSettled else { return false }
        reservationSettled = true
        return true
    }

    func reservationWasEntered() -> Bool {
        condition.lock()
        defer { condition.unlock() }
        return reservationEntered
    }

    func markNewlyReserved() {
        condition.lock()
        newlyReserved = true
        condition.unlock()
    }

    func newlyReservedValue() -> Bool {
        condition.lock()
        defer { condition.unlock() }
        return newlyReserved
    }
}

/// Bounded terminal-request ledger entry. Early cancels (cancel arrives before
/// the download command reaches Swift) and finished IDs are remembered briefly
/// so a delayed request can never start an orphan download or reuse an old ID.
private struct InkRequestTombstone: Sendable {
    let sequence: UInt64
    let expiresAt: TimeInterval
}

private enum InkDownloadRegistration {
    case registered
    case cancelledBeforeRegister
    case busy
}

private final class InkSessionCleanupEntry: @unchecked Sendable {
    var task: Task<Void, Never>?
}

final class InkResourceCoordinator: @unchecked Sendable {
    static let shared = InkResourceCoordinator(driver: InkSystemAssetDriver())

    let driver: InkAssetDriver
    private let stateLock = NSLock()
    private var downloads: [UInt64: InkDownloadRequest] = [:]
    private var downloadTasks: [UInt64: Task<Void, Never>] = [:]
    private var activeSessions = 0
    private var activeSessionLocales: [String: Int] = [:]
    private var sessionCleanupTasks: [UUID: InkSessionCleanupEntry] = [:]
    private var cancelledBeforeRegister: [UInt64: InkRequestTombstone] = [:]
    private var nextTombstoneSequence: UInt64 = 0
    private let tombstoneTTL: TimeInterval = 600
    private let maxTombstoneCount = 256

    private let reservationGate = InkSerialGate()
    // Below state is protected by reservationGate (acquired before any stateLock read).
    private var ownedReservedLocales: Set<String> = []
    private var retainedReservedLocales: Set<String> = []
    private var pendingOwnedLocales: Set<String> = []
    private var reservedLocaleByKey: [String: Locale] = [:]
    private var reservationUsers: [String: Int] = [:]

    init(driver: InkAssetDriver) {
        self.driver = driver
    }

    private func sessionUserCountLocked(_ localeKey: String) -> Int {
        stateLock.lock()
        defer { stateLock.unlock() }
        return activeSessionLocales[localeKey] ?? 0
    }

    private func sessionUserCount(_ localeKey: String) -> Int {
        return sessionUserCountLocked(localeKey)
    }

    /// True while any registered app request (even one that has not reached
    /// the reservation gate yet) targets this locale. Used to keep a newly
    /// added reservation until all active requests for it have settled.
    private func hasActiveDownload(for localeKey: String) -> Bool {
        stateLock.lock()
        defer { stateLock.unlock() }
        return downloads.values.contains { $0.localeKey == localeKey }
    }

    private func pruneTombstonesLocked(now: TimeInterval, keeping: UInt64? = nil) {
        cancelledBeforeRegister = cancelledBeforeRegister.filter { id, entry in
            id == keeping || entry.expiresAt > now
        }
        if cancelledBeforeRegister.count > maxTombstoneCount {
            let sorted = cancelledBeforeRegister.sorted { $0.value.sequence < $1.value.sequence }
            let excess = cancelledBeforeRegister.count - maxTombstoneCount
            for (id, _) in sorted.prefix(excess) {
                cancelledBeforeRegister.removeValue(forKey: id)
            }
        }
    }

    private func rememberTombstoneLocked(_ requestId: UInt64, now: TimeInterval) {
        guard requestId != 0 else { return }
        nextTombstoneSequence &+= 1
        cancelledBeforeRegister[requestId] = InkRequestTombstone(
            sequence: nextTombstoneSequence,
            expiresAt: now + tombstoneTTL
        )
        pruneTombstonesLocked(now: now, keeping: requestId)
    }

    private func rememberTombstone(_ requestId: UInt64) {
        stateLock.lock()
        rememberTombstoneLocked(requestId, now: ProcessInfo.processInfo.systemUptime)
        stateLock.unlock()
    }

    private func startSessionCleanup(_ operation: @escaping @Sendable () async -> Void) {
        let id = UUID()
        let entry = InkSessionCleanupEntry()
        stateLock.lock()
        sessionCleanupTasks[id] = entry
        stateLock.unlock()
        let task = Task.detached { [self] in
            await operation()
            self.finishSessionCleanup(id)
        }
        stateLock.lock()
        if let current = sessionCleanupTasks[id], current === entry {
            entry.task = task
        }
        stateLock.unlock()
    }

    private func finishSessionCleanup(_ id: UUID) {
        stateLock.lock()
        sessionCleanupTasks.removeValue(forKey: id)
        stateLock.unlock()
    }

    private func takeSessionCleanupTasks() -> [Task<Void, Never>] {
        stateLock.lock()
        let tasks = sessionCleanupTasks.values.compactMap(\.task)
        sessionCleanupTasks.removeAll()
        stateLock.unlock()
        return tasks
    }

    func sessionCleanupTaskCount() -> Int {
        stateLock.lock()
        defer { stateLock.unlock() }
        return sessionCleanupTasks.count
    }

    func cancelledRequestTombstoneCount() -> Int {
        stateLock.lock()
        defer { stateLock.unlock() }
        pruneTombstonesLocked(now: ProcessInfo.processInfo.systemUptime)
        return cancelledBeforeRegister.count
    }

    // MARK: Metadata-only queries (never prepare, never download)

    func localeStatus(_ localeId: String) async -> Int32 {
        let supported = await driver.supportedLocales()
        if supported.isEmpty { return InkStatus.backendUnavailable }
        guard inkMatchSupportedLocale(localeId, supported: supported) != nil else {
            return InkStatus.localeUnsupported
        }
        return InkStatus.ready
    }

    func metadataStatus(_ localeId: String) async -> Int32 {
        let supported = await driver.supportedLocales()
        if supported.isEmpty { return InkStatus.backendUnavailable }
        guard inkMatchSupportedLocale(localeId, supported: supported) != nil else {
            return InkStatus.localeUnsupported
        }
        let locale = Locale(identifier: localeId)
        let inventory = await driver.inventoryStatus(locale: locale)
        switch inventory {
        case .unsupported:
            return InkStatus.localeUnsupported
        case .installed:
            return InkStatus.ready
        case .downloading, .supported:
            break
        }
        let installed = await driver.installedLocales()
        if inkLocaleListContains(installed, identifier: localeId) {
            // macOS 27 currently reports AssetInventory.status == .supported
            // while installedLocales lists the locale. Passive status checks
            // trust metadata only and do not prepare a SpeechAnalyzer.
            return InkStatus.ready
        }
        return InkStatus.resourcesRequired
    }

    func resourceStatus(_ localeId: String) async -> Int32 {
        return await metadataStatus(localeId)
    }

    // MARK: Lifecycle mutual exclusion (downloads vs microphone session)

    func beginSession(localeKey: String) async -> Bool {
        stateLock.lock()
        guard activeSessions == 0 else {
            stateLock.unlock()
            return false
        }
        activeSessions = 1
        activeSessionLocales[localeKey, default: 0] += 1
        var cancelled: [(request: InkDownloadRequest, task: Task<Void, Never>?)] = []
        let now = ProcessInfo.processInfo.systemUptime
        for requestId in Array(downloads.keys) {
            guard let request = downloads[requestId], request.claimTerminal() else { continue }
            downloads.removeValue(forKey: requestId)
            let task = downloadTasks.removeValue(forKey: requestId)
            rememberTombstoneLocked(requestId, now: now)
            cancelled.append((request: request, task: task))
        }
        stateLock.unlock()

        // Cancel app-initiated resource preparation before any microphone
        // preparation begins. Terminal ownership is claimed synchronously so
        // new requests cannot overlap; finishing the app wait and settling
        // reservations are tracked so endSessionAndSettle can await cleanup
        // without blocking the session start on a slow system release.
        for item in cancelled {
            item.request.markCancelled()
            item.task?.cancel()
            let request = item.request
            startSessionCleanup { [self] in
                _ = request.finish(InkStatus.cancelled)
                await self.settleReservation(request, success: false)
            }
        }
        return true
    }

    private func endSessionState(localeKey: String) {
        stateLock.lock()
        if activeSessions > 0 { activeSessions -= 1 }
        if let count = activeSessionLocales[localeKey] {
            if count <= 1 {
                activeSessionLocales.removeValue(forKey: localeKey)
            } else {
                activeSessionLocales[localeKey] = count - 1
            }
        }
        stateLock.unlock()
    }

    func endSession(localeKey: String) {
        endSessionState(localeKey: localeKey)
        Task { [weak self] in
            guard let self else { return }
            for task in self.takeSessionCleanupTasks() {
                _ = await task.value
            }
            await self.releasePendingReservationsIfUnused()
        }
    }

    func endSessionAndSettle(localeKey: String) async {
        endSessionState(localeKey: localeKey)
        let cleanupTasks = takeSessionCleanupTasks()
        for task in cleanupTasks {
            _ = await task.value
        }
        await releasePendingReservationsIfUnused()
    }

    // MARK: Reservation ownership (only releases locales newly added by this app)

    private func ensureReservation(_ request: InkDownloadRequest) async -> Int32 {
        await reservationGate.acquire()
        if request.isCancelled() {
            await reservationGate.release()
            return InkStatus.cancelled
        }
        request.markReservationEntered()
        reservationUsers[request.localeKey, default: 0] += 1
        if ownedReservedLocales.contains(request.localeKey) {
            await reservationGate.release()
            return InkStatus.ready
        }
        let existing = await driver.reservedLocales()
        if request.isCancelled() {
            await reservationGate.release()
            return InkStatus.cancelled
        }
        if inkLocaleListContains(existing, identifier: request.localeId) {
            // Existing/shared reservation: never take ownership and never release it.
            await reservationGate.release()
            return InkStatus.ready
        }
        do {
            let added = try await driver.reserve(locale: request.locale)
            if added {
                ownedReservedLocales.insert(request.localeKey)
                pendingOwnedLocales.insert(request.localeKey)
                reservedLocaleByKey[request.localeKey] = request.locale
                request.markNewlyReserved()
            }
            await reservationGate.release()
            return InkStatus.ready
        } catch {
            inkLogErrorMetadata("asset reserve failed", error)
            await reservationGate.release()
            return inkStatusForError(error, fallback: InkStatus.resourceDownloadFailed)
        }
    }

    private func settleReservation(_ request: InkDownloadRequest, success: Bool) async {
        await reservationGate.acquire()
        if request.markReservationSettledIfNeeded() {
            let count = reservationUsers[request.localeKey] ?? 0
            if count <= 1 {
                reservationUsers.removeValue(forKey: request.localeKey)
            } else {
                reservationUsers[request.localeKey] = count - 1
            }
        }
        let key = request.localeKey
        if request.newlyReservedValue() {
            if success {
                pendingOwnedLocales.remove(key)
                retainedReservedLocales.insert(key)
            } else {
                pendingOwnedLocales.insert(key)
            }
        }
        if success && ownedReservedLocales.contains(key) {
            pendingOwnedLocales.remove(key)
            retainedReservedLocales.insert(key)
        }
        var toRelease: [(String, Locale)] = []
        for pendingKey in Array(pendingOwnedLocales) where !retainedReservedLocales.contains(pendingKey) {
            if (reservationUsers[pendingKey] ?? 0) == 0 &&
                sessionUserCount(pendingKey) == 0 &&
                !hasActiveDownload(for: pendingKey) {
                pendingOwnedLocales.remove(pendingKey)
                ownedReservedLocales.remove(pendingKey)
                if let locale = reservedLocaleByKey.removeValue(forKey: pendingKey) {
                    toRelease.append((pendingKey, locale))
                }
            }
        }
        for (pendingKey, locale) in toRelease {
            let released = await driver.release(locale: locale)
            if !released {
                inkLog("asset reservation release returned false for \(pendingKey)")
            }
        }
        await reservationGate.release()
    }

    func releasePendingReservationsIfUnused() async {
        await reservationGate.acquire()
        var toRelease: [(String, Locale)] = []
        for pendingKey in Array(pendingOwnedLocales) where !retainedReservedLocales.contains(pendingKey) {
            if (reservationUsers[pendingKey] ?? 0) == 0 &&
                sessionUserCount(pendingKey) == 0 &&
                !hasActiveDownload(for: pendingKey) {
                pendingOwnedLocales.remove(pendingKey)
                ownedReservedLocales.remove(pendingKey)
                if let locale = reservedLocaleByKey.removeValue(forKey: pendingKey) {
                    toRelease.append((pendingKey, locale))
                }
            }
        }
        for (pendingKey, locale) in toRelease {
            let released = await driver.release(locale: locale)
            if !released {
                inkLog("asset reservation release returned false for \(pendingKey)")
            }
        }
        await reservationGate.release()
    }

    // MARK: Download request lifecycle

    private func registerDownload(_ request: InkDownloadRequest) -> InkDownloadRegistration {
        stateLock.lock()
        defer { stateLock.unlock() }
        let now = ProcessInfo.processInfo.systemUptime
        pruneTombstonesLocked(now: now)
        if cancelledBeforeRegister.removeValue(forKey: request.id) != nil {
            return .cancelledBeforeRegister
        }
        guard activeSessions == 0, downloads[request.id] == nil else { return .busy }
        downloads[request.id] = request
        return .registered
    }

    private func attachTask(_ task: Task<Void, Never>, for request: InkDownloadRequest) {
        stateLock.lock()
        let stillRegistered = downloads[request.id] === request
        if stillRegistered {
            downloadTasks[request.id] = task
        }
        stateLock.unlock()
        if !stillRegistered {
            task.cancel()
        }
    }

    private func claimAndRemoveDownload(
        _ request: InkDownloadRequest,
        markCancelled: Bool
    ) -> (claimed: Bool, task: Task<Void, Never>?) {
        stateLock.lock()
        guard downloads[request.id] === request, request.claimTerminal() else {
            stateLock.unlock()
            return (false, nil)
        }
        downloads.removeValue(forKey: request.id)
        let task = downloadTasks.removeValue(forKey: request.id)
        rememberTombstoneLocked(request.id, now: ProcessInfo.processInfo.systemUptime)
        stateLock.unlock()
        if markCancelled { request.markCancelled() }
        return (true, task)
    }

    private func finishDownload(_ request: InkDownloadRequest, status: Int32) async {
        let claim = claimAndRemoveDownload(request, markCancelled: false)
        guard claim.claimed else { return }
        await settleReservation(request, success: status == InkStatus.ready)
        _ = request.finish(status)
    }

    private func claimCancel(
        _ requestId: UInt64
    ) -> (request: InkDownloadRequest, task: Task<Void, Never>?)? {
        stateLock.lock()
        guard let request = downloads[requestId], request.claimTerminal() else {
            stateLock.unlock()
            return nil
        }
        downloads.removeValue(forKey: requestId)
        let task = downloadTasks.removeValue(forKey: requestId)
        rememberTombstoneLocked(requestId, now: ProcessInfo.processInfo.systemUptime)
        stateLock.unlock()
        return (request, task)
    }

    private func cancelDownload(requestId: UInt64, status: Int32) async -> Bool {
        guard let claim = claimCancel(requestId) else { return false }
        claim.request.markCancelled()
        claim.task?.cancel()
        // Unblock the app-side wait before awaiting reservation bookkeeping.
        _ = claim.request.finish(status)
        await settleReservation(claim.request, success: false)
        return true
    }

    func cancelDownloadRequest(_ requestId: UInt64) -> Bool {
        guard let claim = claimCancel(requestId) else {
            if requestId != 0 {
                rememberTombstone(requestId)
            }
            return false
        }
        claim.request.markCancelled()
        claim.task?.cancel()
        // Claim + finish synchronously on the caller's thread so a cancel
        // requested from inside this request's progress callback is detected
        // as reentrant and never waits on itself.
        _ = claim.request.finish(InkStatus.cancelled)
        let settled = DispatchSemaphore(value: 0)
        Task.detached { [self] in
            await self.settleReservation(claim.request, success: false)
            settled.signal()
        }
        // Bounded wait lets normal callers observe cleanup; reservation
        // release keeps running in the background if the system is slow.
        _ = settled.wait(timeout: .now() + 3.0)
        return true
    }

    func startDownloadBlocking(
        requestId: UInt64,
        localeId: String,
        timeoutMs: Int64,
        progress: InkProgressBox
    ) -> Int32 {
        guard requestId != 0, !localeId.isEmpty else {
            progress.invalidate()
            return InkStatus.failed
        }
        let request = InkDownloadRequest(id: requestId, localeId: localeId, progress: progress)
        switch registerDownload(request) {
        case .registered:
            break
        case .cancelledBeforeRegister:
            // Keep the tombstone so a duplicated delayed command for the same
            // ID cannot start an orphan download after the first one drains.
            rememberTombstone(requestId)
            progress.invalidate()
            return InkStatus.cancelled
        case .busy:
            progress.invalidate()
            return InkStatus.busy
        }
        let task = Task.detached(priority: .userInitiated) { [self] in
            let status = await self.performDownload(request)
            await self.finishDownload(request, status: status)
        }
        attachTask(task, for: request)
        let timeoutSeconds: TimeInterval = timeoutMs > 0
            ? Double(timeoutMs) / 1000.0
            : kDefaultDownloadTimeoutSeconds
        if request.done.wait(timeout: .now() + timeoutSeconds) == .timedOut {
            let cancelled = inkRunCancellableBlocking(timeout: 3.0) {
                await self.cancelDownload(requestId: requestId, status: InkStatus.timeout)
            } ?? false
            if cancelled { return InkStatus.timeout }
            return request.waitResult() ?? InkStatus.timeout
        }
        return request.waitResult() ?? InkStatus.failed
    }

    private func makeInstallationRequest(
        _ request: InkDownloadRequest
    ) async -> (session: InkInstallationSession?, errorStatus: Int32?) {
        await reservationGate.acquire()
        if request.isCancelled() {
            await reservationGate.release()
            return (nil, InkStatus.cancelled)
        }
        do {
            let session = try await driver.makeInstallationRequest(locale: request.locale)
            await reservationGate.release()
            return (session, nil)
        } catch {
            inkLogErrorMetadata("asset installation request failed", error)
            await reservationGate.release()
            return (nil, inkStatusForError(error, fallback: InkStatus.resourceDownloadFailed))
        }
    }

    private func performDownload(_ request: InkDownloadRequest) async -> Int32 {
        if request.isCancelled() { return InkStatus.cancelled }
        let supported = await driver.supportedLocales()
        if request.isCancelled() { return InkStatus.cancelled }
        if supported.isEmpty { return InkStatus.backendUnavailable }
        guard inkMatchSupportedLocale(request.localeId, supported: supported) != nil else {
            return InkStatus.localeUnsupported
        }
        let before = await metadataStatus(request.localeId)
        if request.isCancelled() { return InkStatus.cancelled }
        if before == InkStatus.ready { return InkStatus.ready }
        if before == InkStatus.localeUnsupported ||
            before == InkStatus.backendUnavailable ||
            before == InkStatus.failed {
            return before
        }
        let reserveStatus = await ensureReservation(request)
        if reserveStatus != InkStatus.ready { return reserveStatus }
        if request.isCancelled() { return InkStatus.cancelled }

        let (session, installError) = await makeInstallationRequest(request)
        if let installError { return installError }
        if request.isCancelled() { return InkStatus.cancelled }
        guard let installation = session else {
            let after = await metadataStatus(request.localeId)
            if after == InkStatus.ready { return InkStatus.ready }
            if after == InkStatus.localeUnsupported ||
                after == InkStatus.backendUnavailable ||
                after == InkStatus.failed {
                return after
            }
            return InkStatus.resourceDownloadFailed
        }

        request.emitProgress(nil)
        let monitor = Task.detached(priority: .utility) { [weak request, installation] in
            var lastFraction: Double?
            var lastIndeterminate: Bool?
            while !Task.isCancelled {
                guard let request, !request.isCancelled() else { return }
                let snapshot = installation.progressSnapshot()
                let indeterminate = snapshot.indeterminate || snapshot.totalUnitCount <= 0
                if indeterminate {
                    if lastIndeterminate != true {
                        request.emitProgress(nil)
                        lastIndeterminate = true
                        lastFraction = nil
                    }
                } else {
                    let fraction = snapshot.fractionCompleted
                    if fraction.isFinite {
                        let clamped = max(0.0, min(1.0, fraction))
                        if let last = lastFraction {
                            if abs(clamped - last) >= 0.01 {
                                request.emitProgress(clamped)
                                lastFraction = clamped
                            }
                        } else {
                            request.emitProgress(clamped)
                            lastFraction = clamped
                        }
                    }
                    lastIndeterminate = false
                }
                try? await Task.sleep(nanoseconds: 200_000_000)
            }
        }
        do {
            try await installation.downloadAndInstall()
        } catch {
            monitor.cancel()
            _ = await monitor.result
            if request.isCancelled() { return InkStatus.cancelled }
            inkLogErrorMetadata("asset download failed", error)
            return inkStatusForError(error, fallback: InkStatus.resourceDownloadFailed)
        }
        monitor.cancel()
        _ = await monitor.result
        if request.isCancelled() { return InkStatus.cancelled }
        let after = await metadataStatus(request.localeId)
        if after == InkStatus.ready { return InkStatus.ready }
        if after == InkStatus.localeUnsupported ||
            after == InkStatus.backendUnavailable ||
            after == InkStatus.failed {
            return after
        }
        return InkStatus.resourceDownloadFailed
    }
}

// MARK: - Speech analyzer abstraction

protocol InkSpeechAnalyzerHandle: AnyObject, Sendable {
    func prepareToAnalyze(in format: AVAudioFormat?) async throws
    func start(inputSequence: AsyncStream<AnalyzerInput>) async throws
    func finalizeAndFinishThroughEndOfInput() async throws
    func cancelAndFinishNow() async
}

final class InkSystemAnalyzerHandle: InkSpeechAnalyzerHandle, @unchecked Sendable {
    private let analyzer: SpeechAnalyzer

    init(_ analyzer: SpeechAnalyzer) {
        self.analyzer = analyzer
    }

    func prepareToAnalyze(in format: AVAudioFormat?) async throws {
        try await analyzer.prepareToAnalyze(in: format)
    }

    func start(inputSequence: AsyncStream<AnalyzerInput>) async throws {
        try await analyzer.start(inputSequence: inputSequence)
    }

    func finalizeAndFinishThroughEndOfInput() async throws {
        try await analyzer.finalizeAndFinishThroughEndOfInput()
    }

    func cancelAndFinishNow() async {
        await analyzer.cancelAndFinishNow()
    }
}

protocol InkAudioInputEngine: AnyObject, Sendable {
    var inputFormat: AVAudioFormat { get }
    var notificationObject: AnyObject { get }
    func installTap(handler: @escaping (AVAudioPCMBuffer) -> Void)
    func prepare()
    func start() throws
    func stop()
    func removeTap()
}

/// Thin production wrapper around AVAudioEngine so session setup/teardown can
/// serialize all engine creation/configuration/tap/start/stop operations and
/// tests can pause each synchronous stage deterministically.
final class InkSystemAudioEngine: InkAudioInputEngine, @unchecked Sendable {
    private let engine = AVAudioEngine()

    var inputFormat: AVAudioFormat {
        return engine.inputNode.outputFormat(forBus: 0)
    }

    var notificationObject: AnyObject {
        return engine
    }

    func installTap(handler: @escaping (AVAudioPCMBuffer) -> Void) {
        let input = engine.inputNode
        input.installTap(onBus: 0, bufferSize: 1024, format: input.outputFormat(forBus: 0)) {
            buffer, _ in
            handler(buffer)
        }
    }

    func prepare() {
        engine.prepare()
    }

    func start() throws {
        try engine.start()
    }

    func stop() {
        engine.stop()
    }

    func removeTap() {
        engine.inputNode.removeTap(onBus: 0)
    }
}

struct InkSessionDependencies: @unchecked Sendable {
    let coordinator: InkResourceCoordinator
    let supportedLocales: () async -> [Locale]
    let bestAudioFormat: (DictationTranscriber) async -> AVAudioFormat?
    let makeAnalyzer: (DictationTranscriber) -> InkSpeechAnalyzerHandle
    let makeAudioEngine: () -> InkAudioInputEngine

    init(
        coordinator: InkResourceCoordinator,
        supportedLocales: @escaping () async -> [Locale],
        bestAudioFormat: @escaping (DictationTranscriber) async -> AVAudioFormat?,
        makeAnalyzer: @escaping (DictationTranscriber) -> InkSpeechAnalyzerHandle,
        makeAudioEngine: @escaping () -> InkAudioInputEngine = { InkSystemAudioEngine() }
    ) {
        self.coordinator = coordinator
        self.supportedLocales = supportedLocales
        self.bestAudioFormat = bestAudioFormat
        self.makeAnalyzer = makeAnalyzer
        self.makeAudioEngine = makeAudioEngine
    }

    static let system = InkSessionDependencies(
        coordinator: InkResourceCoordinator.shared,
        supportedLocales: { await DictationTranscriber.supportedLocales },
        bestAudioFormat: { module in
            var format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [module])
            if format == nil {
                format = await module.availableCompatibleAudioFormats.first
            }
            return format
        },
        makeAnalyzer: { module in
            InkSystemAnalyzerHandle(SpeechAnalyzer(modules: [module]))
        }
    )
}

// MARK: - Audio conversion helpers

func inkComputeLevel(_ buffer: AVAudioPCMBuffer) -> Double {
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

func inkConvertAudioBuffer(
    _ buffer: AVAudioPCMBuffer,
    converter: AVAudioConverter,
    outputFormat: AVAudioFormat
) -> [AVAudioPCMBuffer] {
    var outputs: [AVAudioPCMBuffer] = []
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
            outputs.append(outBuffer)
        }
        if status == .inputRanDry || status == .endOfStream || status == .error {
            break
        }
    }
    return outputs
}

// MARK: - Final transcript range semantics

struct InkTranscriptSegment: Equatable {
    let start: Double
    let end: Double
    let text: String
}

func inkMergeFinalSegment(
    _ segments: [InkTranscriptSegment],
    rangeStart: Double,
    rangeEnd: Double,
    text: String
) -> [InkTranscriptSegment] {
    let cleaned = text
    if cleaned.isEmpty { return segments }
    let start = rangeStart.isFinite ? max(0.0, rangeStart) : 0.0
    let end = rangeEnd.isFinite ? max(start, rangeEnd) : start
    if segments.isEmpty {
        return [InkTranscriptSegment(start: start, end: end, text: cleaned)]
    }
    let tolerance = 0.02
    // Exact cumulative revision from the beginning: replace everything it covers.
    if start <= tolerance {
        var remaining = segments.filter { $0.start >= end + tolerance }
        if remaining.count == segments.count, let last = segments.last,
           end >= last.start - tolerance {
            remaining = []
        }
        let replacement = InkTranscriptSegment(start: 0, end: end, text: cleaned)
        return [replacement] + remaining
    }
    // Non-overlapping continuation: append ordered final fragment.
    if let last = segments.last, start >= last.end - tolerance {
        return segments + [InkTranscriptSegment(start: start, end: end, text: cleaned)]
    }
    // Revision of one or more overlapping fragments; preserve prefix/suffix.
    var prefix: [InkTranscriptSegment] = []
    var suffix: [InkTranscriptSegment] = []
    var overlapFound = false
    for segment in segments {
        if segment.end <= start + tolerance {
            prefix.append(segment)
        } else if segment.start >= end - tolerance {
            suffix.append(segment)
        } else {
            overlapFound = true
        }
    }
    if !overlapFound {
        let merged = InkTranscriptSegment(start: start, end: end, text: cleaned)
        return (prefix + [merged] + suffix).sorted { $0.start < $1.start }
    }
    // A non-zero-start final fragment carries its own revised range text;
    // prefix fragments are already retained separately.
    let mergedStart = prefix.last?.end ?? start
    let merged = InkTranscriptSegment(
        start: max(mergedStart, start),
        end: end,
        text: cleaned
    )
    return prefix + [merged] + suffix
}

func inkFinalText(from segments: [InkTranscriptSegment]) -> String {
    return segments.map(\.text).joined()
}

// MARK: - Session

private enum InkEngineStartOutcome {
    case started
    case aborted
    case failed(Int32)
}

final class InkSwiftSession: @unchecked Sendable {
    private let token: UInt64
    private let localeIdentifier: String
    private let localeKey: String
    private var eventCallback: InkEventCallback?
    private var destroyCallback: InkDestroyCallback?
    private var context: UnsafeMutableRawPointer?
    private let cancelProbe: InkCancelProbe?
    private let cancelContext: UnsafeMutableRawPointer?
    private let dependencies: InkSessionDependencies
    private let lock = NSLock()
    private let audioLock = NSLock()
    private let audioControlLock = NSRecursiveLock()
    private let eventQueue = DispatchQueue(label: "dev.md-editor.dictation.swift.events")

    private var closed = false
    private var cancelled = false
    private var stopped = false
    private var terminal = false
    private var destroyed = false
    private var destroyCallbackPending = false
    private var destroyCallbackInvoked = false
    private var activeEventCallbacks = 0
    private var setupInProgress = false
    private var sessionActive = false
    private var sessionEnded = false

    private var analyzer: InkSpeechAnalyzerHandle?
    private var analyzerCancelTask: Task<Void, Never>?
    private var transcriber: DictationTranscriber?
    private var engine: InkAudioInputEngine?
    private var converter: AVAudioConverter?
    private var outputFormat: AVAudioFormat?
    private var continuation: AsyncStream<AnalyzerInput>.Continuation?
    private var resultsTask: Task<Void, Never>?
    private var finalizeTask: Task<Void, Never>?
    private var setupTask: Task<Void, Never>?
    private var configObserver: NSObjectProtocol?

    private var tapInstalled = false
    private var engineStarted = false
    private var acceptingAudio = false
    private var lastLevelTicks: UInt64 = 0
    private var finalSegments: [InkTranscriptSegment] = []

    init(
        token: UInt64,
        localeIdentifier: String,
        eventCallback: InkEventCallback,
        destroyCallback: InkDestroyCallback,
        context: UnsafeMutableRawPointer?,
        cancelProbe: InkCancelProbe?,
        cancelContext: UnsafeMutableRawPointer?,
        dependencies: InkSessionDependencies = .system
    ) {
        self.token = token
        self.localeIdentifier = localeIdentifier
        self.localeKey = inkNormalizeLocale(localeIdentifier)
        self.eventCallback = eventCallback
        self.destroyCallback = destroyCallback
        self.context = context
        self.cancelProbe = cancelProbe
        self.cancelContext = cancelContext
        self.dependencies = dependencies
    }

    /// Must be called while holding `lock`. Returns the pending destroy callback
    /// only once no event callback can still be using the context.
    private func takeDestroyCallbackIfReadyLocked()
        -> (callback: InkDestroyCallback, context: UnsafeMutableRawPointer?)?
    {
        guard destroyCallbackPending, !destroyCallbackInvoked, activeEventCallbacks == 0,
            let callback = destroyCallback
        else {
            return nil
        }
        destroyCallbackInvoked = true
        destroyCallbackPending = false
        let ctx = context
        destroyCallback = nil
        context = nil
        return (callback, ctx)
    }

    private func invokeDestroyCallback(
        _ pending: (callback: InkDestroyCallback, context: UnsafeMutableRawPointer?)?
    ) {
        if let pending {
            pending.callback(pending.context)
        }
    }

    /// Marks the session destroyed and runs the ownership-transferred destroy
    /// callback exactly once, after any in-flight event callback has returned.
    /// A re-entrant cancel inside an event callback therefore returns promptly
    /// and the destroy callback runs when that callback exits.
    private func destroyOnce() {
        lock.lock()
        if destroyed {
            lock.unlock()
            return
        }
        destroyed = true
        destroyCallbackPending = true
        let pending = takeDestroyCallbackIfReadyLocked()
        lock.unlock()
        invokeDestroyCallback(pending)
    }

    private func finishEventCallback() {
        lock.lock()
        activeEventCallbacks = max(0, activeEventCallbacks - 1)
        let pending = takeDestroyCallbackIfReadyLocked()
        lock.unlock()
        invokeDestroyCallback(pending)
    }

    private func isCancelledByProbe() -> Bool {
        guard let cancelProbe else { return false }
        return cancelProbe(cancelContext) != 0
    }

    private func isClosedLocked() -> Bool {
        return closed || cancelled
    }

    private func setupAborted() -> Bool {
        if Task.isCancelled { return true }
        lock.lock()
        let aborted = closed || cancelled || terminal
        lock.unlock()
        if aborted { return true }
        return isCancelledByProbe()
    }

    /// Runs the analyzer cancellation at most once and lets timeout/abort
    /// cleanup await the same task instead of issuing duplicate cancels.
    @discardableResult
    private func cancelAnalyzerIfNeeded() -> Task<Void, Never>? {
        lock.lock()
        if let existing = analyzerCancelTask {
            lock.unlock()
            return existing
        }
        guard let speechAnalyzer = analyzer else {
            lock.unlock()
            return nil
        }
        let task = Task.detached(priority: .userInitiated) {
            await speechAnalyzer.cancelAndFinishNow()
        }
        analyzerCancelTask = task
        lock.unlock()
        return task
    }

    private func invalidateBeforeReady() {
        lock.lock()
        closed = true
        cancelled = true
        terminal = true
        // Keep lock order state -> audio and stop accepting buffers in the
        // same critical section as the closed/cancelled flags.
        audioLock.lock()
        acceptingAudio = false
        audioLock.unlock()
        lock.unlock()
    }

    private func endCoordinatorSessionOnce() {
        lock.lock()
        guard sessionActive, !sessionEnded else {
            lock.unlock()
            return
        }
        sessionEnded = true
        sessionActive = false
        lock.unlock()
        dependencies.coordinator.endSession(localeKey: localeKey)
    }

    private func setup() async -> Int32 {
        guard !isCancelledByProbe() else { return InkStatus.cancelled }
        let supported = await dependencies.supportedLocales()
        guard !supported.isEmpty else { return InkStatus.backendUnavailable }
        guard inkMatchSupportedLocale(localeIdentifier, supported: supported) != nil else {
            return InkStatus.localeUnsupported
        }
        if setupAborted() { return InkStatus.cancelled }
        let locale = Locale(identifier: localeIdentifier)
        let module = inkTranscriber(for: locale)
        guard let analyzerFormat = await dependencies.bestAudioFormat(module) else {
            return InkStatus.backendUnavailable
        }
        if setupAborted() { return InkStatus.cancelled }
        let speechAnalyzer = dependencies.makeAnalyzer(module)

        lock.lock()
        if isClosedLocked() {
            lock.unlock()
            return InkStatus.cancelled
        }
        self.transcriber = module
        self.analyzer = speechAnalyzer
        lock.unlock()

        do {
            // The single real prepare for a dictation session. Passive status
            // queries never reach this path.
            try await speechAnalyzer.prepareToAnalyze(in: analyzerFormat)
        } catch {
            let status = inkStatusForError(error, fallback: InkStatus.backendUnavailable)
            invalidateBeforeReady()
            _ = await cancelAnalyzerIfNeeded()?.value
            return status
        }
        if setupAborted() {
            invalidateBeforeReady()
            _ = await cancelAnalyzerIfNeeded()?.value
            return InkStatus.cancelled
        }

        // Creation and input-format inspection are serialized with engine
        // teardown as well; timeout waits for setup to exit instead of touching
        // the engine concurrently.
        audioControlLock.lock()
        let audioEngine = dependencies.makeAudioEngine()
        let inputFormat = audioEngine.inputFormat
        let notificationObject = audioEngine.notificationObject
        audioControlLock.unlock()
        if inputFormat.sampleRate <= 0 || inputFormat.channelCount == 0 {
            return InkStatus.noAudioDevice
        }
        if setupAborted() { return InkStatus.cancelled }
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
        self.outputFormat = analyzerFormat
        self.continuation = inputContinuation
        audioLock.unlock()

        var results: Task<Void, Never>?

        func abortSetup(_ status: Int32) async -> Int32 {
            invalidateBeforeReady()
            inputContinuation.finish()
            results?.cancel()
            stopAudioAndFinishStream()
            _ = await cancelAnalyzerIfNeeded()?.value
            if let results {
                _ = await results.result
            }
            return status
        }

        do {
            try await speechAnalyzer.start(inputSequence: stream)
        } catch {
            let status = inkStatusForError(error, fallback: InkStatus.failed)
            return await abortSetup(status)
        }
        if setupAborted() { return await abortSetup(InkStatus.cancelled) }

        // Engine configuration/install/prepare/start stays under one control
        // lock. Cancellation/timeout marks closed/terminal without touching the
        // engine while setupInProgress; setup observes the flags after each
        // synchronous step and owns abort cleanup. All start operations happen
        // inside this lock so no removeTap/stop can race them.
        let outcome: InkEngineStartOutcome = {
            audioControlLock.lock()
            defer { audioControlLock.unlock() }
            if setupAborted() { return .aborted }

            lock.lock()
            if closed || cancelled || terminal || Task.isCancelled {
                lock.unlock()
                return .aborted
            }
            audioLock.lock()
            acceptingAudio = true
            audioLock.unlock()
            lock.unlock()

            audioEngine.installTap { [weak self] buffer in
                self?.handleTapBuffer(buffer)
            }
            audioLock.lock()
            tapInstalled = true
            audioLock.unlock()
            if setupAborted() { return .aborted }

            audioEngine.prepare()
            if setupAborted() { return .aborted }

            do {
                try audioEngine.start()
            } catch {
                inkLogErrorMetadata("audio engine start failed", error)
                let hasDevice = AVCaptureDevice.default(for: .audio) != nil
                return .failed(hasDevice ? InkStatus.failed : InkStatus.noAudioDevice)
            }
            audioLock.lock()
            engineStarted = true
            audioLock.unlock()
            return .started
        }()
        switch outcome {
        case .aborted:
            return await abortSetup(InkStatus.cancelled)
        case .failed(let status):
            return await abortSetup(status)
        case .started:
            break
        }
        if setupAborted() { return await abortSetup(InkStatus.cancelled) }

        let resultsTask = Task.detached(priority: .userInitiated) { [weak self] in
            guard let self else { return }
            await self.consumeResults(module: module)
        }
        results = resultsTask
        lock.lock()
        self.resultsTask = resultsTask
        lock.unlock()

        let observer = NotificationCenter.default.addObserver(
            forName: .AVAudioEngineConfigurationChange,
            object: notificationObject,
            queue: nil
        ) { [weak self] _ in
            self?.handleConfigurationChange()
        }
        lock.lock()
        if isClosedLocked() || terminal {
            lock.unlock()
            NotificationCenter.default.removeObserver(observer)
            return await abortSetup(InkStatus.cancelled)
        }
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
        guard acceptingAudio, let converter, let outputFormat,
            let continuation, buffer.frameLength > 0
        else {
            audioLock.unlock()
            return
        }
        let level = inkComputeLevel(buffer)
        let now = clock_gettime_nsec_np(CLOCK_UPTIME_RAW)
        let previous = lastLevelTicks
        if previous == 0 || now >= previous + kLevelThrottleNanos {
            lastLevelTicks = now
            levelToEmit = level
        }
        let outputs = inkConvertAudioBuffer(buffer, converter: converter, outputFormat: outputFormat)
        for outBuffer in outputs {
            continuation.yield(AnalyzerInput(buffer: outBuffer))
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
                            finalSegments = inkMergeFinalSegment(
                                finalSegments,
                                rangeStart: result.range.start.seconds,
                                rangeEnd: result.range.end.seconds,
                                text: text
                            )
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
        let text = inkFinalText(from: finalSegments)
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
        let setupRunning = setupInProgress
        lock.unlock()
        guard canEmit else { return }
        if !setupRunning {
            stopAudioAndFinishStream()
        }
        removeConfigObserver()
        enqueueEvent(type: InkEventType.error, text: nil, level: 0, code: code)
        _ = cancelAnalyzerIfNeeded()
    }

    private func enqueueEvent(type: Int32, text: String?, level: Double, code: Int32) {
        eventQueue.async { [weak self] in
            guard let self else { return }
            // Enter the callback under the state lock with an active-callback
            // count so destroyOnce cannot release the Rust context until this
            // callback exits. External callbacks always run without the lock;
            // re-entrant cancel/destroy returns promptly and defers destroy.
            self.lock.lock()
            guard !self.closed, !self.destroyed, let callback = self.eventCallback else {
                self.lock.unlock()
                return
            }
            let ctx = self.context
            self.activeEventCallbacks += 1
            self.lock.unlock()
            if let text {
                text.withCString { pointer in
                    callback(ctx, self.token, type, pointer, level, code, nil, 0)
                }
            } else {
                callback(ctx, self.token, type, nil, level, code, nil, 0)
            }
            self.finishEventCallback()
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
        audioControlLock.lock()
        audioLock.lock()
        acceptingAudio = false
        let hadTap = tapInstalled
        let wasStarted = engineStarted
        tapInstalled = false
        engineStarted = false
        let audioEngine = engine
        audioLock.unlock()

        // Engine removal is outside audioLock so an in-flight tap callback can
        // observe acceptingAudio == false and return instead of deadlocking,
        // but still under audioControlLock so it never overlaps setup.
        if hadTap, let audioEngine {
            audioEngine.removeTap()
        }
        if wasStarted, let audioEngine {
            audioEngine.stop()
        }
        audioControlLock.unlock()

        audioLock.lock()
        if let inputContinuation = continuation {
            continuation = nil
            inputContinuation.finish()
        }
        converter = nil
        outputFormat = nil
        audioLock.unlock()
    }

    private func tearDownTerminal() {
        lock.lock()
        cancelled = true
        closed = true
        stopped = true
        terminal = true
        let results = resultsTask
        let finalize = finalizeTask
        let setup = setupTask
        let setupRunning = setupInProgress
        // Mark the audio receive flag before waiting on the analyzer so no new
        // tap callback can enqueue audio after cancellation begins. Lock order
        // stays state lock -> audio lock.
        audioLock.lock()
        acceptingAudio = false
        audioLock.unlock()
        lock.unlock()
        setup?.cancel()
        finalize?.cancel()
        results?.cancel()
        _ = cancelAnalyzerIfNeeded()
        if setupRunning {
            // setup owns all AVAudioEngine cleanup until it exits; startSync's
            // timeout/join path calls tearDownTerminal again for final cleanup.
            return
        }
        stopAudioAndFinishStream()
        removeConfigObserver()
        endCoordinatorSessionOnce()
        destroyOnce()
    }

    private func cancel() {
        tearDownTerminal()
    }

    func startSync(timeout: TimeInterval = 20.0) -> Int32 {
        if isCancelledByProbe() {
            destroyOnce()
            return InkStatus.cancelled
        }
        lock.lock()
        let alreadyEnded = sessionEnded || destroyed
        lock.unlock()
        if alreadyEnded {
            destroyOnce()
            return InkStatus.cancelled
        }
        let began = inkRunCancellableBlocking(timeout: 5.0) { [dependencies, localeKey] in
            await dependencies.coordinator.beginSession(localeKey: localeKey)
        } ?? false
        guard began else {
            destroyOnce()
            return InkStatus.busy
        }
        lock.lock()
        if sessionEnded {
            lock.unlock()
            dependencies.coordinator.endSession(localeKey: localeKey)
            destroyOnce()
            return InkStatus.cancelled
        }
        sessionActive = true
        setupInProgress = true
        lock.unlock()

        let box = InkResultBox<Int32>()
        let semaphore = DispatchSemaphore(value: 0)
        let task = Task.detached(priority: .userInitiated) { [self] in
            let status = await self.setup()
            box.set(status)
            semaphore.signal()
        }
        lock.lock()
        setupTask = task
        lock.unlock()
        if semaphore.wait(timeout: .now() + timeout) == .timedOut {
            // Cancel the setup task/analyzer, but never touch AVAudioEngine
            // while setup can still be inside synchronous configuration. Wait
            // for setup to observe cancellation and finish its own audio abort,
            // then perform final terminal cleanup/destroy exactly once.
            task.cancel()
            tearDownTerminal()
            _ = semaphore.wait()
            lock.lock()
            setupInProgress = false
            lock.unlock()
            tearDownTerminal()
            return InkStatus.timeout
        }
        lock.lock()
        setupInProgress = false
        lock.unlock()
        let status = box.get() ?? InkStatus.failed
        if status != InkStatus.ready {
            tearDownTerminal()
            return status
        }
        if setupAborted() {
            tearDownTerminal()
            return InkStatus.cancelled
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
        tearDownTerminal()
    }

    deinit {
        tearDownTerminal()
    }
}

// MARK: - C ABI

@_cdecl("ink_swift_locale_status")
public func inkSwiftLocaleStatus(_ locale: UnsafePointer<CChar>?) -> Int32 {
    guard let locale else { return InkStatus.localeUnsupported }
    let identifier = String(cString: locale)
    return inkRunCancellableBlocking(timeout: 5.0) {
        await InkResourceCoordinator.shared.localeStatus(identifier)
    } ?? InkStatus.failed
}

@_cdecl("ink_swift_resource_status")
public func inkSwiftResourceStatus(_ locale: UnsafePointer<CChar>?) -> Int32 {
    guard let locale else { return InkStatus.localeUnsupported }
    let identifier = String(cString: locale)
    return inkRunCancellableBlocking(timeout: 5.0) {
        await InkResourceCoordinator.shared.resourceStatus(identifier)
    } ?? InkStatus.failed
}

@_cdecl("ink_swift_download_resources")
public func inkSwiftDownloadResources(
    _ requestId: UInt64,
    _ locale: UnsafePointer<CChar>?,
    _ timeoutMs: Int64,
    _ progressCallback: InkProgressCallback?,
    _ progressDestroyCallback: InkDestroyCallback?,
    _ context: UnsafeMutableRawPointer?
) -> Int32 {
    guard let locale else {
        progressDestroyCallback?(context)
        return InkStatus.localeUnsupported
    }
    let identifier = String(cString: locale)
    let progress = InkProgressBox(
        callback: progressCallback,
        context: context,
        destroy: progressDestroyCallback
    )
    return InkResourceCoordinator.shared.startDownloadBlocking(
        requestId: requestId,
        localeId: identifier,
        timeoutMs: timeoutMs,
        progress: progress
    )
}

@_cdecl("ink_swift_cancel_resource_download")
public func inkSwiftCancelResourceDownload(_ requestId: UInt64) -> Int32 {
    return InkResourceCoordinator.shared.cancelDownloadRequest(requestId) ? 1 : 0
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

// MARK: - Swift executable test support (only compiled with -D INK_DICTATION_SWIFT_TESTS)

#if INK_DICTATION_SWIFT_TESTS
final class InkTestEventBox: @unchecked Sendable {
    let lock = NSLock()
    var events: [(type: Int32, text: String, level: Double, code: Int32)] = []
    var finalText: String?
    var finalOrError = DispatchSemaphore(value: 0)
    var onEvent: ((Int32, String, Double, Int32) -> Void)?

    func record(type: Int32, text: String, level: Double, code: Int32) {
        lock.lock()
        events.append((type, text, level, code))
        if type == InkEventType.final { finalText = text }
        let hook = onEvent
        lock.unlock()
        hook?(type, text, level, code)
        if type == InkEventType.final || type == InkEventType.error {
            finalOrError.signal()
        }
    }
}

private func inkTestEventCallback(
    _ context: UnsafeMutableRawPointer?,
    _ token: UInt64,
    _ type: Int32,
    _ text: UnsafePointer<CChar>?,
    _ level: Double,
    _ code: Int32,
    _ segments: UnsafeRawPointer?,
    _ count: Int
) {
    guard let context else { return }
    let box = Unmanaged<InkTestEventBox>.fromOpaque(context).takeUnretainedValue()
    box.record(
        type: type,
        text: text.map { String(cString: $0) } ?? "",
        level: level,
        code: code
    )
}

private func inkTestDestroyCallback(_ context: UnsafeMutableRawPointer?) {
    _ = context
}

extension InkSwiftSession {
    static func testRunSyntheticFile(
        localeId: String,
        filePath: String,
        eventBox: InkTestEventBox
    ) async -> Int32 {
        let context = Unmanaged.passUnretained(eventBox).toOpaque()
        let session = InkSwiftSession(
            token: 1,
            localeIdentifier: localeId,
            eventCallback: inkTestEventCallback,
            destroyCallback: inkTestDestroyCallback,
            context: context,
            cancelProbe: nil,
            cancelContext: nil,
            dependencies: .system
        )
        let supported = await DictationTranscriber.supportedLocales
        guard inkMatchSupportedLocale(localeId, supported: supported) != nil else {
            return InkStatus.localeUnsupported
        }
        let locale = Locale(identifier: localeId)
        let module = inkTranscriber(for: locale)
        let analyzer = InkSystemAnalyzerHandle(SpeechAnalyzer(modules: [module]))
        var format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [module])
        if format == nil {
            format = await module.availableCompatibleAudioFormats.first
        }
        guard let format else { return InkStatus.backendUnavailable }
        guard let file = try? AVAudioFile(forReading: URL(fileURLWithPath: filePath)) else {
            return InkStatus.failed
        }
        guard let converter = AVAudioConverter(from: file.processingFormat, to: format) else {
            return InkStatus.failed
        }
        converter.downmix = true
        let (stream, continuation) = AsyncStream<AnalyzerInput>.makeStream()
        session.transcriber = module
        session.analyzer = analyzer
        session.outputFormat = format
        session.converter = converter
        session.continuation = continuation
        let results = Task.detached(priority: .userInitiated) { [session] in
            await session.consumeResults(module: module)
        }
        session.resultsTask = results
        do {
            try await analyzer.prepareToAnalyze(in: format)
            try await analyzer.start(inputSequence: stream)
        } catch {
            continuation.finish()
            results.cancel()
            await analyzer.cancelAndFinishNow()
            _ = await results.result
            return inkStatusForError(error, fallback: InkStatus.failed)
        }
        session.audioLock.lock()
        session.acceptingAudio = true
        session.audioLock.unlock()
        let chunk: AVAudioFrameCount = 1024
        while file.framePosition < file.length {
            let remaining = AVAudioFrameCount(file.length - file.framePosition)
            let n = min(chunk, remaining)
            guard let buffer = AVAudioPCMBuffer(
                pcmFormat: file.processingFormat,
                frameCapacity: n
            ) else { break }
            try? file.read(into: buffer, frameCount: n)
            if buffer.frameLength == 0 { break }
            session.handleTapBuffer(buffer)
        }
        session.stopCaptureExternal()
        if eventBox.finalOrError.wait(timeout: .now() + 20.0) == .timedOut {
            session.cancelExternal()
            session.prepareForRelease()
            return InkStatus.timeout
        }
        try? await Task.sleep(nanoseconds: 150_000_000)
        session.cancelExternal()
        session.prepareForRelease()
        return InkStatus.ready
    }

    func testEnqueueEvent(type: Int32, text: String?) {
        enqueueEvent(type: type, text: text, level: 0, code: 0)
    }

    func testSetClosedFlagsForReentrancy() {
        lock.lock()
        closed = false
        cancelled = false
        terminal = false
        destroyed = false
        lock.unlock()
    }
}
#endif
