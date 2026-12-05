use serde::{Deserialize, Serialize};
use std::{fs, path::Path};
use tauri::{AppHandle, Manager};

#[derive(Default, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Theme {
    #[default]
    Light,
    Dark,
}

#[derive(Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct UiPrefs {
    theme: Theme,
    is_sidebar_open: bool,
    is_inspector_open: bool,
}

impl Default for UiPrefs {
    fn default() -> Self {
        Self { theme: Theme::Light, is_sidebar_open: true, is_inspector_open: true }
    }
}

#[tauri::command]
pub fn load_ui_prefs(app: AppHandle) -> Result<UiPrefs, String> {
    let path = app.path().app_data_dir().map_err(|error| error.to_string())?;
    Ok(read(&path.join("ui_prefs.json")))
}

fn read(path: &Path) -> UiPrefs {
    fs::read(path).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default()
}

#[tauri::command]
pub fn save_ui_prefs(app: AppHandle, prefs: UiPrefs) -> Result<(), String> {
    let dir = app.path().app_data_dir().map_err(|error| error.to_string())?;
    fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    let temp = dir.join(format!(".ui_prefs.{}.tmp", uuid::Uuid::new_v4()));
    let bytes = serde_json::to_vec_pretty(&prefs).map_err(|error| error.to_string())?;
    let saved = fs::write(&temp, bytes).and_then(|()| fs::rename(&temp, dir.join("ui_prefs.json")));
    if saved.is_err() {
        let _ = fs::remove_file(temp);
    }
    saved.map_err(|error| error.to_string())
}
