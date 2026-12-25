import Combine
import CryptoKit
import Foundation
#if os(macOS)
import AppKit
private let willTerminate = NSApplication.willTerminateNotification
#else
import UIKit
private let willTerminate = UIApplication.willTerminateNotification
#endif

// Replaces the address of every image in a document.
private func mapImages(_ node: [String: Any], _ transform: (String) throws -> String) rethrows -> [String: Any] {
    var node = node
    if node["type"] as? String == "image", var attrs = node["attrs"] as? [String: Any], let src = attrs["src"] as? String {
        attrs["src"] = try transform(src)
        node["attrs"] = attrs
    } else if let content = node["content"] as? [[String: Any]] {
        node["content"] = try content.map { try mapImages($0, transform) }
    }
    return node
}

// Embedded images are saved once each, in files named after their contents. Everywhere else, including
// in memory and on the sync server, a note contains its images.
private struct ImageFolder {
    static let scheme = "girok-image:"
    private static let types: Set = ["png", "jpeg", "gif", "webp", "avif", "bmp"]
    private let url: URL

    init(in folder: URL) { url = folder.appendingPathComponent("images", isDirectory: true) }

    func store(_ src: String) throws -> String {
        guard src.hasPrefix("data:image/"), let comma = src.firstIndex(of: ",") else { return src }
        let header = src[..<comma]
        let type = String(header.dropFirst("data:image/".count).prefix { $0 != ";" })
        guard Self.types.contains(type), header == "data:image/\(type);base64" else { return src }
        let name = SHA256.hash(data: Data(src.utf8)).map { String(format: "%02x", $0) }.joined() + "." + type
        let file = url.appendingPathComponent(name)
        if !FileManager.default.fileExists(atPath: file.path) {
            let encoded = String(src[src.index(after: comma)...])
            // Sync compares notes by their text, so an image that wouldn't read back the same stays in the note.
            guard let data = Data(base64Encoded: encoded), data.base64EncodedString() == encoded else { return src }
            try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
            try data.write(to: file, options: .atomic)
        }
        return Self.scheme + name
    }

    // The name of the file that a saved address refers to, if any.
    static func name(_ src: String) throws -> String? {
        guard src.hasPrefix(scheme) else { return nil }
        let name = String(src.dropFirst(scheme.count))
        guard !name.contains("/"), types.contains((name as NSString).pathExtension) else {
            throw CocoaError(.fileReadCorruptFile)
        }
        return name
    }

    func read(_ name: String) throws -> String {
        let data = try Data(contentsOf: url.appendingPathComponent(name))
        return "data:image/\((name as NSString).pathExtension);base64," + data.base64EncodedString()
    }

    func removeAll(except used: Set<String>) {
        let files = (try? FileManager.default.contentsOfDirectory(
            at: url, includingPropertiesForKeys: [.contentModificationDateKey])) ?? []
        for file in files where !used.contains(file.lastPathComponent) {
            // Another running copy of Girok may have written a recent one for a note it's about to save.
            guard let saved = try? file.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate,
                  saved < .now.addingTimeInterval(-86_400) else { continue }
            try? FileManager.default.removeItem(at: file)
        }
    }
}

private final class NoteStorage: NSObject {
    private let queue = DispatchQueue(label: "com.girok.app.notes")

    override init() {
        super.init()
        NotificationCenter.default.addObserver(self, selector: #selector(finishPendingWrites),
                                               name: willTerminate, object: nil)
    }

    @objc private func finishPendingWrites() { queue.sync {} }

    func finish(completion: @escaping @MainActor () -> Void) {
        queue.async { DispatchQueue.main.async { completion() } }
    }

