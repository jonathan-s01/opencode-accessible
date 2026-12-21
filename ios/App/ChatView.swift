import RemoteCore
import SwiftUI

extension Color {
    /// `#rrggbb`, as the desktop theme stores colors.
    init?(hex: String?) {
        guard let hex, hex.count == 7, hex.hasPrefix("#"), let value = Int(hex.dropFirst(), radix: 16) else { return nil }
        self.init(red: Double(value >> 16) / 255, green: Double(value >> 8 & 0xff) / 255, blue: Double(value & 0xff) / 255)
    }
}

/// The desktop's color scheme, falling back to high contrast dark.
struct Theme {
    let background: Color
    let text: Color
    let accent: Color
    let onAccent: Color
    let danger: Color
    let dark: Bool

    init(_ colors: [String: String]) {
        background = Color(hex: colors["bg"]) ?? .black
        text = Color(hex: colors["text"]) ?? .white
        accent = Color(hex: colors["accent"]) ?? .yellow
        onAccent = Color(hex: colors["on-accent"]) ?? .black
        danger = Color(hex: colors["danger"]) ?? Color(red: 0.61, green: 0.2, blue: 0.2)
        let hex = colors["bg"].flatMap { Int($0.dropFirst(), radix: 16) } ?? 0
        dark = (hex >> 16) * 3 + (hex >> 8 & 0xff) * 6 + (hex & 0xff) < 1280
    }
}

struct BigButton: ButtonStyle {
    let fill: Color
    let label: Color

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body.bold())
            .multilineTextAlignment(.center)
            .frame(maxWidth: .infinity, minHeight: 48)
            .padding(.horizontal, 8)
            .foregroundStyle(label)
            .background(fill, in: RoundedRectangle(cornerRadius: 10))
            .opacity(configuration.isPressed ? 0.7 : 1)
    }
}

struct ChatView: View {
    let model: RemoteModel
    @State private var draft = ""
    @State private var showSettings = false
    @State private var shownChat = ""
    @AccessibilityFocusState private var focused: String?

    private var theme: Theme { Theme(model.snapshot?.colors ?? [:]) }

