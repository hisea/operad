import SwiftUI

@main
struct OperadApp: App {
    @State private var model: AppModel

    init() {
        // A unit-test run hosts the app: it starts unpaired and without a
        // node, so the tests own the Keychain item and the network.
        let isTestHost = ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil
        _model = State(initialValue: isTestHost ? AppModel(store: PairingStore(defaults: UserDefaults(suiteName: "io.operad.ios.test-host") ?? .standard, tokens: TokenStore(service: "io.operad.ios.test-host"))) : AppModel.live())
    }

    var body: some Scene {
        WindowGroup {
            RootView(model: model)
        }
    }
}