    private func perform<T>(_ action: @escaping (URL) throws -> T,
                            completion: @escaping (Result<T, Error>) -> Void) {
        queue.async {
            let result = Result {
                let files = FileManager.default
                let folder: URL
                if let xdg = ProcessInfo.processInfo.environment["XDG_DATA_HOME"], xdg.hasPrefix("/") {
                    folder = URL(fileURLWithPath: xdg).appendingPathComponent("girok", isDirectory: true)
                } else {
                    folder = try files.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                           appropriateFor: nil, create: true).appendingPathComponent("Girok", isDirectory: true)
                }
                try files.createDirectory(at: folder, withIntermediateDirectories: true)
                return try action(folder)
            }
            DispatchQueue.main.async { completion(result) }
        }
    }

    // Not named .json, because every .json file here is a note.
    private static let syncFile = "sync.state"

    func load(completion: @escaping (Result<([Note], SyncState), Error>) -> Void) {
        perform({ folder in
            let stateURL = folder.appendingPathComponent(Self.syncFile)
            // Losing this file is harmless: the next sync compares every note again.
            let state = (try? JSONDecoder().decode(SyncState.self, from: Data(contentsOf: stateURL))) ?? SyncState()
            let urls = try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
            let images = ImageFolder(in: folder)
            var used: Set<String> = []
            let notes = try urls.filter { $0.pathExtension == "json" }.map { url in
                let value = try JSONSerialization.jsonObject(with: Data(contentsOf: url))
                guard let record = value as? [String: Any], var note = Note(record: record),
                      note.id == url.deletingPathExtension().lastPathComponent else {
                    throw CocoaError(.fileReadCorruptFile)
                }
                note.doc = try mapImages(note.doc) { src in
                    guard let name = try ImageFolder.name(src) else { return src }
                    used.insert(name)
                    // Without its image a note still opens, and keeps the address in case the file comes back.
                    return (try? images.read(name)) ?? src
                }
                return note
            }
            images.removeAll(except: used)
            return (notes, state)
        }, completion: completion)
    }

    func save(_ state: SyncState) {
        perform({ folder in
            try JSONEncoder().encode(state).write(to: folder.appendingPathComponent(Self.syncFile), options: .atomic)
        }, completion: { _ in })
    }

    func save(_ note: Note, completion: @escaping (Result<Void, Error>) -> Void) {
        perform({ folder in
            var note = note
            note.doc = try mapImages(note.doc, ImageFolder(in: folder).store)
            let data = try JSONSerialization.data(withJSONObject: note.record)
            try data.write(to: folder.appendingPathComponent(note.id + ".json"), options: .atomic)
        }, completion: completion)
    }

    func trash(_ note: Note, completion: @escaping (Result<Void, Error>) -> Void) {
        perform({ folder in
            let url = folder.appendingPathComponent(note.id + ".json")
            if FileManager.default.fileExists(atPath: url.path) {
                #if os(macOS)
                // Put the images back, so the file in the Trash is complete.
                try JSONSerialization.data(withJSONObject: note.record).write(to: url, options: .atomic)
                try FileManager.default.trashItem(at: url, resultingItemURL: nil)
                #else
                try FileManager.default.removeItem(at: url)
                #endif
            }
        }, completion: completion)
    }
}

struct NoteTag: Decodable, Identifiable {
    let key: String
    let name: String
    var id: String { key }
}

struct NoteSummary: Decodable {
    let id: String
    let title: String
    let preview: String
    let tags: [NoteTag]

    init(id: String, title: String = "", preview: String = "", tags: [NoteTag] = []) {
        self.id = id
        self.title = title
        self.preview = preview
        self.tags = tags
    }
}

struct Note: Identifiable {
    private static let iso = Date.ISO8601FormatStyle(includingFractionalSeconds: true)

    let id: String
    var modified: Date
    var pinned: Bool
    var doc: [String: Any]
    var foldedHeadings: [Int]
    var summary: NoteSummary
    var version = 0
    var timestamp: String { modified.formatted(Self.iso) }
    // The file of one of its images couldn't be read.
    var lacksImage: Bool {
        var lacks = false
        _ = mapImages(doc) { src in
            if src.hasPrefix(ImageFolder.scheme) { lacks = true }
            return src
        }
        return lacks
    }

    var record: [String: Any] {
        ["id": id, "modified": timestamp, "pinned": pinned, "doc": doc, "foldedHeadings": foldedHeadings]
    }

