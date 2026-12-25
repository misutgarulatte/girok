import SwiftUI

// What the editor last said about the cursor, and which panel stands in for the keyboard.
@MainActor
final class FormatModel: ObservableObject {
    enum Panel { case blocks, symbols }

    // The note is being edited, or a dialog about it is open.
    enum Focus: String { case none, note, dialog }

    @Published private(set) var focus = Focus.none
    @Published private(set) var context = "text"
    @Published private(set) var style = "title"
    @Published private(set) var active: Set<String> = []
    @Published private(set) var available: Set<String> = []
    @Published var panel: Panel? { didSet { if panel != oldValue { showPanel() } } }

    private weak var host: EditorHost?
    private lazy var bar = KeyboardAttachment(FormatBar(model: self), style: .default)
    private lazy var panelView = KeyboardAttachment(FormatPanel(model: self), style: .keyboard)

    func attach(to host: EditorHost) {
        self.host = host
        host.webView.bar = bar
        bar.onMove = { [weak host] in host?.reportCovered() }
    }

    // Returns false for messages about something other than formatting.
    func receive(_ message: [String: Any]) -> Bool {
        if let format = message["format"] as? [String: Any] {
            let next = format["context"] as? String ?? "text"
            if next != context {
                context = next
                if panel == .symbols { panel = nil }
            }
            style = format["style"] as? String ?? "mixed"
            active = Set(format["active"] as? [String] ?? [])
            available = Set(format["available"] as? [String] ?? [])
        } else if let name = message["focus"] as? String {
            focus = Focus(rawValue: name) ?? .none
            host?.webView.bar = focus == .dialog ? nil : bar
            if focus != .note { panel = nil }
        } else {
            return false
        }
        return true
    }

    func run(_ action: String) { host?.call("window.girokEditor.format(action)", arguments: ["action": action]) }

    func insert(_ template: String) { host?.call("window.girokEditor.insert(template)", arguments: ["template": template]) }

    private func showPanel() { host?.webView.panel = panel == nil ? nil : panelView }
}

// Sizes SwiftUI content for use above or in place of the keyboard, clear of the home indicator.
private final class KeyboardAttachment: UIInputView {
    var onMove: (() -> Void)?
    private let controller: UIViewController

