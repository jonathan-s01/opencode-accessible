import Foundation

/// What the Mac publishes. Matches `useRemote` in src/App.tsx.
public struct Snapshot: Codable, Equatable, Sendable {
    public struct Item: Codable, Equatable, Sendable, Identifiable {
        public var id: String
        public var name: String
    }

    public struct Block: Codable, Equatable, Sendable {
        public var type: String
        /// Markdown for replies, plain text for notes.
        public var text: String?
        public var title: String?
        public var detail: String?
    }

    public struct Message: Codable, Equatable, Sendable, Identifiable {
        public var id: String
        public var role: String
        public var blocks: [Block]
    }

    public struct Permission: Codable, Equatable, Sendable, Identifiable {
        public struct Choice: Codable, Equatable, Sendable, Identifiable {
            public var id: String
            public var name: String
            public var kind: String
        }
        public var id: String
        public var title: String
        public var detail: String?
        public var choices: [Choice]
    }

    public struct Option: Codable, Equatable, Sendable, Identifiable {
        public struct Choice: Codable, Equatable, Sendable {
            public var value: String
            public var name: String
        }
        public var id: String
        public var name: String
        public var value: String
        public var choices: [Choice]
    }

    public struct Command: Codable, Equatable, Sendable {
        public var name: String
        public var description: String
    }

    public var projects: [Item]
    public var project: String
    public var chats: [Item]
    public var chat: String
    public var agent: String
    public var messages: [Message]
    public var busy: Bool
    public var canStop: Bool
    public var permissions: [Permission]
    public var options: [Option]
    public var commands: [Command]
    public var autoApprove: Bool
    public var status: String
    public var colors: [String: String]
}

public struct StateReply: Decodable, Sendable {
    public var version: Int
    /// Missing until the Mac app window has published once.
    public var state: Snapshot?

    enum CodingKeys: String, CodingKey { case version, state }

    public init(from decoder: any Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        version = try values.decode(Int.self, forKey: .version)
        state = try values.decodeIfPresent(Snapshot.self, forKey: .state)
    }
}

/// Matches `RemoteCommand` in src/remote.tsx.
public struct Command: Encodable, Equatable, Sendable {
    public enum Value: Encodable, Equatable, Sendable {
        case string(String), bool(Bool)
        public func encode(to encoder: any Encoder) throws {
            var container = encoder.singleValueContainer()
            switch self {
            case .string(let string): try container.encode(string)
            case .bool(let bool): try container.encode(bool)
            }
        }
    }

    public var type: String
    public var session: String?
    public var id: String?
    public var text: String?
    public var choice: String?
    public var value: Value?

    init(_ type: String, session: String? = nil, id: String? = nil, text: String? = nil, choice: String? = nil, value: Value? = nil) {
        (self.type, self.session, self.id, self.text, self.choice, self.value) = (type, session, id, text, choice, value)
    }

    public static func project(_ id: String) -> Command { Command("project", id: id) }
    public static func chat(_ id: String) -> Command { Command("chat", id: id) }
    public static let newChat = Command("newChat")
    public static func send(_ text: String, session: String) -> Command { Command("send", session: session, text: text) }
    public static func stop(session: String) -> Command { Command("stop", session: session) }
    public static func permission(_ id: String, choice: String, session: String) -> Command {
        Command("permission", session: session, id: id, choice: choice)
    }
    public static func option(_ id: String, value: String, session: String) -> Command {
        Command("option", session: session, id: id, value: .string(value))
    }
    public static func autoApprove(_ on: Bool) -> Command { Command("autoApprove", value: .bool(on)) }
}