    init(copying source: Note? = nil) {
        id = UUID().uuidString.lowercased()
        modified = .now
        pinned = false
        doc = source?.doc ?? ["type": "doc", "content": [["type": "title"]]]
        foldedHeadings = source?.foldedHeadings ?? []
        summary = NoteSummary(id: id, title: source?.summary.title ?? "",
                              preview: source?.summary.preview ?? "", tags: source?.summary.tags ?? [])
    }

    init?(record: [String: Any]) {
        guard let id = record["id"] as? String, UUID(uuidString: id) != nil,
              let modified = record["modified"] as? String, let date = Self.date(modified),
              let pinned = record["pinned"] as? NSNumber, CFGetTypeID(pinned) == CFBooleanGetTypeID(),
              let doc = record["doc"] as? [String: Any],
              let foldedHeadings = record["foldedHeadings"] as? [Int] else { return nil }
        self.id = id
        self.modified = date
        self.pinned = pinned.boolValue
        self.doc = doc
        self.foldedHeadings = foldedHeadings
        summary = NoteSummary(id: id)
    }

    static func date(_ value: String) -> Date? {
        try? iso.parse(value)
    }
}

enum TagFilter: String {
    case include, exclude
}

struct NoteGroup: Identifiable {
    let id: String
    var notes: [Note]
}

@MainActor
final class NoteLibrary: ObservableObject {
    let editor = EditorHost()
    let sync = NoteSync()
    private let storage = NoteStorage()
    @Published private var notes: [String: Note] = [:]
    @Published private(set) var selected: String?
    @Published private(set) var filters: [String: TagFilter] = [:]
    @Published private(set) var collapsed: Set<String> = []
    @Published private(set) var ready = false
    @Published private(set) var loadError: String?
    @Published var deleteError: String?
    @Published private(set) var failedSaves: Set<String> = []
    @Published private(set) var today = Date.now
    private var draft: String?
    private var deleting: Set<String> = []
    private var recent: [String] = []
    private var historyIndex = -1
    // Images the editor has sent, by the names it uses for them.
    private var editorImages: [String: String] = [:]

    init() {
        editor.onReady = { [weak self] in self?.loadNotes() }
        editor.onFailure = { [weak self] error in self?.showLoadError(error) }
        editor.onRestart = { [weak self] in self?.reload() }
        editor.onEdit = { [weak self] in self?.update(from: $0) }
        editor.load()
    }

    func reload() {
        ready = false
        loadError = nil
        editor.load()
    }

    func updateToday() { today = .now }

    private func showLoadError(_ error: Error) {
        ready = false
        loadError = error.localizedDescription
    }

    private func loadNotes() {
        loadError = nil
        // The native library survives a WebKit process restart, including edits awaiting a save.
        if let selected, notes[selected] != nil {
            ready = true
            select(selected, fromHistory: true, focusEditor: true)
            return
        }
        storage.load { [weak self] result in
            guard let self else { return }
            switch result {
            case .failure(let error):
                showLoadError(error)
            case .success(let (saved, syncState)):
                let records = saved.map { ["id": $0.id, "doc": $0.doc] as [String: Any] }
                editor.call("return window.girokEditor.inspect(records)", arguments: ["records": records]) { [weak self] result in
                    guard let self else { return }
                    do {
                        let summaries = try decode([NoteSummary].self, from: result.get())
                        notes = Dictionary(uniqueKeysWithValues: zip(saved, summaries).map { note, summary in
                            var note = note
                            note.summary = summary
                            return (note.id, note)
                        })
                        ready = true
                        if let first = sorted.first {
                            select(first.id, focusEditor: true)
                        } else {
                            create()
                        }
                        sync.start(host: self, state: syncState)
                    } catch {
                        showLoadError(error)
                    }
                }
            }
        }
    }

    private func decode<Value: Decodable>(_ type: Value.Type, from json: Any) throws -> Value {
        try JSONDecoder().decode(type, from: JSONSerialization.data(withJSONObject: json))
    }

