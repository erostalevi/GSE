//! Window and webview: the adapter between the operating system and the bridge.

use crate::bridge::{self, Dialog, Outcome, Platform};
use crate::config::HostConfig;
use crate::pak::Pak;
use crate::storage::Storage;
use std::borrow::Cow;
use tao::dpi::LogicalSize;
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder};
use tao::window::{Fullscreen, Window, WindowBuilder};
use wry::http::{header, Request, Response, StatusCode};
use wry::{NewWindowResponse, PermissionKind, PermissionResponse, WebContext, WebViewBuilder};

enum UserEvent {
    /// A call from the game.
    Message(String),
    /// A call that finished later, after a dialog.
    Done(u64, Result<serde_json::Value, String>),
}

fn run_dialog(dialog: Dialog) -> Result<serde_json::Value, String> {
    use serde_json::{json, Value};
    pollster::block_on(async {
        match dialog {
            Dialog::Save { name, text } => {
                let Some(file) = rfd::AsyncFileDialog::new().set_file_name(name).save_file().await else {
                    return Ok(Value::Bool(false));
                };
                file.write(text.as_bytes()).await.map_err(|e| format!("cannot write the file: {e}"))?;
                Ok(Value::Bool(true))
            }
            Dialog::Open { extensions } => {
                let mut picker = rfd::AsyncFileDialog::new();
                if !extensions.is_empty() {
                    picker = picker.add_filter("Files", &extensions);
                }
                let Some(file) = picker.pick_file().await else {
                    return Ok(Value::Null);
                };
                let size = std::fs::metadata(file.path()).map_err(|e| e.to_string())?.len();
                if size > bridge::MAX_FILE as u64 {
                    return Err("file is larger than 10 MB".into());
                }
                let text = String::from_utf8(file.read().await).map_err(|_| "not a text file")?;
                Ok(json!({ "name": file.file_name(), "text": text }))
            }
        }
    })
}

pub enum Source {
    Pak(Pak),
    Url(String),
}

struct Native<'a> {
    window: &'a Window,
    quit: bool,
}

impl Platform for Native<'_> {
    fn set_title(&mut self, title: &str) {
        self.window.set_title(title);
    }
    fn set_size(&mut self, width: f64, height: f64) {
        self.window.set_inner_size(LogicalSize::new(width, height));
    }
    fn set_fullscreen(&mut self, value: bool) {
        self.window.set_fullscreen(value.then(|| Fullscreen::Borderless(None)));
    }
    fn is_fullscreen(&self) -> bool {
        self.window.fullscreen().is_some()
    }
    fn quit(&mut self) {
        self.quit = true;
    }
    fn read_clipboard(&mut self) -> Result<String, String> {
        arboard::Clipboard::new().and_then(|mut c| c.get_text()).map_err(|e| e.to_string())
    }
    fn write_clipboard(&mut self, text: &str) -> Result<(), String> {
        arboard::Clipboard::new()
            .and_then(|mut c| c.set_text(text.to_string()))
            .map_err(|e| e.to_string())
    }
}

/// Scheme and authority of a URL, used to keep the game on its own origin.
fn origin(url: &str) -> Option<&str> {
    let start = url.find("://")? + 3;
    let end = url[start..].find(['/', '?', '#']).map_or(url.len(), |i| start + i);
    Some(&url[..end])
}

/// Where the window may go. Studio also frames the game it is editing, served from
/// another port on this machine.
fn may_navigate(to: &str, app_origin: &str, local_frames: bool) -> bool {
    to == "about:blank"
        || origin(to) == Some(app_origin)
        || (local_frames
            && origin(to).and_then(|o| o.strip_prefix("http://127.0.0.1:")).is_some_and(|port| port.parse::<u16>().is_ok()))
}

