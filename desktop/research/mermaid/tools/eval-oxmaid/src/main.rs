use std::env;
use std::fs;
use std::process::ExitCode;
use std::time::Instant;

fn main() -> ExitCode {
    let args: Vec<String> = env::args().collect();
    let timed = args.iter().any(|a| a == "--time");
    let positional: Vec<&String> = args.iter().skip(1).filter(|a| *a != "--time").collect();
    if positional.len() != 2 {
        eprintln!("usage: eval-oxmaid <input.mmd> <output.svg> [--time]");
        return ExitCode::from(2);
    }
    let source = match fs::read_to_string(positional[0]) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("read {}: {e}", positional[0]);
            return ExitCode::FAILURE;
        }
    };
    let start = Instant::now();
    match oxmaid::render(&source) {
        Ok(svg) => {
            let elapsed = start.elapsed();
            if let Err(e) = fs::write(positional[1], svg) {
                eprintln!("write {}: {e}", positional[1]);
                return ExitCode::FAILURE;
            }
            if timed {
                eprintln!("render_ns={}", elapsed.as_nanos());
            }
            ExitCode::SUCCESS
        }
        Err(e) => {
            eprintln!("error: kind={:?} line={:?} col={:?} {e}", e.kind(), e.line(), e.column());
            ExitCode::FAILURE
        }
    }
}
