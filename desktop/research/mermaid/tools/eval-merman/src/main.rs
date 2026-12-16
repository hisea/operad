use std::env;
use std::fs;
use std::process::ExitCode;
use std::time::Instant;

fn main() -> ExitCode {
    let args: Vec<String> = env::args().collect();
    let timed = args.iter().any(|a| a == "--time");
    let resvg_safe = args.iter().any(|a| a == "--resvg-safe");
    let positional: Vec<&String> = args
        .iter()
        .skip(1)
        .filter(|a| !a.starts_with("--"))
        .collect();
    if positional.len() != 2 {
        eprintln!("usage: eval-merman <input.mmd> <output.svg> [--time] [--resvg-safe]");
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
    let start = Instant::now();
    match renderer.render_svg(&source) {
        Ok(svg) => {
            let elapsed = start.elapsed();
            if let Err(e) = fs::write(positional[1], svg.svg()) {
                eprintln!("write {}: {e}", positional[1]);
                return ExitCode::FAILURE;
            }
            if timed {
                eprintln!("render_ns={}", elapsed.as_nanos());
            }
            ExitCode::SUCCESS
        }
        Err(e) => {
            eprintln!("error: {e}");
            ExitCode::FAILURE
        }
    }
}
