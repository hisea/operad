import Foundation
import Network

/// What the phone's network path is, as far as the tailnet node goes.
struct NetworkPathSnapshot: Equatable, Sendable {
    /// Whether a Wi-Fi network is up.
    var isOnWifi: Bool
    /// Changes whenever the network path changes.
    var epoch: Int
    /// Whether `NWPathMonitor` has reported at least once. Before that the
    /// phone's network is not known.
    var isKnown: Bool = true
}

/// A source of the phone's network that tells its observers when the path
/// changes, so the tailnet node can recover without waiting for a request to
/// fail first.
protocol NetworkPathObserving: Sendable {
    var current: NetworkPathSnapshot { get }
    func addNetworkObserver(_ observer: @escaping @Sendable (NetworkPathSnapshot) -> Void)
}

/// The phone's network, from `NWPathMonitor`.
///
/// One monitor for the process: it costs nothing while idle, and every reader
/// sees the same snapshot. Until the monitor reports, the snapshot says the
/// network is unknown.
final class NetworkPathMonitor: NetworkPathObserving, @unchecked Sendable {
    static let shared = NetworkPathMonitor()

    private let lock = NSLock()
    private var stored = NetworkPathSnapshot(isOnWifi: false, epoch: 0, isKnown: false)
    private var observers: [@Sendable (NetworkPathSnapshot) -> Void] = []
    private let monitor = NWPathMonitor()

    private init() {
        monitor.pathUpdateHandler = { [weak self] path in
            guard let self else { return }
            lock.lock()
            let snapshot = NetworkPathSnapshot(
                isOnWifi: path.usesInterfaceType(.wifi),
                epoch: stored.epoch + 1,
                isKnown: true
            )
            stored = snapshot
            let observers = observers
            lock.unlock()
            for observer in observers { observer(snapshot) }
        }
        monitor.start(queue: DispatchQueue(label: "io.operad.ios.network-path"))
    }

    var current: NetworkPathSnapshot {
        lock.lock()
        defer { lock.unlock() }
        return stored
    }

    func addNetworkObserver(_ observer: @escaping @Sendable (NetworkPathSnapshot) -> Void) {
        lock.lock()
        observers.append(observer)
        lock.unlock()
    }
}
