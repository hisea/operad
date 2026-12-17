//! Mermaid source to SVG: the diagrams draw in resvg-safe SVG, and bad input,
//! long input, a slow drawing, a panic, a huge picture and too many drawings
//! in flight each give a short fixed text.

use std::sync::mpsc;
use std::sync::{Mutex, MutexGuard};
use std::thread;
use std::time::Duration;

use nsh_mermaid::mermaid::{
    self, LIMITS, Limits, MAX_IN_FLIGHT, NOT_DRAWN, TOO_LARGE, TOO_LONG, TOO_SLOW,
};

/// The drawings share a process-wide cap; the tests take turns.
static TESTS: Mutex<()> = Mutex::new(());

fn serial() -> MutexGuard<'static, ()> {
    TESTS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Waits until a place among the drawings is free, without sleeping.
fn wait_until_free() {
    loop {
        match mermaid::render_with("flowchart TD", &LIMITS, |_| Some("<svg/>".to_owned())) {
            Ok(_) => return,
            Err(TOO_SLOW) => thread::yield_now(),
            Err(other) => panic!("a small drawing failed: {other}"),
        }
    }
}

macro_rules! diagrams {
    ($($name:literal),* $(,)?) => {
        [$(($name, include_str!(concat!("diagrams/", $name, ".mmd")))),*]
    };
}

const DIAGRAMS: [(&str, &str); 18] = diagrams![
    "01-tui-flowchart",
    "02-plugin-flowchart",
    "03-desktop-lr",
    "04-desktop-subgraph-html",
    "05-desktop-drawing-real",
    "06-chinese-flowchart",
    "07-chinese-sequence",
    "08-subgraphs-nested",
    "09-long-labels",
    "10-sequence-lifecycle",
    "11-sequence-complex",
    "12-class-diagram",
    "13-state-diagram",
    "14-gantt",
    "15-er-diagram",
    "16-pie",
    "17-mindmap",
    "18-gitgraph",
];

#[test]
fn every_diagram_draws_as_svg_resvg_draws() {
    let _guard = serial();
    for (name, source) in DIAGRAMS {
        let svg = mermaid::render(source).unwrap_or_else(|e| panic!("{name}: {e}"));
        assert!(svg.starts_with("<svg"), "{name} is not an SVG");
        // What resvg leaves out: HTML labels and animation.
        assert!(!svg.contains("<foreignObject"), "{name} has HTML labels");
        assert!(!svg.contains("@keyframes"), "{name} has an animation");
    }
}

#[test]
fn chinese_labels_are_kept() {
    let _guard = serial();
    let svg = mermaid::render("flowchart TD\n  甲[开始] --> 乙[完成]\n").unwrap();
    assert!(svg.contains("开始") && svg.contains("完成"));
}

#[test]
fn source_that_is_not_mermaid_gives_the_short_text() {
    let _guard = serial();
    assert_eq!(mermaid::render("this is not a diagram"), Err(NOT_DRAWN));
    assert_eq!(mermaid::render("flowchart TD\n  A -->"), Err(NOT_DRAWN));
    assert_eq!(mermaid::render("   \n"), Err(NOT_DRAWN));
}

#[test]
fn source_past_the_bound_is_refused_before_drawing() {
    let _guard = serial();
    let long = format!("flowchart TD\n%%{}\n", "x".repeat(LIMITS.source_bytes));
    assert_eq!(mermaid::render(&long), Err(TOO_LONG));
    let limits = Limits {
        source_bytes: 4,
        ..LIMITS
    };
    let drawn = mermaid::render_with("12345", &limits, |_| panic!("drawn past the bound"));
    assert_eq!(drawn, Err(TOO_LONG));
}

fn nested(depth: usize) -> String {
    let mut source = String::from("flowchart TD\n");
    for i in 0..depth {
        source.push_str(&format!("subgraph s{i}\n"));
    }
    source.push_str("a --> b\n");
    for _ in 0..depth {
        source.push_str("end\n");
    }
    source
}

#[test]
fn deep_nesting_draws_up_to_mermans_own_bound_and_past_it_gives_the_short_text() {
    let _guard = serial();
    // merman refuses nesting past 256 levels, which keeps the stack bounded.
    assert!(mermaid::render(&nested(255)).is_ok());
    assert_eq!(mermaid::render(&nested(300)), Err(NOT_DRAWN));
}

#[test]
fn a_panic_while_drawing_gives_the_short_text() {
    let _guard = serial();
    let drawn = mermaid::render_with("flowchart TD", &LIMITS, |_| panic!("a bug in the renderer"));
    assert_eq!(drawn, Err(NOT_DRAWN));
    wait_until_free();
}

#[test]
fn a_drawing_past_the_time_bound_gives_the_short_text() {
    let _guard = serial();
    // The drawing waits for a release that comes only after the answer: it
    // cannot finish within a bound of zero.
    let (release, held) = mpsc::channel::<()>();
    let limits = Limits {
        time: Duration::ZERO,
        ..LIMITS
    };
    let drawn = mermaid::render_with("flowchart TD", &limits, move |_| {
        let _ = held.recv();
        Some("<svg/>".to_owned())
    });
    assert_eq!(drawn, Err(TOO_SLOW));
    drop(release);
    wait_until_free();
}

#[test]
fn drawings_in_flight_are_capped_so_a_timed_out_drawing_refuses_a_new_one() {
    let _guard = serial();
    let mut releases = Vec::new();
    for _ in 0..MAX_IN_FLIGHT {
        let (release, held) = mpsc::channel::<()>();
        let limits = Limits {
            time: Duration::ZERO,
            ..LIMITS
        };
        let drawn = mermaid::render_with("flowchart TD", &limits, move |_| {
            let _ = held.recv();
            Some("<svg/>".to_owned())
        });
        assert_eq!(drawn, Err(TOO_SLOW));
        releases.push(release);
    }
    // Every place is held by a drawing that timed out and still runs.
    let refused = mermaid::render_with("flowchart TD", &LIMITS, |_| {
        panic!("drawn past the cap of drawings in flight")
    });
    assert_eq!(refused, Err(TOO_SLOW));
    for release in releases {
        drop(release);
    }
    wait_until_free();
}

#[test]
fn a_picture_past_the_size_bound_gives_the_short_text() {
    let _guard = serial();
    let limits = Limits {
        svg_bytes: 10,
        ..LIMITS
    };
    let drawn = mermaid::render_with("flowchart TD", &limits, |_| {
        Some(format!("<svg>{}</svg>", " ".repeat(10)))
    });
    assert_eq!(drawn, Err(TOO_LARGE));
    let fits = mermaid::render_with("flowchart TD", &limits, |_| Some("<svg/>".to_owned()));
    assert_eq!(fits, Ok("<svg/>".to_owned()));
}

#[test]
fn the_bounds_fit_native_shells_svg_bound() {
    assert_eq!(LIMITS.svg_bytes, 16 * 1024 * 1024);
    assert_eq!(LIMITS.source_bytes, 64 * 1024);
    assert_eq!(LIMITS.time, Duration::from_secs(5));
}
