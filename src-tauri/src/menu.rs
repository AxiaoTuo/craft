use serde::Serialize;
use tauri::menu::{
    AboutMetadataBuilder, Menu, MenuBuilder, MenuEvent, MenuItemBuilder, PredefinedMenuItem,
    SubmenuBuilder, HELP_SUBMENU_ID, WINDOW_SUBMENU_ID,
};
use tauri::{AppHandle, Emitter, Manager, Runtime};

pub const MENU_ACTION_EVENT: &str = "menu:action";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MenuActionPayload {
    pub action: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MenuActionSpec {
    pub submenu: &'static str,
    pub id: &'static str,
    pub label: &'static str,
    pub accelerator: Option<&'static str>,
}

/// Canonical menu action table for `XT Craft` (F3), shared by `build_app_menu` and unit tests.
pub const MENU_ACTION_SPECS: &[MenuActionSpec] = &[
    // App Menu
    MenuActionSpec {
        submenu: "XT Craft",
        id: "app.settings",
        label: "Settings…",
        accelerator: Some("CmdOrCtrl+Comma"),
    },
    // File
    MenuActionSpec {
        submenu: "File",
        id: "file.new_doc",
        label: "New Document",
        accelerator: Some("CmdOrCtrl+N"),
    },
    MenuActionSpec {
        submenu: "File",
        id: "file.new_from_template",
        label: "New Document from Template…",
        accelerator: Some("Alt+Shift+CmdOrCtrl+N"),
    },
    MenuActionSpec {
        submenu: "File",
        id: "file.new_daily_note",
        label: "New Daily Note (Today)",
        accelerator: Some("Alt+CmdOrCtrl+N"),
    },
    MenuActionSpec {
        submenu: "File",
        id: "file.new_folder",
        label: "New Folder",
        accelerator: Some("Shift+CmdOrCtrl+N"),
    },
    MenuActionSpec {
        submenu: "File",
        id: "file.new_tab",
        label: "New Tab",
        accelerator: Some("CmdOrCtrl+T"),
    },
    MenuActionSpec {
        submenu: "File",
        id: "file.close_tab",
        label: "Close Tab",
        accelerator: Some("CmdOrCtrl+W"),
    },
    MenuActionSpec {
        submenu: "File",
        id: "file.reopen_tab",
        label: "Reopen Closed Tab",
        accelerator: Some("Shift+CmdOrCtrl+T"),
    },
    MenuActionSpec {
        submenu: "File",
        id: "file.import_md",
        label: "Import Markdown…",
        accelerator: None,
    },
    MenuActionSpec {
        submenu: "File/Export As",
        id: "file.export_md",
        label: "Markdown (.md)",
        accelerator: None,
    },
    MenuActionSpec {
        submenu: "File/Export As",
        id: "file.export_html",
        label: "HTML (.html)",
        accelerator: None,
    },
    MenuActionSpec {
        submenu: "File/Export As",
        id: "file.export_textbundle",
        label: "TextBundle (.textbundle)",
        accelerator: None,
    },
    MenuActionSpec {
        submenu: "File/Export As",
        id: "file.export_pdf",
        label: "PDF / Print…",
        accelerator: Some("CmdOrCtrl+P"),
    },
    // Edit
    MenuActionSpec {
        submenu: "Edit",
        id: "edit.find",
        label: "Find & Replace in Page…",
        accelerator: Some("CmdOrCtrl+F"),
    },
    MenuActionSpec {
        submenu: "Edit",
        id: "edit.group_card",
        label: "Group / Convert to Card",
        accelerator: Some("Shift+CmdOrCtrl+G"),
    },
    // Insert
    MenuActionSpec {
        submenu: "Insert",
        id: "insert.toggle",
        label: "Toggle List",
        accelerator: None,
    },
    MenuActionSpec {
        submenu: "Insert",
        id: "insert.table",
        label: "Table",
        accelerator: None,
    },
    MenuActionSpec {
        submenu: "Insert",
        id: "insert.equation",
        label: "TeX Equation",
        accelerator: None,
    },
    MenuActionSpec {
        submenu: "Insert",
        id: "insert.mermaid",
        label: "Mermaid Diagram",
        accelerator: None,
    },
    MenuActionSpec {
        submenu: "Insert",
        id: "insert.code",
        label: "Code Block",
        accelerator: None,
    },
    MenuActionSpec {
        submenu: "Insert",
        id: "insert.callout",
        label: "Callout",
        accelerator: None,
    },
    MenuActionSpec {
        submenu: "Insert",
        id: "insert.card",
        label: "Card Subpage",
        accelerator: None,
    },
    MenuActionSpec {
        submenu: "Insert",
        id: "insert.divider",
        label: "Divider",
        accelerator: None,
    },
    MenuActionSpec {
        submenu: "Insert",
        id: "insert.pagebreak",
        label: "Page Break",
        accelerator: None,
    },
    MenuActionSpec {
        submenu: "Insert",
        id: "insert.file",
        label: "File Attachment",
        accelerator: None,
    },
    MenuActionSpec {
        submenu: "Insert",
        id: "insert.block_link",
        label: "Block Link ([[)",
        accelerator: Some("Shift+CmdOrCtrl+K"),
    },
    MenuActionSpec {
        submenu: "Insert",
        id: "insert.date_today",
        label: "Date: Today",
        accelerator: None,
    },
    // Format (no Cmd+B/I/U accelerators so TipTap handles them natively)
    MenuActionSpec {
        submenu: "Format",
        id: "format.bold",
        label: "Bold",
        accelerator: None,
    },
    MenuActionSpec {
        submenu: "Format",
        id: "format.italic",
        label: "Italic",
        accelerator: None,
    },
    MenuActionSpec {
        submenu: "Format",
        id: "format.underline",
        label: "Underline",
        accelerator: None,
    },
    MenuActionSpec {
        submenu: "Format",
        id: "format.strike",
        label: "Strikethrough",
        accelerator: None,
    },
    MenuActionSpec {
        submenu: "Format",
        id: "format.code",
        label: "Inline Code",
        accelerator: None,
    },
    MenuActionSpec {
        submenu: "Format",
        id: "format.highlight",
        label: "Highlight",
        accelerator: None,
    },
    MenuActionSpec {
        submenu: "Format",
        id: "format.title",
        label: "Title",
        accelerator: None,
    },
    MenuActionSpec {
        submenu: "Format",
        id: "format.subtitle",
        label: "Subtitle",
        accelerator: None,
    },
    MenuActionSpec {
        submenu: "Format",
        id: "format.heading",
        label: "Heading",
        accelerator: None,
    },
    MenuActionSpec {
        submenu: "Format",
        id: "format.body",
        label: "Body",
        accelerator: None,
    },
    MenuActionSpec {
        submenu: "Format",
        id: "format.caption",
        label: "Caption",
        accelerator: None,
    },
    // View
    MenuActionSpec {
        submenu: "View",
        id: "view.toggle_sidebar",
        label: "Toggle Left Sidebar",
        accelerator: Some("CmdOrCtrl+Backslash"),
    },
    MenuActionSpec {
        submenu: "View",
        id: "view.toggle_inspector",
        label: "Toggle Right Inspector",
        accelerator: Some("Alt+CmdOrCtrl+I"),
    },
    MenuActionSpec {
        submenu: "View",
        id: "view.focus_mode",
        label: "Toggle Focus Mode",
        accelerator: Some("CmdOrCtrl+Period"),
    },
    MenuActionSpec {
        submenu: "View",
        id: "view.toggle_theme",
        label: "Toggle Light / Dark Theme",
        accelerator: Some("Shift+CmdOrCtrl+L"),
    },
    // Navigate
    MenuActionSpec {
        submenu: "Navigate",
        id: "nav.quick_open",
        label: "Quick Open…",
        accelerator: Some("CmdOrCtrl+O"),
    },
    MenuActionSpec {
        submenu: "Navigate",
        id: "nav.search",
        label: "Search Knowledge Base…",
        accelerator: Some("Shift+CmdOrCtrl+F"),
    },
    MenuActionSpec {
        submenu: "Navigate",
        id: "nav.back",
        label: "Back",
        accelerator: Some("CmdOrCtrl+BracketLeft"),
    },
    MenuActionSpec {
        submenu: "Navigate",
        id: "nav.forward",
        label: "Forward",
        accelerator: Some("CmdOrCtrl+BracketRight"),
    },
    MenuActionSpec {
        submenu: "Navigate",
        id: "nav.all_docs",
        label: "All Documents",
        accelerator: Some("Alt+CmdOrCtrl+1"),
    },
    MenuActionSpec {
        submenu: "Navigate",
        id: "nav.calendar",
        label: "Calendar & Daily Notes",
        accelerator: Some("Alt+CmdOrCtrl+2"),
    },
    MenuActionSpec {
        submenu: "Navigate",
        id: "nav.tasks",
        label: "Tasks",
        accelerator: Some("Alt+CmdOrCtrl+3"),
    },
    MenuActionSpec {
        submenu: "Navigate",
        id: "nav.tags",
        label: "Tags",
        accelerator: Some("Alt+CmdOrCtrl+4"),
    },
    MenuActionSpec {
        submenu: "Navigate",
        id: "nav.templates",
        label: "Templates",
        accelerator: Some("Alt+CmdOrCtrl+5"),
    },
    // Window (custom close_window with Shift+CmdOrCtrl+W so Cmd+W stays bound to file.close_tab)
    MenuActionSpec {
        submenu: "Window",
        id: "window.close",
        label: "Close Window",
        accelerator: Some("Shift+CmdOrCtrl+W"),
    },
    // Help
    MenuActionSpec {
        submenu: "Help",
        id: "help.shortcuts",
        label: "Keyboard Shortcuts…",
        accelerator: Some("Alt+CmdOrCtrl+Comma"),
    },
    MenuActionSpec {
        submenu: "Help",
        id: "help.mcp_setup",
        label: "Agent MCP Setup…",
        accelerator: None,
    },
];

fn build_spec_item<R: Runtime, M: Manager<R>>(
    app: &M,
    id: &str,
) -> tauri::Result<tauri::menu::MenuItem<R>> {
    let spec = MENU_ACTION_SPECS
        .iter()
        .find(|s| s.id == id)
        .expect("menu action spec must exist");
    let mut item_builder = MenuItemBuilder::with_id(spec.id, spec.label);
    if let Some(accel) = spec.accelerator {
        item_builder = item_builder.accelerator(accel);
    }
    item_builder.build(app)
}

pub fn build_app_menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    // 1. XT Craft (Application Menu)
    let about_meta = AboutMetadataBuilder::new()
        .name(Some("XT Craft"))
        .version(Some(env!("CARGO_PKG_VERSION")))
        .comments(Some("macOS Local-First & Agent-Native Knowledge Base"))
        .build();
    let app_submenu = SubmenuBuilder::new(app, "XT Craft")
        .item(&PredefinedMenuItem::about(app, Some("About XT Craft"), Some(about_meta))?)
        .separator()
        .item(&build_spec_item(app, "app.settings")?)
        .separator()
        .item(&PredefinedMenuItem::services(app, None)?)
        .separator()
        .item(&PredefinedMenuItem::hide(app, None)?)
        .item(&PredefinedMenuItem::hide_others(app, None)?)
        .item(&PredefinedMenuItem::show_all(app, None)?)
        .separator()
        .item(&PredefinedMenuItem::quit(app, None)?)
        .build()?;

    // 2. File
    let export_submenu = SubmenuBuilder::new(app, "Export As")
        .item(&build_spec_item(app, "file.export_md")?)
        .item(&build_spec_item(app, "file.export_html")?)
        .item(&build_spec_item(app, "file.export_textbundle")?)
        .item(&build_spec_item(app, "file.export_pdf")?)
        .build()?;

    let file_submenu = SubmenuBuilder::new(app, "File")
        .item(&build_spec_item(app, "file.new_doc")?)
        .item(&build_spec_item(app, "file.new_from_template")?)
        .item(&build_spec_item(app, "file.new_daily_note")?)
        .item(&build_spec_item(app, "file.new_folder")?)
        .separator()
        .item(&build_spec_item(app, "file.new_tab")?)
        .item(&build_spec_item(app, "file.close_tab")?)
        .item(&build_spec_item(app, "file.reopen_tab")?)
        .separator()
        .item(&build_spec_item(app, "file.import_md")?)
        .item(&export_submenu)
        .build()?;

    // 3. Edit
    let edit_submenu = SubmenuBuilder::new(app, "Edit")
        .item(&PredefinedMenuItem::undo(app, None)?)
        .item(&PredefinedMenuItem::redo(app, None)?)
        .separator()
        .item(&PredefinedMenuItem::cut(app, None)?)
        .item(&PredefinedMenuItem::copy(app, None)?)
        .item(&PredefinedMenuItem::paste(app, None)?)
        .item(&PredefinedMenuItem::select_all(app, None)?)
        .separator()
        .item(&build_spec_item(app, "edit.find")?)
        .item(&build_spec_item(app, "edit.group_card")?)
        .build()?;

    // 4. Insert
    let mut insert_menu = SubmenuBuilder::new(app, "Insert");
    for id in [
        "insert.toggle",
        "insert.table",
        "insert.equation",
        "insert.mermaid",
        "insert.code",
        "insert.callout",
        "insert.card",
        "insert.divider",
        "insert.pagebreak",
        "insert.file",
        "insert.block_link",
        "insert.date_today",
    ] {
        insert_menu = insert_menu.item(&build_spec_item(app, id)?);
    }
    let insert_submenu = insert_menu.build()?;

    // 5. Format
    let mut format_menu = SubmenuBuilder::new(app, "Format");
    for id in [
        "format.bold",
        "format.italic",
        "format.underline",
        "format.strike",
        "format.code",
        "format.highlight",
    ] {
        format_menu = format_menu.item(&build_spec_item(app, id)?);
    }
    format_menu = format_menu.separator();
    for id in [
        "format.title",
        "format.subtitle",
        "format.heading",
        "format.body",
        "format.caption",
    ] {
        format_menu = format_menu.item(&build_spec_item(app, id)?);
    }
    let format_submenu = format_menu.build()?;

    // 6. View
    let view_submenu = SubmenuBuilder::new(app, "View")
        .item(&build_spec_item(app, "view.toggle_sidebar")?)
        .item(&build_spec_item(app, "view.toggle_inspector")?)
        .item(&build_spec_item(app, "view.focus_mode")?)
        .item(&build_spec_item(app, "view.toggle_theme")?)
        .separator()
        .item(&PredefinedMenuItem::fullscreen(app, None)?)
        .build()?;

    // 7. Navigate
    let nav_submenu = SubmenuBuilder::new(app, "Navigate")
        .item(&build_spec_item(app, "nav.quick_open")?)
        .item(&build_spec_item(app, "nav.search")?)
        .item(&build_spec_item(app, "nav.back")?)
        .item(&build_spec_item(app, "nav.forward")?)
        .separator()
        .item(&build_spec_item(app, "nav.all_docs")?)
        .item(&build_spec_item(app, "nav.calendar")?)
        .item(&build_spec_item(app, "nav.tasks")?)
        .item(&build_spec_item(app, "nav.tags")?)
        .item(&build_spec_item(app, "nav.templates")?)
        .build()?;

    // 8. Window
    let window_submenu = SubmenuBuilder::with_id(app, WINDOW_SUBMENU_ID, "Window")
        .item(&PredefinedMenuItem::minimize(app, None)?)
        .item(&PredefinedMenuItem::maximize(app, None)?)
        .item(&build_spec_item(app, "window.close")?)
        .separator()
        .item(&PredefinedMenuItem::bring_all_to_front(app, None)?)
        .build()?;

    // 9. Help
    let help_submenu = SubmenuBuilder::with_id(app, HELP_SUBMENU_ID, "Help")
        .item(&build_spec_item(app, "help.shortcuts")?)
        .item(&build_spec_item(app, "help.mcp_setup")?)
        .build()?;

    MenuBuilder::new(app)
        .items(&[
            &app_submenu,
            &file_submenu,
            &edit_submenu,
            &insert_submenu,
            &format_submenu,
            &view_submenu,
            &nav_submenu,
            &window_submenu,
            &help_submenu,
        ])
        .build()
}

