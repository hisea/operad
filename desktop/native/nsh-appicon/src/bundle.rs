//! Where a bundled program's Resources are.

use std::path::{Path, PathBuf};

/// The Resources folder of the bundle `program` is the executable of:
/// `<name>.app/Contents/MacOS/<program>` has `<name>.app/Contents/Resources`.
pub fn resources_of(program: &Path) -> Option<PathBuf> {
    let macos = program.parent()?;
    let contents = macos.parent()?;
    (macos.file_name()? == "MacOS" && contents.file_name()? == "Contents")
        .then(|| contents.join("Resources"))
}
