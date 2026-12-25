import SwiftUI
import VisionKit

struct PhoneSync: View {
    @ObservedObject var sync: NoteSync
    @Environment(\.dismiss) private var dismiss
    @State private var address = ""
    @State private var key = ""
    @State private var problem: String?
    @State private var scanning = false

    var body: some View {
        NavigationStack {
            Form {
                if let account = sync.account {
                    connected(account)
                } else {
                    setup
                }
            }
            .navigationTitle("Sync")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
        .sheet(isPresented: $scanning) {
            CodeScanner { text in
                scanning = false
                connect(SyncAccount(pairingLink: text), problem: "That isn’t a Girok sync code.")
            }
            .ignoresSafeArea()
        }
    }

    @ViewBuilder
    private var setup: some View {
        if DataScannerViewController.isSupported {
            Section {
                Button { scanning = true } label: { Label("Scan Code from Mac", systemImage: "qrcode.viewfinder") }
            } footer: {
                Text("On your Mac, choose Girok > Settings, then Add a Phone.")
            }
        }
        Section {
            TextField("Server", text: $address, prompt: Text("https://girok.example.workers.dev"))
                .keyboardType(.URL)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
            SecureField("Sync key", text: $key)
            Button("Connect") {
                connect(SyncAccount(address: address, key: key), problem: "Enter an address that starts with https://.")
            }
            .disabled(address.isEmpty || key.isEmpty)
        } footer: {
            if let problem { Text(problem).foregroundStyle(.red) }
        }
    }

    @ViewBuilder
    private func connected(_ account: SyncAccount) -> some View {
        Section {
            LabeledContent("Server", value: account.server.host() ?? account.server.absoluteString)
            LabeledContent("Status") {
                switch sync.status {
                case .off, .syncing: Text("Syncing…")
                case .upToDate(let date): Text("Up to date at \(date.formatted(date: .omitted, time: .shortened))")
                case .failed(let message): Text(message).foregroundStyle(.red)
                }
            }
            Button("Sync Now") { sync.syncNow() }
        }
        Section {
            Button("Stop Syncing", role: .destructive) {
                address = account.server.absoluteString
                sync.disconnect()
            }
        } footer: {
            Text("Your notes stay on this device.")
        }
    }

    private func connect(_ account: SyncAccount?, problem message: String) {
        guard let account else {
            problem = message
            return
        }
        do {
            try sync.connect(account)
            key = ""
            problem = nil
        } catch {
            problem = error.localizedDescription
        }
    }
}

private struct CodeScanner: UIViewControllerRepresentable {
    let found: (String) -> Void

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let scanner = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])], isHighlightingEnabled: true)
        scanner.delegate = context.coordinator
        return scanner
    }

    func updateUIViewController(_ scanner: DataScannerViewController, context: Context) {
        // The first call also asks for permission to use the camera.
        if !scanner.isScanning { try? scanner.startScanning() }
    }

    func makeCoordinator() -> Coordinator { Coordinator(found: found) }

    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        private var found: ((String) -> Void)?

        init(found: @escaping (String) -> Void) { self.found = found }

        func dataScanner(_ scanner: DataScannerViewController, didAdd added: [RecognizedItem], allItems: [RecognizedItem]) {
            for case .barcode(let code) in added {
                guard let text = code.payloadStringValue, let found else { continue }
                self.found = nil
                scanner.stopScanning()
                found(text)
            }
        }
    }
}
