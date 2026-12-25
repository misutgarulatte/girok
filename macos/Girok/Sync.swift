import CryptoKit
import Foundation
import Security

func sha256(_ data: Data) -> String {
    SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
}

// What this device last agreed on with the server. A note that no longer matches has local edits.
struct SyncEntry: Codable {
    var rev = 0
    var doc = ""
    var folds: [Int] = []
    var pinned = false
    // Writes whose reply hasn't arrived. The server may have accepted them, so finding one there isn't a conflict.
    var sent: [String] = []
    // Without this mark, a missing file isn't taken for a deletion.
    var deleted = false
}

struct SyncState: Codable {
    var server = ""
    // The database behind the server.
    var library: String?
    var cursor = 0
    var entries: [String: SyncEntry] = [:]
}

struct SyncAccount: Equatable {
    let server: URL
    let key: String

    // Plain HTTP would expose the key and the notes, except to a server on this Mac.
    init?(address: String, key: String) {
        var address = address.trimmingCharacters(in: .whitespacesAndNewlines)
        if !address.contains("://") { address = "https://" + address }
        guard let parts = URLComponents(string: address), let host = parts.host, !host.isEmpty,
              parts.scheme == "https" || (parts.scheme == "http" && host == "localhost") else { return nil }
        var origin = URLComponents()
        origin.scheme = parts.scheme
        origin.host = host
        origin.port = parts.port
        let key = key.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let server = origin.url, !key.isEmpty else { return nil }
        self.server = server
        self.key = key
    }

    // What the Mac shows as a code and the iPhone app scans.
    var pairingLink: String {
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        return server.absoluteString + "/#key=" + (key.addingPercentEncoding(withAllowedCharacters: allowed) ?? "")
    }

    // Reads back what pairingLink wrote.
    init?(pairingLink: String) {
        let parts = pairingLink.trimmingCharacters(in: .whitespacesAndNewlines).components(separatedBy: "#key=")
        guard parts.count == 2, let key = parts[1].removingPercentEncoding else { return nil }
        self.init(address: parts[0], key: key)
    }

    private static let addressKey = "syncServer"
    private static let query: [CFString: Any] = [kSecClass: kSecClassGenericPassword, kSecAttrService: "com.girok.app.sync"]

    static func saved() -> SyncAccount? {
        #if DEBUG
        let environment = ProcessInfo.processInfo.environment
        if let server = environment["GIROK_SYNC_SERVER"], let key = environment["GIROK_SYNC_KEY"] {
            return SyncAccount(address: server, key: key)
        }
        #endif
        guard let address = UserDefaults.standard.string(forKey: addressKey) else { return nil }
        var item: CFTypeRef?
        guard SecItemCopyMatching(query.merging([kSecReturnData: true]) { $1 } as CFDictionary, &item) == errSecSuccess,
              let data = item as? Data else { return nil }
        return SyncAccount(address: address, key: String(decoding: data, as: UTF8.self))
    }

    func save() throws {
        SecItemDelete(Self.query as CFDictionary)
        let status = SecItemAdd(Self.query.merging([kSecValueData: Data(key.utf8)]) { $1 } as CFDictionary, nil)
        guard status == errSecSuccess else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
        UserDefaults.standard.set(server.absoluteString, forKey: Self.addressKey)
    }

    static func forget() {
        SecItemDelete(query as CFDictionary)
        UserDefaults.standard.removeObject(forKey: addressKey)
    }
}

private struct SyncFailure: LocalizedError {
    let message: String
    // Unless it concerns a single note, there's no point in trying the others.
    var oneNote = false
    var errorDescription: String? { message }
}

private struct Change: Decodable {
    let id: String
    let rev: Int
    let token: String
    let deleted: Bool
}

// What sync needs from the note library. The tests put a simpler one in its place.
@MainActor
protocol SyncHost: AnyObject {
    // Leaves out an untouched draft.
    var syncableNotes: [Note] { get }
    func note(_ id: String) -> Note?
    // Checks a downloaded note and fills in its summary.
    func inspect(_ record: [String: Any]) async throws -> Note
    // Both return false when the note is being edited and has to wait.
    func receive(_ note: Note, replacing current: Note?, state: @escaping @MainActor () -> SyncState) async -> Bool
    func drop(_ note: Note, state: @escaping @MainActor () -> SyncState) async -> Bool
    func saveSyncState(_ state: SyncState)
}

