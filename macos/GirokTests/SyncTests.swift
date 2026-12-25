import XCTest

@MainActor
final class SyncTests: XCTestCase {
    private var mac: Device!
    private var phone: Device!

    override func setUp() async throws {
        FakeServer.startTest()
        mac = Device()
        phone = Device()
        await mac.start()
        await phone.start()
    }

    // A note that both devices have, with nothing left to sync.
    private func shared(_ title: String = "Trip", _ text: String = "Pack") async -> String {
        let id = mac.write(title, text)
        await mac.syncAll()
        await phone.syncAll()
        XCTAssertEqual(phone.text(id), "\(title): \(text)")
        _ = FakeServer.takeWrites()
        return id
    }

    private func settle() async {
        for device in [mac!, phone!, mac!] { await device.syncAll() }
    }

    private func assertSame(_ texts: [String], line: UInt = #line) {
        XCTAssertEqual(mac.texts, texts, "Mac", line: line)
        XCTAssertEqual(phone.texts, texts, "phone", line: line)
        XCTAssertEqual(FakeServer.ids, Set(mac.notes.keys), "server", line: line)
        XCTAssertNil(mac.problem, line: line)
        XCTAssertNil(phone.problem, line: line)
    }

    // MARK: - One side changes

    func testAnEditReachesTheOtherDevice() async {
        let id = await shared()
        phone.write("Trip", "Pack a coat", id: id)
        await settle()
        assertSame(["Trip: Pack a coat"])
        XCTAssertEqual(FakeServer.takeWrites(), ["PUT \(id)"], "only the edit is uploaded, and only once")
    }

    func testNothingIsUploadedAgainAfterARestart() async {
        _ = await shared()
        await mac.start()
        await phone.start()
        XCTAssertEqual(FakeServer.takeWrites(), [])
    }

    func testADeletionReachesTheOtherDevice() async {
        let id = await shared()
        mac.delete(id)
        await settle()
        assertSame([])
        XCTAssertNil(mac.state.entries[id])
        XCTAssertNil(phone.state.entries[id])
    }

    // MARK: - Both sides change

    func testTwoEditsKeepBothTexts() async {
        let id = await shared()
        mac.write("Trip", "Pack a coat", id: id)
        phone.write("Trip", "Pack a hat", id: id)
        await settle()
        assertSame(["Trip (conflicted copy): Pack a coat", "Trip: Pack a hat"])
        XCTAssertEqual(mac.text(id), "Trip: Pack a hat")
    }

    func testTheSameEditOnBothSidesIsNotAConflict() async {
        let id = await shared()
        mac.write("Trip", "Pack a coat", id: id)
        phone.write("Trip", "Pack a coat", id: id)
        await settle()
        assertSame(["Trip: Pack a coat"])
    }

    func testAPinAndAnEditAreCombined() async {
        for pinsFirst in [true, false] {
            let title = pinsFirst ? "First" : "Second"
            let id = await shared(title)
            mac.change(id) { $0.pinned = true }
            phone.write(title, "Pack a hat", id: id)
            for device in pinsFirst ? [mac!, phone!] : [phone!, mac!] { await device.syncAll() }
            await settle()
            for device in [mac!, phone!] {
                XCTAssertEqual(device.text(id), "\(title): Pack a hat")
                XCTAssertEqual(device.notes[id]?.pinned, true)
            }
        }
        XCTAssertEqual(mac.notes.count, 2, "no copies")
    }

    func testAnEditOutlivesADeletionElsewhere() async {
        let id = await shared()
        mac.delete(id)
        phone.write("Trip", "Pack a hat", id: id)
        await settle()
        assertSame(["Trip: Pack a hat"])
    }

    func testAnEditMadeElsewhereOutlivesADeletionHere() async {
        let id = await shared()
        phone.write("Trip", "Pack a hat", id: id)
        await phone.syncAll()
        mac.delete(id)
        await settle()
        assertSame(["Trip: Pack a hat"])
    }

    func testDeletingOnBothSides() async {
        let id = await shared()
        mac.delete(id)
        phone.delete(id)
        await settle()
        assertSame([])
    }

