import AppKit
import SwiftUI

private final class AppDelegate: NSObject, NSApplicationDelegate {
    weak var library: NoteLibrary?
    private var quitting = false

    // The editor holds the last second of typing, so collect it before quitting.
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard let library, library.ready, !quitting else { return .terminateNow }
        quitting = true
        let finish = { @MainActor [self] in
            guard quitting else { return }
            quitting = false
            sender.reply(toApplicationShouldTerminate: true)
        }
        library.finishEditing(completion: finish)
        // An editor that has stopped responding shouldn't keep the app open.
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 3_000_000_000)
            finish()
        }
        return .terminateLater
    }
}

@main
struct GirokApp: App {
    @Environment(\.openWindow) private var openWindow
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @StateObject private var library = NoteLibrary()

    var body: some Scene {
        Window("Girok", id: "editor") {
            NavigationSplitView {
                NoteSidebar(library: library)
                    .disabled(!library.ready)
                    .navigationSplitViewColumnWidth(min: 180, ideal: 240)
            } detail: {
                editorDetail
            }
            .frame(minWidth: 480, minHeight: 360)
            .toolbar {
                ToolbarItem(placement: .primaryAction) {
                    Button(action: newNote) {
                        Label("New Note", systemImage: "square.and.pencil")
                    }
                    .help("New Note (⌘N)")
                    .disabled(!library.ready)
                }
            }
            .alert("Could Not Move Note to Trash", isPresented: Binding(
                get: { library.deleteError != nil },
                set: { if !$0 { library.deleteError = nil } }
            )) {
                Button("OK", role: .cancel) { library.deleteError = nil }
            } message: {
                Text(library.deleteError ?? "")
            }
            .onAppear { delegate.library = library }
            .onReceive(NotificationCenter.default.publisher(for: .NSCalendarDayChanged)) { _ in
                library.updateToday()
            }
            .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
                library.updateToday()
                library.sync.syncNow()
            }
        }
        .defaultSize(width: 1000, height: 760)
        .commands {
            SidebarCommands()
            CommandGroup(replacing: .newItem) {
                Button("New Note", action: newNote)
                    .keyboardShortcut("n")
                    .disabled(!library.ready)
            }
            CommandGroup(replacing: .undoRedo) {
                Button("Undo") { library.editor.execute("undo") }
                    .keyboardShortcut("z")
                    .disabled(!library.ready)
                Button("Redo") { library.editor.execute("redo") }
                    .keyboardShortcut("z", modifiers: [.command, .shift])
                    .disabled(!library.ready)
            }
            CommandMenu("Navigate") {
                Group {
                    Button("Back") {
                            whenEditorAllowsNavigation { library.navigateHistory(-1) }
                        }
                        .keyboardShortcut("[")
                    Button("Forward") {
                            whenEditorAllowsNavigation { library.navigateHistory(1) }
                        }
                        .keyboardShortcut("]")
                    Divider()
                    Button("Previous Note") {
                            whenEditorAllowsNavigation { library.navigateSidebar(-1) }
                        }
                        .keyboardShortcut("[", modifiers: [.command, .shift])
                    Button("Next Note") {
                            whenEditorAllowsNavigation { library.navigateSidebar(1) }
                        }
                        .keyboardShortcut("]", modifiers: [.command, .shift])
                }
                .disabled(!library.ready)
            }
        }
        Settings {
            SyncSettings(sync: library.sync)
        }
    }

    private var editorDetail: some View {
        EditorWebView(host: library.editor)
            .overlay {
                if let error = library.loadError {
                    VStack(spacing: 12) {
                        Label("Could Not Open Notes", systemImage: "exclamationmark.triangle")
                            .font(.headline)
                        Text(error).foregroundStyle(.secondary)
                        Button("Retry") { library.reload() }
                    }
                    .padding()
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(.background)
                } else if !library.ready {
                    ProgressView("Opening Notes…")
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .background(.background)
                }
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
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

    private func newNote() {
        openWindow(id: "editor")
        whenEditorAllowsNavigation { library.create() }
    }

    private func whenEditorAllowsNavigation(_ action: @escaping @MainActor () -> Void) {
        library.editor.call("return !document.querySelector('dialog[open]')") { result in
            if case .success(let allowed) = result, allowed as? Bool == true, library.ready {
                action()
            }
        }
    }
}

private struct NoteSidebar: View {
    @ObservedObject var library: NoteLibrary

    var body: some View {
        let groups = library.groups
        let tags = library.tags
        VStack(spacing: 0) {
            List(selection: Binding(get: { library.selected }, set: { id in
                if let id { library.select(id) }
            })) {
                ForEach(groups) { group in
                    section(group.id) { rows(group) }
                }
                if library.ready, groups.isEmpty {
                    let message = Text("No Matching Notes").foregroundStyle(.secondary)
                    if #available(macOS 14, *) {
                        message.selectionDisabled(true)
                    } else {
                        message.tag(nil as String?)
                    }
                }
            }
            .listStyle(.sidebar)
            .accessibilityIdentifier("note-library")

            if !tags.isEmpty {
                Divider()
                tagSection(tags)
            }
        }
    }

    @ViewBuilder
    private func section<Content: View>(_ title: String, @ViewBuilder content: @escaping () -> Content) -> some View {
        if #available(macOS 14, *) {
            Section(isExpanded: expanded(title), content: content) { Text(title) }
        } else {
            DisclosureGroup(title, isExpanded: expanded(title), content: content)
        }
    }

    private func expanded(_ section: String) -> Binding<Bool> {
        Binding(get: { !library.collapsed.contains(section) },
                set: { library.setExpanded($0, section: section) })
    }

    private func rows(_ group: NoteGroup) -> some View {
        ForEach(group.notes) { note in
            VStack(alignment: .leading, spacing: 2) {
                Text(note.summary.title.isEmpty ? "Untitled" : note.summary.title)
                    .lineLimit(1)
                HStack(spacing: 5) {
                    Text(note.modified, format: .dateTime.month(.abbreviated).day())
                        .fixedSize()
                    if !note.summary.preview.isEmpty {
                        Text(note.summary.preview)
                            .lineLimit(1)
                    }
                }
                .foregroundStyle(.secondary)
                .font(.caption)
            }
            .tag(note.id)
            .contextMenu {
                pinButton(note)
                Divider()
                Button(action: library.create) {
                    Label("New Note", systemImage: "square.and.pencil")
                }
                Button { library.duplicate(note.id) } label: {
                    Label("Duplicate Note", systemImage: "plus.square.on.square")
                }
                Divider()
                trashButton(note)
            }
            .swipeActions(edge: .leading, allowsFullSwipe: false) {
                pinButton(note).labelStyle(.iconOnly).tint(.accentColor)
            }
            .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                trashButton(note).labelStyle(.iconOnly)
            }
        }
    }

    private func pinButton(_ note: Note) -> some View {
        Button { library.togglePin(note.id) } label: {
            Label(note.pinned ? "Unpin" : "Pin", systemImage: note.pinned ? "pin.slash" : "pin")
        }
    }

    private func trashButton(_ note: Note) -> some View {
        Button(role: .destructive) { library.trash(note.id) } label: {
            Label("Delete", systemImage: "trash")
        }
    }

    private func tagSection(_ tags: [NoteTag]) -> some View {
        let isExpanded = !library.collapsed.contains("Tags")
        return VStack(alignment: .leading) {
            Button { library.setExpanded(!isExpanded, section: "Tags") } label: {
                HStack {
                    Text("Tags")
                    Spacer(minLength: library.filters.isEmpty ? 8 : 40)
                    Image(systemName: isExpanded ? "chevron.down" : "chevron.right")
                        .accessibilityHidden(true)
                }
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.secondary)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(.isHeader)
            .accessibilityValue(isExpanded ? "Expanded" : "Collapsed")
            .overlay(alignment: .trailing) {
                if !library.filters.isEmpty {
                    Button { library.clearFilters() } label: {
                        Label("Clear Filters", systemImage: "xmark.circle")
                            .labelStyle(.iconOnly)
                    }
                    .buttonStyle(.borderless)
                    .help("Clear Filters")
                    .padding(.trailing, 20)
                }
            }

            if isExpanded {
                ScrollView {
                    tagRows(tags)
                }
                .frame(height: 128)
                .accessibilityIdentifier("tag-filters")
            }
        }
        .padding()
    }

    private func tagRows(_ tags: [NoteTag]) -> some View {
        TagFlow {
            ForEach(tags) { tag in
                let filter = library.filters[tag.id]
                Button { library.cycleFilter(for: tag) } label: {
                    tagPill(tag.name, filter: filter)
                }
                .buttonStyle(.plain)
                .accessibilityValue(filter?.rawValue.capitalized ?? "Neutral")
                .help(filter == .include ? "Click to exclude" : filter == .exclude ? "Click to clear" : "Click to include")
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func tagPill(_ name: String, filter: TagFilter?) -> some View {
        let text: Color
        let background: Color
        switch filter {
        case .include:
            text = .primary
            background = .activeTagBackground
        case .exclude:
            text = Color(rgb: 0x812e28)
            background = Color(rgb: 0xf9dedb)
        case nil:
            text = Color(rgb: 0x334155)
            background = Color(rgb: 0xe8edf2)
        }
        return Text(name)
            .font(.system(size: 13))
            .strikethrough(filter == .exclude)
            .lineLimit(1)
            .foregroundStyle(text)
            .padding(.horizontal, 4)
            .frame(minHeight: 18)
            .background(background, in: Capsule())
            .contentShape(Capsule())
    }
}

private struct TagFlow: Layout {
    let spacing: CGFloat = 4

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let frames = frames(for: subviews, width: proposal.width ?? .infinity)
        return CGSize(width: frames.map(\.maxX).max() ?? 0, height: frames.map(\.maxY).max() ?? 0)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (view, frame) in zip(subviews, frames(for: subviews, width: bounds.width)) {
            view.place(at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY),
                       anchor: .topLeading, proposal: ProposedViewSize(frame.size))
        }
    }

    private func frames(for subviews: Subviews, width: CGFloat) -> [CGRect] {
        var x: CGFloat = 0
        var y: CGFloat = 0
        var rowHeight: CGFloat = 0
        return subviews.map { view in
            let ideal = view.sizeThatFits(.unspecified)
            let size = CGSize(width: min(ideal.width, width), height: ideal.height)
            if x > 0 && x + size.width > width {
                x = 0
                y += rowHeight + spacing
                rowHeight = 0
            }
            let frame = CGRect(origin: CGPoint(x: x, y: y), size: size)
            x = frame.maxX + spacing
            rowHeight = max(rowHeight, size.height)
            return frame
        }
    }
}

extension Color {
    static var activeTagBackground: Color { .yellow.opacity(0.28) }

    fileprivate init(rgb: UInt32) {
        self.init(.sRGB, red: Double((rgb >> 16) & 0xff) / 255,
                  green: Double((rgb >> 8) & 0xff) / 255, blue: Double(rgb & 0xff) / 255)
    }
}
