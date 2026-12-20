//! Exercises build.rs's archive lookup without an iOS compiler: the script is
//! compiled and run with fake Cargo environment variables.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::sync::atomic::{AtomicUsize, Ordering};

static NEXT: AtomicUsize = AtomicUsize::new(0);
const COMMIT: &str = "0123456789abcdef0123456789abcdef01234567";
const OTHER_COMMIT: &str = "ffffffffffffffffffffffffffffffffffffffff";

struct TempDir(PathBuf);

impl TempDir {
    fn new(name: &str) -> Self {
        let path = std::env::temp_dir().join(format!(
            "nsh-tailnet-build-rs-{name}-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).expect("create temp dir");
        Self(path)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn compile_build_rs(dir: &Path) -> PathBuf {
    let binary = dir.join("build-rs");
    let rustc = std::env::var_os("RUSTC").unwrap_or_else(|| "rustc".into());
    let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("build.rs");
    let output = Command::new(rustc)
        .arg("--edition=2024")
        .arg(&source)
        .arg("-o")
        .arg(&binary)
        .output()
        .expect("run rustc");
    assert!(
        output.status.success(),
        "build.rs compile failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    binary
}

fn make_crate(dir: &Path) -> PathBuf {
    let crate_dir = dir.join("crate");
    fs::create_dir_all(crate_dir.join("scripts")).expect("create crate scripts");
    fs::write(
        crate_dir.join("scripts").join("build-libtailscale.sh"),
        format!("commit=\"{COMMIT}\"\n"),
    )
    .expect("write pinned script");
    crate_dir
}

fn write_archive(path: &Path, bytes: &[u8]) {
    fs::create_dir_all(path.parent().expect("archive parent")).expect("create archive dir");
    fs::write(path, bytes).expect("write archive");
}

fn make_manifest(dir: &Path, package: &Path) -> PathBuf {
    let manifest = dir.join("manifest");
    fs::create_dir_all(&manifest).expect("create manifest dir");
    fs::write(
        manifest.join("nsh-source-dir"),
        format!("{}\n", package.display()),
    )
    .expect("write nsh-source-dir");
    manifest
}

fn run_build_rs(
    binary: &Path,
    manifest_dir: &Path,
    home: &Path,
    cache: Option<&Path>,
) -> String {
    let mut command = Command::new(binary);
    command
        .env("CARGO_MANIFEST_DIR", manifest_dir)
        .env("CARGO_CFG_TARGET_OS", "ios")
        .env("CARGO_CFG_TARGET_ABI", "sim")
        .env("CARGO_CFG_TARGET_ARCH", "aarch64")
        .env("HOME", home)
        .env_remove("NSH_TAILNET_CACHE");
    if let Some(cache) = cache {
        command.env("NSH_TAILNET_CACHE", cache);
    }
    let output: Output = command.output().expect("run build.rs");
    assert!(
        output.status.success(),
        "build.rs failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).into_owned()
}

#[test]
fn vendor_archive_is_linked_before_the_cache() {
    let temp = TempDir::new("vendor");
    let binary = compile_build_rs(temp.path());
    let crate_dir = make_crate(temp.path());
    let vendor = crate_dir.join("vendor");
    write_archive(&vendor.join("libtailscale_ios_sim_arm64.a"), b"vendor");
    let cache = temp.path().join("cache");
    let cached = cache
        .join("libtailscale-ios")
        .join(COMMIT)
        .join("libtailscale_ios_sim_arm64.a");
    write_archive(&cached, b"cache");

    let out = run_build_rs(
        &binary,
        &crate_dir,
        &temp.path().join("home"),
        Some(&cache),
    );
    assert!(out.contains(&format!(
        "cargo:rustc-link-search=native={}",
        vendor.display()
    )));
    assert!(!out.contains(&format!(
        "cargo:rustc-link-search=native={}",
        cached.parent().expect("cached parent").display()
    )));
    assert!(out.contains("cargo:rustc-cfg=tailnet_linked"));
    assert!(!out.contains("cargo:warning="));
}

#[test]
fn cache_archive_is_found_through_nsh_tailnet_cache_for_the_pinned_commit() {
    let temp = TempDir::new("cache-env");
    let binary = compile_build_rs(temp.path());
    let crate_dir = make_crate(temp.path());
    let cache = temp.path().join("cache");
    let archive_dir = cache.join("libtailscale-ios").join(COMMIT);
    write_archive(&archive_dir.join("libtailscale_ios_sim_arm64.a"), b"cache");
    write_archive(
        &cache
            .join("libtailscale-ios")
            .join(OTHER_COMMIT)
            .join("libtailscale_ios_sim_arm64.a"),
        b"wrong commit",
    );

    let out = run_build_rs(
        &binary,
        &crate_dir,
        &temp.path().join("home"),
        Some(&cache),
    );
    assert!(out.contains(&format!(
        "cargo:rustc-link-search=native={}",
        archive_dir.display()
    )));
    assert!(out.contains("cargo:rustc-cfg=tailnet_linked"));
    assert!(!out.contains("cargo:warning="));
}

#[test]
fn cache_archive_is_found_under_home_when_the_environment_is_unset() {
    let temp = TempDir::new("cache-home");
    let binary = compile_build_rs(temp.path());
    let crate_dir = make_crate(temp.path());
    let home = temp.path().join("home");
    let archive_dir = home
        .join("Library")
        .join("Caches")
        .join("nsh-tailnet")
        .join("libtailscale-ios")
        .join(COMMIT);
    write_archive(&archive_dir.join("libtailscale_ios_sim_arm64.a"), b"cache");

    let out = run_build_rs(&binary, &crate_dir, &home, None);
    assert!(out.contains(&format!(
        "cargo:rustc-link-search=native={}",
        archive_dir.display()
    )));
    assert!(out.contains("cargo:rustc-cfg=tailnet_linked"));
    assert!(!out.contains("cargo:warning="));
}

#[test]
fn missing_archive_warns_with_the_package_command_and_links_nothing() {
    let temp = TempDir::new("missing");
    let binary = compile_build_rs(temp.path());
    let crate_dir = make_crate(temp.path());
    let cache = temp.path().join("cache");
    let home = temp.path().join("home");
    // Archives for another commit must not satisfy the pinned commit.
    write_archive(
        &cache
            .join("libtailscale-ios")
            .join(OTHER_COMMIT)
            .join("libtailscale_ios_sim_arm64.a"),
        b"wrong commit",
    );
    write_archive(
        &home
            .join("Library")
            .join("Caches")
            .join("nsh-tailnet")
            .join("libtailscale-ios")
            .join(OTHER_COMMIT)
            .join("libtailscale_ios_sim_arm64.a"),
        b"wrong commit",
    );

    let out = run_build_rs(&binary, &crate_dir, &home, Some(&cache));
    let vendor = crate_dir.join("vendor");
    assert!(out.contains(&format!(
        "cargo:warning=libtailscale_ios_sim_arm64.a is missing in {}; run `bash scripts/build-libtailscale.sh` in {}",
        vendor.display(),
        crate_dir.display()
    )));
    assert!(!out.contains("cargo:rustc-cfg=tailnet_linked"));
    assert!(!out.contains("cargo:rustc-link-lib=static=tailscale_ios_sim_arm64"));
}

#[test]
fn nsh_source_dir_package_archive_is_linked() {
    let temp = TempDir::new("source-dir-vendor");
    let binary = compile_build_rs(temp.path());
    let package = make_crate(temp.path());
    let manifest = make_manifest(temp.path(), &package);
    let vendor = package.join("vendor");
    write_archive(&vendor.join("libtailscale_ios_sim_arm64.a"), b"vendor");
    let home = temp.path().join("home");
    let cache = temp.path().join("cache");

    let out = run_build_rs(&binary, &manifest, &home, Some(&cache));
    assert!(out.contains(&format!(
        "cargo:rustc-link-search=native={}",
        vendor.display()
    )));
    assert!(!out.contains(&format!(
        "cargo:rustc-link-search=native={}",
        manifest.join("vendor").display()
    )));
    assert!(out.contains("cargo:rustc-cfg=tailnet_linked"));
    assert!(!out.contains("cargo:warning="));
}

#[test]
fn nsh_source_dir_package_finds_the_pinned_cache_archive_when_vendor_is_missing() {
    let temp = TempDir::new("source-dir-cache");
    let binary = compile_build_rs(temp.path());
    let package = make_crate(temp.path());
    let manifest = make_manifest(temp.path(), &package);
    let cache = temp.path().join("cache");
    let archive_dir = cache.join("libtailscale-ios").join(COMMIT);
    write_archive(&archive_dir.join("libtailscale_ios_sim_arm64.a"), b"cache");

    let out = run_build_rs(&binary, &manifest, &temp.path().join("home"), Some(&cache));
    assert!(out.contains(&format!(
        "cargo:rustc-link-search=native={}",
        archive_dir.display()
    )));
    assert!(out.contains("cargo:rustc-cfg=tailnet_linked"));
    assert!(!out.contains("cargo:warning="));
}

#[test]
fn nsh_source_dir_package_without_archive_or_cache_warns_with_the_package_command() {
    let temp = TempDir::new("source-dir-missing");
    let binary = compile_build_rs(temp.path());
    let package = make_crate(temp.path());
    let manifest = make_manifest(temp.path(), &package);
    let home = temp.path().join("home");
    let cache = temp.path().join("cache");

    let out = run_build_rs(&binary, &manifest, &home, Some(&cache));
    let vendor = package.join("vendor");
    assert!(out.contains(&format!(
        "cargo:warning=libtailscale_ios_sim_arm64.a is missing in {}; run `bash scripts/build-libtailscale.sh` in {}",
        vendor.display(),
        package.display()
    )));
    assert!(!out.contains("cargo:rustc-cfg=tailnet_linked"));
    assert!(!out.contains("cargo:rustc-link-lib=static=tailscale_ios_sim_arm64"));
}