    private var sorted: [Note] {
        notes.values.sorted {
            if $0.pinned != $1.pinned { return $0.pinned }
            if $0.modified != $1.modified { return $0.modified > $1.modified }
            return $0.id < $1.id
        }
    }

    var tags: [NoteTag] {
        var tags: [String: NoteTag] = [:]
        for note in sorted {
            for tag in note.summary.tags where tags[tag.key] == nil { tags[tag.key] = tag }
        }
        return tags.values.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }

    private func otherTags(than id: String?) -> [String] {
        notes.values.filter { $0.id != id }.flatMap { $0.summary.tags.map(\.name) }
    }

    private func matches(_ note: Note) -> Bool {
        let keys = Set(note.summary.tags.map(\.key))
        return filters.allSatisfy { keys.contains($0.key) == ($0.value == .include) }
    }

    private func groupName(for note: Note) -> String {
        if note.pinned { return "Pinned" }
        let calendar = Calendar.current
        let date = calendar.startOfDay(for: note.modified)
        let now = calendar.startOfDay(for: today)
        let days = calendar.dateComponents([.day], from: date, to: now).day ?? 0
        if days <= 0 { return "Today" }
        if days == 1 { return "Yesterday" }
        if days <= 7 { return "Previous 7 Days" }
        if days <= 30 { return "Previous 30 Days" }
        if calendar.isDate(date, equalTo: now, toGranularity: .year) {
            return date.formatted(.dateTime.month(.wide))
        }
        return date.formatted(.dateTime.year())
    }

    var groups: [NoteGroup] {
        var groups: [NoteGroup] = []
        for note in sorted where matches(note) {
            #if os(iOS)
            // The list is a separate screen on a phone, where an untouched draft would look like a saved note.
            if note.id == draft { continue }
            #endif
            let group = groupName(for: note)
            if groups.last?.id == group {
                groups[groups.count - 1].notes.append(note)
            } else {
                groups.append(NoteGroup(id: group, notes: [note]))
            }
        }
        return groups
    }

    func setExpanded(_ expanded: Bool, section: String) {
        if expanded { collapsed.remove(section) }
        else { collapsed.insert(section) }
    }

    func cycleFilter(for tag: NoteTag) {
        let filter: TagFilter?
        switch filters[tag.id] {
        case nil: filter = .include
        case .include: filter = .exclude
        case .exclude: filter = nil
        }
        filters[tag.id] = filter
        finishEditing { [weak self] in
            guard let self, filters[tag.id] == filter else { return }
            if let selected, let current = notes[selected], !matches(current),
               let next = sorted.first(where: matches) {
                select(next.id)
            }
        }
    }

    func clearFilters() { filters = [:] }

    private func pruneFilters() {
        guard !filters.isEmpty else { return }
        let available = Set(notes.values.flatMap { $0.summary.tags.map(\.key) })
        if !Set(filters.keys).isSubset(of: available) {
            filters = filters.filter { available.contains($0.key) }
        }
    }

    func select(_ id: String, fromHistory: Bool = false, focusEditor: Bool = false) {
        guard ready, let note = notes[id] else { return }
        let departingDraft = selected == draft && selected != id ? draft : nil
        if selected != id {
            selected = id
            if !fromHistory {
                recent = Array(recent.prefix(historyIndex + 1))
                recent.append(id)
                historyIndex = recent.count - 1
            }
        }
        #if os(macOS)
        if focusEditor { editor.webView.window?.makeFirstResponder(editor.webView) }
        #else
        // Focus raises the on-screen keyboard, which is only welcome in a new note.
        let focusEditor = focusEditor && id == draft
        if !focusEditor { editor.wantsFocus = false }
        #endif
        editor.call("window.girokEditor.open(id, doc, foldedHeadings, modified, tags, focus)", arguments: [
            "id": id, "doc": note.doc, "foldedHeadings": note.foldedHeadings, "modified": note.timestamp,
            "tags": otherTags(than: id), "focus": focusEditor,
        ]) { [weak self] result in
            guard let self else { return }
            #if os(iOS)
            if focusEditor, selected == id { editor.focus() }
            #endif
            if case .failure(let error) = result {
                showLoadError(error)
            } else if let departingDraft, draft == departingDraft, selected != departingDraft {
                remove(departingDraft)
            }
        }
    }

