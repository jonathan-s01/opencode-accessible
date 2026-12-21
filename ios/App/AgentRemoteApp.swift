import SwiftUI

@main
struct AgentRemoteApp: App {
    @State private var model = RemoteModel()
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            Group {
                if model.server == nil { PairView(model: model) } else { ChatView(model: model) }
            }
            .onChange(of: phase, initial: true) { _, phase in
                // iOS suspends network waits in the background, so start fresh each time.
                if phase == .active { model.start() } else if phase == .background { model.stop() }
            }
        }
    }
}