pub fn handle_menu_event<R: Runtime>(app_handle: &AppHandle<R>, event: MenuEvent) {
    let action_id = event.id().as_ref().to_string();
    if action_id == "window.close" {
        if let Some(win) = app_handle.get_webview_window("main") {
            let _ = win.close();
        }
        return;
    }

    if is_known_menu_action(&action_id) {
        let _ = app_handle.emit(
            MENU_ACTION_EVENT,
            MenuActionPayload { action: action_id },
        );
    }
}

pub fn is_known_menu_action(action_id: &str) -> bool {
    MENU_ACTION_SPECS.iter().any(|spec| spec.id == action_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn menu_specs_cover_all_nine_submenus_with_unique_ids_and_conflict_free_accelerators() {
        let top_submenus: HashSet<&str> = MENU_ACTION_SPECS
            .iter()
            .map(|s| s.submenu.split('/').next().unwrap())
            .collect();
        for expected in [
            "XT Craft", "File", "Edit", "Insert", "Format", "View", "Navigate", "Window", "Help",
        ] {
            assert!(
                top_submenus.contains(expected),
                "Missing expected top-level submenu: {expected}"
            );
        }

        let mut seen_ids = HashSet::new();
        let mut seen_accels = HashSet::new();
        for spec in MENU_ACTION_SPECS {
            assert!(
                seen_ids.insert(spec.id),
                "Duplicate menu action id: {}",
                spec.id
            );
            if let Some(accel) = spec.accelerator {
                assert!(
                    seen_accels.insert(accel),
                    "Duplicate accelerator '{accel}' on {}",
                    spec.id
                );
            }
        }

        // Verify `file.close_tab` owns `CmdOrCtrl+W` and `window.close` uses `Shift+CmdOrCtrl+W`
        let close_tab = MENU_ACTION_SPECS
            .iter()
            .find(|s| s.id == "file.close_tab")
            .unwrap();
        assert_eq!(close_tab.accelerator, Some("CmdOrCtrl+W"));

        let close_win = MENU_ACTION_SPECS
            .iter()
            .find(|s| s.id == "window.close")
            .unwrap();
        assert_eq!(close_win.accelerator, Some("Shift+CmdOrCtrl+W"));

        // Verify Format items have NO accelerators so TipTap handles Cmd+B/I/U natively
        for spec in MENU_ACTION_SPECS.iter().filter(|s| s.submenu == "Format") {
            assert!(
                spec.accelerator.is_none(),
                "Format item '{}' must not bind a native menu accelerator",
                spec.id
            );
        }

        // Verify Quick Search Cmd+K is not double-bound in menu
        assert!(!seen_accels.contains("CmdOrCtrl+K"));
        assert!(is_known_menu_action("nav.quick_open"));
        assert!(!is_known_menu_action("unknown.action"));
    }
}
