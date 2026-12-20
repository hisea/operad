//! The camera on iOS: an `AVCaptureSession` with a QR metadata output, drawn by
//! an `AVCaptureVideoPreviewLayer` that is the layer of the component's own
//! view, so the page's frame (its size, its radius) is the camera's. Nothing is
//! presented over the app, and a person who does not allow the camera never
//! sees one. What a code says goes to the page and nowhere else.

use std::{cell::RefCell, time::Instant};

use block2::RcBlock;
use dispatch2::DispatchQueue;
use nsh_core::{JsonValue, prelude::*};
use nsh_platform_ios::{ComponentContext, Components, NativeComponent};
use objc2::{
    DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send,
    ClassType,
    rc::Retained,
    runtime::{AnyClass, Bool, ProtocolObject},
};
use objc2_av_foundation::{
    AVCaptureConnection, AVCaptureDevice, AVCaptureDeviceInput, AVCaptureMetadataOutput,
    AVCaptureMetadataOutputObjectsDelegate, AVCaptureSession, AVCaptureVideoPreviewLayer,
    AVLayerVideoGravityResizeAspectFill, AVMediaTypeVideo, AVMetadataMachineReadableCodeObject,
    AVMetadataObject, AVMetadataObjectTypeQRCode,
};
use objc2_foundation::{NSArray, NSBundle, NSObject, NSObjectProtocol, NSString};
use objc2_ui_kit::UIView;
use serde_json::json;
use tokio::sync::oneshot;

use crate::{
    access::{Access, access},
    gate::Gate,
};

/// The name TSX gives `nativeComponent`.
const COMPONENT: &str = "operad.qr-scanner";

/// What the system says of the camera. Main thread.
pub(crate) fn current_access() -> Access {
    let described = NSBundle::mainBundle()
        .objectForInfoDictionaryKey(&NSString::from_str("NSCameraUsageDescription"))
        .is_some();
    // SAFETY: AVFoundation's documented class methods and constant, on the main thread.
    let (has_camera, status) = unsafe {
        let Some(video) = AVMediaTypeVideo else {
            return Access::Unavailable;
        };
        (
            AVCaptureDevice::defaultDeviceWithMediaType(video).is_some(),
            AVCaptureDevice::authorizationStatusForMediaType(video).0,
        )
    };
    access(described, has_camera, status)
}

/// `Scanner.prepare()`: asks the person when they were not asked, and says what the camera can do.
pub(crate) async fn prepare() -> &'static str {
    let Ok(now) = run_on_main_thread(current_access).await else {
        return Access::Unavailable.word();
    };
    if now != Access::Ask {
        return now.word();
    }
    let (answer, asked) = oneshot::channel::<bool>();
    let sent = run_on_main_thread(move || {
        let answer = RefCell::new(Some(answer));
        let handler = RcBlock::new(move |granted: Bool| {
            if let Some(answer) = answer.borrow_mut().take() {
                let _ = answer.send(granted.as_bool());
            }
        });
        // SAFETY: AVFoundation's documented class method; the handler runs once.
        unsafe {
            if let Some(video) = AVMediaTypeVideo {
                AVCaptureDevice::requestAccessForMediaType_completionHandler(video, &handler);
            }
        }
    })
    .await;
    if sent.is_err() {
        return Access::Unavailable.word();
    }
    match asked.await {
        Ok(true) => Access::Ready.word(),
        _ => Access::Denied.word(),
    }
}

pub(crate) fn register(components: &Components) {
    components.register(
        COMPONENT,
        std::rc::Rc::new(|context: ComponentContext| -> Box<dyn NativeComponent> {
            Box::new(Scanner::new(context))
        }),
    );
}

define_class!(
    /// A view whose layer is the camera's preview.
    #[unsafe(super(UIView))]
    #[thread_kind = MainThreadOnly]
    struct PreviewView;

    impl PreviewView {
        #[unsafe(method(layerClass))]
        fn layer_class() -> &'static AnyClass {
            AVCaptureVideoPreviewLayer::class()
        }
    }
);

struct DelegateIvars {
    context: ComponentContext,
    gate: RefCell<Gate>,
    since: Instant,
}

