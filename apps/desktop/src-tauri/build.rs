fn main() {
    // Les commandes de mise à jour sont les seules que la page de la caisse (serveur local de ce PC) peut appeler en plus du plein écran.
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(&["app_version", "check_update", "install_update", "update_progress"])),
    )
    .expect("échec de la préparation Tauri");
}
