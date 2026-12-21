import SwiftUI

struct PairView: View {
    let model: RemoteModel
    @State private var address = ""
    @State private var code = ""
    @State private var working = false

    var body: some View {
        NavigationStack {
            Form {
                Section("Mac address") {
                    TextField("https://your-mac.ts.net", text: $address)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.URL)
                        .accessibilityLabel("Mac address")
                }
                Section {
                    TextField("Pairing code", text: $code)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                } header: {
                    Text("Pairing code")
                } footer: {
                    Text("On the Mac, open Preferences and turn on Phone remote. The code is shown there.")
                }
                Section {
                    Button(working ? "Pairing…" : "Pair") {
                        working = true
                        Task {
                            await model.pair(address: address, code: code)
                            working = false
                        }
                    }
                    .disabled(working || address.isEmpty || code.isEmpty)
                    if let error = model.pairingError { Text(error) }
                }
            }
            .navigationTitle("Pair with your Mac")
            .onAppear { address = model.address }
        }
    }
}
