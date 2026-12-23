use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::Child;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::Manager;

#[cfg(windows)]
mod job_object {
    use std::mem::size_of;
    use std::os::windows::io::AsRawHandle;
    use std::process::Child;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };

    pub struct JobObject(HANDLE);

    // SAFETY: Los handles de Windows Job Object son primitivas seguras del kernel
    // que pueden transferirse y compartirse entre hilos concurrentes.
    unsafe impl Send for JobObject {}
    unsafe impl Sync for JobObject {}

    impl JobObject {
        pub fn new() -> Result<Self, String> {
            // SAFETY: Invocación FFI de Win32 con punteros nulos válidos para el descriptor de seguridad por defecto
            // e inicialización a cero de JOBOBJECT_EXTENDED_LIMIT_INFORMATION con tamaño explícito.
            unsafe {
                let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
                if job.is_null() {
                    return Err("No se pudo crear el Windows Job Object".into());
                }

                let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
                info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;

                let res = SetInformationJobObject(
                    job,
                    JobObjectExtendedLimitInformation,
                    &info as *const _ as *const _,
                    size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                );

                if res == 0 {
                    CloseHandle(job);
                    return Err("No se pudo configurar JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE".into());
                }

                Ok(Self(job))
            }
        }

        pub fn assign_process(&self, child: &Child) -> Result<(), String> {
            // SAFETY: Invocación FFI de Win32 pasando el handle del proceso hijo activo retornado por el SO.
            unsafe {
                let handle = child.as_raw_handle() as HANDLE;
                let res = AssignProcessToJobObject(self.0, handle);
                if res == 0 {
                    return Err("No se pudo asociar el proceso hijo al Job Object".into());
                }
                Ok(())
            }
        }
    }

    impl Drop for JobObject {
        fn drop(&mut self) {
            // SAFETY: self.0 es verificado contra null antes de invocar CloseHandle.
            unsafe {
                if !self.0.is_null() {
                    CloseHandle(self.0);
                }
            }
        }
    }
}

pub struct ServerState {
    #[cfg(windows)]
    _job: Option<job_object::JobObject>,
    child: Mutex<Option<Child>>,
}

impl ServerState {
    pub fn new() -> Self {
        Self {
            #[cfg(windows)]
            _job: None,
            child: Mutex::new(None),
        }
    }

