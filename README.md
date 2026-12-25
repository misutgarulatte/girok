# Girok

Girok is a keyboard-first note editor for macOS. It saves notes locally, supports tags, tables, images, and math, and can sync them with your phone.

## Run Girok

From the repository root, use Node.js 22.19 or later, pnpm, and Xcode to build and open the app on macOS 13 or later.

```sh
pnpm install
pnpm macos:build
open build/macos/Build/Products/Debug/Girok.app
```

If the build says the active developer directory points to Command Line Tools, run `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer pnpm macos:build`.

## Run Girok on an iPhone or iPad

The iOS app needs iOS 17 or later. To try it in the Simulator, run `pnpm ios:build`, then drag `build/ios/Build/Products/Debug-iphonesimulator/Girok.app` onto a running simulator.

To put it on your own device, run `pnpm build --mode macos`, open `macos/Girok.xcodeproj`, and choose the **Girok iOS** scheme and your device. Under **Signing & Capabilities**, choose your team before you run it. If Xcode can’t register the bundle identifier, change it to one of your own.

To sync, tap the sync button in the note list. Scan the code from **Add a Phone…** on your Mac, or enter the server’s address and your sync key. Unlike the Mac, iOS has no Trash, so deleting a note there is permanent.

## Working with notes

Press **⌘N** to start a note. The first line is its title. Girok starts saving when you edit or pin the note. You can leave an untouched draft without adding a blank note to your library.

Use **⌘[** and **⌘]** to go back and forward through the notes you’ve opened. Hold **Shift** with either shortcut to move to the previous or next visible note in sidebar order.

In the macOS sidebar, Control-click a note for **Pin** or **Unpin**, **New Note**, **Duplicate Note**, and **Delete**. Swipe its row for the pin and trash icons. In the browser, focus the row and use the right or left arrow to reveal Pin or Delete.

Type a tag such as `#reading` or `#기도-모임` in the body of a note. In the sidebar, click a tag once to include it, twice to exclude it, and a third time to clear the filter.

The app stores one JSON file per saved note in `~/Library/Application Support/Girok/`, and the images embedded in notes in its `images` folder. If you set `XDG_DATA_HOME` to an absolute path, it uses `$XDG_DATA_HOME/girok/` instead.

Hover over a heading or subheading and click the gutter chevron to fold its section. Click the right-pointing chevron to expand it again.

## Sync with your phone

Sync is optional. It uses a server that you run in your own Cloudflare account, which also hosts Girok as a web app for your phone. Every device keeps its own copy of your notes, so you can write offline.

### Set up the server

You need a Cloudflare account with R2 turned on in the dashboard. Cloudflare asks for a payment method for R2, even if you stay within the free allowance.

```sh
pnpm cf auth login
pnpm cf d1 create --name girok
pnpm cf r2 buckets create --name girok-notes
```

Copy the database ID that the second command prints into `live` in `server/databases.ts`. Then make a sync key and deploy the server with it:

```sh
(umask 077; echo "SYNC_KEY=$(openssl rand -hex 32)" > .sync-key)
pnpm sync:deploy --secrets-file .sync-key
```

Your sync key is the part of `.sync-key` after `SYNC_KEY=`. Git ignores the file. Anyone with this key can read and change your notes, so keep it in a password manager. Cloudflare remembers the key, so run just `pnpm sync:deploy` whenever you update Girok.

### Connect your devices

1. On the Mac, choose **Girok > Settings**, then enter the address that `pnpm sync:deploy` printed and your sync key.
2. Click **Add a Phone…** and scan the code with your phone’s camera.
3. On an iPhone, tap **Share**, then **Add to Home Screen**, and use Girok from there. The code’s link contains your key, so don’t share it.

Girok sends edits a couple of seconds after you make them, and checks for changes every 30 seconds and whenever you return to it. If you change the text of a note on two devices before they sync, you keep both versions, one of them marked “conflicted copy”. Deleting a note deletes it everywhere, though a Mac moves its copy to the Trash.

Notes are encrypted on the way to Cloudflare and in its storage, but not end to end. Notes larger than 25 MB, including their images, stay on the device they were made on.

## Editing shortcuts

| Action | Shortcut |
| --- | --- |
| Zoom the note in, out, or back to 100% | ⌘+ (or ⌘=), ⌘−, ⌘0 |
| Bold, italic, highlight | ⌘U, ⌘I, ⌘Y |
| Heading, subheading | ⌘⇧H, ⌘⇧J |
| Bulleted list, numbered list | ⌘⇧I, ⌘⇧O |
| Indent or outdent a list item | Tab or Shift-Tab |
| Center or left-align | ⌘⇧E |
| Insert or edit a link | ⌘K |
| Insert an image by URL | ⌘⇧K |
| Inline code, code block | ⌘; or ⌘⇧; |
| Inline formula, math block | ⌘/ or ⌘⇧/ |
| Insert a table | ⌘⇧T |
| Continue writing after a list, table, or other block | ⌘Enter |
| Expand the selection | Press ⌘A repeatedly |

