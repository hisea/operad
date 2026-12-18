// Links libtailscale's static archive (vendor/, built with libtailscale's own
// `make libtailscale_ios_sim_arm64.a` at the commit operad pins) into the
// app's binary, for the arm64 iOS simulator only. Everywhere else the probe
// says it is not there.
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
    if os != "ios" || abi != "sim" || arch != "aarch64" {
        return;
    }
    let vendor = crate_dir().join("vendor");
    println!("cargo:rerun-if-changed={}", vendor.join("libtailscale_ios_sim_arm64.a").display());
    println!("cargo:rustc-link-search=native={}", vendor.display());
    println!("cargo:rustc-link-lib=static=tailscale_ios_sim_arm64");
    println!("cargo:rustc-link-lib=framework=CoreFoundation");
    println!("cargo:rustc-link-lib=framework=Security");
    println!("cargo:rustc-link-lib=resolv");
    println!("cargo:rustc-cfg=tailnet_linked");
}
