import SwiftUI
import UIKit

/// One colour of the palette: 8-bit RGB plus an alpha.
struct ThemeColor: Equatable, Sendable {
    let hex: UInt32
    let alpha: CGFloat

    init(_ hex: UInt32, alpha: CGFloat = 1) {
        self.hex = hex
        self.alpha = alpha
    }

    var uiColor: UIColor {
        UIColor(
            red: CGFloat((hex >> 16) & 0xFF) / 255,
            green: CGFloat((hex >> 8) & 0xFF) / 255,
            blue: CGFloat(hex & 0xFF) / 255,
            alpha: alpha
        )
    }
}

/// The colours the app draws, from the old operad-ios app's own palette
/// (its `arc` theme, the 2026-11-12 design), in light and dark. Every colour
/// a page draws comes from here, so a token is the same shade on every page.
enum ThemeToken: CaseIterable, Sendable {
    /// The page background.
    case bg
    /// Primary text.
    case ink
    /// Secondary text and quiet glyphs.
    case weak
    /// Hairlines.
    case rule
    /// The accent as a fill: buttons, badges.
    case acc
    /// The accent as text or a mark on `bg`.
    case accText
    /// Text drawn on `acc`.
    case on
    /// Done.
    case ok
    /// Closed, a failed check, a refusal.
    case err
    /// The wash behind the person's own messages.
    case tint
    /// Working.
    case run
    /// Pending: yours now, not a failure.
    case warn

    func color(dark: Bool) -> ThemeColor {
        switch (self, dark) {
        case (.bg, false): return ThemeColor(0xFCFCFB)
        case (.bg, true): return ThemeColor(0x0D0D11)
        case (.ink, false): return ThemeColor(0x17171A)
        case (.ink, true): return ThemeColor(0xECECF2)
        case (.weak, false): return ThemeColor(0x6A6A75)
        case (.weak, true): return ThemeColor(0x9696A3)
        case (.rule, false): return ThemeColor(0xE4E3E9)
        case (.rule, true): return ThemeColor(0x292933)
        case (.acc, false): return ThemeColor(0x293B65)
        case (.acc, true): return ThemeColor(0x5672B3)
        case (.accText, false): return ThemeColor(0x293B65)
        case (.accText, true): return ThemeColor(0xAEBDE0)
        case (.on, _): return ThemeColor(0xFFFFFF)
        case (.ok, false): return ThemeColor(0x1D7A4B)
        case (.ok, true): return ThemeColor(0x5FCF9A)
        case (.err, false): return ThemeColor(0xC3242C)
        case (.err, true): return ThemeColor(0xFF7D82)
        case (.tint, false): return ThemeColor(0xEEF1F7)
        case (.tint, true): return ThemeColor(0x161B2A)
        case (.run, false): return ThemeColor(0x077A99)
        case (.run, true): return ThemeColor(0x6FA8D6)
        case (.warn, false): return ThemeColor(0xA65C00)
        case (.warn, true): return ThemeColor(0xF5A524)
        }
    }

    /// The token as a colour that follows the appearance.
    var color: Color {
        Color(uiColor: UIColor { traits in
            color(dark: traits.userInterfaceStyle == .dark).uiColor
        })
    }
}

extension Color {
    static let bg = ThemeToken.bg.color
    static let ink = ThemeToken.ink.color
    static let weak = ThemeToken.weak.color
    static let rule = ThemeToken.rule.color
    static let acc = ThemeToken.acc.color
    static let accText = ThemeToken.accText.color
    static let on = ThemeToken.on.color
    static let ok = ThemeToken.ok.color
    static let err = ThemeToken.err.color
    static let tint = ThemeToken.tint.color
    static let run = ThemeToken.run.color
    static let warn = ThemeToken.warn.color

    /// The colour of a task's state: working is in progress, pending is yours,
    /// done passed, closed stopped, queued waits.
    static func state(_ state: TaskState) -> Color {
        switch state {
        case .queued: return .weak
        case .working: return .run
        case .pending: return .warn
        case .done: return .ok
        case .closed: return .err
        }
    }
}

/// The spacing the pages share.
enum ThemeSpacing {
    static let edge: CGFloat = 20
    static let rowVertical: CGFloat = 10
    static let captionGap: CGFloat = 4
}
