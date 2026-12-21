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
    /// Plain http is accepted only for this device and `.local` or private network addresses.
    public static func address(_ typed: String) -> URL? {
        var text = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty { return nil }
        if !text.contains("://") { text = "https://" + text }
        guard var parts = URLComponents(string: text), let host = parts.host, !host.isEmpty, !host.contains(" ") else { return nil }
        let scheme = parts.scheme?.lowercased()
        guard scheme == "https" || (scheme == "http" && isLocal(host)) else { return nil }
        parts.path = ""
        parts.query = nil
        parts.fragment = nil
        parts.user = nil
        parts.password = nil
        return parts.url
    }

    private static func isLocal(_ host: String) -> Bool {
        if host == "localhost" || host.lowercased().hasSuffix(".local") { return true }
        let parts = host.split(separator: ".", omittingEmptySubsequences: false).compactMap { UInt8($0) }
        guard parts.count == 4, host.split(separator: ".").count == 4 else { return false }
        return parts[0] == 127 || parts[0] == 10 || (parts[0] == 192 && parts[1] == 168) || (parts[0] == 172 && (16...31).contains(parts[1]))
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
