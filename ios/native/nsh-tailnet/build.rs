// Links libtailscale's static archive (vendor/, built by
// `bash scripts/build-libtailscale-ios.sh` at the commit operad pins) into the
// iOS app binary for both arm64 simulator and arm64 device targets. On other
// targets (macOS host tests, headless checks) the crate compiles without the
// archive so all Rust unit tests run without iOS libraries.
use std::path::PathBuf;

fn crate_dir() -> PathBuf {
    let manifest = std::env::var("CARGO_MANIFEST_DIR").unwrap();
    match std::fs::read_to_string(format!("{manifest}/nsh-source-dir")) {
        Ok(dir) => PathBuf::from(dir.trim()),
        Err(_) => PathBuf::from(manifest),
    }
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
    let vendor = crate_dir().join("vendor");
    let archive_path = vendor.join(format!("lib{archive_name}.a"));
    println!("cargo:rerun-if-changed={}", archive_path.display());
    if !archive_path.exists() {
        println!(
            "cargo:warning=lib{archive_name}.a is missing in {}; run `bash scripts/build-libtailscale-ios.sh`",
            vendor.display()
        );
        return;
    }
    println!("cargo:rustc-link-search=native={}", vendor.display());
    println!("cargo:rustc-link-lib=static={archive_name}");
    println!("cargo:rustc-link-lib=framework=CoreFoundation");
    println!("cargo:rustc-link-lib=framework=Security");
    println!("cargo:rustc-link-lib=resolv");
    println!("cargo:rustc-cfg=tailnet_linked");
}