    func create() {
        guard ready else { return }
        clearFilters()
        collapsed.remove("Today")
        if let draft { select(draft, focusEditor: true); return }
        let note = Note()
        notes[note.id] = note
        draft = note.id
        select(note.id, focusEditor: true)
    }

    func duplicate(_ id: String) {
        guard ready, notes[id] != nil, !deleting.contains(id) else { return }
        editor.call("return window.girokEditor.snapshot(id)", arguments: ["id": id]) { [weak self] result in
            guard let self, var source = notes[id], !deleting.contains(id) else { return }
            do {
                let value = try result.get()
                if let snapshot = value as? [String: Any] {
                    guard let doc = snapshot["doc"] as? [String: Any],
                          let foldedHeadings = snapshot["foldedHeadings"] as? [Int],
                          let summary = snapshot["summary"] else {
                        throw CocoaError(.fileReadCorruptFile)
                    }
                    source.doc = doc
                    source.foldedHeadings = foldedHeadings
                    source.summary = try decode(NoteSummary.self, from: summary)
                }
            } catch {
                showLoadError(error)
                return
            }
            let copy = Note(copying: source)
            if !matches(copy) { clearFilters() }
            collapsed.remove("Today")
            persist(copy)
            select(copy.id, focusEditor: true)
        }
    }

    func navigateHistory(_ direction: Int) {
        var index = historyIndex + direction
        while recent.indices.contains(index) {
            let id = recent[index]
            if id != selected, notes[id] != nil {
                historyIndex = index
                select(id, fromHistory: true, focusEditor: true)
                return
            }
            index += direction
        }
    }

    func navigateSidebar(_ direction: Int) {
        let notes = sorted
        guard let current = notes.firstIndex(where: { $0.id == selected }) else { return }
        var index = current + direction
        while notes.indices.contains(index) {
            let note = notes[index]
            if matches(note), !collapsed.contains(groupName(for: note)) {
                select(note.id, focusEditor: true)
                return
            }
            index += direction
        }
    }

    private func update(from edit: [String: Any]) {
        var metadata = edit
        let images = metadata.removeValue(forKey: "images") as? [String: String]
        if let images { editorImages.merge(images) { $1 } }
        guard var doc = metadata.removeValue(forKey: "doc") as? [String: Any],
              let foldedHeadings = metadata.removeValue(forKey: "foldedHeadings") as? [Int],
              let summary = try? decode(NoteSummary.self, from: metadata), var note = notes[summary.id],
              let modified = edit["modified"] as? String, let date = Note.date(modified) else { return }
        if images != nil { doc = mapImages(doc) { editorImages[$0] ?? $0 } }
        note.doc = doc
        note.foldedHeadings = foldedHeadings
        note.summary = summary
        note.modified = date
        persist(note)
        pruneFilters()
    }

    func togglePin(_ id: String) {
        guard var note = notes[id], !deleting.contains(id) else { return }
        note.pinned.toggle()
        persist(note)
    }

    // Edits that the editor was still holding have arrived by the time this completes.
    func finishEditing(completion: @escaping @MainActor () -> Void) {
        editor.call("window.girokEditor?.finishEditing()") { _ in completion() }
    }

    #if os(iOS)
    // iOS may stop the app at any time once it's in the background.
    func saveForBackground() async {
        await withCheckedContinuation { continuation in
            // The user may come back to finish typing a tag, so this only collects the text.
            editor.call("window.girokEditor?.sendEdits()") { [self] _ in storage.finish { continuation.resume() } }
        }
        await sync.finishPass()
        await withCheckedContinuation { continuation in storage.finish { continuation.resume() } }
    }
    #endif

    private func persist(_ value: Note) {
        var note = value
        note.version += 1
        notes[note.id] = note
        if draft == note.id { draft = nil }
        sync.edited()
        store(note)
    }

