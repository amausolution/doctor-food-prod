// Pas de fenêtre console noire en version finale sous Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::net::{SocketAddr, TcpListener, TcpStream};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use std::sync::Arc;

use serde::Serialize;
use tauri::{AppHandle, Manager, RunEvent, State, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_updater::UpdaterExt;
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;

/// Dernière demande de fermeture de la fenêtre : la page décide (caisse ouverte → avertissement) ; une seconde demande rapprochée ferme quand même.
struct CloseAsk(Mutex<Option<Instant>>);

/// Le serveur local (Node) lancé avec le poste ; arrêté à la fermeture.
struct LocalServer(Mutex<Option<CommandChild>>);

/// Avancement du téléchargement d'une mise à jour (lu par la page pour sa barre de progression).
#[derive(Clone, Default, Serialize)]
struct Progress {
    phase: String, // idle | downloading | installing | error
    downloaded: u64,
    total: u64,
    error: Option<String>,
}
struct UpdateState(Arc<Mutex<Progress>>);

#[derive(Serialize)]
struct UpdateInfo {
    version: String,
    notes: Option<String>,
}

#[tauri::command]
fn app_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

/// Cherche une version plus récente (signature vérifiée à l'installation). `None` = à jour ; une erreur réseau n'est jamais bloquante.
#[tauri::command]
async fn check_update(app: AppHandle) -> Result<Option<UpdateInfo>, String> {
    let updater = app.updater().map_err(|e| e.to_string())?;
    let found = updater.check().await.map_err(|e| e.to_string())?;
    Ok(found.map(|u| UpdateInfo { version: u.version.clone(), notes: u.body.clone() }))
}

#[tauri::command]
fn update_progress(state: State<'_, UpdateState>) -> Progress {
    state.0.lock().unwrap().clone()
}

/// Télécharge, vérifie la signature, installe puis relance. En cas d'échec, l'ancienne version reste en place.
#[tauri::command]
async fn install_update(app: AppHandle, state: State<'_, UpdateState>) -> Result<(), String> {
    let progress = state.0.clone();
    let set = |p: Progress| *progress.lock().unwrap() = p;
    let fail = |msg: String| {
        *progress.lock().unwrap() = Progress { phase: "error".into(), error: Some(msg.clone()), ..Default::default() };
        msg
    };
    let updater = app.updater().map_err(|e| fail(e.to_string()))?;
    let Some(update) = updater.check().await.map_err(|e| fail(e.to_string()))? else {
        return Ok(());
    };
    set(Progress { phase: "downloading".into(), ..Default::default() });
    let p1 = progress.clone();
    let p2 = progress.clone();
    let mut downloaded: u64 = 0;
    update
        .download_and_install(
            move |chunk, total| {
                downloaded += chunk as u64;
                *p1.lock().unwrap() = Progress { phase: "downloading".into(), downloaded, total: total.unwrap_or(0), error: None };
            },
            move || {
                let mut p = p2.lock().unwrap();
                p.phase = "installing".into();
            },
        )
        .await
        .map_err(|e| fail(e.to_string()))?;
    app.restart();
}

fn random_token() -> String {
    let mut b = [0u8; 16];
    getrandom::getrandom(&mut b).expect("générateur aléatoire du système indisponible");
    b.iter().map(|x| format!("{:02x}", x)).collect()
}

/// Windows : Tauri renvoie des chemins « \\?\C:\… » (syntaxe étendue) que Node ne sait pas résoudre.
fn plain(p: &std::path::Path) -> String {
    let s = p.to_string_lossy().into_owned();
    s.strip_prefix(r"\\?\").map(str::to_owned).unwrap_or(s)
}

fn free_port() -> u16 {
    // Port préféré fixe (pratique pour le dépannage), sinon un port libre au hasard.
    TcpListener::bind("127.0.0.1:4780")
        .or_else(|_| TcpListener::bind("127.0.0.1:0"))
        .and_then(|l| l.local_addr())
        .map(|a| a.port())
        .expect("aucun port local disponible")
}

fn wait_until_listening(port: u16, timeout: Duration) -> bool {
    let addr: SocketAddr = ([127, 0, 0, 1], port).into();
    let start = Instant::now();
    while start.elapsed() < timeout {
        if TcpStream::connect_timeout(&addr, Duration::from_millis(200)).is_ok() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(150));
    }
    false
}

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(CloseAsk(Mutex::new(None)))
        .manage(UpdateState(Arc::new(Mutex::new(Progress::default()))))
        .invoke_handler(tauri::generate_handler![app_version, check_update, install_update, update_progress])
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let ask = window.app_handle().state::<CloseAsk>();
                let mut last = ask.0.lock().unwrap();
                // deuxième demande dans les 3 secondes (ou page qui ne répond pas) : on ferme vraiment
                if matches!(*last, Some(t) if t.elapsed() < Duration::from_secs(3)) {
                    return;
                }
                *last = Some(Instant::now());
                api.prevent_close();
                // la page affiche un avertissement si la caisse n'est pas fermée, sinon elle ferme aussitôt
                if let Some(w) = window.app_handle().get_webview_window("main") {
                    let _ = w.eval("window.dispatchEvent(new Event('drfood-close-requested'))");
                }
            }
        })
        .setup(|app| {
            let port = free_port();
            let token = random_token();
            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data_dir)?;
            let res = app.path().resource_dir()?.join("resources");

            let args: Vec<String> = vec![
                plain(&res.join("server.mjs")),
                "--port".into(),
                port.to_string(),
                "--db".into(),
                plain(&data_dir.join("caisse.sqlite")),
                "--web".into(),
                plain(&res.join("web")),
                "--parent-pid".into(),
                std::process::id().to_string(),
                "--mode".into(),
                "desktop".into(),
                "--token".into(),
                token.clone(),
            ];
            let (mut rx, child) = app.shell().sidecar("node")?.args(args).spawn()?;
            app.manage(LocalServer(Mutex::new(Some(child))));

            // Les messages du serveur sont repris dans la console (utile en dépannage).
            tauri::async_runtime::spawn(async move {
                while let Some(ev) = rx.recv().await {
                    match ev {
                        CommandEvent::Stdout(l) | CommandEvent::Stderr(l) => println!("[serveur] {}", String::from_utf8_lossy(&l).trim_end()),
                        CommandEvent::Error(e) => eprintln!("[serveur] erreur : {e}"),
                        CommandEvent::Terminated(t) => eprintln!("[serveur] arrêté : {:?}", t.code),
                        _ => {}
                    }
                }
            });

            if !wait_until_listening(port, Duration::from_secs(30)) {
                return Err("Le serveur local de la caisse n'a pas démarré dans les 30 secondes.".into());
            }
            let url = format!("http://127.0.0.1:{port}/?t={token}");
            // Poste caisse : plein écran par défaut (Alt+F4 pour quitter). `FF_WINDOWED=1` lance une fenêtre normale (essais, développement).
            let windowed = std::env::var("FF_WINDOWED").is_ok();
            WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url.parse()?))
                .title("Dr. Food · Caisse")
                .inner_size(1366.0, 800.0)
                .min_inner_size(1024.0, 700.0)
                .fullscreen(!windowed)
                .build()?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("erreur au démarrage de l'application");

    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            if let Some(state) = handle.try_state::<LocalServer>() {
                if let Some(child) = state.0.lock().unwrap().take() {
                    let _ = child.kill();
                }
            }
        }
    });
}
