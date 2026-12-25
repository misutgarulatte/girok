import SwiftUI

struct TagFilterButtons: View {
    @ObservedObject var library: NoteLibrary
    let tags: [NoteTag]

    var body: some View {
        ForEach(tags) { tag in
            let filter = library.filters[tag.id]
            Button { library.cycleFilter(for: tag) } label: {
                pill(tag.name, filter: filter)
            }
            .buttonStyle(.plain)
            .accessibilityValue(filter?.rawValue.capitalized ?? "Neutral")
            .help(filter == .include ? "Click to exclude" : filter == .exclude ? "Click to clear" : "Click to include")
        }
    }

    private func pill(_ name: String, filter: TagFilter?) -> some View {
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
        #if os(iOS)
        let size: CGFloat = 15, padding: CGFloat = 12, height: CGFloat = 32
        #else
        let size: CGFloat = 13, padding: CGFloat = 4, height: CGFloat = 18
        #endif
        return Text(name)
            .font(.system(size: size))
            .strikethrough(filter == .exclude)
            .lineLimit(1)
            .foregroundStyle(text)
            .padding(.horizontal, padding)
            .frame(minHeight: height)
            .background(background, in: Capsule())
            .contentShape(Capsule())
    }
}

struct TagFlow: Layout {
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
