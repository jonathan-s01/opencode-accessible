import Observation
import RemoteCore
import SwiftUI

@MainActor @Observable
final class RemoteModel {
    private(set) var server: Server?
    private(set) var snapshot: Snapshot?
    /// Shown while the Mac cannot be reached, so old information is never mistaken for current.
    private(set) var problem: String?
    var pairingError: String?
    private var poll: Task<Void, Never>?

    var address: String { UserDefaults.standard.string(forKey: "address") ?? "" }

    init() {
        if let url = Server.address(address), let code = Keychain.read() {
            server = Server(base: url, code: code)
        }
    }

    /// Checks the address and code before saving them.
    func pair(address typed: String, code: String) async {
        guard let url = Server.address(typed) else {
            return fail("That address does not look right. It starts with https and ends in ts.net.")
        }
        let candidate = Server(base: url, code: code)
        do {
            // -1 never matches, so the Mac answers at once.
            let reply = try await candidate.state(since: -1)
            try Keychain.save(code.trimmingCharacters(in: .whitespacesAndNewlines))
            UserDefaults.standard.set(url.absoluteString, forKey: "address")
            pairingError = nil
            snapshot = reply.state
            server = candidate
            start()
        } catch {
            fail("Could not pair. \(error.localizedDescription)")
        }
    }

    private func fail(_ message: String) {
        pairingError = message
        announce(message)
    }

    func forget() {
        stop()
        Keychain.delete()
        server = nil
        snapshot = nil
        problem = nil
    }

    func start() {
        stop()
        guard let server else { return }
        poll = Task {
            var version = -1
            while !Task.isCancelled {
                do {
                    let reply = try await server.state(since: version)
                    if Task.isCancelled { return }
                    if problem != nil { announce("Connected again.") }
                    problem = nil
                    version = reply.version
                    if let next = reply.state, next != snapshot { apply(next) }
                } catch is CancellationError {
                    return
                } catch RemoteError.wrongCode {
                    forget()
                    return fail("The pairing code changed. Pair again.")
                } catch {
                    if Task.isCancelled { return }
                    if problem == nil { announce("Lost the connection to the Mac.") }
                    problem = "Cannot reach the Mac. Check that it is awake, the app is open and Tailscale is on. \(error.localizedDescription)"
                    version = -1
                    try? await Task.sleep(for: .seconds(3))
                }
            }
        }
    }

    func stop() {
        poll?.cancel()
        poll = nil
    }

    @discardableResult
    func send(_ command: RemoteCore.Command) async -> Bool {
        guard let server else { return false }
        do {
            try await server.send(command)
            return true
        } catch {
            announce("Not sent. \(error.localizedDescription)")
            return false
        }
    }

    private func apply(_ next: Snapshot) {
        let before = snapshot
        snapshot = next
        guard let before else { return }
        if let request = next.permissions.last(where: { new in !before.permissions.contains { $0.id == new.id } }) {
            announce("Permission needed: \(request.title). It is near the top of the screen.")
        } else if before.busy, !next.busy, before.chat == next.chat {
            announce("Response done.")
        } else if !before.busy, next.busy {
            announce("\(next.agent) is working.")
        } else if before.status != next.status {
            announce(next.status)
        }
    }

    func announce(_ text: String) {
        AccessibilityNotification.Announcement(text).post()
    }
}
