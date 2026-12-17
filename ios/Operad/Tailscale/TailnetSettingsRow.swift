import SwiftUI

/// The tailnet node in Settings: the switch with the node's state word (and the
/// tailnet's name while it runs), what the switch does, the login link while
/// Tailscale waits for one, the last start failure, and the log out that
/// forgets the node.
struct TailnetSettingsRow: View {
    let manager: TailnetNodeManager

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            control
            Text(TailnetWords.caption)
                .font(.footnote)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("settings.tailnet.caption")
            if let url = manager.loginURL {
                loginRow(url)
            }
            if let message = manager.message {
                Text(verbatim: message)
                    .font(.footnote)
                    .foregroundStyle(.red)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("settings.tailnet.message")
            }
            // The login state is stored even while the switch is off, so the
            // row that forgets it stays reachable.
            logOutRow
        }
    }

    private var enabled: Binding<Bool> {
        Binding(
            get: { manager.isEnabled },
            set: { enabled in
                Task { await manager.setEnabled(enabled) }
            }
        )
    }

    /// The switch and the node's word: stopped, needs login or running, with
    /// the tailnet's name while it runs.
    private var control: some View {
        HStack(alignment: .center, spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Text(TailnetWords.title)
                    .font(.body)
                    .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: 6) {
                    Text(manager.stateText)
                        .accessibilityIdentifier("settings.tailnet.state")
                    if let tailnet = manager.tailnetName {
                        Text(verbatim: "· \(tailnet)")
                            .lineLimit(1)
                            .truncationMode(.middle)
                            .accessibilityIdentifier("settings.tailnet.name")
                    }
                }
                .font(.footnote)
                .foregroundStyle(.secondary)
            }
            Spacer(minLength: 8)
            Toggle(TailnetWords.title, isOn: enabled)
                .labelsHidden()
                .accessibilityIdentifier("settings.tailnet.toggle")
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("settings.tailnet.control")
    }

    /// The login URL Tailscale is waiting on. The app opens it when it
    /// arrives; the row opens it again after the person closes the sheet.
    private func loginRow(_ url: URL) -> some View {
        Button {
            manager.openLoginPage()
        } label: {
            HStack(spacing: 12) {
                Text(TailnetWords.logIn)
                    .font(.body)
                Spacer(minLength: 8)
                Text(verbatim: url.absoluteString)
                    .font(.footnote.monospaced())
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .accessibilityIdentifier("settings.tailnet.url")
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("settings.tailnet.login")
    }

    /// Log out forgets the node's state: the next switch-on is a new node.
    private var logOutRow: some View {
        Button(role: .destructive) {
            Task { await manager.logOut() }
        } label: {
            Text(TailnetWords.logOut)
                .font(.body)
                .foregroundStyle(.red)
                .frame(maxWidth: .infinity, minHeight: 24, alignment: .leading)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("settings.tailnet.logout")
    }
}