    pub fn terminate(&self) {
        if let Ok(mut lock) = self.child.lock() {
            if let Some(mut child) = lock.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
}

fn find_in_ancestors(relative_paths: &[&str]) -> Option<PathBuf> {
    if let Ok(exe) = std::env::current_exe() {
        let mut curr = exe.parent();
        while let Some(dir) = curr {
            for rel in relative_paths {
                let candidate = dir.join(rel);
                if candidate.exists() {
                    return Some(candidate);
                }
            }
            curr = dir.parent();
        }
    }
    None
}

fn resolve_server_script() -> PathBuf {
    #[cfg(debug_assertions)]
    {
        for candidate in &["server/server.js", "../server/server.js"] {
            let p = PathBuf::from(candidate);
            if p.exists() {
                return p;
            }
        }
    }

    if let Some(path) = find_in_ancestors(&[
        "server/server.js",
        "resources/server/server.js",
        "resources/_up_/server/server.js",
        "_up_/server/server.js",
    ]) {
        return path;
    }

    PathBuf::from("server/server.js")
}

fn strip_unc_prefix(path: PathBuf) -> PathBuf {
    let s = path.to_string_lossy();
    if let Some(stripped) = s.strip_prefix(r"\\?\") {
        PathBuf::from(stripped)
    } else {
        path
    }
}

fn resolve_node_binary() -> PathBuf {
    if let Some(path) = find_in_ancestors(&[
        "_up_/resources/node/node.exe",
        "resources/node/node.exe",
        "resources/_up_/node/node.exe",
        "_up_/node/node.exe",
        "node.exe",
    ]) {
        return path;
    }

    PathBuf::from("node")
}

/// Copia recursiva: el diario para deshacer vive en `<modulo>/reports/`. Lo que
/// no se pueda copiar se omite; el original queda en su lugar.
fn copy_dir(from: &Path, to: &Path) {
    let Ok(entries) = std::fs::read_dir(from) else { return };
    let _ = std::fs::create_dir_all(to);
    for entry in entries.flatten() {
        let dest = to.join(entry.file_name());
        match entry.file_type() {
            Ok(ft) if ft.is_dir() => copy_dir(&entry.path(), &dest),
            Ok(ft) if ft.is_file() => {
                let _ = std::fs::copy(entry.path(), dest);
            }
            _ => {}
        }
    }
}

fn spawn_server() -> Result<ServerState, String> {
    let raw_script = resolve_server_script();
    let script_path = raw_script
        .canonicalize()
        .map(strip_unc_prefix)
        .unwrap_or(raw_script);

    let working_dir = if let Some(parent) = script_path.parent() {
        if parent.file_name().map_or(false, |n| n == "server") {
            parent.parent().map(|p| p.to_path_buf()).unwrap_or_else(|| parent.to_path_buf())
        } else {
            parent.to_path_buf()
        }
    } else {
        std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
    };

    let node_bin = resolve_node_binary();
    let mut cmd = std::process::Command::new(&node_bin);
    cmd.arg(&script_path);
    cmd.current_dir(&working_dir);
    cmd.env("PORT", SERVER_PORT.to_string());
    // En desarrollo la ventana carga desde Vite, un origen que producción rechaza.
    if !cfg!(debug_assertions) {
        cmd.env("NODE_ENV", "production");
    }

    let scripts_dir = working_dir.join("scripts");
    if scripts_dir.exists() {
        cmd.env("OPTIMIZADOR_SCRIPTS_DIR", scripts_dir);
    }

    if let Ok(app_data) = std::env::var("APPDATA") {
        let optihelx_dir = PathBuf::from(&app_data).join("optihelx");
        let legacy_dir = PathBuf::from(&app_data).join("optimizador");
        let _ = std::fs::create_dir_all(&optihelx_dir);

        // Migración transparente de histórico si optihelx está vacía y existía optimizador
        if legacy_dir.exists() {
            if let Ok(entries) = std::fs::read_dir(&optihelx_dir) {
                if entries.count() == 0 {
                    copy_dir(&legacy_dir, &optihelx_dir);
                }
            }
        }

        cmd.env("OPTIHELX_DATA_DIR", &optihelx_dir);
        cmd.env("OPTIMIZADOR_DATA_DIR", &optihelx_dir);
    }

    if let Ok(temp_dir) = std::env::var("TEMP") {
        let log_path = PathBuf::from(temp_dir).join("optihelx-server.log");
        if let Ok(file) = std::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(log_path)
        {
            if let Ok(file_err) = file.try_clone() {
                cmd.stdout(file);
                cmd.stderr(file_err);
            }
        }
    }

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Error al iniciar el subproceso Node (server.js): {}", e))?;

    #[cfg(windows)]
    {
        let job = job_object::JobObject::new().map_err(|error| {
            let _ = child.kill();
            let _ = child.wait();
            error
        })?;
        job.assign_process(&child).map_err(|error| {
            let _ = child.kill();
            let _ = child.wait();
            error
        })?;
        Ok(ServerState {
            _job: Some(job),
            child: Mutex::new(Some(child)),
        })
    }

    #[cfg(not(windows))]
    {
        Ok(ServerState {
            child: Mutex::new(Some(child)),
        })
    }
}

const SERVER_PORT: u16 = 3001;

/// El servidor dice si hay una operación cambiando Windows. Sin servidor no hay nada que
/// proteger; si está pero no contesta bien, no se sabe y conviene preguntar.
fn server_busy(port: u16) -> bool {
    let address = ([127, 0, 0, 1], port).into();
    let Ok(mut stream) = TcpStream::connect_timeout(&address, Duration::from_millis(500)) else {
        return false;
    };
    let mut ask = || -> std::io::Result<String> {
        stream.set_read_timeout(Some(Duration::from_secs(2)))?;
        stream.write_all(format!("GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n").as_bytes())?;
        let mut answer = String::new();
        stream.read_to_string(&mut answer)?;
        Ok(answer)
    };
    !ask().is_ok_and(|answer| answer.contains("\"busy\":false"))
}

#[cfg(windows)]
fn confirm_close() -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        MessageBoxW, IDYES, MB_DEFBUTTON2, MB_ICONWARNING, MB_SETFOREGROUND, MB_YESNO,
    };
    let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<u16>>();
    let text = wide("OptiHelx puede estar cambiando Windows en este momento. Si cierras ahora, la operación se corta a la mitad.\n\n¿Cerrar de todas formas?");
    let title = wide("OptiHelx");
    // SAFETY: ambos textos terminan en cero y viven hasta que MessageBoxW retorna.
    let answer = unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            text.as_ptr(),
            title.as_ptr(),
            MB_YESNO | MB_ICONWARNING | MB_DEFBUTTON2 | MB_SETFOREGROUND,
        )
    };
    answer == IDYES
}

