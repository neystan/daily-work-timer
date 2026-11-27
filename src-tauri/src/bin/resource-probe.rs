#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    let mut args: Vec<_> = std::env::args_os().skip(1).collect();
    let minimal = args.last().is_some_and(|argument| argument == "--minimal");
    if minimal {
        args.pop();
    }
    if args.is_empty() || args.len() > 2 {
        eprintln!("Usage: resource-probe <absolute disposable output directory> [observeSeconds] [--minimal]");
        std::process::exit(2);
    }
    let output = std::path::PathBuf::from(&args[0]);
    let seconds = match args
        .get(1)
        .map(|value| value.to_string_lossy().parse::<u64>())
        .transpose()
    {
        Ok(seconds) => seconds.unwrap_or(90),
        Err(_) => {
            eprintln!("Observation seconds must be an integer");
            std::process::exit(2);
        }
    };
    if !output.is_absolute() {
        eprintln!("The resource probe output directory must be absolute");
        std::process::exit(2);
    }
    if !(3..=36000).contains(&seconds) {
        eprintln!("Observation seconds must be between 3 and 36000");
        std::process::exit(2);
    }
    daily_work_timer_lib::run_probe_mode(output, seconds, minimal);
}