    func testTheCopyOfANoteWithFormattedTitleStaysValid() async {
        let id = await shared()
        mac.change(id) { $0.doc = ["type": "doc", "content": [["type": "title", "content": [
            ["type": "text", "text": "Trip", "marks": [["type": "code"]]],
        ]]]] }
        phone.write("Trip", "Pack a hat", id: id)
        await settle()
        let copy = phone.notes.values.first { $0.id != id }
        let title = ((copy?.doc["content"] as? [[String: Any]])?.first?["content"] as? [[String: Any]])
        XCTAssertEqual(title?.compactMap { $0["text"] as? String }, ["Trip", " (conflicted copy)"])
        XCTAssertNil(title?.last?["marks"])
    }

    // MARK: - Lost replies

    func testAnUploadWithoutAReplyIsNotAConflict() async {
        let id = await shared()
        mac.write("Trip", "Pack a coat", id: id)
        FakeServer.loseReplies(true)
        await mac.syncOnce()
        XCTAssertNotNil(mac.problem)
        FakeServer.loseReplies(false)
        await settle()
        assertSame(["Trip: Pack a coat"])
    }

    func testEditingAfterALostReplyIsNotAConflict() async {
        let id = await shared()
        mac.write("Trip", "Pack a coat", id: id)
        FakeServer.loseReplies(true)
        await mac.syncOnce()
        FakeServer.loseReplies(false)
        mac.write("Trip", "Pack a coat and boots", id: id)
        // The app was also closed in the meantime.
        await mac.start()
        await settle()
        assertSame(["Trip: Pack a coat and boots"])
    }

    func testADeletionWithoutAReply() async {
        let id = await shared()
        mac.delete(id)
        FakeServer.loseReplies(true)
        await mac.syncOnce()
        FakeServer.loseReplies(false)
        await settle()
        assertSame([])
        XCTAssertNil(mac.state.entries[id])
    }

    func testAnEditElsewhereAfterALostReply() async {
        let id = await shared()
        mac.write("Trip", "Pack a coat", id: id)
        FakeServer.loseReplies(true)
        await mac.syncOnce()
        FakeServer.loseReplies(false)
        await phone.syncAll()
        phone.write("Trip", "Pack a coat and boots", id: id)
        await phone.syncAll()
        await settle()
        // The Mac can't tell that the phone built on its text, so it keeps both rather than lose one.
        XCTAssertTrue(mac.texts.contains("Trip (conflicted copy): Pack a coat and boots"))
        XCTAssertEqual(mac.texts, phone.texts)
    }

    // MARK: - Waiting and recovering

    func testANoteBeingEditedIsReplacedLater() async {
        let id = await shared()
        mac.write("Trip", "Pack a coat", id: id)
        await mac.syncAll()
        phone.editing = id
        await phone.syncAll()
        XCTAssertEqual(phone.text(id), "Trip: Pack")
        phone.editing = nil
        await phone.syncAll()
        assertSame(["Trip: Pack a coat"])
    }

    func testADeletedNoteBeingEditedIsRemovedLater() async {
        let id = await shared()
        mac.delete(id)
        await mac.syncAll()
        phone.editing = id
        await phone.syncAll()
        XCTAssertNotNil(phone.notes[id])
        phone.editing = nil
        await phone.syncAll()
        assertSame([])
    }

    func testALostFileIsFetchedAgain() async {
        let id = await shared()
        mac.lose(id)
        await mac.start()
        await settle()
        assertSame(["Trip: Pack"])
        XCTAssertEqual(FakeServer.takeWrites(), [], "it isn't taken for a deletion")
        XCTAssertNotNil(mac.notes[id])
    }

    // MARK: - A server that was reset or restored

    func testAResetServerGetsUneditedNotesBack() async {
        _ = await shared()
        FakeServer.reset()
        await settle()
        assertSame(["Trip: Pack"])
        XCTAssertEqual(FakeServer.takeWrites().count, 1, "one upload is enough")
    }

    func testChangesAfterAResetReachEveryDevice() async {
        let id = await shared()
        _ = await shared("Second")
        await mac.syncAll()
        FakeServer.reset()
        phone.write("New", "From the phone")
        await phone.syncAll()
        await settle()
        assertSame(["New: From the phone", "Second: Pack", "Trip: Pack"])
        XCTAssertNotNil(mac.notes[id])
    }

