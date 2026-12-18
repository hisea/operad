import Foundation

/// Every word the app shows a person, in one place.
///
/// The first part is ADR 0002 D2's words. The second part is what the pages
/// cannot do without and D2 does not have: those wait for the owner's
/// agreement, and the repository's step 7 result lists them. A view takes its
/// text from here or from the server (names, reasons, messages), never from a
/// literal of its own.
enum Words {
    // MARK: ADR 0002 D2

    static let bots = "Bots"
    static let bot = "Bot"
    static let projects = "Projects"
    static let project = "Project"
    static let chat = "Chat"
    static let tasks = "Tasks"
    static let task = "Task"
    static let queue = "Queue"
    static let inbox = "Inbox"
    static let model = "Model"
    static let report = "Report"
    static let brief = "Brief"

    /// A task's five states.
    static func state(_ state: TaskState) -> String {
        switch state {
        case .queued: return "Queued"
        case .working: return "Working"
        case .pending: return "Pending"
        case .done: return "Done"
        case .closed: return "Closed"
        }
    }

    /// A task's four actions.
    static let done = "Done"
    static let close = "Close"
    static let moveToFront = "Move to front"
    static let runChecksAgain = "Run checks again"

    /// The button beside a load that failed, which loads it again (owner, 2026-12-18).
    static let tryAgain = "Try again"

    // MARK: Not in D2, waiting for the owner

    /// The step beside a working task (ADR 0002 D3, D5 and D2's "in review").
    static func step(_ step: TaskStep) -> String {
        switch step {
        case .prepare: return "prepare"
        case .work: return "work"
        case .check: return "check"
        case .merge: return "merge"
        case .review: return "in review"
        }
    }

    // Pairing.
    static let pair = "Pair"
    static let unpair = "Unpair"
    static let address = "Address"
    static let token = "Token"
    static let scanHint = "Scan the code `operad pair` shows."
    static let notALink = "this is not a link"
    static let wrongScheme = "this is not an operad:// link"
    static let wrongHost = "this link does not point at pairing"
    static let missingURL = "the address is missing"
    static let invalidURL = "the address must be http or https with a host"
    static let plainHTTPNeedsHTTPS = "Plain HTTP works only for an address on this network: a private IP address, a .local name or a name without a dot. Use https for this address."
    static let missingToken = "the token is missing"
    static let invalidToken = "the token is empty"
    static let tokenRefused = "the server refused the token: pair again"
    static func keychainFailed(_ status: Int32) -> String { "the token could not be kept (Keychain \(status))" }

    // Chat and inbox.
    static let send = "Send"
    static let answer = "Answer"
    static let nothingWaits = "Nothing waits for you."
    static let none = "None yet."
    static let reconnecting = "Reconnecting…"

    // Done past a failed check or a review's findings (ADR 0002 D5, D6).
    static let doneAnyway = "Done anyway"
    static let cancel = "Cancel"

    // Settings.
    static let settings = "Settings"
}