    init(_ content: some View, style: UIInputView.Style) {
        let hosting = UIHostingController(rootView: content)
        hosting.sizingOptions = .intrinsicContentSize
        hosting.safeAreaRegions = []
        controller = hosting
        super.init(frame: CGRect(x: 0, y: 0, width: 320, height: 60), inputViewStyle: style)
        allowsSelfSizing = true
        autoresizingMask = .flexibleHeight
        translatesAutoresizingMaskIntoConstraints = false
        if style == .default { backgroundColor = .clear }
        let view = hosting.view!
        view.backgroundColor = .clear
        view.translatesAutoresizingMaskIntoConstraints = false
        addSubview(view)
        NSLayoutConstraint.activate([
            view.topAnchor.constraint(equalTo: topAnchor),
            view.leadingAnchor.constraint(equalTo: leadingAnchor),
            view.trailingAnchor.constraint(equalTo: trailingAnchor),
            view.bottomAnchor.constraint(equalTo: safeAreaLayoutGuide.bottomAnchor),
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        // UIKit places the bar after adding it.
        DispatchQueue.main.async { self.onMove?() }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        onMove?()
    }

    override var intrinsicContentSize: CGSize { CGSize(width: UIView.noIntrinsicMetric, height: UIView.noIntrinsicMetric) }
}

// What a button shows: one of Apple's symbols, or letters.
private enum Glyph {
    case symbol(String), text(String)

    static let math = Glyph.symbol("x.squareroot")
    static let code = Glyph.symbol("chevron.left.forwardslash.chevron.right")
}

private struct GlyphView: View {
    let glyph: Glyph

    var body: some View {
        switch glyph {
        case .symbol(let name): Image(systemName: name)
        case .text(let text): Text(text)
        }
    }
}

// The outline marks a whole block, and tells it apart from the same symbol used within a line.
private struct BlockIcon: View {
    let glyph: Glyph

    var body: some View {
        GlyphView(glyph: glyph)
            .font(.system(size: 12, weight: .semibold))
            .lineLimit(1)
            .minimumScaleFactor(0.7)
            .frame(width: 21, height: 18)
            .frame(width: 27, height: 23)
            .overlay { RoundedRectangle(cornerRadius: 6).strokeBorder(lineWidth: 1.5) }
    }
}

private struct BlockStyle: Identifiable {
    let id: String
    let name: String
    let glyph: Glyph
    let action: String

    static let all = [
        BlockStyle(id: "body", name: "Body", glyph: .text("Aa"), action: "turnIntoBody"),
        BlockStyle(id: "heading", name: "Heading", glyph: .text("H1"), action: "turnIntoHeading"),
        BlockStyle(id: "subheading", name: "Subheading", glyph: .text("H2"), action: "turnIntoSubheading"),
        BlockStyle(id: "math", name: "Math", glyph: .math, action: "turnIntoMath"),
        BlockStyle(id: "code", name: "Code", glyph: .code, action: "turnIntoCode"),
        BlockStyle(id: "bullets", name: "Bullets", glyph: .symbol("list.bullet"), action: "turnIntoBullets"),
        BlockStyle(id: "numbers", name: "Numbers", glyph: .symbol("list.number"), action: "turnIntoNumbers"),
    ]
}

private struct FormatBar: View {
    @ObservedObject var model: FormatModel

    var body: some View {
        HStack(spacing: 0) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 0) {
                    blockButton
                    Divider().frame(height: 24).padding(.horizontal, 2)
                    tools
                }
                .padding(.horizontal, 6)
            }
            // Each kind of row starts from its first button.
            .id(model.context)
            if ["formula", "code", "table"].contains(model.context) {
                Divider().frame(height: 24)
                Button { model.run("nextOrLeave") } label: {
                    Text("Next")
                        .fontWeight(.semibold)
                        .padding(.leading, 14)
                        .padding(.trailing, 18)
                        .frame(height: 48)
                        .contentShape(Rectangle())
                }
                .accessibilityHint("Goes to the next place to type, then below")
            }
        }
        .font(.system(size: 19))
        .foregroundStyle(.primary)
        .frame(height: 48)
        .modifier(BarBackground())
        .frame(maxWidth: 640)
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .frame(maxWidth: .infinity)
    }

    private var blockButton: some View {
        let block = BlockStyle.all.first { $0.id == model.style }
        let name = block?.name ?? (model.context == "table" ? "Table" : model.style.capitalized)
        let open = model.panel == .blocks
        return Button {
            model.panel = open ? nil : .blocks
        } label: {
            HStack(spacing: 4) {
                if let block {
                    BlockIcon(glyph: block.glyph)
                } else if model.style == "title" {
                    BlockIcon(glyph: .text("T"))
                } else {
                    Image(systemName: model.context == "table" ? "tablecells" : model.style == "image" ? "photo" : "textformat")
                }
                Image(systemName: "chevron.up.chevron.down").font(.system(size: 11)).foregroundStyle(.secondary)
            }
            .foregroundStyle(open ? Color.formatGold : Color.primary)
            .frame(width: 58, height: 48)
            .contentShape(Rectangle())
        }
        .accessibilityLabel("\(name). Change or insert a block")
    }

    @ViewBuilder
    private var tools: some View {
        switch model.context {
        case "title":
            // The title takes no other formatting.
            if model.available.contains("toggleInlineMath") { inlineMath }
            if model.available.contains("toggleInlineCode") { inlineCode }
        case "list":
            key("indentList", .symbol("increase.indent"), "Indent list item")
            key("outdentList", .symbol("decrease.indent"), "Outdent list item")
            textTools
        case "table":
            tableMenu
            textTools
        case "formula":
            key("fraction", label: "Fraction") { Fraction() }
            key("power", .symbol("textformat.superscript"), "Power")
            key("subscript", .symbol("textformat.subscript"), "Subscript")
            key("root", label: "Square root") { EmptyRoot() }
            key("parentheses", .symbol("parentheses"), "Parentheses")
            Button { model.panel = model.panel == .symbols ? nil : .symbols } label: {
                keyLabel(on: model.panel == .symbols) { Text("αβ") }
            }
            .accessibilityLabel("Greek letters and symbols")
            key("sum", .symbol("sum"), "Sum")
        case "code":
            key("codeTab", .symbol("arrow.right.to.line"), "Tab")
            key("braces", .symbol("curlybraces"), "Braces")
            key("parentheses", .symbol("parentheses"), "Parentheses")
            key("brackets", .text("[ ]"), "Square brackets")
            key("equals", .symbol("equal"), "Equals")
            key("quotes", .text("“ ”"), "Quotes")
            key("semicolon", .text(";"), "Semicolon")
        case "image":
            word("Small", "imageSmall")
            word("Large", "imageLarge")
            word("Replace", "replacePhoto")
            Button { model.run("deleteImage") } label: {
                keyLabel(on: false) { Image(systemName: "trash").foregroundStyle(.red) }
            }
            .accessibilityLabel("Delete image")
        default:
            textTools
        }
    }

    @ViewBuilder
    private var textTools: some View {
        inlineMath
        inlineCode
        key("toggleBold", .symbol("bold"), "Bold")
        key("toggleItalic", .symbol("italic"), "Italic")
        highlight
        key("editLink", .symbol("link"), "Insert or edit a link")
        if model.available.contains("openLink") { key("openLink", .symbol("safari"), "Open link") }
    }

    private var inlineMath: some View { key("toggleInlineMath", .math, "Inline formula") }
    private var inlineCode: some View { key("toggleInlineCode", .code, "Inline code") }

    // A tap uses the usual color, and holding offers the others.
    private var highlight: some View {
        Menu {
            ForEach(["Yellow", "Green", "Blue", "Pink", "Purple"], id: \.self) { color in
                Button(color) { model.run("highlight" + color) }
            }
        } label: {
            keyLabel(on: model.active.contains("toggleHighlight")) { Image(systemName: "highlighter") }
        } primaryAction: {
            model.run("toggleHighlight")
        }
        .disabled(!model.available.contains("toggleHighlight"))
        .accessibilityLabel("Highlight")
        .accessibilityHint("Hold to choose a color")
    }

    private var tableMenu: some View {
        Menu {
            ForEach(tableTools, id: \.action) { tool in
                Button(role: tool.deletes ? .destructive : nil) { model.run(tool.action) } label: {
                    Label(tool.name, systemImage: tool.icon)
                }
                .disabled(!model.available.contains(tool.action))
            }
        } label: {
            keyLabel(on: false) { Image(systemName: "plus.forwardslash.minus") }
        }
        .accessibilityLabel("Rows and columns")
    }

    private func key(_ action: String, _ glyph: Glyph, _ label: String) -> some View {
        key(action, label: label) { GlyphView(glyph: glyph) }
    }

    private func key(_ action: String, label: String, @ViewBuilder content: () -> some View) -> some View {
        let on = model.active.contains(action)
        return Button { model.run(action) } label: { keyLabel(on: on, content: content) }
            .disabled(!model.available.contains(action))
            .accessibilityLabel(label)
            .accessibilityAddTraits(on ? .isSelected : [])
    }

    private func keyLabel(on: Bool, @ViewBuilder content: () -> some View) -> some View {
        content().modifier(KeyBackground(on: on))
    }

    private func word(_ title: String, _ action: String) -> some View {
        let on = model.active.contains(action)
        return Button { model.run(action) } label: {
            Text(title)
                .font(.system(size: 16, weight: .medium))
                .foregroundStyle(on ? Color.white : Color.primary)
                .padding(.horizontal, 12)
                .frame(height: 34)
                .background(on ? Color.formatGold : .clear, in: Capsule())
                .frame(height: 48)
                .contentShape(Rectangle())
        }
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

private struct KeyBackground: ViewModifier {
    let on: Bool
    @Environment(\.isEnabled) private var enabled

    func body(content: Content) -> some View {
        content
            .foregroundStyle(on ? Color.white : Color.primary)
            .opacity(enabled ? 1 : 0.3)
            .frame(width: 36, height: 36)
            .background(on ? Color.formatGold : .clear, in: Circle())
            .frame(width: 44, height: 48)
            .contentShape(Rectangle())
    }
}

private let tableTools = [
    (action: "insertTableRow", name: "Add Row", icon: "plus", deletes: false),
    (action: "insertTableColumn", name: "Add Column", icon: "plus", deletes: false),
    (action: "deleteTableRow", name: "Delete Row", icon: "trash", deletes: true),
    (action: "deleteTableColumn", name: "Delete Column", icon: "trash", deletes: true),
]

private struct Fraction: View {
    var body: some View {
        VStack(spacing: 2) {
            Text("a")
            Rectangle().frame(width: 14, height: 1.5)
            Text("b")
        }
        .font(.system(size: 12, weight: .medium, design: .serif).italic())
    }
}

// Unlike the symbol for a formula, this shows a blank to fill in.
private struct EmptyRoot: View {
    var body: some View {
        Path { path in
            path.move(to: CGPoint(x: 1, y: 11))
            path.addLine(to: CGPoint(x: 3.5, y: 9.5))
            path.addLine(to: CGPoint(x: 7, y: 18))
            path.addLine(to: CGPoint(x: 11, y: 2))
            path.addLine(to: CGPoint(x: 23, y: 2))
            path.addRoundedRect(in: CGRect(x: 13, y: 7, width: 8.5, height: 10), cornerSize: CGSize(width: 1.5, height: 1.5))
        }
        .stroke(style: StrokeStyle(lineWidth: 1.6, lineCap: .round, lineJoin: .round))
        .frame(width: 24, height: 20)
    }
}

private struct BarBackground: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 26, *) {
            content.clipShape(Capsule()).glassEffect(.regular, in: Capsule())
        } else {
            content.background(.regularMaterial, in: Capsule()).clipShape(Capsule()).shadow(color: .black.opacity(0.12), radius: 8, y: 2)
        }
    }
}