    func testAResetIsNoticedAfterTheNewServerHasCaughtUp() async {
        _ = await shared()
        FakeServer.reset()
        for number in 1...5 { phone.write("New \(number)", "Text") }
        await phone.syncAll()
        await settle()
        assertSame((1...5).map { "New \($0): Text" } + ["Trip: Pack"])
    }

    func testDifferentTextsAreBothKeptAfterAReset() async {
        let id = await shared()
        mac.write("Trip", "Pack a coat", id: id)
        FakeServer.reset()
        await settle()
        assertSame(["Trip (conflicted copy): Pack a coat", "Trip: Pack"])
    }

    func testARestoredServerGetsNewerTextsBack() async {
        let id = await shared()
        _ = await shared("Kept")
        let deleted = await shared("Deleted")
        let backup = FakeServer.backUp()
        mac.write("Trip", "Pack a coat", id: id)
        mac.write("Later", "Text")
        mac.delete(deleted)
        await settle()
        FakeServer.restore(backup)
        await settle()
        let texts = ["Kept: Pack", "Later: Text", "Trip: Pack a coat"]
        assertSame(texts)

        // Nothing is left to do, and a new device gets the same notes.
        _ = FakeServer.takeWrites()
        await settle()
        XCTAssertEqual(FakeServer.takeWrites(), [])
        let tablet = Device()
        await tablet.start()
        await tablet.syncAll()
        XCTAssertEqual(tablet.texts, texts)
    }

    func testAServerThatDoesNotIdentifyItselfStillSyncs() async {
        FakeServer.reset(identified: false)
        mac = Device()
        phone = Device()
        await mac.start()
        await phone.start()
        let id = await shared()
        phone.write("Trip", "Pack a coat", id: id)
        await settle()
        assertSame(["Trip: Pack a coat"])

        // Updating the server isn't taken for a reset.
        FakeServer.identify()
        await settle()
        assertSame(["Trip: Pack a coat"])
        XCTAssertEqual(FakeServer.takeWrites(), ["PUT \(id)"])
    }

    // MARK: - Notes that can't be uploaded

    func testANoteThatIsMissingAnImageDoesNotHoldBackTheRest() async {
        let id = await shared()
        mac.change(id) { $0.doc = ["type": "doc", "content": [["type": "title"],
            ["type": "image", "attrs": ["src": "girok-image:" + String(repeating: "0a", count: 32) + ".png"]]]] }
        let other = mac.write("Other", "Note")
        await mac.syncAll()
        XCTAssertEqual(FakeServer.takeWrites(), ["PUT \(other)"])
        XCTAssertTrue(mac.problem?.contains("missing an image") == true, mac.problem ?? "no problem shown")
    }

    func testANoteThatIsTooLargeDoesNotHoldBackTheRest() async {
        mac.write("Large", String(repeating: "a", count: 25 * 1024 * 1024))
        let other = mac.write("Other", "Note")
        await mac.syncOnce()
        XCTAssertEqual(FakeServer.takeWrites(), ["PUT \(other)"])
        XCTAssertTrue(mac.problem?.contains("too large") == true, mac.problem ?? "no problem shown")
    }

    func testTheWrongKeyChangesNothing() async {
        _ = await shared()
        let stranger = Device(key: "wrong")
        stranger.write("Mine", "Only here")
        await stranger.start()
        XCTAssertEqual(stranger.problem, "The sync key is wrong.")
        XCTAssertEqual(stranger.texts, ["Mine: Only here"])
        XCTAssertEqual(FakeServer.takeWrites(), [])
    }

    // MARK: - Accounts

    func testPairingLinkReadsBack() {
        let account = SyncAccount(address: "girok.example.com", key: "a+b/c=#&")!
        XCTAssertEqual(SyncAccount(pairingLink: account.pairingLink), account)
        XCTAssertNil(SyncAccount(pairingLink: "https://example.com/"))
    }

    func testOnlyALocalServerMayUsePlainHTTP() {
        XCTAssertNotNil(SyncAccount(address: "http://localhost:8787", key: "k"))
        XCTAssertNil(SyncAccount(address: "http://example.com", key: "k"))
        XCTAssertNil(SyncAccount(address: "https://example.com", key: " "))
    }
}
