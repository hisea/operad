import AVFoundation
import SwiftUI

/// The camera preview that reads the QR code `operad pair` prints.
///
/// A scan is delivered on the main queue as the raw payload; the pairing screen
/// parses it. The camera is not required: on the simulator, or when access was
/// refused, the view stays blank and the fields below it still work.
struct QRScannerView: UIViewRepresentable {
    /// The generated API has a type called `Context` too, so SwiftUI's is named in full.
    typealias ViewContext = UIViewRepresentableContext<QRScannerView>

    let onCode: (String) -> Void

    func makeUIView(context: ViewContext) -> ScannerView {
        let view = ScannerView()
        view.onCode = onCode
        view.start()
        return view
    }

    func updateUIView(_ uiView: ScannerView, context: ViewContext) {
        uiView.onCode = onCode
    }

    static func dismantleUIView(_ uiView: ScannerView, coordinator: Void) {
        uiView.stop()
    }
}

/// The session calls that `ScannerView` makes, so a test can check their
/// order without a camera.
protocol ScannerSession: AnyObject {
    var isRunning: Bool { get }
    func beginConfiguration()
    func commitConfiguration()
    func addCameraInput() -> Bool
    func addCodeOutput(delegate: AVCaptureMetadataOutputObjectsDelegate) -> Bool
    func startRunning()
    func stopRunning()
}

extension AVCaptureSession: ScannerSession {
    func addCameraInput() -> Bool {
        guard
            let device = AVCaptureDevice.default(for: .video),
            let input = try? AVCaptureDeviceInput(device: device),
            canAddInput(input)
        else {
            return false
        }
        addInput(input)
        return true
    }

    func addCodeOutput(delegate: AVCaptureMetadataOutputObjectsDelegate) -> Bool {
        let output = AVCaptureMetadataOutput()
        guard canAddOutput(output) else { return false }
        addOutput(output)
        output.setMetadataObjectsDelegate(delegate, queue: .main)
        output.metadataObjectTypes = [.qr]
        return true
    }
}

/// An `AVCaptureVideoPreviewLayer` backed by a QR metadata output.
final class ScannerView: UIView {
    var onCode: ((String) -> Void)?

    private let session: AVCaptureSession
    private let camera: ScannerSession
    private let delegate = QRMetadataDelegate()
    /// Internal for the test seam: the test waits for the configuration queue
    /// to drain before it reads the recorded calls.
    let queue = DispatchQueue(label: "io.operad.ios.qr-scanner")
    private var configured = false

    /// `camera` is the seam a test replaces. When it is a real capture session
    /// the preview layer shows that same session, so the preview, the
    /// configuration and the start/stop calls can never diverge.
    init(camera: ScannerSession? = nil) {
        let camera = camera ?? AVCaptureSession()
        self.camera = camera
        self.session = (camera as? AVCaptureSession) ?? AVCaptureSession()
        super.init(frame: .zero)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }

    private var previewLayer: AVCaptureVideoPreviewLayer {
        layer as! AVCaptureVideoPreviewLayer
    }

    func start() {
        previewLayer.session = session
        previewLayer.videoGravity = .resizeAspectFill
        delegate.onCode = { [weak self] code in
            DispatchQueue.main.async { self?.onCode?(code) }
        }

        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized:
            configure()
        case .notDetermined:
            AVCaptureDevice.requestAccess(for: .video) { [weak self] granted in
                guard granted else { return }
                self?.configure()
            }
        default:
            break // refused or restricted: the fields below are the way in
        }
    }

    func stop() {
        queue.async { [camera] in
            if camera.isRunning { camera.stopRunning() }
        }
    }

    /// Adds the camera input and the QR output inside one configuration block.
    /// Returns whether both were added. Internal for the test seam.
    private func addCapture() -> Bool {
        camera.beginConfiguration()
        defer { camera.commitConfiguration() }

        guard camera.addCameraInput() else { return false }
        return camera.addCodeOutput(delegate: delegate)
    }

    /// Internal for the test seam: a test drives the same queue `start()` does.
    func configure() {
        queue.async { [weak self] in
            guard let self, !self.configured, !self.camera.isRunning else { return }
            guard self.addCapture() else { return }
            self.configured = true
            self.camera.startRunning()
        }
    }
}

private final class QRMetadataDelegate: NSObject, AVCaptureMetadataOutputObjectsDelegate {
    var onCode: ((String) -> Void)?

    func metadataOutput(
        _ output: AVCaptureMetadataOutput,
        didOutput metadataObjects: [AVMetadataObject],
        from connection: AVCaptureConnection
    ) {
        guard
            let code = metadataObjects.first as? AVMetadataMachineReadableCodeObject,
            code.type == .qr,
            let value = code.stringValue
        else {
            return
        }
        onCode?(value)
    }
}
