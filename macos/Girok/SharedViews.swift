import SwiftUI

struct OpeningNotes: View {
    var body: some View {
        ProgressView("Opening Notes…")
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(.background)
    }
}

struct SaveFailureBar: View {
    @ObservedObject var library: NoteLibrary

    var body: some View {
        if !library.failedSaves.isEmpty {
            HStack {
                Label("Could Not Save Notes", systemImage: "exclamationmark.triangle")
                Spacer()
                Button("Retry") { library.retrySaves() }
            }
            .padding()
            .background(.bar)
        }
    }
}

struct PinButton: View {
    let library: NoteLibrary
    let note: Note

    var body: some View {
        Button { library.togglePin(note.id) } label: {
            Label(note.pinned ? "Unpin" : "Pin", systemImage: note.pinned ? "pin.slash" : "pin")
        }
    }
}

struct SyncStatusRow: View {
    let status: NoteSync.Status

    var body: some View {
        LabeledContent("Status") {
            switch status {
            case .off, .syncing: Text("Syncing…")
            case .upToDate(let date): Text("Up to date at \(date.formatted(date: .omitted, time: .shortened))")
            case .failed(let message): Text(message).foregroundStyle(.red)
            }
        }
    }
}

extension Binding where Value == Bool {
    // On while there is something to show. Turning it off clears it.
    init<Wrapped>(isPresent value: Binding<Wrapped?>) {
        self.init(get: { value.wrappedValue != nil }, set: { if !$0 { value.wrappedValue = nil } })
    }
}
