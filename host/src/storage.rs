//! Small key/value store kept in the app's own data folder.

use std::collections::BTreeMap;
use std::path::PathBuf;

const MAX_KEY: usize = 256;
const MAX_TOTAL: usize = 10 * 1024 * 1024;

pub struct Storage {
    path: PathBuf,
    values: BTreeMap<String, String>,
}

impl Storage {
    pub fn open(path: PathBuf) -> Storage {
        let values = match std::fs::read(&path) {
            Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_else(|error| {
                // Keep a damaged file for recovery instead of overwriting it on the next save.
                let backup = path.with_extension("damaged");
                eprintln!("gse-host: saved data is unreadable ({error}); kept as {}", backup.display());
                let _ = std::fs::rename(&path, backup);
                BTreeMap::new()
            }),
            Err(_) => BTreeMap::new(),
        };
        Storage { path, values }
    }

    pub fn get(&self, key: &str) -> Option<&str> {
        self.values.get(key).map(String::as_str)
    }

    pub fn keys(&self) -> Vec<&str> {
        self.values.keys().map(String::as_str).collect()
    }

    pub fn set(&mut self, key: &str, value: &str) -> Result<(), String> {
        if key.is_empty() || key.len() > MAX_KEY {
            return Err("key must be 1 to 256 bytes".into());
        }
        let used: usize = self
            .values
            .iter()
            .filter(|(k, _)| k.as_str() != key)
            .map(|(k, v)| k.len() + v.len())
            .sum();
        if used + key.len() + value.len() > MAX_TOTAL {
            return Err("storage is full (10 MB)".into());
        }
        self.values.insert(key.into(), value.into());
        self.save()
    }

    pub fn remove(&mut self, key: &str) -> Result<(), String> {
        self.values.remove(key);
        self.save()
    }

    /// Write to a temporary file and rename, so a crash cannot leave half a file.
    fn save(&self) -> Result<(), String> {
        let io = |e: std::io::Error| format!("cannot save data: {e}");
        if let Some(dir) = self.path.parent() {
            std::fs::create_dir_all(dir).map_err(io)?;
        }
        let temp = self.path.with_extension(format!("tmp{}", std::process::id()));
        let bytes = serde_json::to_vec(&self.values).map_err(|e| e.to_string())?;
        std::fs::write(&temp, bytes).map_err(io)?;
        std::fs::rename(&temp, &self.path).map_err(io)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_a_damaged_file_instead_of_overwriting_it() {
        let path = std::env::temp_dir().join(format!("gse-damaged-{}.json", std::process::id()));
        std::fs::write(&path, b"{not json").unwrap();
        Storage::open(path.clone()).set("a", "1").unwrap();
        assert_eq!(std::fs::read(path.with_extension("damaged")).unwrap(), b"{not json");
    }

    #[test]
    fn persists_values_and_enforces_limits() {
        let path = std::env::temp_dir().join(format!("gse-store-{}/s.json", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let mut storage = Storage::open(path.clone());
        storage.set("score", "10").unwrap();
        assert_eq!(Storage::open(path).get("score"), Some("10"));
        assert!(storage.set("", "x").is_err());
        assert!(storage.set("big", &"x".repeat(MAX_TOTAL)).is_err());
    }
}
