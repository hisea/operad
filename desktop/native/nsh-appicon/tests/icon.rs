//! Sets this process's own icon and reads it back from AppKit. The process has
//! no bundle, so nothing shows in the Dock.

#[cfg(target_os = "macos")]
fn main() {
    use nsh_appicon::icon::{NOT_AN_IMAGE, UNAVAILABLE, set};
    use objc2::MainThreadMarker;
    use objc2_app_kit::NSApplication;

    // The look's own files, whose pixels differ.
    let dark = include_bytes!("../../../assets/icon/dark/AppIcon-macos-1024.png");
    let light = include_bytes!("../../../assets/icon/light/AppIcon-macos-1024.png");
    let app = NSApplication::sharedApplication(MainThreadMarker::new().expect("the main thread"));
    let shown = || {
        app.applicationIconImage()
            .and_then(|image| image.TIFFRepresentation())
            .expect("the app has an icon")
            .to_vec()
    };

    assert_eq!(set(dark), Ok(()));
    let first = shown();
    assert_eq!(set(light), Ok(()));
    let second = shown();
    assert!(first != second, "the icon did not change");
    assert_eq!(set(dark), Ok(()));
    assert!(shown() == first, "the first icon did not come back");

    // What is not an image leaves the icon as it was.
    assert_eq!(set(b"not an image"), Err(NOT_AN_IMAGE));
    assert!(shown() == first, "a refused image changed the icon");

    // AppKit is not touched off the main thread.
    let elsewhere = std::thread::spawn(|| set(light)).join().expect("the thread ends");
    assert_eq!(elsewhere, Err(UNAVAILABLE));
    assert!(shown() == first, "another thread changed the icon");
    println!("the icon is set, replaced and kept");
}

#[cfg(not(target_os = "macos"))]
fn main() {
    use nsh_appicon::icon::{UNAVAILABLE, set};
    assert_eq!(set(&[]), Err(UNAVAILABLE));
}
