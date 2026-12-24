#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

mod app;
mod bridge;
mod config;
mod icons;
mod pak;
mod storage;

use std::path::PathBuf;
use std::process::ExitCode;

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("gse-host: {message}");
            ExitCode::FAILURE
        }
    }
}

fn run() -> Result<(), String> {
    // A shipped game ignores every argument: it can only ever load its own files.
    if let Some(pak) = pak::Pak::find_embedded()? {
        let config = pak.config.clone();
        return app::run(config, app::Source::Pak(pak));
    }

    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    match args.as_slice() {
        ["--version"] => {
            println!("{}", env!("CARGO_PKG_VERSION"));
            Ok(())
        }
        ["icons", source, out_dir] => icons::generate(source.as_ref(), out_dir.as_ref()),
        ["--pak", path] => {
            let pak = pak::Pak::open(&PathBuf::from(path))?;
            let config = pak.config.clone();
            app::run(config, app::Source::Pak(pak))
        }
        ["--config", path, "--url", url] => run_url(path, (*url).to_string()),
        // For addresses that carry a secret: other users can read arguments, not the environment.
        ["--config", path, "--url-env"] => {
            run_url(path, std::env::var("GSE_HOST_URL").map_err(|_| "GSE_HOST_URL is not set")?)
        }
        _ => Err("usage: gse-host --config <file> (--url <url> | --url-env) | --pak <file> | icons <image> <dir> | --version".into()),
    }
}

fn run_url(path: &str, url: String) -> Result<(), String> {
    let text = std::fs::read_to_string(path).map_err(|e| format!("cannot read config: {e}"))?;
    let config: config::HostConfig =
        serde_json::from_str(&text).map_err(|e| format!("invalid config: {e}"))?;
    config.validate()?;
    app::run(config, app::Source::Url(url))
}