pub fn run(config: HostConfig, source: Source) -> Result<(), String> {
    let event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();
    let proxy = event_loop.create_proxy();
    let dialogs = event_loop.create_proxy();

    let view = &config.view;
    let mut builder = WindowBuilder::new()
        .with_title(&config.title)
        .with_inner_size(LogicalSize::new(view.width, view.height))
        .with_resizable(view.resizable);
    if view.min_width.is_some() || view.min_height.is_some() {
        builder = builder.with_min_inner_size(LogicalSize::new(
            view.min_width.unwrap_or(1.0),
            view.min_height.unwrap_or(1.0),
        ));
    }
    if view.max_width.is_some() || view.max_height.is_some() {
        builder = builder.with_max_inner_size(LogicalSize::new(
            view.max_width.unwrap_or(16384.0),
            view.max_height.unwrap_or(16384.0),
        ));
    }
    if view.fullscreen {
        builder = builder.with_fullscreen(Some(Fullscreen::Borderless(None)));
    }
    if let Some((x, y)) = config.position {
        builder = builder.with_position(tao::dpi::LogicalPosition::new(x, y));
    }
    #[cfg(windows)]
    {
        use tao::platform::windows::{IconExtWindows, WindowBuilderExtWindows};
        if let Ok(icon) = tao::window::Icon::from_resource(1, None) {
            builder = builder.with_window_icon(Some(icon.clone())).with_taskbar_icon(Some(icon));
        }
    }
    let window = builder.build(&event_loop).map_err(|e| format!("cannot create window: {e}"))?;

    #[cfg(target_os = "macos")]
    let _menu = mac_menu(&config.title)?;

    let data_dir = |base: Option<std::path::PathBuf>| {
        base.unwrap_or_else(std::env::temp_dir).join("gse").join(&config.app_id)
    };
    let mut storage = Storage::open(data_dir(dirs::data_dir()).join("storage.json"));
    let mut web_context = WebContext::new(Some(data_dir(dirs::data_local_dir()).join("webview")));

    let url = match &source {
        Source::Url(url) => url.clone(),
        // Windows serves custom protocols from http://<scheme>.localhost.
        Source::Pak(_) if cfg!(windows) => "http://gse.localhost/".into(),
        Source::Pak(_) => "gse://app/".into(),
    };
    let app_origin = origin(&url).ok_or("invalid url")?.to_string();

    let script = include_str!("bridge.js").replace(
        "__CONFIG__",
        &serde_json::to_string(&config).map_err(|e| e.to_string())?,
    );
    let camera = config.allows("camera");
    let microphone = config.allows("microphone");
    let nav_origin = app_origin.clone();
    let local_frames = config.local_frames && matches!(source, Source::Url(_));
    let ipc_origin = app_origin.clone();

    let mut webview = WebViewBuilder::new_with_web_context(&mut web_context)
        .with_initialization_script_for_main_only(script, true)
        .with_devtools(config.devtools)
        .with_autoplay(true)
        .with_navigation_handler(move |to| may_navigate(&to, &nav_origin, local_frames))
        .with_new_window_req_handler(|_, _| NewWindowResponse::Deny)
        .with_download_started_handler(|_, _| false)
        .with_permission_handler(move |kind| match kind {
            PermissionKind::Camera if camera => PermissionResponse::Allow,
            PermissionKind::Microphone if microphone => PermissionResponse::Allow,
            _ => PermissionResponse::Deny,
        })
        .with_ipc_handler(move |request: Request<String>| {
            if origin(&request.uri().to_string()) == Some(ipc_origin.as_str()) {
                let _ = proxy.send_event(UserEvent::Message(request.into_body()));
            }
        });

    if let Source::Pak(pak) = source {
        let csp = config.csp.clone();
        webview = webview.with_custom_protocol("gse".into(), move |_, request| {
            serve(&pak, csp.as_deref(), &request)
        });
    }

    let webview = webview
        .with_url(&url)
        .build(&window)
        .map_err(|e| format!("cannot create webview: {e}"))?;

    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;
        match event {
            Event::WindowEvent { event: WindowEvent::CloseRequested, .. } => {
                *control_flow = ControlFlow::Exit;
            }
            Event::UserEvent(UserEvent::Message(message)) => {
                let mut native = Native { window: &window, quit: false };
                if let Some(reply) = bridge::handle(&message, &config, &mut storage, &mut native) {
                    match reply.result {
                        Ok(Outcome::Value(value)) => settle(&webview, reply.id, Ok(value)),
                        Ok(Outcome::Dialog(dialog)) => {
                            let proxy = dialogs.clone();
                            std::thread::spawn(move || {
                                let _ = proxy.send_event(UserEvent::Done(reply.id, run_dialog(dialog)));
                            });
                        }
                        Err(error) => settle(&webview, reply.id, Err(error)),
                    }
                }
                if native.quit {
                    *control_flow = ControlFlow::Exit;
                }
            }
            Event::UserEvent(UserEvent::Done(id, result)) => settle(&webview, id, result),
            _ => {}
        }
    })
}

fn settle(webview: &wry::WebView, id: u64, result: Result<serde_json::Value, String>) {
    let (ok, value) = match result {
        Ok(value) => (true, value),
        Err(error) => (false, serde_json::Value::String(error)),
    };
    let _ = webview.evaluate_script(&format!("window.__GSE__.settle({id}, {ok}, {value})"));
}

