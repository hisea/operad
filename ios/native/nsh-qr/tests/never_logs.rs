//! The module never logs what the camera read: no source file prints, logs or
//! formats a code's text into a message. A crude check on the source, kept
//! because the token is in the text.

use std::fs;
use std::path::Path;

const FORBIDDEN: [&str; 9] = ["println!", "eprintln!", "print!", "eprint!", "dbg!", "log::", "tracing::", "NSLog", "write!("];

fn sources(dir: &Path, found: &mut Vec<std::path::PathBuf>) {
    for entry in fs::read_dir(dir).expect("the source folder reads") {
        let path = entry.expect("an entry").path();
        if path.is_dir() {
            sources(&path, found);
        } else if path.extension().is_some_and(|extension| extension == "rs") {
            found.push(path);
        }
    }
}

#[test]
fn no_source_prints_or_logs() {
    let mut files = Vec::new();
    sources(&Path::new(env!("CARGO_MANIFEST_DIR")).join("src"), &mut files);
    assert!(files.len() >= 3, "the module's sources were not found");
    for file in files {
        let text = fs::read_to_string(&file).expect("a source reads");
        // The tests of a file may print what they check; the code above them may not.
        let code = text.split("#[cfg(test)]").next().unwrap_or_default();
        for word in FORBIDDEN {
            assert!(!code.contains(word), "{} has {word}", file.display());
        }
    }
}
