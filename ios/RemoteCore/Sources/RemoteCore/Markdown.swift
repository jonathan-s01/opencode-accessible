import Foundation

/// One paragraph, heading, list item or code block, so VoiceOver can move through a reply piece by piece.
public struct MarkdownPiece: Equatable, Sendable {
    public enum Kind: Equatable, Sendable { case paragraph, heading, item, code, quote, row }
    public var kind: Kind
    public var text: AttributedString
    /// Shown before a list item: a bullet or its number.
    public var marker: String

    public static func pieces(_ markdown: String) -> [MarkdownPiece] {
        let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .full, failurePolicy: .returnPartiallyParsedIfPossible)
        guard let parsed = try? AttributedString(markdown: markdown, options: options) else {
            return [MarkdownPiece(kind: .paragraph, text: AttributedString(markdown), marker: "")]
        }
        var result: [MarkdownPiece] = []
        var lastKey: Int?
        for (intent, range) in parsed.runs[\.presentationIntent] {
            var kind = Kind.paragraph
            var marker = ""
            var ordinal: Int?
            var ordered: Bool?
            var key = intent?.components.first?.identity
            var isCell = false
            // Components run from the innermost block outwards.
            for component in intent?.components ?? [] {
                switch component.kind {
                case .header: kind = .heading
                case .codeBlock: kind = .code
                case .blockQuote: kind = .quote
                case .listItem(let number): if ordinal == nil { ordinal = number }
                case .orderedList: if ordered == nil { ordered = true }
                case .unorderedList: if ordered == nil { ordered = false }
                case .tableCell: isCell = true
                case .tableHeaderRow, .tableRow:
                    kind = .row
                    key = component.identity
                default: break
                }
            }
            if let ordinal {
                kind = .item
                marker = ordered == true ? "\(ordinal)." : "•"
            }
            var text = AttributedString(parsed[range])
            if kind == .code, text.characters.last == "\n" { text.characters.removeLast() }
            if let key, key == lastKey, !result.isEmpty {
                if isCell { result[result.count - 1].text.append(AttributedString(", ")) }
                result[result.count - 1].text.append(text)
            } else {
                result.append(MarkdownPiece(kind: kind, text: text, marker: marker))
            }
            lastKey = key
        }
        return result
    }
}
