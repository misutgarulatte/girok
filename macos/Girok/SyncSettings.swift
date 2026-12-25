import AppKit
import CoreImage.CIFilterBuiltins
import SwiftUI

struct SyncSettings: View {
    @ObservedObject var sync: NoteSync
    @State private var address = ""
    @State private var key = ""
    @State private var problem: String?
    @State private var showsCode = false

    var body: some View {
        Form {
            if let account = sync.account {
                connected(account)
            } else {
                TextField("Server", text: $address, prompt: Text("https://girok.example.workers.dev"))
                SecureField("Sync key", text: $key)
                HStack {
                    if let problem { Text(problem).foregroundStyle(.red) }
                    Spacer()
                    Button("Connect", action: connect)
                        .keyboardShortcut(.defaultAction)
                        .disabled(address.isEmpty || key.isEmpty)
                }
            }
        }
        .padding(20)
        .frame(width: 440)
    }

    @ViewBuilder
    private func connected(_ account: SyncAccount) -> some View {
        LabeledContent("Server", value: account.server.absoluteString)
        LabeledContent("Status") {
            switch sync.status {
            case .off, .syncing: Text("Syncing…")
            case .upToDate(let date): Text("Up to date at \(date.formatted(date: .omitted, time: .shortened))")
            case .failed(let message): Text(message).foregroundStyle(.red)
            }
        }
        if showsCode {
            VStack(spacing: 8) {
                if let code = qrCode(account.pairingLink) {
                    Image(nsImage: code).interpolation(.none).resizable().frame(width: 200, height: 200)
                }
                Text("In Girok on your iPhone or iPad, tap the sync button and scan this. Anyone who has the code can read and change your notes.")
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                Button("Copy Sync Key") {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(account.key, forType: .string)
                }
            }
            .frame(maxWidth: .infinity)
        }
        HStack {
            Button("Stop Syncing") {
                address = account.server.absoluteString
                showsCode = false
                sync.disconnect()
            }
            Spacer()
            Button(showsCode ? "Hide Code" : "Add a Phone…") { showsCode.toggle() }
            Button("Sync Now") { sync.syncNow() }
        }
    }

    private func connect() {
        guard let account = SyncAccount(address: address, key: key) else {
            problem = "Enter an address that starts with https://."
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

    private func qrCode(_ text: String) -> NSImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        guard let output = filter.outputImage,
              let image = CIContext().createCGImage(output, from: output.extent) else { return nil }
        return NSImage(cgImage: image, size: output.extent.size)
    }
}
