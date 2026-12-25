import Foundation

// Follows the rules of server/worker.ts, which has tests of its own.
final class FakeServer: URLProtocol {
    // A note without contents, but not deleted, comes from a restored backup.
    struct Stored { var rev: Int; var token: String; var record: [String: Any]?; var deleted = false }
    typealias Backup = (notes: [String: Stored], rev: Int)

    // Requests arrive on a thread of URLSession's.
    private static let lock = NSLock()
    private static var stored: [String: Stored] = [:]
    private static var lastRev = 0
    // A server without the second migration doesn't have one.
    private static var library: String?
    private static var log: [String] = []
    private static var losesReplies = false
    private static var currentKey = ""
    static var key: String { locked { currentKey } }

    private static func locked<T>(_ action: () -> T) -> T {
        lock.lock()
        defer { lock.unlock() }
        return action()
    }

    // Devices from earlier tests go on polling. With a new key, the server turns them away.
    static func startTest() {
        locked { currentKey = UUID().uuidString }
        reset()
    }

    static func reset(identified: Bool = true) {
        locked {
            stored = [:]
            lastRev = 0
            log = []
            losesReplies = false
            library = identified ? UUID().uuidString : nil
        }
    }

    static func identify() { locked { library = UUID().uuidString } }
    static func backUp() -> Backup { locked { (stored, lastRev) } }
    // Brings back the list of notes, but not the contents that were replaced or deleted since.
    static func restore(_ backup: Backup) {
        locked {
            let contents = Set(stored.values.filter { $0.record != nil }.map(\.token))
            stored = backup.notes.mapValues { note in
                var note = note
                if !contents.contains(note.token) { note.record = nil }
                return note
            }
            lastRev = backup.rev
        }
    }

    static func record(_ id: String) -> [String: Any]? { locked { stored[id]?.record } }
    static var ids: Set<String> { locked { Set(stored.filter { $0.value.record != nil }.keys) } }
    // The writes since the last call.
    static func takeWrites() -> [String] { locked { defer { log = [] }; return log } }
    // Carries out writes, but the answers never arrive.
    static func loseReplies(_ lose: Bool) { locked { losesReplies = lose } }

    static var configuration: URLSessionConfiguration {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [FakeServer.self]
        return configuration
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        let body = Self.body(of: request)
        guard let (status, headers, data) = Self.locked({ Self.answer(request, body) }) else {
            client?.urlProtocol(self, didFailWithError: URLError(.networkConnectionLost))
            return
        }
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: headers)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: data)
        client?.urlProtocolDidFinishLoading(self)
    }

    private static func body(of request: URLRequest) -> Data {
        guard let stream = request.httpBodyStream else { return request.httpBody ?? Data() }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 65_536)
        while case let count = stream.read(&buffer, maxLength: buffer.count), count > 0 { data.append(buffer, count: count) }
        return data
    }

    private static func answer(_ request: URLRequest, _ body: Data) -> (Int, [String: String], Data)? {
        func json(_ status: Int, _ value: Any) -> (Int, [String: String], Data) {
            (status, [:], try! JSONSerialization.data(withJSONObject: value, options: .fragmentsAllowed))
        }
        func change(_ id: String, _ note: Stored) -> [String: Any] {
            ["id": id, "rev": note.rev, "token": note.token, "deleted": note.deleted]
        }
        guard request.value(forHTTPHeaderField: "Authorization") == "Bearer " + currentKey else { return json(401, [String: Any]()) }
        let url = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)!
        let query = Dictionary(uniqueKeysWithValues: (url.queryItems ?? []).map { ($0.name, $0.value ?? "") })
        if url.path == "/api/changes" {
            let since = Int(query["since"]!)!
            var reply = json(200, stored.filter { $0.value.rev > since }.sorted { $0.value.rev < $1.value.rev }.map(change))
            if let library { reply.1 = ["x-library-id": library, "x-library-rev": String(lastRev)] }
            return reply
        }
        let id = String(url.path.dropFirst("/api/notes/".count))
        if request.httpMethod == "GET" {
            guard let note = stored[id], !note.deleted else { return json(404, [String: Any]()) }
            guard let record = note.record else { return json(410, [String: Any]()) }
            return (200, ["x-note-rev": String(note.rev)], try! JSONSerialization.data(withJSONObject: record))
        }
        guard stored[id]?.rev ?? 0 == Int(query["base"]!)! else {
            return json(409, stored[id].map { change(id, $0) } ?? NSNull())
        }
        let deletes = request.httpMethod == "DELETE"
        if deletes, stored[id] == nil { return json(200, ["rev": 0]) }
        lastRev += 1
        stored[id] = Stored(rev: lastRev, token: query["token"]!,
                            record: deletes ? nil : try! JSONSerialization.jsonObject(with: body) as? [String: Any], deleted: deletes)
        log.append(request.httpMethod! + " " + id)
        return losesReplies ? nil : json(200, ["rev": lastRev])
    }
}

