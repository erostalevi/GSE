//! Game archive: `[file data][index JSON][index length u64][total length u64]["GSEPAK01"]`.
//! It is read from the end, so it can be appended to an executable.

use crate::config::HostConfig;
use serde::Deserialize;
use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

const MAGIC: &[u8; 8] = b"GSEPAK01";
const FOOTER: u64 = 24;

#[derive(Deserialize)]
struct Index {
    config: HostConfig,
    files: HashMap<String, (u64, u64)>,
}

pub struct Pak {
    pub config: HostConfig,
    files: HashMap<String, (u64, u64)>,
    data: Vec<u8>,
}

impl Pak {
    /// Looks for a game shipped with this executable: `Resources/game.pak` inside a
    /// macOS app bundle, or data appended to the executable itself (Windows).
    pub fn find_embedded() -> Result<Option<Pak>, String> {
        let exe = std::env::current_exe().map_err(|e| format!("cannot locate executable: {e}"))?;
        // Only inside a real app bundle: elsewhere a stray Resources folder could replace the game.
        #[cfg(target_os = "macos")]
        if let Some(bundled) = bundle_pak(&exe) {
            if bundled.is_file() {
                return Pak::open(&bundled).map(Some);
            }
        }
        let mut file = File::open(&exe).map_err(|e| format!("cannot open executable: {e}"))?;
        if has_footer(&mut file)? {
            Pak::open(&exe).map(Some)
        } else {
            Ok(None)
        }
    }

    pub fn open(path: &Path) -> Result<Pak, String> {
        let io = |e: std::io::Error| format!("cannot read game data: {e}");
        let mut file = File::open(path).map_err(io)?;
        if !has_footer(&mut file)? {
            return Err("not a GSE game archive".into());
        }
        let size = file.metadata().map_err(io)?.len();
        file.seek(SeekFrom::Start(size - FOOTER)).map_err(io)?;
        let index_len = read_u64(&mut file)?;
        let total = read_u64(&mut file)?;
        if total > size || index_len.checked_add(FOOTER).map_or(true, |n| n > total) {
            return Err("game archive is corrupt".into());
        }
        file.seek(SeekFrom::Start(size - total)).map_err(io)?;
        let mut data = vec![0; (total - FOOTER) as usize];
        file.read_exact(&mut data).map_err(io)?;
        let data_len = data.len() - index_len as usize;
        let index: Index = serde_json::from_slice(&data[data_len..])
            .map_err(|e| format!("game archive index is invalid: {e}"))?;
        data.truncate(data_len);
        for (name, (offset, len)) in &index.files {
            if offset.checked_add(*len).map_or(true, |end| end > data_len as u64) {
                return Err(format!("game archive entry out of bounds: {name}"));
            }
        }
        index.config.validate()?;
        Ok(Pak { config: index.config, files: index.files, data })
    }

    pub fn get(&self, name: &str) -> Option<&[u8]> {
        self.files
            .get(name)
            .map(|&(offset, len)| &self.data[offset as usize..(offset + len) as usize])
    }
}

#[cfg(target_os = "macos")]
fn bundle_pak(exe: &Path) -> Option<std::path::PathBuf> {
    let macos = exe.parent()?;
    let contents = macos.parent()?;
    let is_bundle = macos.file_name()? == "MacOS"
        && contents.file_name()? == "Contents"
        && contents.parent()?.extension()? == "app";
    is_bundle.then(|| contents.join("Resources").join("game.pak"))
}

fn has_footer(file: &mut File) -> Result<bool, String> {
    let io = |e: std::io::Error| format!("cannot read game data: {e}");
    if file.metadata().map_err(io)?.len() < FOOTER {
        return Ok(false);
    }
    file.seek(SeekFrom::End(-8)).map_err(io)?;
    let mut magic = [0; 8];
    file.read_exact(&mut magic).map_err(io)?;
    Ok(&magic == MAGIC)
}

fn read_u64(file: &mut File) -> Result<u64, String> {
    let mut bytes = [0; 8];
    file.read_exact(&mut bytes).map_err(|e| format!("cannot read game data: {e}"))?;
    Ok(u64::from_le_bytes(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(name: &str, prefix: &[u8], files: &str, data: &[u8]) -> std::path::PathBuf {
        let index = format!(
            r#"{{"config":{{"appId":"a.b","title":"t","version":"1","view":{{"width":1,"height":1}}}},"files":{files}}}"#
        );
        let mut out = prefix.to_vec();
        out.extend_from_slice(data);
        out.extend_from_slice(index.as_bytes());
        out.extend_from_slice(&(index.len() as u64).to_le_bytes());
        out.extend_from_slice(&((data.len() + index.len()) as u64 + FOOTER).to_le_bytes());
        out.extend_from_slice(MAGIC);
        let path = std::env::temp_dir().join(format!("gse-pak-{}-{name}", std::process::id()));
        std::fs::write(&path, out).unwrap();
        path
    }

    #[test]
    fn reads_an_archive_appended_after_other_bytes() {
        let path = write("ok", b"fake executable", r#"{"index.html":[0,2]}"#, b"hi");
        let pak = Pak::open(&path).unwrap();
        assert_eq!(pak.get("index.html"), Some(&b"hi"[..]));
        assert_eq!(pak.get("../etc/passwd"), None);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn looks_for_game_data_only_in_app_bundles() {
        assert!(bundle_pak(Path::new("/x/G.app/Contents/MacOS/g")).is_some());
        assert!(bundle_pak(Path::new("/x/Downloads/g")).is_none());
        assert!(bundle_pak(Path::new("/x/Contents/MacOS/g")).is_none());
    }

    #[test]
    fn rejects_entries_outside_the_archive() {
        let path = write("bad", b"", r#"{"x":[0,99]}"#, b"hi");
        assert!(Pak::open(&path).is_err());
    }
}