In ordinary text, **Tab** inserts a tab character. In either kind of list, Tab indents an item only when there’s a parent for it, and moving a parent also moves its children. Press **Enter** to continue the list or to leave an empty item. **Shift-Enter** adds a line break within the item.

In a numbered list, **Tab** starts or joins a sequence under the preceding parent. A new sequence starts at 1. To start it at another number, type a prefix such as **3.** followed by a space in its first empty item.

For inline math, press **⌘/**, type an AsciiMath expression such as `(a+b)/(c+d)`, then press **⌘/** again to render it. Use `by` or `cross` for ×, as in `2 by 3` or `u cross v`. Click the formula to edit its source. You can paste or drop images directly into a note. Click a link or image to select it. Use Left or Right to move across a tag or link, or hold Shift to select the whole label. Double-click to edit it, or use **⌘K** for a link and **⌘⇧K** for an image. **⌘-click** opens a link. On a touchscreen, tap a link to open it while you’re reading. While you’re editing, tap the link, then the open button beside the link button in the formatting bar. The bar follows the cursor: it offers formula, code and text styles in text, building blocks and a live preview in a formula, brackets in a code block, and rows and columns in a table. The button on the left changes the kind of block, or inserts a table or picture. In the iOS app, **Next** moves to the next blank, bracket or cell, then out of the formula, code block or table. Undo, redo and a checkmark that puts the keyboard away are at the top while you edit. Tap an image to resize, replace or delete it. In the browser, the arrow button moves to the next blank, bracket or cell, and **Done** continues below. Photos are scaled down to at most 2048 pixels a side so they sync quickly. In the image dialog or its right-click menu, choose **Small** to limit its height to five lines of body text, or **Large** to restore its default size. Both fit within the note’s width.

Pasting or dropping an image, table, list, or other block splits a body paragraph at the caret or drop point. At the start or end of a paragraph, the block goes before or after it. In the title, it goes at the start of the body. In a list item or table cell, it goes after the entire list or table. Image URLs follow the same placement rules. Ordinary multiline text stays in the current item or cell, and pasting a grid into selected cells fills those cells.

In a table, **Tab** and **Shift-Tab** move between cells. **Enter** moves down one row, adding a row at the bottom. Use **⌘.** to add a column and **⌘,** to remove one. Hold **Shift** with either shortcut to add or remove a row. Deletion keeps the caret in a neighboring cell. Every table keeps at least one row and one column.

Use **→** from the end of the preceding paragraph or **←** from the start of the following paragraph to place the caret on either edge of a table or image. Typing adds text on that side. **Fn-Delete** at the left edge or **Backspace** at the right edge removes the object. You can also click either edge of a table.

## Development

The editor is written in TypeScript with ProseMirror. Run `pnpm dev` to work on it in a browser with live reload. The browser preview keeps its own note library in IndexedDB.

- `pnpm test` runs the editor and library tests.
- `pnpm build` checks TypeScript and builds the browser app and the sync server in `.cloudflare/output/`.
- `pnpm sync:dev` runs the sync server at `localhost:8787` with a local database, along with the web app. Put `SYNC_KEY=` and at least 32 characters in `.dev.vars` first.
- `pnpm sync:preview` deploys the current branch to an address of its own, with a separate database and bucket so it can’t touch your real notes. Create those once as `girok-preview` and `girok-notes-preview`, and put the database ID into `preview` in `server/databases.ts`. Give previews a different key by adding `--secrets-file` with a file of their own, such as `.sync-key-preview`.
- `pnpm macos:build` bundles the editor in `build/editor/dist/` and builds the SwiftUI app. To run from Xcode, first run `pnpm build --mode macos`, then open `macos/Girok.xcodeproj` and run the Girok scheme.

For editing behavior, start with `src/commands.ts` and `src/keymaps.ts`. The note library lives in `src/library.ts` and `src/main.ts`. The native window and file storage live under `macos/Girok/`. The iOS app’s screens are in `ios/Girok/`, and it shares the Mac app’s storage, sync, and editor code. The sync server is `server/worker.ts`. The rules for combining changes exist twice, in `src/sync.ts` for the web app and `macos/Girok/Sync.swift` for the Mac and iOS apps, so change them together. Debug builds of the Mac app read `GIROK_SYNC_SERVER` and `GIROK_SYNC_KEY` from the environment.
