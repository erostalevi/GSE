use serde::{Deserialize, Serialize};

/// Runtime configuration, derived from manifest.gse.json by the CLI.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostConfig {
    pub app_id: String,
    pub title: String,
    pub version: String,
    pub view: View,
    #[serde(default)]
    pub capabilities: Vec<String>,
    #[serde(default)]
    pub csp: Option<String>,
    #[serde(default)]
    pub multiplayer: Option<Multiplayer>,
    #[serde(default)]
    pub devtools: bool,
    /// Where the window opens; `gse dev` uses it to put player windows side by side.
    #[serde(default)]
    pub position: Option<(f64, f64)>,
    /// Lets the window frame pages from other ports on this machine; used by GSE Studio.
    #[serde(default)]
    pub local_frames: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub width: f64,
    pub height: f64,
    pub min_width: Option<f64>,
    pub min_height: Option<f64>,
    pub max_width: Option<f64>,
    pub max_height: Option<f64>,
    #[serde(default)]
    pub resizable: bool,
    #[serde(default)]
    pub fullscreen: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Multiplayer {
    pub master: String,
    #[serde(default)]
    pub allow_custom_server: bool,
}

impl HostConfig {
    pub fn allows(&self, capability: &str) -> bool {
        self.capabilities.iter().any(|c| c == capability)
    }

    /// The app id becomes a directory name, so it must not be able to leave its parent.
    pub fn validate(&self) -> Result<(), String> {
        let ok = !self.app_id.is_empty()
            && !self.app_id.starts_with('.')
            && !self.app_id.contains("..")
            && self.app_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-');
        if ok {
            Ok(())
        } else {
            Err(format!("invalid appId: {:?}", self.app_id))
        }
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    pub fn config(capabilities: &[&str]) -> HostConfig {
        HostConfig {
            app_id: "cl.example.game".into(),
            title: "Game".into(),
            version: "0.0.1".into(),
            view: View {
                width: 600.0,
                height: 600.0,
                min_width: None,
                min_height: None,
                max_width: None,
                max_height: None,
                resizable: false,
                fullscreen: false,
            },
            capabilities: capabilities.iter().map(|c| c.to_string()).collect(),
            csp: None,
            multiplayer: None,
            devtools: false,
            position: None,
            local_frames: false,
        }
    }

    #[test]
    fn rejects_app_ids_that_could_escape_the_data_directory() {
        for bad in ["", "..", "../x", "a/b", "a\\b", ".hidden", "a..b"] {
            let mut c = config(&[]);
            c.app_id = bad.into();
            assert!(c.validate().is_err(), "{bad:?} should be rejected");
        }
        assert!(config(&[]).validate().is_ok());
    }
}