#[cfg(not(windows))]
fn confirm_close() -> bool {
    true
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let server_state = match spawn_server() {
        Ok(state) => Arc::new(state),
        Err(err) => {
            eprintln!("[error] {}", err);
            Arc::new(ServerState::new())
        }
    };

    let server_for_events = Arc::clone(&server_state);

    let app = tauri::Builder::default()
        .setup(|app| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
            } else if let Some((_, window)) = app.webview_windows().into_iter().next() {
                let _ = window.show();
                let _ = window.set_focus();
            }
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            Ok(())
        })
        .on_window_event(|_window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if server_busy(SERVER_PORT) && !confirm_close() {
                    api.prevent_close();
                }
            }
        })
        .manage(server_state)
        .build(tauri::generate_context!())
        .expect("Error al inicializar la aplicación Tauri");

    app.run(move |_app_handle, event| {
        match event {
            tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit => {
                server_for_events.terminate();
            }
            _ => {}
        }
    });
}

#[cfg(test)]
mod tests {
    use super::{copy_dir, server_busy};
    use std::fs;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    #[test]
    fn solo_pregunta_al_cerrar_si_el_servidor_dice_que_esta_ocupado() {
        let answer = |body: &'static str| {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let port = listener.local_addr().unwrap().port();
            let server = std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                let mut request = [0u8; 512];
                let n = stream.read(&mut request).unwrap();
                write!(stream, "HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n{body}").unwrap();
                String::from_utf8_lossy(&request[..n]).into_owned()
            });
            let busy = server_busy(port);
            assert!(server.join().unwrap().contains(&format!("Host: 127.0.0.1:{port}")));
            (busy, port)
        };
        assert!(answer(r#"{"status":"ok","busy":true}"#).0);
        assert!(answer(r#"{"error":"otra cosa"}"#).0, "sin una respuesta clara, pregunta");
        let (busy, closed_port) = answer(r#"{"status":"ok","busy":false}"#);
        assert!(!busy);
        assert!(!server_busy(closed_port), "sin servidor no hay nada que proteger");
    }

    /// Cerrar la app mata solo a node: los comandos que lanzo mueren al soltarse el Job Object.
    #[cfg(windows)]
    #[test]
    fn cerrar_la_app_termina_los_comandos_que_lanzo_el_servidor() {
        use std::process::{Command, Stdio};
        use std::time::{Duration, Instant};
        let job = super::job_object::JobObject::new().unwrap();
        let mut server = Command::new("cmd").args(["/c", "ping -n 30 127.0.0.1"]).stdout(Stdio::piped()).spawn().unwrap();
        job.assign_process(&server).unwrap();
        let mut output = server.stdout.take().unwrap();
        // Hasta que el nieto escribe no hay nada que probar.
        assert!(output.read(&mut [0u8; 64]).unwrap() > 0);
        server.kill().unwrap();
        server.wait().unwrap();

        let start = Instant::now();
        drop(job);
        // La salida solo se cierra cuando muere el ultimo que la tiene abierta.
        output.read_to_end(&mut Vec::new()).unwrap();
        assert!(start.elapsed() < Duration::from_secs(10), "el comando siguio vivo {:?}", start.elapsed());
    }

    #[test]
    fn la_migracion_copia_los_diarios_de_cada_modulo() {
        let root = std::env::temp_dir().join(format!("optihelx-migra-{}", std::process::id()));
        let (from, to) = (root.join("optimizador"), root.join("optihelx"));
        fs::create_dir_all(from.join("services/reports")).unwrap();
        fs::write(from.join("config.json"), "{}").unwrap();
        fs::write(from.join("services/reports/changes.json"), "[1]").unwrap();

        copy_dir(&from, &to);

        let journal = fs::read_to_string(to.join("services/reports/changes.json"));
        let config = to.join("config.json").exists();
        fs::remove_dir_all(&root).unwrap();
        assert_eq!(journal.unwrap(), "[1]");
        assert!(config);
    }
}
