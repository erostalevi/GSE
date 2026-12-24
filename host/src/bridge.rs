//! The fixed list of native commands a game may call. JavaScript input is not trusted:
//! every call is checked here, independently of the window implementation.

use crate::config::HostConfig;
use crate::storage::Storage;
use serde_json::{json, Value};

/// Room for a 10 MB value after JSON escaping. bridge.js rejects anything larger.
const MAX_MESSAGE: usize = 32 * 1024 * 1024;
pub const MAX_FILE: usize = 10 * 1024 * 1024;

/// A system dialog the window must show; only what the player picks there is touched.
#[derive(Debug, PartialEq)]
pub enum Dialog {
    Save { name: String, text: String },
    Open { extensions: Vec<String> },
}

/// What the bridge needs from the window and the operating system.
pub trait Platform {
    fn set_title(&mut self, title: &str);
    fn set_size(&mut self, width: f64, height: f64);
    fn set_fullscreen(&mut self, value: bool);
    fn is_fullscreen(&self) -> bool;
    fn quit(&mut self);
    fn read_clipboard(&mut self) -> Result<String, String>;
    fn write_clipboard(&mut self, text: &str) -> Result<(), String>;
}

pub struct Reply {
    pub id: u64,
    pub result: Result<Outcome, String>,
}

#[derive(Debug, PartialEq)]
pub enum Outcome {
    Value(Value),
    Dialog(Dialog),
}

pub fn handle(
    message: &str,
    config: &HostConfig,
    storage: &mut Storage,
    platform: &mut dyn Platform,
) -> Option<Reply> {
    if message.len() > MAX_MESSAGE {
        return None;
    }
    let request: Value = serde_json::from_str(message).ok()?;
    let id = request.get("id")?.as_u64()?;
    let command = request.get("cmd")?.as_str()?;
    let args = request.get("args").cloned().unwrap_or(Value::Null);
    let result = match command {
        "files.save" | "files.open" => dialog(command, &args, config).map(Outcome::Dialog),
        _ => dispatch(command, &args, config, storage, platform).map(Outcome::Value),
    };
    Some(Reply { id, result })
}

fn dialog(command: &str, args: &Value, config: &HostConfig) -> Result<Dialog, String> {
    if !config.allows("files") {
        return Err("capability not granted: files".into());
    }
    if command == "files.open" {
        let extensions = args
            .get("extensions")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .filter(|e| !e.is_empty() && e.len() <= 16 && e.chars().all(|c| c.is_ascii_alphanumeric()))
            .map(String::from)
            .collect();
        return Ok(Dialog::Open { extensions });
    }
    let text = args.get("text").and_then(Value::as_str).ok_or("missing text argument: text")?;
    if text.len() > MAX_FILE {
        return Err("file is larger than 10 MB".into());
    }
    // A suggested name only: no folders, so it cannot point anywhere.
    let name: String = args
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("")
        .chars()
        .filter(|c| !c.is_control() && !"/\\:*?\"<>|".contains(*c))
        .take(128)
        .collect();
    let name = name.trim_start_matches('.').to_string();
    let name = if name.is_empty() { "file.txt".into() } else { name };
    Ok(Dialog::Save { name, text: text.into() })
}

