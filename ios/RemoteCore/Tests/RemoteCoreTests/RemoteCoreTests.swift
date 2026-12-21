import Foundation
import Testing
@testable import RemoteCore

@Test func addresses() {
    #expect(Server.address(" mac.tail1.ts.net/ ")?.absoluteString == "https://mac.tail1.ts.net")
    #expect(Server.address("https://mac.ts.net/x?y#z")?.absoluteString == "https://mac.ts.net")
    #expect(Server.address("http://127.0.0.1:8787")?.absoluteString == "http://127.0.0.1:8787")
    #expect(Server.address("http://mac.ts.net") == nil)
    #expect(Server.address("http://my-mac.local:8787") != nil)
    #expect(Server.address("http://192.168.2.30:8787") != nil)
    #expect(Server.address("http://8.8.8.8") == nil)
    #expect(Server.address("http://192.168.example.com") == nil)
    #expect(Server.address("") == nil)
    #expect(Server.address("not an address") == nil)
}

@Test func decodesWhatTheMacSends() throws {
    let json = """
    {"version":3,"state":{"projects":[{"id":"p","name":"Demo"}],"project":"p","chats":[],"chat":"","agent":"Claude Code",
    "messages":[{"id":"1","role":"assistant","blocks":[{"type":"html","html":"<p>a</p>","text":"a"},{"type":"tool","title":"Bash, done","detail":""}]}],
    "busy":false,"canStop":true,"permissions":[{"id":"x","title":"Run","choices":[{"id":"a","name":"Allow","kind":"allow_once"}]}],
    "options":[{"id":"model","name":"Model","value":"a","choices":[{"value":"a","name":"A","description":"d"}]}],
    "commands":[{"name":"help","description":"Help"}],"autoApprove":false,"status":"Ready.","colors":{"bg":"#000000"}}}
    """
    let reply = try JSONDecoder().decode(StateReply.self, from: Data(json.utf8))
    #expect(reply.version == 3)
    #expect(reply.state?.messages.first?.blocks.first?.text == "a")
    let empty = try JSONDecoder().decode(StateReply.self, from: Data(#"{"version":0,"state":null}"#.utf8))
    #expect(empty.state == nil)
}

@Test func commandsMatchTheDesktop() throws {
    let encoder = JSONEncoder()
    encoder.outputFormatting = .sortedKeys
    func json(_ command: Command) throws -> String { String(decoding: try encoder.encode(command), as: UTF8.self) }
    #expect(try json(.permission("x", choice: "a", session: "s")) == #"{"choice":"a","id":"x","session":"s","type":"permission"}"#)
    #expect(try json(.autoApprove(true)) == #"{"type":"autoApprove","value":true}"#)
    #expect(try json(.option("model", value: "a", session: "s")) == #"{"id":"model","session":"s","type":"option","value":"a"}"#)
}

@Test func markdownSplitsIntoPieces() {
    let pieces = MarkdownPiece.pieces("# Title\n\nSome **bold** text.\n\n- one\n- two\n\n1. first\n\n```\ncode\nmore\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n")
    #expect(pieces.map(\.kind) == [.heading, .paragraph, .item, .item, .item, .code, .row, .row])
    #expect(pieces.map { String($0.text.characters) } == ["Title", "Some bold text.", "one", "two", "first", "code\nmore", "a, b", "1, 2"])
    #expect(pieces.map(\.marker) == ["", "", "•", "•", "1.", "", "", ""])
}
