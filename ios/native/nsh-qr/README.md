# nsh-qr

The camera of operad's pairing page, a Native Shell module (nshm) for iOS apps.
`Scanner.prepare()` asks the person for the camera when they were not asked and
resolves `"ready"`, `"denied"` or `"unavailable"` (no camera, as in the
simulator, or no `NSCameraUsageDescription` in the app). The native component
`operad.qr-scanner` draws the camera in its own frame; its prop `active` starts
and stops it, and its event `scan` gives `{ text }` of a QR code. What was read
is never logged or printed (`tests/never_logs.rs`). The app's pairing page turns
the text into a pairing or a refusal; this module only reads.

```sh
cargo test        # the gate, the access rules and the no-logging check
cargo check --target aarch64-apple-ios-sim
```
