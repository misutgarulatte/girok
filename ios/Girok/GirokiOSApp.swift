import SwiftUI

@main
struct GirokiOSApp: App {
    @Environment(\.scenePhase) private var scenePhase
    @StateObject private var library = NoteLibrary()

    var body: some Scene {
        WindowGroup {
            LibraryView(library: library)
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active {
                library.becameActive()
            } else if phase == .background {
                saveInBackground()
            }
        }
    }

    private func saveInBackground() {
        let application = UIApplication.shared
        var task = UIBackgroundTaskIdentifier.invalid
        let end = {
            guard task != .invalid else { return }
            application.endBackgroundTask(task)
            task = .invalid
        }
        let saving = Task {
            await library.saveForBackground()
            end()
        }
        task = application.beginBackgroundTask {
            saving.cancel()
            end()
        }
    }
}

private struct LibraryView: View {
    @ObservedObject var library: NoteLibrary
    @Environment(\.horizontalSizeClass) private var sizeClass
    @State private var column = NavigationSplitViewColumn.sidebar
    @State private var showsSync = false
    @State private var deleting: Note?

    var body: some View {
        NavigationSplitView(preferredCompactColumn: $column) {
            list
                .navigationTitle("Notes")
                .toolbar {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button { showsSync = true } label: { SyncIcon(sync: library.sync) }
                    }
                    ToolbarItemGroup(placement: .bottomBar) {
                        Spacer()
                        newNoteButton
                    }
                }
        } detail: {
            EditorWebView(host: library.editor)
                .ignoresSafeArea(.container, edges: .bottom)
                // The page follows the keyboard itself.
                .ignoresSafeArea(.keyboard)
                .overlay { status }
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    NoteToolbar(model: library.editor.format, finish: finishEditing, newNote: newNoteButton)
                }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) { SaveFailureBar(library: library) }
        .onChange(of: column) { _, column in
            guard column == .sidebar else { return }
            finishEditing()
        }
        .sheet(isPresented: $showsSync) { PhoneSync(sync: library.sync) }
        .confirmationDialog("Delete this note?", isPresented: Binding(isPresent: $deleting), titleVisibility: .visible, presenting: deleting) { note in
            Button("Delete Note", role: .destructive) { library.trash(note.id) }
        } message: { _ in
            Text(library.sync.account == nil ? "You can’t undo this." : "It’s deleted from all your devices. You can’t undo this.")
        }
        .alert("Could Not Delete Note", isPresented: Binding(isPresent: $library.deleteError)) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(library.deleteError ?? "")
        }
    }

    private func finishEditing() {
        library.editor.dismissKeyboard()
        library.finishEditing {}
    }

    private var newNoteButton: some View {
        Button {
            library.create()
            column = .detail
        } label: {
            Label("New Note", systemImage: "square.and.pencil")
        }
        .keyboardShortcut("n")
        .disabled(!library.ready)
    }

    private var list: some View {
        let groups = library.groups
        let tags = library.tags
        return List {
            if !tags.isEmpty {
                Section {
                    tagRow(tags)
                        .listRowInsets(EdgeInsets())
                        .listRowBackground(Color.clear)
                }
            }
            ForEach(groups) { group in
                Section(group.id) {
                    ForEach(group.notes) { row($0) }
                }
            }
        }
        .listStyle(.insetGrouped)
        .refreshable { await library.sync.finishPass() }
        .overlay {
            if column == .sidebar, !library.ready || library.loadError != nil {
                status
            } else if groups.isEmpty {
                if library.filters.isEmpty {
                    ContentUnavailableView("No Notes", systemImage: "note.text", description: Text("Tap the pencil to start one."))
                } else {
                    ContentUnavailableView("No Matching Notes", systemImage: "tag")
                }
            }
        }
    }

    private func tagRow(_ tags: [NoteTag]) -> some View {
        // Active filters come first, so it's always clear why notes are hidden.
        let active = tags.filter { library.filters[$0.id] != nil }
        let others = tags.filter { library.filters[$0.id] == nil }
        return ScrollViewReader { scroll in
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    if !library.filters.isEmpty {
                        Button { library.clearFilters() } label: {
                            Label("Clear Filters", systemImage: "xmark.circle.fill").labelStyle(.iconOnly)
                        }
                        .buttonStyle(.plain)
                        .foregroundStyle(.secondary)
                    }
                    TagFilterButtons(library: library, tags: active + others)
                }
                .id("tags")
                .animation(.default, value: library.filters)
            }
            .onChange(of: library.filters) {
                // Follow the tapped tag to the front.
                withAnimation { scroll.scrollTo("tags", anchor: .leading) }
            }
        }
    }

    private func row(_ note: Note) -> some View {
        Button {
            library.select(note.id)
            column = .detail
        } label: {
            VStack(alignment: .leading, spacing: 3) {
                Text(note.summary.displayTitle)
                    .font(.headline)
                    .lineLimit(1)
                HStack(spacing: 6) {
                    Text(note.modified, format: .dateTime.month(.abbreviated).day()).fixedSize()
                    Text(note.summary.preview).lineLimit(1)
                }
                .font(.subheadline)
                .foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .listRowBackground(sizeClass == .regular && note.id == library.selected ? Color.activeTagBackground : nil)
        .swipeActions(edge: .leading) { PinButton(library: library, note: note).tint(.orange) }
        // Not marked as destructive, which would remove the row before the note is really gone.
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            Button { deleting = note } label: { Label("Delete", systemImage: "trash") }.tint(.red)
        }
        .contextMenu {
            PinButton(library: library, note: note)
            Button {
                library.duplicate(note.id)
                column = .detail
            } label: { Label("Duplicate Note", systemImage: "plus.square.on.square") }
            Button(role: .destructive) { deleting = note } label: { Label("Delete", systemImage: "trash") }
        }
    }

    @ViewBuilder
    private var status: some View {
        if let error = library.loadError {
            ContentUnavailableView {
                Label("Could Not Open Notes", systemImage: "exclamationmark.triangle")
            } description: {
                Text(error)
            } actions: {
                Button("Retry") { library.reload() }
            }
            .background(.background)
        } else if !library.ready {
            OpeningNotes()
        }
    }
}

private struct SyncIcon: View {
    @ObservedObject var sync: NoteSync

    var body: some View {
        switch sync.status {
        case .failed: Label("Sync Problem", systemImage: "exclamationmark.arrow.triangle.2.circlepath")
        default: Label("Sync", systemImage: "arrow.triangle.2.circlepath")
        }
    }
}
