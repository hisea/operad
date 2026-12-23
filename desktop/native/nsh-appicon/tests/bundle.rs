use std::path::{Path, PathBuf};

use nsh_appicon::bundle::resources_of;

#[test]
fn a_bundled_program_has_resources_and_a_loose_one_has_none() {
    assert_eq!(
        resources_of(Path::new("/Applications/a b.app/Contents/MacOS/operad")),
        Some(PathBuf::from("/Applications/a b.app/Contents/Resources"))
    );
    assert_eq!(resources_of(Path::new("/tmp/target/debug/operad")), None);
    assert_eq!(resources_of(Path::new("/tmp/MacOS/operad")), None);
    assert_eq!(resources_of(Path::new("operad")), None);
}