fn dispatch(
    command: &str,
    args: &Value,
    config: &HostConfig,
    storage: &mut Storage,
    platform: &mut dyn Platform,
) -> Result<Value, String> {
    let text = |name: &str| {
        args.get(name).and_then(Value::as_str).ok_or_else(|| format!("missing text argument: {name}"))
    };
    let number = |name: &str| {
        args.get(name)
            .and_then(Value::as_f64)
            .filter(|n| n.is_finite() && *n >= 1.0 && *n <= 16384.0)
            .ok_or_else(|| format!("invalid number argument: {name}"))
    };
    let require = |capability: &str| {
        if config.allows(capability) {
            Ok(())
        } else {
            Err(format!("capability not granted: {capability}"))
        }
    };

    match command {
        "dev.log" if config.devtools => {
            let line: String = text("text")?.chars().take(4000).filter(|c| *c == '\n' || !c.is_control()).collect();
            eprintln!("[game {}] {line}", text("level")?.chars().filter(char::is_ascii_alphabetic).collect::<String>());
        }
        "window.setTitle" => platform.set_title(text("title")?),
        "window.setSize" => {
            if !config.view.resizable {
                return Err("window is not resizable".into());
            }
            let (width, height) = (number("width")?, number("height")?);
            let view = &config.view;
            platform.set_size(
                clamp(width, view.min_width, view.max_width),
                clamp(height, view.min_height, view.max_height),
            );
        }
        "window.setFullscreen" => {
            require("fullscreen")?;
            let value = args.get("value").and_then(Value::as_bool).ok_or("missing argument: value")?;
            platform.set_fullscreen(value);
        }
        "window.isFullscreen" => return Ok(json!(platform.is_fullscreen())),
        "app.quit" => platform.quit(),
        "storage.get" => {
            require("storage")?;
            return Ok(json!(storage.get(text("key")?)));
        }
        "storage.keys" => {
            require("storage")?;
            return Ok(json!(storage.keys()));
        }
        "storage.set" => {
            require("storage")?;
            storage.set(text("key")?, text("value")?)?;
        }
        "storage.remove" => {
            require("storage")?;
            storage.remove(text("key")?)?;
        }
        "clipboard.read" => {
            require("clipboard")?;
            return Ok(json!(platform.read_clipboard()?));
        }
        "clipboard.write" => {
            require("clipboard")?;
            platform.write_clipboard(text("text")?)?;
        }
        _ => return Err(format!("unknown command: {command}")),
    }
    Ok(Value::Null)
}

fn clamp(value: f64, min: Option<f64>, max: Option<f64>) -> f64 {
    value.max(min.unwrap_or(1.0)).min(max.unwrap_or(f64::MAX))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::tests::config;

    #[derive(Default)]
    struct Fake {
        calls: Vec<String>,
    }

    impl Platform for Fake {
        fn set_title(&mut self, title: &str) {
            self.calls.push(format!("title {title}"));
        }
        fn set_size(&mut self, width: f64, height: f64) {
            self.calls.push(format!("size {width}x{height}"));
        }
        fn set_fullscreen(&mut self, value: bool) {
            self.calls.push(format!("fullscreen {value}"));
        }
        fn is_fullscreen(&self) -> bool {
            false
        }
        fn quit(&mut self) {
            self.calls.push("quit".into());
        }
        fn read_clipboard(&mut self) -> Result<String, String> {
            Ok("clip".into())
        }
        fn write_clipboard(&mut self, _: &str) -> Result<(), String> {
            Ok(())
        }
    }

    fn call(config: &HostConfig, fake: &mut Fake, message: &str) -> Result<Outcome, String> {
        let mut storage = Storage::open(std::env::temp_dir().join("gse-bridge-test.json"));
        handle(message, config, &mut storage, fake).expect("reply").result
    }

    #[test]
    fn denies_commands_without_the_capability() {
        let mut fake = Fake::default();
        for cmd in ["clipboard.read", "storage.keys", "window.setFullscreen"] {
            let result = call(&config(&[]), &mut fake, &format!(r#"{{"id":1,"cmd":"{cmd}"}}"#));
            assert!(result.unwrap_err().contains("capability not granted"), "{cmd}");
        }
        assert!(fake.calls.is_empty());
    }

    #[test]
    fn file_dialogs_need_the_capability_and_take_only_a_file_name() {
        let message = r#"{"id":1,"cmd":"files.save","args":{"name":"../../.zshrc","text":"x"}}"#;
        let mut fake = Fake::default();
        assert!(call(&config(&[]), &mut fake, message).is_err());
        let Ok(Outcome::Dialog(Dialog::Save { name, .. })) = call(&config(&["files"]), &mut fake, message) else {
            panic!("expected a dialog");
        };
        assert!(!name.contains('/') && !name.starts_with('.'), "{name}");
    }

    #[test]
    fn clamps_window_size_to_the_manifest_limits() {
        let mut c = config(&[]);
        c.view.resizable = true;
        c.view.max_width = Some(800.0);
        let mut fake = Fake::default();
        call(&c, &mut fake, r#"{"id":1,"cmd":"window.setSize","args":{"width":9000,"height":300}}"#).unwrap();
        assert_eq!(fake.calls, ["size 800x300"]);
    }

    #[test]
    fn ignores_malformed_messages_and_rejects_unknown_commands() {
        let mut storage = Storage::open(std::env::temp_dir().join("gse-bridge-test2.json"));
        let mut fake = Fake::default();
        assert!(handle("not json", &config(&[]), &mut storage, &mut fake).is_none());
        assert!(call(&config(&[]), &mut fake, r#"{"id":1,"cmd":"fs.readFile"}"#).is_err());
    }
}
