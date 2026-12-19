// Links libtailscale's static archive (vendor/, built by
// `bash scripts/build-libtailscale.sh` in this package) into the iOS app binary
// for both arm64 simulator and arm64 device targets. On other targets (macOS
// host tests, headless checks) the crate compiles without the archive so all
// Rust unit tests run without iOS libraries.
use std::path::{Path, PathBuf};

fn crate_dir() -> PathBuf {
    let manifest = std::env::var("CARGO_MANIFEST_DIR").unwrap();
    let source_dir = Path::new(&manifest).join("nsh-source-dir");
    match std::fs::read_to_string(&source_dir) {
        Ok(dir) => {
            println!("cargo:rerun-if-changed={}", source_dir.display());
            PathBuf::from(dir.trim())
        }
        Err(_) => PathBuf::from(manifest),
    }
}

fn pinned_commit(script: &Path) -> Option<String> {
    let text = std::fs::read_to_string(script).ok()?;
    for line in text.lines() {
        let Some(rest) = line.trim().strip_prefix("commit=\"") else {
            continue;
        };
        let end = rest.find('"')?;
        return Some(rest[..end].to_string());
    }
    None
}

fn cache_archive(archive_file: &str, commit: &str) -> Option<PathBuf> {
    let root = match std::env::var_os("NSH_TAILNET_CACHE") {
        Some(value) if !value.is_empty() => PathBuf::from(value),
        _ => PathBuf::from(std::env::var_os("HOME")?)
            .join("Library")
            .join("Caches")
            .join("nsh-tailnet"),
    };
    let archive = root
        .join("libtailscale-ios")
        .join(commit)
        .join(archive_file);
    archive.is_file().then_some(archive)
}

fn main() {
    println!("cargo:rustc-check-cfg=cfg(tailnet_linked)");
    let os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    let abi = std::env::var("CARGO_CFG_TARGET_ABI").unwrap_or_default();
    let arch = std::env::var("CARGO_CFG_TARGET_ARCH").unwrap_or_default();
    if os != "ios" || arch != "aarch64" {
        return;
    }
    let archive_name = match abi.as_str() {
        "sim" => "tailscale_ios_sim_arm64",
        "" => "tailscale_ios",
        _ => return,
    };
    let crate_dir = crate_dir();
    let vendor = crate_dir.join("vendor");
    let archive_file = format!("lib{archive_name}.a");
    let vendor_archive = vendor.join(&archive_file);
    let script = crate_dir.join("scripts").join("build-libtailscale.sh");
    if script.is_file() {
        println!("cargo:rerun-if-changed={}", script.display());
    }

    let (archive_path, search_dir) = if vendor_archive.is_file() {
        (vendor_archive.clone(), vendor.clone())
    } else if let Some(cached) = pinned_commit(&script)
        .as_deref()
        .and_then(|commit| cache_archive(&archive_file, commit))
    {
        let directory = cached.parent().unwrap_or(&vendor).to_path_buf();
        (cached, directory)
    } else {
        println!("cargo:rerun-if-changed={}", vendor_archive.display());
        println!(
            "cargo:warning={archive_file} is missing in {}; run `bash scripts/build-libtailscale.sh` in {}",
            vendor.display(),
            crate_dir.display()
        );
        return;
    };

    println!("cargo:rerun-if-changed={}", archive_path.display());
    println!("cargo:rustc-link-search=native={}", search_dir.display());
    println!("cargo:rustc-link-lib=static={archive_name}");
    println!("cargo:rustc-link-lib=framework=CoreFoundation");
    println!("cargo:rustc-link-lib=framework=Security");
    println!("cargo:rustc-link-lib=resolv");
    println!("cargo:rustc-cfg=tailnet_linked");
}
