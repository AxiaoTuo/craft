use std::fs;
use std::path::Path;

fn read_or_empty(path: &Path) -> String {
    fs::read_to_string(path).unwrap_or_default()
}

fn emit_cfg(name: &str, enabled: bool) {
    println!("cargo:rustc-check-cfg=cfg({name})");
    if enabled {
        println!("cargo:rustc-cfg={name}");
    }
}

fn has_pub_struct(src: &str, name: &str) -> bool {
    src.contains(&format!("pub struct {name}"))
}

fn has_pub_fn(src: &str, name: &str) -> bool {
    src.contains(&format!("pub fn {name}(")) || src.contains(&format!("pub fn {name} ("))
}

fn main() {
    let manifest_dir = std::env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR missing");
    let src_tauri_src = Path::new(&manifest_dir).join("../../../src-tauri/src");

    println!("cargo:rerun-if-changed={}", src_tauri_src.display());
    for file in ["lib.rs", "db.rs", "models.rs", "markdown.rs", "menu.rs"] {
        let p = src_tauri_src.join(file);
        println!("cargo:rerun-if-changed={}", p.display());
    }

    let models_rs = read_or_empty(&src_tauri_src.join("models.rs"));
    let db_rs = read_or_empty(&src_tauri_src.join("db.rs"));

    emit_cfg(
        "has_m2_app_settings",
        has_pub_struct(&models_rs, "AppSettingsDto")
            && has_pub_fn(&db_rs, "get_app_settings_record")
            && has_pub_fn(&db_rs, "update_app_settings_record"),
    );
    emit_cfg(
        "has_m2_backlinks",
        has_pub_struct(&models_rs, "BacklinkDto") && has_pub_fn(&db_rs, "get_backlinks_record"),
    );
    emit_cfg(
        "has_m2_tasks",
        has_pub_struct(&models_rs, "TaskItemDto") && has_pub_fn(&db_rs, "list_all_tasks_record"),
    );
    emit_cfg(
        "has_m2_tags",
        has_pub_struct(&models_rs, "TagSummaryDto") && has_pub_fn(&db_rs, "list_all_tags_record"),
    );
    emit_cfg(
        "has_m2_templates",
        has_pub_struct(&models_rs, "TemplateDto")
            && has_pub_struct(&models_rs, "CreateTemplateRequest")
            && has_pub_fn(&db_rs, "list_templates_record")
            && has_pub_fn(&db_rs, "create_template_record")
            && has_pub_fn(&db_rs, "delete_template_record")
            && has_pub_fn(&db_rs, "create_page_from_template_record"),
    );
    emit_cfg(
        "has_m2_assets",
        has_pub_struct(&models_rs, "AssetDto")
            && has_pub_struct(&models_rs, "AssetDataDto")
            && has_pub_fn(&db_rs, "save_local_asset_record")
            && has_pub_fn(&db_rs, "read_local_asset_record"),
    );
    emit_cfg(
        "has_m2_export_html",
        has_pub_struct(&models_rs, "ExportPayloadDto")
            && has_pub_fn(&db_rs, "export_page_html_record"),
    );
    emit_cfg(
        "has_m2_export_textbundle",
        has_pub_fn(&db_rs, "export_page_textbundle_record"),
    );
}
