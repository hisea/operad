use std::env;
use std::fs;
use std::process::ExitCode;
use std::time::Instant;

fn main() -> ExitCode {
    let args: Vec<String> = env::args().collect();
    let timed = args.iter().any(|a| a == "--time");
    let resvg_safe = args.iter().any(|a| a == "--resvg-safe");
    let iters: usize = args
        .iter()
        .find_map(|a| a.strip_prefix("--iters="))
        .and_then(|v| v.parse().ok())
        .unwrap_or(1);
    let positional: Vec<&String> = args
        .iter()
        .skip(1)
        .filter(|a| !a.starts_with("--"))
        .collect();
    if positional.len() != 2 {
        eprintln!("usage: eval-merman <input.mmd> <output.svg> [--time] [--resvg-safe] [--iters=N]");
        return ExitCode::from(2);
    }
    let source = match fs::read_to_string(positional[0]) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("read {}: {e}", positional[0]);
            return ExitCode::FAILURE;
        }
    };
    let renderer = if resvg_safe {
        match merman::Renderer::builder()
            .with_svg_pipeline(merman::svg::SvgPipeline::resvg_safe())
            .build()
        {
            Ok(renderer) => renderer,
            Err(e) => {
                eprintln!("error: {e}");
                return ExitCode::FAILURE;
            }
        }
    } else {
        merman::Renderer::new()
    };
    let warmup = if iters > 1 { 2 } else { 0 };
    for _ in 0..warmup {
        if let Err(e) = renderer.render_svg(&source) {
            eprintln!("error: {e}");
            return ExitCode::FAILURE;
        }
    }
    let mut samples = Vec::with_capacity(iters);
    let mut last_svg = String::new();
    for _ in 0..iters {
        let start = Instant::now();
        match renderer.render_svg(&source) {
            Ok(svg) => {
                samples.push(start.elapsed());
                last_svg = svg.svg().to_string();
            }
            Err(e) => {
                eprintln!("error: {e}");
                return ExitCode::FAILURE;
            }
        }
    }
    if let Err(e) = fs::write(positional[1], &last_svg) {
        eprintln!("write {}: {e}", positional[1]);
        return ExitCode::FAILURE;
    }
    if timed {
        samples.sort();
        let median = samples[samples.len() / 2];
        eprintln!(
            "render_ns={} min_ns={} median_ns={}",
            samples[0].as_nanos(),
            samples[0].as_nanos(),
            median.as_nanos()
        );
    }
    ExitCode::SUCCESS
}