// One device: the real sync code, with a library that keeps its notes in memory.
@MainActor
final class Device: SyncHost {
    private(set) var notes: [String: Note] = [:]
    private(set) var state = SyncState()
    private var sync = NoteSync(configuration: FakeServer.configuration)
    private let account: SyncAccount
    // The editor holds something that a new version would overwrite.
    var editing: String?

    init(key: String = FakeServer.key, server: String = "https://girok.test") {
        account = SyncAccount(address: server, key: key)!
    }

    // Also what happens when the app starts again.
    func start() async {
        sync = NoteSync(configuration: FakeServer.configuration)
        sync.start(host: self, state: state, account: account)
        await sync.finishPass()
    }

    // Goes on until there's nothing left to exchange, as the app does with its timers.
    func syncAll() async {
        for _ in 0..<3 { await sync.finishPass() }
    }

    func syncOnce() async { await sync.finishPass() }

    var problem: String? {
        if case .failed(let message) = sync.status { return message }
        return nil
    }

    @discardableResult
    func write(_ title: String, _ text: String = "", id: String? = nil) -> String {
        var note = id.flatMap { notes[$0] } ?? Note()
        note.doc = Self.doc(title, text)
        put(note)
        return note.id
    }

    func change(_ id: String, _ edit: (inout Note) -> Void) {
        var note = notes[id]!
        edit(&note)
        put(note)
    }

    func delete(_ id: String) {
        notes[id] = nil
        sync.deleted(id)
    }

    // The file went missing without anyone deleting the note.
    func lose(_ id: String) { notes[id] = nil }

    func text(_ id: String) -> String? { notes[id].map { Self.text($0.doc) } }
    var texts: [String] { notes.values.map { Self.text($0.doc) }.sorted() }

    private func put(_ value: Note) {
        var note = value
        note.version += 1
        note.modified = .now
        notes[note.id] = note
    }

    static func doc(_ title: String, _ text: String) -> [String: Any] {
        func content(_ value: String) -> [[String: Any]] { value.isEmpty ? [] : [["type": "text", "text": value]] }
        return ["type": "doc", "content": [["type": "title", "content": content(title)],
                                           ["type": "paragraph", "content": content(text)]]]
    }

    static func text(_ doc: [String: Any]) -> String {
        (doc["content"] as! [[String: Any]]).map { block in
            (block["content"] as? [[String: Any]] ?? []).compactMap { $0["text"] as? String }.joined()
        }.joined(separator: ": ")
    }

    // MARK: - SyncHost

    var syncableNotes: [Note] { Array(notes.values) }
    func note(_ id: String) -> Note? { notes[id] }
    func saveSyncState(_ state: SyncState) { self.state = state }

    func inspect(_ record: [String: Any]) async throws -> Note {
        guard let note = Note(record: record) else { throw CocoaError(.fileReadCorruptFile) }
        return note
    }

    func receive(_ note: Note, replacing current: Note?, state: @escaping @MainActor () -> SyncState) async -> Bool {
        guard editing != note.id, notes[note.id]?.version == current?.version else { return false }
        var note = note
        note.version = (current?.version ?? 0) + 1
        notes[note.id] = note
        self.state = state()
        return true
    }

    func drop(_ note: Note, state: @escaping @MainActor () -> SyncState) async -> Bool {
        guard editing != note.id, notes[note.id]?.version == note.version else { return false }
        notes[note.id] = nil
        self.state = state()
        return true
    }
}