    var body: some View {
        NavigationStack {
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 16) {
                        if let problem = model.problem { Text(problem).font(.headline) }
                        if let snapshot = model.snapshot {
                            content(snapshot)
                        } else {
                            Text("Waiting for the Mac app.")
                        }
                    }
                    .padding()
                }
                .safeAreaInset(edge: .bottom) { composer }
                .toolbar {
                    ToolbarItem(placement: .topBarLeading) {
                        Button("Latest reply") {
                            guard let id = model.snapshot?.messages.last?.id else { return model.announce("No messages yet.") }
                            proxy.scrollTo(id, anchor: .top)
                            Task {
                                try? await Task.sleep(for: .milliseconds(300))
                                focused = id
                            }
                        }
                    }
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Settings") { showSettings = true }
                    }
                }
                // Jump to the end only when a different chat appears, never while reading.
                .onChange(of: model.snapshot?.messages.last?.id, initial: true) { _, last in
                    guard let last, let chat = model.snapshot?.chat, chat != shownChat else { return }
                    shownChat = chat
                    proxy.scrollTo(last, anchor: .top)
                }
            }
            .background(theme.background)
            .foregroundStyle(theme.text)
            .tint(theme.accent)
            .navigationTitle("Agent Remote")
            .navigationBarTitleDisplayMode(.inline)
            .sheet(isPresented: $showSettings) { SettingsView(model: model, draft: $draft) }
        }
        .preferredColorScheme(theme.dark ? .dark : .light)
    }

    private var buttonStyle: BigButton { BigButton(fill: theme.accent, label: theme.onAccent) }

    @ViewBuilder
    private func content(_ snapshot: Snapshot) -> some View {
        Text("\(snapshot.busy ? "\(snapshot.agent) is working." : "\(snapshot.agent) is ready.") \(snapshot.status)")

        ForEach(snapshot.permissions) { request in
            VStack(alignment: .leading, spacing: 8) {
                Text("Permission needed: \(request.title)").font(.title3.bold()).accessibilityAddTraits(.isHeader)
                if let detail = request.detail { Text(detail).font(.body.monospaced()) }
                ForEach(request.choices) { choice in
                    Button(choice.name) {
                        Task { await model.send(.permission(request.id, choice: choice.id, session: snapshot.chat)) }
                    }
                    .buttonStyle(choice.kind.hasPrefix("reject") ? BigButton(fill: theme.danger, label: .white) : buttonStyle)
                }
            }
            .padding()
            .overlay(RoundedRectangle(cornerRadius: 10).stroke(theme.accent, lineWidth: 3))
        }

        picker("Project", snapshot.projects, selected: snapshot.project) { .project($0) }
        picker("Chat", snapshot.chats, selected: snapshot.chat) { .chat($0) }
        Button("New chat") { Task { await model.send(.newChat) } }
            .buttonStyle(buttonStyle)
            .disabled(snapshot.project.isEmpty)

        ForEach(snapshot.messages) { message in
            VStack(alignment: .leading, spacing: 10) {
                Divider().overlay(theme.text)
                Text(message.role == "user" ? "You" : snapshot.agent)
                    .font(.title2.bold())
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityFocused($focused, equals: message.id)
                ForEach(Array(message.blocks.enumerated()), id: \.offset) { _, block in
                    BlockView(block: block)
                }
            }
            .id(message.id)
        }
    }

    private func picker(_ title: String, _ items: [Snapshot.Item], selected: String, command: @escaping (String) -> RemoteCore.Command) -> some View {
        Menu {
            ForEach(items) { item in
                Button {
                    Task { await model.send(command(item.id)) }
                } label: {
                    if item.id == selected { Label(item.name, systemImage: "checkmark") } else { Text(item.name) }
                }
            }
        } label: {
            Text("\(title): \(items.first { $0.id == selected }?.name ?? "none chosen")")
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
                .padding(.horizontal, 12)
                .overlay(RoundedRectangle(cornerRadius: 10).stroke(theme.text, lineWidth: 2))
        }
    }

    private var composer: some View {
        VStack(spacing: 8) {
            TextField("Message", text: $draft, axis: .vertical)
                .lineLimit(1...5)
                .padding(10)
                .overlay(RoundedRectangle(cornerRadius: 10).stroke(theme.text, lineWidth: 2))
            HStack {
                Button("Send") { send() }.buttonStyle(buttonStyle)
                if let snapshot = model.snapshot, snapshot.busy, snapshot.canStop {
                    Button("Stop reply") { Task { await model.send(.stop(session: snapshot.chat)) } }
                        .buttonStyle(BigButton(fill: theme.danger, label: .white))
                }
            }
        }
        .padding(.horizontal)
        .padding(.vertical, 8)
        .background(theme.background)
    }

    private func send() {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let snapshot = model.snapshot, !snapshot.chat.isEmpty else { return model.announce("Choose or create a chat first.") }
        if model.problem != nil { return model.announce("Can't send: the Mac cannot be reached.") }
        if snapshot.busy { return model.announce("\(snapshot.agent) is still working.") }
        if text.isEmpty { return model.announce("The message is empty.") }
        let sent = draft
        Task {
            if await model.send(.send(text, session: snapshot.chat)), draft == sent { draft = "" }
        }
    }
}

struct BlockView: View {
    let block: Snapshot.Block
    @State private var open = false

    var body: some View {
        switch block.type {
        case "html":
            ForEach(Array(MarkdownPiece.pieces(block.text ?? "").enumerated()), id: \.offset) { _, piece in
                switch piece.kind {
                case .heading:
                    Text(piece.text).font(.title3.bold()).accessibilityAddTraits(.isHeader)
                case .item:
                    HStack(alignment: .firstTextBaseline) {
                        Text(piece.marker)
                        Text(piece.text)
                    }
                    .accessibilityElement(children: .combine)
                case .code:
                    Text(piece.text).font(.body.monospaced()).textSelection(.enabled)
                case .quote:
                    Text(piece.text).italic().padding(.leading)
                case .paragraph, .row:
                    Text(piece.text).textSelection(.enabled)
                }
            }
        case "tool":
            DisclosureGroup("Tool: \(block.title ?? "")", isExpanded: $open) {
                Text(block.detail ?? "").font(.body.monospaced()).frame(maxWidth: .infinity, alignment: .leading)
            }
        default:
            Text(block.text ?? "")
        }
    }
}
