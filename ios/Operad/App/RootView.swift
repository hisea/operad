import SwiftUI

/// Pairing until a server is paired; then the fixed pages (ADR 0002 D10) as
/// tabs: the inbox, projects, bots and tasks, and Settings.
struct RootView: View {
    let model: AppModel
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        Group {
            if let server = model.server {
                PagesView(model: model, server: server)
                    .id(model.pairCount)
            } else {
                PairingView(model: model)
            }
        }
        .tint(Color.accText)
        .onOpenURL { url in
            model.pair(scanned: url.absoluteString)
        }
        .onChange(of: scenePhase) { _, phase in
            guard let tailnet = model.tailnet else { return }
            _Concurrency.Task {
                switch phase {
                case .active: await tailnet.enteredForeground()
                case .background: await tailnet.enteredBackground(streamOpen: false)
                default: break
                }
            }
        }
    }
}

/// The tabs of a paired app. Each page's model is made once per pair.
struct PagesView: View {
    let model: AppModel
    let server: any OperadServer

    var body: some View {
        TabView {
            NavigationStack { InboxPage(model: InboxModel(server: server)) }
                .tabItem { Label(Words.inbox, systemImage: "tray") }
            NavigationStack { ProjectsPage(model: ProjectsModel(server: server)) }
                .tabItem { Label(Words.projects, systemImage: "folder") }
            NavigationStack { BotsPage(model: BotsModel(server: server)) }
                .tabItem { Label(Words.bots, systemImage: "person.crop.circle") }
            NavigationStack { TasksPage(model: TasksModel(server: server)) }
                .tabItem { Label(Words.tasks, systemImage: "checklist") }
            NavigationStack { SettingsPage(model: model) }
                .tabItem { Label(Words.settings, systemImage: "gearshape") }
        }
    }
}

/// The paired server, Unpair, and the tailnet node.
struct SettingsPage: View {
    let model: AppModel

    var body: some View {
        List {
            if let credentials = model.credentials {
                Section {
                    LabeledContent(Words.address) {
                        Text(verbatim: credentials.url.absoluteString)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }
                    Button(Words.unpair, role: .destructive) { model.unpair() }
                }
            }
            if let tailnet = model.tailnet {
                Section {
                    TailnetSettingsRow(manager: tailnet)
                }
            }
        }
        .navigationTitle(Words.settings)
    }
}
