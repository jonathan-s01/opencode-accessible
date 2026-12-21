import RemoteCore
import SwiftUI

struct SettingsView: View {
    let model: RemoteModel
    @Binding var draft: String
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form {
                if let snapshot = model.snapshot {
                    Section("This chat") {
                        ForEach(snapshot.options) { option in
                            Picker(option.name, selection: Binding(
                                get: { option.value },
                                set: { value in Task { await model.send(.option(option.id, value: value, session: snapshot.chat)) } }
                            )) {
                                ForEach(option.choices, id: \.value) { Text($0.name).tag($0.value) }
                            }
                            .pickerStyle(.navigationLink)
                        }
                        Toggle("Approve tool requests automatically (Copilot and Claude Code)", isOn: Binding(
                            get: { snapshot.autoApprove },
                            set: { on in Task { await model.send(.autoApprove(on)) } }
                        ))
                    }
                    if !snapshot.commands.isEmpty {
                        Section("Commands") {
                            ForEach(snapshot.commands, id: \.name) { command in
                                Button("/\(command.name): \(command.description)") {
                                    draft = "/\(command.name) "
                                    dismiss()
                                }
                            }
                        }
                    }
                }
                Section {
                    Button("Forget this Mac", role: .destructive) {
                        dismiss()
                        model.forget()
                    }
                }
            }
            .navigationTitle("Settings")
            .toolbar { Button("Done") { dismiss() } }
        }
    }
}