define_class!(
    /// Hands the text of a QR code to the page.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = DelegateIvars]
    struct ScanDelegate;

    unsafe impl NSObjectProtocol for ScanDelegate {}

    unsafe impl AVCaptureMetadataOutputObjectsDelegate for ScanDelegate {
        #[unsafe(method(captureOutput:didOutputMetadataObjects:fromConnection:))]
        fn did_output(
            &self,
            _output: &AVCaptureMetadataOutput,
            objects: &NSArray<AVMetadataObject>,
            _connection: &AVCaptureConnection,
        ) {
            for object in objects.iter() {
                let Some(code) = object.downcast_ref::<AVMetadataMachineReadableCodeObject>() else {
                    continue;
                };
                // SAFETY: a documented property.
                let Some(text) = (unsafe { code.stringValue() }) else {
                    continue;
                };
                let now = u64::try_from(self.ivars().since.elapsed().as_millis()).unwrap_or(u64::MAX);
                let read = self.ivars().gate.borrow_mut().pass(&text.to_string(), now);
                if let Some(read) = read {
                    self.ivars().context.emit("scan", json!({ "text": read.text() }));
                }
            }
        }
    }
);

struct Scanner {
    view: Retained<PreviewView>,
    context: ComponentContext,
    delegate: Retained<ScanDelegate>,
    session: Option<Retained<AVCaptureSession>>,
}

/// A session handed to the thread that starts it: `AVCaptureSession` documents `startRunning` and `stopRunning` as
/// blocking calls to make off the main thread.
struct Sent(Retained<AVCaptureSession>);
// SAFETY: AVFoundation documents the session safe to use from any thread.
unsafe impl Send for Sent {}

impl Scanner {
    fn new(context: ComponentContext) -> Self {
        let mtm = MainThreadMarker::new().expect("a component is made on the main thread");
        let view: Retained<PreviewView> = unsafe { msg_send![PreviewView::alloc(mtm), init] };
        view.setClipsToBounds(true);
        let delegate = ScanDelegate::alloc(mtm).set_ivars(DelegateIvars {
            context: context.clone(),
            gate: RefCell::new(Gate::new()),
            since: Instant::now(),
        });
        let delegate: Retained<ScanDelegate> = unsafe { msg_send![super(delegate), init] };
        Self { view, context, delegate, session: None }
    }

    fn start(&mut self) {
        if self.session.is_some() {
            return;
        }
        match current_access() {
            Access::Ready => {}
            other => {
                self.context.emit("state", json!({ "state": other.word() }));
                return;
            }
        }
        // SAFETY: AVFoundation's documented API, on the main thread; the session is configured before it runs.
        let session = unsafe {
            let Some(video) = AVMediaTypeVideo else { return };
            let Some(device) = AVCaptureDevice::defaultDeviceWithMediaType(video) else { return };
            let Ok(input) = AVCaptureDeviceInput::deviceInputWithDevice_error(&device) else {
                self.context.emit("state", json!({ "state": "unavailable" }));
                return;
            };
            let session = AVCaptureSession::new();
            let output = AVCaptureMetadataOutput::new();
            if !session.canAddInput(&input) || !session.canAddOutput(&output) {
                self.context.emit("state", json!({ "state": "unavailable" }));
                return;
            }
            session.addInput(&input);
            session.addOutput(&output);
            output.setMetadataObjectsDelegate_queue(
                Some(ProtocolObject::from_ref(&*self.delegate)),
                Some(DispatchQueue::main()),
            );
            output.setMetadataObjectTypes(Some(&NSArray::from_slice(&[AVMetadataObjectTypeQRCode])));
            if let Ok(layer) = self.view.layer().downcast::<AVCaptureVideoPreviewLayer>() {
                layer.setSession(Some(&session));
                if let Some(fill) = AVLayerVideoGravityResizeAspectFill {
                    layer.setVideoGravity(fill);
                }
            }
            session
        };
        let sent = Sent(session.clone());
        std::thread::spawn(move || {
            let sent = sent;
            // SAFETY: see `Sent`.
            unsafe { sent.0.startRunning() };
        });
        self.session = Some(session);
        self.context.emit("state", json!({ "state": "ready" }));
    }

    fn stop(&mut self) {
        self.delegate.ivars().gate.borrow_mut().reset();
        if let Some(session) = self.session.take() {
            let sent = Sent(session);
            std::thread::spawn(move || {
                let sent = sent;
                // SAFETY: see `Sent`.
                unsafe { sent.0.stopRunning() };
            });
        }
    }
}

impl NativeComponent for Scanner {
    fn view(&self) -> &UIView {
        &self.view
    }

    fn set_prop(&mut self, name: &str, value: Option<&JsonValue>) {
        if name != "active" {
            return;
        }
        if value.and_then(JsonValue::as_bool) == Some(true) {
            self.start();
        } else {
            self.stop();
        }
    }
}

impl Drop for Scanner {
    fn drop(&mut self) {
        self.stop();
    }
}