#[cfg(target_os = "macos")]
fn mac_menu(title: &str) -> Result<muda::Menu, String> {
    use muda::{Menu, PredefinedMenuItem as Item, Submenu};
    let fail = |e: muda::Error| format!("cannot create menu: {e}");
    let menu = Menu::new();
    let app = Submenu::with_items(
        title,
        true,
        &[&Item::hide(None), &Item::hide_others(None), &Item::separator(), &Item::quit(None)],
    )
    .map_err(fail)?;
    let edit = Submenu::with_items(
        "Edit",
        true,
        &[&Item::undo(None), &Item::redo(None), &Item::separator(), &Item::cut(None),
          &Item::copy(None), &Item::paste(None), &Item::select_all(None)],
    )
    .map_err(fail)?;
    let window = Submenu::with_items(
        "Window",
        true,
        &[&Item::minimize(None), &Item::fullscreen(None), &Item::close_window(None)],
    )
    .map_err(fail)?;
    menu.append_items(&[&app, &edit, &window]).map_err(fail)?;
    menu.init_for_nsapp();
    Ok(menu)
}

fn serve(pak: &Pak, csp: Option<&str>, request: &Request<Vec<u8>>) -> Response<Cow<'static, [u8]>> {
    let path = percent_decode(request.uri().path().trim_start_matches('/'));
    let name = if path.is_empty() { "index.html" } else { &path };
    let mut response = Response::builder().header("X-Content-Type-Options", "nosniff");
    if let Some(csp) = csp {
        response = response.header("Content-Security-Policy", csp);
    }
    let Some(body) = pak.get(name) else {
        return response.status(StatusCode::NOT_FOUND).body(Cow::Borrowed(&[][..])).unwrap_or_default();
    };
    response = response
        .header(header::CONTENT_TYPE, content_type(name))
        .header(header::ACCEPT_RANGES, "bytes");

    // Audio and video elements request byte ranges.
    let range = request
        .headers()
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| parse_range(v, body.len()));
    let body = match range {
        Some((start, end)) => {
            response = response
                .status(StatusCode::PARTIAL_CONTENT)
                .header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{}", body.len()));
            &body[start..=end]
        }
        None => body,
    };
    response
        .header(header::CONTENT_LENGTH, body.len())
        .body(Cow::Owned(body.to_vec()))
        .unwrap_or_default()
}

fn parse_range(value: &str, len: usize) -> Option<(usize, usize)> {
    let (from, to) = value.strip_prefix("bytes=")?.split_once('-')?;
    let last = len.checked_sub(1)?;
    let (start, end) = if from.is_empty() {
        (len.saturating_sub(to.parse().ok()?), last)
    } else {
        let end = if to.is_empty() { last } else { to.parse::<usize>().ok()?.min(last) };
        (from.parse().ok()?, end)
    };
    (start <= end).then_some((start, end))
}

fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let hex = (bytes[i] == b'%' && i + 2 < bytes.len())
            .then(|| std::str::from_utf8(&bytes[i + 1..i + 3]).ok())
            .flatten()
            .and_then(|h| u8::from_str_radix(h, 16).ok());
        match hex {
            Some(byte) => {
                out.push(byte);
                i += 3;
            }
            None => {
                out.push(bytes[i]);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn content_type(name: &str) -> &'static str {
    match name.rsplit('.').next().unwrap_or("").to_ascii_lowercase().as_str() {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json",
        "wasm" => "application/wasm",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "mp3" => "audio/mpeg",
        "ogg" => "audio/ogg",
        "wav" => "audio/wav",
        "m4a" => "audio/mp4",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        _ => "application/octet-stream",
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn only_studio_may_frame_other_local_ports() {
        let app = "http://127.0.0.1:5000";
        assert!(super::may_navigate("http://127.0.0.1:5000/x", app, false));
        assert!(!super::may_navigate("http://127.0.0.1:6000/", app, false));
        assert!(super::may_navigate("http://127.0.0.1:6000/", app, true));
        assert!(!super::may_navigate("http://127.0.0.1:6000@evil.example/", app, true));
        assert!(!super::may_navigate("https://evil.example/", app, true));
    }

    use super::*;

    #[test]
    fn compares_origins_not_prefixes() {
        assert_eq!(origin("gse://app/a?b"), Some("gse://app"));
        assert_ne!(origin("http://127.0.0.1:1000.evil.com/"), origin("http://127.0.0.1:1000/"));
    }

    #[test]
    fn parses_byte_ranges() {
        assert_eq!(parse_range("bytes=0-", 10), Some((0, 9)));
        assert_eq!(parse_range("bytes=2-4", 10), Some((2, 4)));
        assert_eq!(parse_range("bytes=-3", 10), Some((7, 9)));
        assert_eq!(parse_range("bytes=20-", 10), None);
        assert_eq!(parse_range("bytes=0-", 0), None);
    }

    #[test]
    fn decodes_percent_escapes() {
        assert_eq!(percent_decode("a%20b%zz%"), "a b%zz%");
    }
}
