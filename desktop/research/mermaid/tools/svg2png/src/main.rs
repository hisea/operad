use std::env;
use std::fs;
use std::process::ExitCode;

fn main() -> ExitCode {
    let args: Vec<String> = env::args().collect();
    if args.len() < 3 || args.len() > 4 {
        eprintln!("usage: svg2png <input.svg> <output.png> [scale]");
        return ExitCode::from(2);
    }
    let scale: f32 = args.get(3).and_then(|s| s.parse().ok()).unwrap_or(1.0);
    let data = match fs::read(&args[1]) {
        Ok(d) => d,
        Err(e) => {
            eprintln!("read {}: {e}", args[1]);
            return ExitCode::FAILURE;
        }
    };
    let options = resvg::usvg::Options::default();
    let font_resolver = resvg::usvg::FontdbResolver::system();
    let resolvers = resvg::usvg::Resolvers {
        font: &font_resolver,
        ..resvg::usvg::Resolvers::default()
    };
    let tree = match resvg::usvg::Tree::from_data(&data, &options, &resolvers) {
        Ok(t) => t,
        Err(e) => {
            eprintln!("parse {}: {e}", args[1]);
            return ExitCode::FAILURE;
        }
    };
    let size = tree.size();
    let w = (size.width() * scale).ceil().max(1.0) as u32;
    let h = (size.height() * scale).ceil().max(1.0) as u32;
    let mut pixmap = match resvg::tiny_skia::Pixmap::new(w, h) {
        Some(p) => p,
        None => {
            eprintln!("invalid size {w}x{h}");
            return ExitCode::FAILURE;
        }
    };
    pixmap.fill(resvg::tiny_skia::Color::WHITE);
    resvg::render(
        &tree,
        resvg::tiny_skia::Transform::from_scale(scale, scale),
        &mut pixmap.as_mut(),
    );
    if let Err(e) = pixmap.save_png(&args[2]) {
        eprintln!("write {}: {e}", args[2]);
        return ExitCode::FAILURE;
    }
    ExitCode::SUCCESS
}