    private func store(_ note: Note) {
        storage.save(note) { [weak self] result in
            guard let self, notes[note.id]?.version == note.version else { return }
            if case .failure = result { failedSaves.insert(note.id) }
            else { failedSaves.remove(note.id) }
        }
    }

    func retrySaves() {
        for id in failedSaves where !deleting.contains(id) {
            if let note = notes[id] { persist(note) }
        }
    }

    func trash(_ id: String) {
        guard notes[id] != nil, !deleting.contains(id) else { return }
        if draft == id { remove(id); return }
        deleting.insert(id)
        finishEditing { [weak self] in
            guard let self else { return }
            guard let note = notes[id] else { deleting.remove(id); return }
            storage.trash(note) { [weak self] result in
                guard let self else { return }
                deleting.remove(id)
                if case .failure(let error) = result {
                    deleteError = error.localizedDescription
                } else if notes[id]?.version == note.version {
                    remove(id)
                    sync.deleted(id)
                }
            }
        }
    }

    private func remove(_ id: String) {
        notes.removeValue(forKey: id)
        failedSaves.remove(id)
        if draft == id { draft = nil }
        pruneFilters()
        editor.call("window.girokEditor.discard(id, tags)", arguments: ["id": id, "tags": otherTags(than: selected)])
        if selected == id {
            if let next = sorted.first(where: matches) ?? sorted.first { select(next.id, focusEditor: true) }
            else { create() }
        }
    }
}

extension NoteLibrary: SyncHost {
    var syncableNotes: [Note] { notes.values.filter { $0.id != draft } }

    func note(_ id: String) -> Note? { notes[id] }

    func saveSyncState(_ state: SyncState) { storage.save(state) }

    func inspect(_ record: [String: Any]) async throws -> Note {
        guard var note = Note(record: record) else { throw CocoaError(.fileReadCorruptFile) }
        let value: Any = try await withCheckedThrowingContinuation { continuation in
            editor.call("return window.girokEditor.inspect(records)",
                        arguments: ["records": [["id": note.id, "doc": note.doc] as [String: Any]]]) {
                continuation.resume(with: $0)
            }
        }
        guard let summary = try decode([NoteSummary].self, from: value).first else {
            throw CocoaError(.fileReadCorruptFile)
        }
        note.summary = summary
        return note
    }

    // The editor may hold edits that haven't arrived here yet, so it has the last word on whether a note can be
    // replaced. Its answer is handled directly in the callback, before any edit made after it.
    private func whenReplaceable(_ current: Note, with note: Note?, _ action: @escaping @MainActor () -> Void) async -> Bool {
        await withCheckedContinuation { continuation in
            editor.call("return window.girokEditor.replace(id, expected, doc, foldedHeadings, modified)", arguments: [
                "id": current.id, "expected": current.timestamp, "doc": note?.doc as Any? ?? NSNull(),
                "foldedHeadings": note?.foldedHeadings ?? [], "modified": note?.timestamp ?? "",
            ]) { [weak self] result in
                guard let self, case .success(let value) = result, value as? Bool == true,
                      !deleting.contains(current.id), notes[current.id]?.version == current.version else {
                    continuation.resume(returning: false)
                    return
                }
                action()
                continuation.resume(returning: true)
            }
        }
    }

    func receive(_ note: Note, replacing current: Note?, state: @escaping @MainActor () -> SyncState) async -> Bool {
        let commit = { @MainActor [self] in
            var note = note
            note.version = (notes[note.id]?.version ?? 0) + 1
            notes[note.id] = note
            store(note)
            storage.save(state())
            pruneFilters()
        }
        if let current { return await whenReplaceable(current, with: note, commit) }
        // It may have been deleted and restored here while the download was running.
        guard notes[note.id] == nil else { return false }
        commit()
        return true
    }

    func drop(_ note: Note, state: @escaping @MainActor () -> SyncState) async -> Bool {
        await whenReplaceable(note, with: nil) { [self] in
            storage.trash(note) { _ in }
            storage.save(state())
            remove(note.id)
        }
    }
}
