import Foundation

public enum RemoteError: LocalizedError, Equatable {
    case wrongCode
    case server(String)

    public var errorDescription: String? {
        switch self {
        case .wrongCode: "Wrong pairing code."
        case .server(let message): message
        }
    }
}

public struct Server: Sendable {
    public let base: URL
    let code: String

    public init(base: URL, code: String) {
        self.base = base
        self.code = code.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Accepts what `tailscale serve` prints, with or without `https://`.
    /// Plain http is refused except on this device, so the pairing code is never sent unencrypted.
    public static func address(_ typed: String) -> URL? {
        var text = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty { return nil }
        if !text.contains("://") { text = "https://" + text }
        guard var parts = URLComponents(string: text), let host = parts.host, !host.isEmpty, !host.contains(" ") else { return nil }
        let scheme = parts.scheme?.lowercased()
        guard scheme == "https" || (scheme == "http" && ["127.0.0.1", "localhost"].contains(host)) else { return nil }
        parts.path = ""
        parts.query = nil
        parts.fragment = nil
        parts.user = nil
        parts.password = nil
        return parts.url
    }

    private func request(_ path: String) -> URLRequest {
        var request = URLRequest(url: URL(string: path, relativeTo: base)!)
        request.setValue("Bearer \(code)", forHTTPHeaderField: "Authorization")
        request.cachePolicy = .reloadIgnoringLocalCacheData
        return request
    }

    private func perform(_ request: URLRequest) async throws -> Data {
        let (data, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if status == 401 { throw RemoteError.wrongCode }
        guard (200..<300).contains(status) else {
            let message = String(decoding: data.prefix(200), as: UTF8.self)
            throw RemoteError.server(message.isEmpty ? "The Mac answered with error \(status)." : message)
        }
        return data
    }

    /// Returns when the Mac has something newer than `version`, or after about 20 seconds.
    public func state(since version: Int) async throws -> StateReply {
        var request = request("/api/state?since=\(version)")
        request.timeoutInterval = 30
        return try JSONDecoder().decode(StateReply.self, from: try await perform(request))
    }

    public func send(_ command: Command) async throws {
        var request = request("/api/command")
        request.httpMethod = "POST"
        request.httpBody = try JSONEncoder().encode(command)
        request.timeoutInterval = 15
        _ = try await perform(request)
    }
}