@MainActor
final class NoteSync: ObservableObject {
    enum Status: Equatable {
        case off, syncing, upToDate(Date), failed(String)
    }

    @Published private(set) var status = Status.off
    @Published private(set) var account: SyncAccount?
    private weak var host: SyncHost?
    private var state = SyncState()
    private var timer: Task<Void, Never>?
    private var due = Date.distantFuture
    private var running = false
    private var again = false
    private var docHashes: [String: (version: Int, hash: String)] = [:]
    private let session: URLSession

    private static let maxNoteBytes = 25 * 1024 * 1024
    private static let editDelay = 2.0
    private static let pollDelay = 30.0

    init(configuration: URLSessionConfiguration = .ephemeral) {
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.timeoutIntervalForRequest = 60
        session = URLSession(configuration: configuration)
    }

    func start(host: SyncHost, state: SyncState, account: SyncAccount? = .saved()) {
        self.host = host
        self.state = state
        for (id, entry) in state.entries where host.note(id) == nil && !entry.deleted {
            // The file disappeared without being deleted in the app, so fetch it again.
            self.state.entries[id] = nil
            self.state.cursor = 0
        }
        self.account = account
        syncNow()
    }

    // Returns what went wrong, if anything.
    func connect(_ account: SyncAccount?, invalid: String = "Enter an address that starts with https://.") -> String? {
        guard let account else { return invalid }
        do { try account.save() } catch { return error.localizedDescription }
        self.account = account
        syncNow()
        return nil
    }

    func disconnect() {
        SyncAccount.forget()
        account = nil
        status = .off
        timer?.cancel()
        due = .distantFuture
    }

    func edited() { schedule(after: Self.editDelay) }

    func deleted(_ id: String) {
        guard state.entries[id] != nil else { return }
        state.entries[id]?.deleted = true
        save()
        edited()
    }

    private func save() { host?.saveSyncState(state) }

