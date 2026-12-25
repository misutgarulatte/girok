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
        Group {
            if let account = sync.account {
                connected(account)
            } else {
                Form {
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
        }
        .padding(20)
        .frame(width: 440)
    }

    private func connected(_ account: SyncAccount) -> some View {
        // The code and the buttons use the full width, so they stay outside the form's columns.
        VStack(alignment: .leading, spacing: 16) {
            Form {
                LabeledContent("Server", value: account.server.absoluteString)
                SyncStatusRow(status: sync.status)
            }
            if showsCode {
                VStack(spacing: 12) {
                    if let code = qrCode(account.pairingLink) {
                        Image(nsImage: code).interpolation(.none).resizable().frame(width: 200, height: 200)
                    }
                    Text("In Girok on your iPhone or iPad, tap the sync button and scan this. Anyone who has the code can read and change your notes.")
                        .font(.callout)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                        // Otherwise the window cuts the text off instead of growing.
                        .fixedSize(horizontal: false, vertical: true)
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
    }

    private func connect() {
        problem = sync.connect(SyncAccount(address: address, key: key))
        if problem == nil { key = "" }
    }

    private func qrCode(_ text: String) -> NSImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        guard let output = filter.outputImage,
              let image = CIContext().createCGImage(output, from: output.extent) else { return nil }
        return NSImage(cgImage: image, size: output.extent.size)
    }
}
