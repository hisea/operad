//! The register is asked about an app every Mac has and one none has, and a
//! bundle made here is read. No app is started.
#![cfg(target_os = "macos")]

use std::fs;

use nsh_apps::apps::{NOT_AN_APP, app_at, app_name, installed};

#[test]
fn only_installed_identifiers_answer_in_the_order_given() {
    let asked = ["io.operad.no-such-app", "com.apple.finder"].map(String::from);
    assert_eq!(installed(asked.to_vec()), vec!["com.apple.finder"]);
}

#[test]
fn an_app_bundle_gives_its_identifier_and_name_and_a_plain_folder_none() {
    let root = std::env::temp_dir().join(format!("nsh-apps-{}", std::process::id()));
    let bundle = root.join("My Editor.app");
    fs::create_dir_all(bundle.join("Contents")).expect("the folders");
    fs::write(
        bundle.join("Contents/Info.plist"),
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><plist version=\"1.0\"><dict>\
         <key>CFBundleIdentifier</key><string>io.operad.test.editor</string></dict></plist>",
    )
    .expect("the plist");
    let plain = root.join("plain");
    fs::create_dir_all(&plain).expect("a folder");
    assert_eq!(
        app_at(&bundle),
        Ok(("io.operad.test.editor".into(), "My Editor".into()))
    );
    assert_eq!(app_at(&plain), Err(NOT_AN_APP));
    fs::remove_dir_all(&root).expect("removed");
}

#[test]
fn a_name_shown_with_its_extension_loses_it() {
    assert_eq!(app_name("Zed.app"), "Zed");
    assert_eq!(app_name("Zed"), "Zed");
    assert_eq!(app_name("app.apple"), "app.apple");
}
