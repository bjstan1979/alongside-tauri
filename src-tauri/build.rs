fn main() {
    let app_manifest = tauri_build::AppManifest::new().commands(&[
        "fetch_image",
        "pick_folder",
        "pick_import_file",
        "read_import_file",
        "read_local_image",
        "open_folder",
        "relaunch_app",
        "show_context_menu",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(app_manifest))
        .expect("failed to run tauri-build");
}