private struct FormatPanel: View {
    @ObservedObject var model: FormatModel

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(title).font(.headline)
                Spacer()
                Button { model.panel = nil } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 13, weight: .bold))
                        .foregroundStyle(.secondary)
                        .frame(width: 30, height: 30)
                        .background(Color(.systemBackground), in: Circle())
                        .frame(width: 44, height: 36)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .padding(.trailing, -7)
                .accessibilityLabel("Show keyboard")
            }
            if model.panel == .symbols { symbols } else { blocks }
        }
        .padding(.horizontal, 14)
        .padding(.top, 8)
        .padding(.bottom, 12)
        .frame(maxWidth: 640)
        .frame(maxWidth: .infinity)
    }

    private var title: String {
        if model.panel == .symbols { return "Symbols" }
        return model.context == "table" ? "Table" : "Turn Into"
    }

    private var blocks: some View {
        VStack(alignment: .leading, spacing: 8) {
            if model.context == "table" {
                grid(columns: 2) {
                    ForEach(tableTools, id: \.action) { tool in
                        tile(tool.name, action: tool.action, closes: false) { Image(systemName: tool.icon) }
                    }
                }
            } else {
                grid(columns: 4) {
                    ForEach(BlockStyle.all) { style in
                        tile(style.name, action: style.action, on: model.style == style.id) { BlockIcon(glyph: style.glyph) }
                    }
                    tile("Center", action: "toggleBlockAlignment", on: model.active.contains("toggleBlockAlignment"), closes: false) {
                        Image(systemName: "text.aligncenter")
                    }
                }
            }
            Text("Insert").font(.subheadline).foregroundStyle(.secondary).padding(.top, 4)
            grid(columns: 3) {
                tile("Table", action: "insertTable") { Image(systemName: "tablecells") }
                tile("Photo", action: "photo") { Image(systemName: "photo") }
                tile("Web Image", action: "insertImage") { BlockIcon(glyph: .symbol("globe")) }
            }
        }
    }

    private var symbols: some View {
        let all: [(String, String)] = [
            ("α", "alpha"), ("β", "beta"), ("γ", "gamma"), ("δ", "delta"), ("ε", "epsilon"), ("θ", "theta"),
            ("λ", "lambda"), ("μ", "mu"), ("π", "pi"), ("σ", "sigma"), ("φ", "phi"), ("ω", "omega"),
            ("Δ", "Delta"), ("Ω", "Omega"), ("∫", "int_(|)^(|)"), ("∂", "del"), ("∞", "oo"), ("→", "->"),
            ("≤", "<="), ("≥", ">="), ("≠", "!="), ("±", "+-"), ("×", "xx"), ("∈", "in"),
        ]
        return grid(columns: 6) {
            ForEach(all, id: \.0) { mark, template in
                Button {
                    model.insert(template)
                    model.panel = nil
                } label: {
                    Text(mark).font(.system(size: 22, design: .serif)).modifier(TileBackground(on: false, height: 50))
                }
                .buttonStyle(.plain)
            }
        }
    }

    private func grid(columns: Int, @ViewBuilder content: () -> some View) -> some View {
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8), count: columns), spacing: 8, content: content)
    }

    private func tile(_ name: String, action: String, on: Bool = false, closes: Bool = true,
                      @ViewBuilder icon: () -> some View) -> some View {
        Button {
            model.run(action)
            if closes { model.panel = nil }
        } label: {
            VStack(spacing: 5) {
                icon().font(.system(size: 19)).frame(height: 24)
                Text(name).font(.caption).lineLimit(1).minimumScaleFactor(0.7)
            }
            .modifier(TileBackground(on: on, height: 62))
        }
        .buttonStyle(.plain)
        .disabled(action != "photo" && !model.available.contains(action))
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

private struct TileBackground: ViewModifier {
    let on: Bool
    let height: CGFloat
    @Environment(\.isEnabled) private var enabled

    func body(content: Content) -> some View {
        content
            .foregroundStyle(on ? Color.white : Color.primary)
            .frame(maxWidth: .infinity, minHeight: height)
            .background(on ? Color.formatGold : Color(.systemBackground), in: RoundedRectangle(cornerRadius: 14))
            .opacity(enabled ? 1 : 0.4)
            .contentShape(Rectangle())
    }
}

// While a note is being edited, finishing takes the place of starting another.
struct NoteToolbar<NewNote: View>: ToolbarContent {
    @ObservedObject var model: FormatModel
    let finish: () -> Void
    let newNote: NewNote

    var body: some ToolbarContent {
        if model.focus == .none {
            ToolbarItem(placement: .topBarTrailing) { newNote }
        } else if model.focus == .note {
            ToolbarItemGroup(placement: .topBarTrailing) {
                if model.available.contains("undo") { history("undo", "Undo", "arrow.uturn.backward") }
                if model.available.contains("redo") { history("redo", "Redo", "arrow.uturn.forward") }
            }
            if #available(iOS 26, *) { ToolbarSpacer(.fixed, placement: .topBarTrailing) }
            ToolbarItem(placement: .topBarTrailing) {
                Button(action: finish) { Label("Done", systemImage: "checkmark") }
                    .fontWeight(.semibold)
            }
        }
    }

    private func history(_ action: String, _ name: String, _ icon: String) -> some View {
        Button { model.run(action) } label: { Label(name, systemImage: icon) }
    }
}

private extension Color {
    static let formatGold = Color(red: 0.86, green: 0.69, blue: 0.23)
}