    private func schedule(after delay: TimeInterval) {
        guard account != nil, Date.now.addingTimeInterval(delay) < due else { return }
        timer?.cancel()
        due = .now.addingTimeInterval(delay)
        timer = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
            if !Task.isCancelled { self?.syncNow() }
        }
    }

    func syncNow() {
        timer?.cancel()
        due = .distantFuture
        guard let account, let host else { return }
        if running { again = true; return }
        running = true
        again = false
        if case .upToDate = status {} else { status = .syncing }
        Task {
            var settled = true
            var result: Status
            do {
                settled = try await pass(account, host)
                result = .upToDate(.now)
            } catch {
                result = .failed(error.localizedDescription)
            }
            running = false
            if self.account == account { status = result }
            schedule(after: again || !settled ? Self.editDelay : Self.pollDelay)
        }
    }

    // Sends what's waiting, for example before iOS suspends the app.
    func finishPass() async {
        // A pass that's already running may have gone past the latest edit.
        await passEnded()
        guard account != nil, !Task.isCancelled else { return }
        syncNow()
        await passEnded()
    }

    private func passEnded() async {
        while running, !Task.isCancelled { try? await Task.sleep(nanoseconds: 20_000_000) }
    }

    // MARK: - One pass

    private func hash(_ doc: [String: Any]) throws -> String {
        let data = try JSONSerialization.data(withJSONObject: doc, options: .sortedKeys)
        return sha256(data)
    }

    private func hash(_ note: Note) throws -> String {
        if let known = docHashes[note.id], known.version == note.version { return known.hash }
        let value = try hash(note.doc)
        docHashes[note.id] = (note.version, value)
        return value
    }

    private func agreed(_ note: Note, doc: String, rev: Int) -> SyncEntry {
        SyncEntry(rev: rev, doc: doc, folds: note.foldedHeadings, pinned: note.pinned)
    }

    private func changed(_ note: Note, since entry: SyncEntry?) throws -> Bool {
        guard let entry else { return true }
        return try note.pinned != entry.pinned || note.foldedHeadings != entry.folds || hash(note) != entry.doc
    }

    private func call(_ account: SyncAccount, _ path: String, method: String = "GET", body: Data? = nil,
                      accept: Set<Int>) async throws -> (Data, HTTPURLResponse) {
        guard let url = URL(string: account.server.absoluteString + path) else { throw URLError(.badURL) }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.httpBody = body
        request.setValue("Bearer " + account.key, forHTTPHeaderField: "Authorization")
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch {
            throw SyncFailure(message: "The sync server can’t be reached.")
        }
        guard let response = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        if accept.contains(response.statusCode) { return (data, response) }
        throw SyncFailure(message: response.statusCode == 401 ? "The sync key is wrong."
            : "The sync server had a problem (\(response.statusCode)).")
    }

    private func pass(_ account: SyncAccount, _ host: SyncHost) async throws -> Bool {
        if state.server != account.server.absoluteString {
            // Revisions from another server mean nothing here. Deletions made there stay there.
            state = SyncState(server: account.server.absoluteString)
            save()
        }
        var failure: Error?
        var settled = true
        func attempt(_ action: () async throws -> Bool) async throws {
            do {
                if try await !action() { settled = false }
            } catch {
                failure = failure ?? error
                settled = false
                // One unreadable or oversized note shouldn't hold back the rest.
                if let error = error as? SyncFailure, !error.oneNote { throw error }
            }
        }

        var (data, response) = try await call(account, "/api/changes?since=\(state.cursor)", accept: [200])
        let library = response.value(forHTTPHeaderField: "x-library-id")
        let newest = Int(response.value(forHTTPHeaderField: "x-library-rev") ?? "")
        if library.map({ $0 != state.library ?? $0 }) == true || newest.map({ $0 < state.cursor }) == true {
            // The database was reset or restored from a backup, so what was agreed on no longer holds.
            state = SyncState(server: state.server)
            (data, _) = try await call(account, "/api/changes?since=0", accept: [200])
        }
        if let library, state.library != library {
            state.library = library
            save()
        }
        let changes = try JSONDecoder().decode([Change].self, from: data)
        for change in changes { try await attempt { try await reconcile(change, account, host) } }
        if settled, let last = changes.last {
            state.cursor = last.rev
            save()
        }

        for id in host.syncableNotes.map(\.id) {
            // Comparing a note with many images takes a moment, so let the app respond in between.
            await Task.yield()
            try await attempt {
                guard let note = host.note(id), try changed(note, since: state.entries[id]) else { return true }
                let title = note.summary.displayTitle
                // The server may still have the whole note.
                guard !note.lacksImage else {
                    throw SyncFailure(message: "“\(title)” is missing an image. Replace or delete the image to sync the note.",
                                      oneNote: true)
                }
                let body = try JSONSerialization.data(withJSONObject: note.record)
                guard body.count <= Self.maxNoteBytes else {
                    throw SyncFailure(message: "“\(title)” is too large to sync.", oneNote: true)
                }
                return try await publish(id, note: note, body: body, account, host)
            }
        }
        for id in state.entries.keys where host.note(id) == nil {
            try await attempt { try await publish(id, note: nil, body: nil, account, host) }
        }
        if let failure { throw failure }
        return settled
    }

    // Returns false when the change has to wait for a later pass.
    private func reconcile(_ change: Change, _ account: SyncAccount, _ host: SyncHost) async throws -> Bool {
        let id = change.id
        // Version numbers start over when a note comes back.
        if host.note(id) == nil { docHashes[id] = nil }
        if let entry = state.entries[id] {
            if entry.rev >= change.rev { return true }
            if entry.sent.contains(change.token) {
                if change.deleted {
                    state.entries[id] = nil
                } else {
                    // Which edit was accepted isn't recorded, so upload the current one again on top of it.
                    state.entries[id]?.rev = change.rev
                    state.entries[id]?.doc = ""
                    state.entries[id]?.sent = []
                }
                save()
                return true
            }
        }
        if change.deleted {
            if let local = host.note(id) {
                if let entry = state.entries[id], try !changed(local, since: entry) {
                    return await host.drop(local) { [self] in
                        state.entries[id] = nil
                        return state
                    }
                }
                // Unsent edits outlive a deletion made elsewhere.
                state.entries[id] = SyncEntry(rev: change.rev)
            } else {
                state.entries[id] = nil
            }
            save()
            return true
        }

        let (data, response) = try await call(account, "/api/notes/" + id, accept: [200, 404, 410])
        // It was deleted after the list was made. The deletion is in the next list.
        if response.statusCode == 404 { return true }
        if response.statusCode == 410 {
            // The server lost the text. A device that has the note uploads it again.
            if host.note(id) != nil {
                state.entries[id] = SyncEntry(rev: change.rev)
                save()
            }
            return true
        }
        guard let rev = Int(response.value(forHTTPHeaderField: "x-note-rev") ?? ""),
              let record = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let remote = try? await host.inspect(record), remote.id == id else {
            throw SyncFailure(message: "A synced note can’t be read. This copy of Girok may need an update.", oneNote: true)
        }
        let remoteDoc = try hash(remote.doc)
        let latest = agreed(remote, doc: remoteDoc, rev: rev)
        let commit: @MainActor () -> SyncState = { [self] in
            state.entries[id] = latest
            return state
        }

        let entry = state.entries[id]
        guard let local = host.note(id), try changed(local, since: entry) else {
            return await host.receive(remote, replacing: host.note(id), state: commit)
        }
        let localDoc = try hash(local)
        let pinned = local.pinned == entry?.pinned ? remote.pinned : local.pinned
        if localDoc == entry?.doc, localDoc != remoteDoc {
            var merged = remote
            merged.pinned = pinned
            return await host.receive(merged, replacing: local, state: commit)
        }
        if localDoc != remoteDoc, remoteDoc != entry?.doc {
            // Both sides changed the text. Keep the other version as a note of its own.
            var copied = remote.record
            var doc = remote.doc
            var content = doc["content"] as? [[String: Any]] ?? []
            guard !content.isEmpty else { throw CocoaError(.fileReadCorruptFile) }
            var title = content[0]["content"] as? [[String: Any]] ?? []
            // ProseMirror expects neighboring text with the same marks to be one node.
            if let last = title.last, last["marks"] == nil, let text = last["text"] as? String {
                title[title.count - 1]["text"] = text + " (conflicted copy)"
            } else {
                title.append(["type": "text", "text": " (conflicted copy)"])
            }
            content[0]["content"] = title
            doc["content"] = content
            copied["doc"] = doc
            copied["id"] = UUID().uuidString.lowercased()
            let copy = try await host.inspect(copied)
            guard await host.receive(copy, replacing: nil, state: { [self] in state }) else { return false }
        }
        // The local text stays, including anything typed in the meantime. The next upload builds on this revision.
        if var current = host.note(id), current.pinned != pinned, current.pinned == local.pinned {
            current.pinned = pinned
            return await host.receive(current, replacing: host.note(id), state: commit)
        }
        _ = commit()
        save()
        return true
    }

    private func publish(_ id: String, note: Note?, body: Data?, _ account: SyncAccount, _ host: SyncHost) async throws -> Bool {
        let token = UUID().uuidString.lowercased()
        var before = state.entries[id] ?? SyncEntry()
        before.sent.append(token)
        state.entries[id] = before
        save()
        let (data, response) = try await call(account, "/api/notes/\(id)?base=\(before.rev)&token=\(token)",
                                              method: note == nil ? "DELETE" : "PUT", body: body, accept: [200, 409])
        if response.statusCode == 200 {
            struct Written: Decodable { let rev: Int }
            if let note {
                var entry = agreed(note, doc: try hash(note), rev: try JSONDecoder().decode(Written.self, from: data).rev)
                entry.deleted = host.note(id) == nil
                state.entries[id] = entry
            } else if host.note(id) == nil {
                state.entries[id] = nil
            }
            save()
            return true
        }
        if let change = try JSONDecoder().decode(Change?.self, from: data) {
            _ = try await reconcile(change, account, host)
        } else {
            // The server has no such note, for example because it was reset. Offer it as a new one.
            state.entries[id] = SyncEntry(deleted: host.note(id) == nil)
            save()
        }
        return false
    }
}
