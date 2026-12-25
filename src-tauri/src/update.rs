//! Actualiza la app desde fuera: es una copia de OptiHelx.exe, junto al instalador, que lanza
//! server/lib/appupdate.js. Aparta la version instalada, pone la nueva sin ventana, comprueba que
//! abre y, si algo falla, devuelve la anterior a su sitio y deja la causa en `result.txt`.
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant, SystemTime};
use std::{fs, io, thread};
use windows_sys::Win32::Foundation::{
    CloseHandle, GetLastError, ERROR_ALREADY_EXISTS, HANDLE, INVALID_HANDLE_VALUE,
};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows_sys::Win32::System::Registry::{RegFlushKey, HKEY_CURRENT_USER};
use windows_sys::Win32::System::Threading::{
    CreateMutexW, OpenProcess, QueryFullProcessImageNameW, TerminateProcess, WaitForSingleObject,
    PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE, PROCESS_TERMINATE,
};

pub const APPLY: &str = "--apply-update";
/// La abre el actualizador: es la unica que puede arrancar mientras el trabaja.
pub const UPDATED: &str = "--updated";

const CREATE_NO_WINDOW: u32 = 0x08000000;
/// Lo que pone el instalador. `_up_` va primero: es lo que otro programa puede tener abierto.
const ENTRIES: [&str; 3] = ["_up_", "OptiHelx.exe", "uninstall.exe"];
const PREVIOUS: &str = "_optihelx_previous";
const FAILED: &str = "_optihelx_failed";
const COPY: &str = "copia.tmp";
const CLOSE_LIMIT: Duration = Duration::from_secs(15);
const MOVE_LIMIT: Duration = Duration::from_secs(if cfg!(test) { 1 } else { 20 });
const INSTALL_LIMIT: Duration = Duration::from_secs(300);
const OPEN_LIMIT: Duration = Duration::from_secs(180);
/// Lo que se espera a un servidor que arranco y ya no esta.
const GONE_LIMIT: Duration = Duration::from_secs(5);

/// Un candado de Windows: se suelta solo si el proceso muere.
pub struct Lock(HANDLE);

impl Lock {
    /// None si ya hay una actualizacion en marcha, o si es de otro usuario o elevada y no se deja ver.
    pub fn take() -> Option<Self> {
        let name: Vec<u16> = "Local\\OptiHelxUpdate".encode_utf16().chain([0]).collect();
        // SAFETY: el nombre termina en cero y vive durante la llamada; el handle se cierra en Drop.
        unsafe {
            let handle = CreateMutexW(std::ptr::null(), 0, name.as_ptr());
            let taken = handle.is_null() || GetLastError() == ERROR_ALREADY_EXISTS;
            let lock = Self(handle);
            (!taken).then_some(lock)
        }
    }
}

impl Drop for Lock {
    fn drop(&mut self) {
        if !self.0.is_null() {
            // SAFETY: handle propio, sin usar despues.
            unsafe { CloseHandle(self.0) };
        }
    }
}

/// Lo que escribe el servidor en `plan.txt`, una linea por campo y al final el ultimo recurso.
struct Plan {
    installer: PathBuf,
    version: String,
    current: String,
    dir: PathBuf,
    last_resort: String,
}

fn parse(text: &str) -> Option<Plan> {
    let mut parts = text.splitn(5, '\n');
    let mut next = || parts.next().filter(|s| !s.is_empty()).map(str::to_owned);
    Some(Plan { installer: next()?.into(), version: next()?, current: next()?, dir: next()?.into(), last_resort: next()? })
}

/// Reclamar el plan es renombrarlo: si se cancelo antes, el servidor ya lo borro y no hay nada que
/// hacer. `running.txt` sin plan es una actualizacion que corto un apagado.
fn claim(updates: &Path) -> Option<Plan> {
    let running = updates.join("running.txt");
    let _ = fs::rename(updates.join("plan.txt"), &running);
    parse(&fs::read_to_string(running).ok()?)
}

pub fn run() {
    let Some(_lock) = Lock::take() else { return };
    let Some(updates) = std::env::current_exe().ok().and_then(|exe| Some(exe.parent()?.to_owned())) else { return };
    let Some(plan) = claim(&updates) else { return };
    let log = |text: &str| {
        use io::Write;
        if let Ok(mut file) = fs::OpenOptions::new().create(true).append(true).open(updates.join("updater.log")) {
            let _ = writeln!(file, "{text}");
        }
    };
    log(&format!("{} -> {}", plan.current, plan.version));

    let result = updates.join("result.txt");
    let tell = |cause: &str| {
        if let Err(error) = fs::write(&result, format!("{cause}\n{}", plan.version)) {
            log(&format!("result.txt: {error}"));
        }
    };
    // Windows lo quita antes de retomar: un segundo apagado tambien tiene que poder retomarse.
    run_once(true);
    // Con la causa ya escrita, el apagado corto la vuelta atras: se termina esa.
    let outcome = if result.exists() { None } else { Some(apply(&plan)) };
    match &outcome {
        Some(Ok(())) => {
            log("ok");
            // Mientras se pueda retomar, hacen falta el respaldo y el instalador.
            let done = retry(|| fs::remove_file(updates.join("running.txt"))).is_ok();
            if !run_once(false) && !done {
                return;
            }
            if let Err(error) = keep_extras(&plan.dir).and_then(|()| retry(|| fs::remove_dir_all(plan.dir.join(PREVIOUS)))) {
                log(&format!("leftovers: {error}")); // los borra la proxima actualizacion
            }
            let _ = fs::remove_file(&plan.installer);
            return;
        }
        Some(Err(cause)) => {
            log(cause);
            // La version anterior vacia este registro al abrirse.
            let _ = fs::copy(server_log(), updates.join("failed-server.log"));
            tell(cause);
        }
        None => log("finishing the way back"),
    }

    if let Err(error) = go_back(&plan) {
        // RunOnce queda puesto: el proximo inicio de sesion lo intenta otra vez.
        log(&format!("way back: {error}"));
        crate::message(&plan.last_resort);
        return;
    }
    // Otra vez: con el disco lleno, hasta ahora no habia sitio.
    if let Some(Err(cause)) = &outcome {
        tell(cause);
    }
    // Si `running.txt` se queda, la app cree que falta terminar: el proximo inicio de sesion lo borra.
    if retry(|| fs::remove_file(updates.join("running.txt"))).is_ok() {
        run_once(false);
    }
    let _ = fs::remove_file(&plan.installer);
    if let Err(error) = open(&plan.dir) {
        log(&format!("reopen: {error}"));
    }
}

/// El error es la causa que appupdate.js sabe contar: una palabra y, si hay, un codigo.
fn apply(plan: &Plan) -> Result<(), String> {
    close_app(&plan.dir)?;
    // Lo que quede corriendo es una tarea programada, que puede estar cambiando Windows.
    if !processes(&plan.dir.join("_up_/resources/node/node.exe")).is_empty() {
        return Err("busy".into());
    }
    // Sin poder retomarla, un apagado a mitad dejaria al usuario sin app: antes que eso, no se toca nada.
    if !run_once(true) {
        return Err("resume".into());
    }
    set_aside(&plan.dir).map_err(|error| match error.kind() {
        io::ErrorKind::StorageFull => "space".into(),
        _ => format!("locked {error}"),
    })?;
    // Un clic en el acceso directo abre la app un instante y el instalador no puede escribir encima.
    let mut installed = install(plan);
    for _ in 0..3 {
        if !installed.as_ref().is_err_and(|cause| cause.starts_with("installer")) {
            break;
        }
        thread::sleep(Duration::from_secs(1));
        close_app(&plan.dir)?;
        installed = install(plan);
    }
    installed?;
    check(plan)
}

fn go_back(plan: &Plan) -> io::Result<()> {
    if !plan.dir.join(PREVIOUS).exists() {
        return Ok(()); // no se llego a tocar nada
    }
    close_app(&plan.dir).map_err(io::Error::other)?;
    restore(&plan.dir)?;
    reg(&["add", r"HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\OptiHelx", "/v", "DisplayVersion", "/d", &plan.current, "/f"]);
    Ok(())
}

/// Aparta la version instalada: renombrar no ocupa espacio, y la nueva se instala en limpio. El
/// ejecutable se copia: Windows sigue a los que se mueven, y un clic en el acceso directo durante la
/// actualizacion lo dejaria apuntando al respaldo.
/// El servidor ya borro los respaldos de otras veces: el que haya es de esta.
fn set_aside(dir: &Path) -> io::Result<()> {
    let previous = dir.join(PREVIOUS);
    fs::create_dir_all(&previous)?;
    for entry in ENTRIES {
        // Al retomar, lo que ya esta apartado es la version buena; lo demas, la nueva a medias.
        if dir.join(entry).exists() && !previous.join(entry).exists() {
            if entry == "OptiHelx.exe" {
                let copy = previous.join(COPY);
                retry(|| fs::copy(dir.join(entry), &copy))?;
                rename(&copy, &previous.join(entry))?;
            } else {
                rename(&dir.join(entry), &previous.join(entry))?;
            }
        }
    }
    Ok(())
}

/// Lo que habia en `_up_` y el instalador no trae: el diario para deshacer de quien usa la CLI desde ahi.
/// Si algo no se pudo pasar, el respaldo no se borra.
fn keep_extras(dir: &Path) -> io::Result<()> {
    for entry in fs::read_dir(dir.join(PREVIOUS).join("_up_"))? {
        let entry = entry?;
        let to = dir.join("_up_").join(entry.file_name());
        if !to.exists() {
            rename(&entry.path(), &to)?;
        }
    }
    Ok(())
}

/// Devuelve lo apartado, y solo eso. Se puede repetir: lo que ya volvio no se toca.
fn restore(dir: &Path) -> io::Result<()> {
    let (previous, failed) = (dir.join(PREVIOUS), dir.join(FAILED));
    let _ = fs::remove_dir_all(&failed);
    let _ = fs::remove_file(previous.join(COPY));
    for entry in ENTRIES.iter().filter(|entry| previous.join(entry).exists()) {
        if dir.join(entry).exists() {
            fs::create_dir_all(&failed)?;
            rename(&dir.join(entry), &failed.join(entry))?;
        }
        rename(&previous.join(entry), &dir.join(entry))?;
    }
    if failed.exists() {
        let _ = retry(|| fs::remove_dir_all(&failed));
    }
    let _ = fs::remove_dir(&previous);
    Ok(())
}

fn rename(from: &Path, to: &Path) -> io::Result<()> {
    retry(|| fs::rename(from, to))
}

/// Un antivirus o el indexador pueden tener algo abierto un momento.
fn retry<T>(action: impl Fn() -> io::Result<T>) -> io::Result<T> {
    let end = Instant::now() + MOVE_LIMIT;
    loop {
        match action() {
            Err(error) if error.kind() != io::ErrorKind::StorageFull && Instant::now() < end => thread::sleep(Duration::from_millis(250)),
            done => return done,
        }
    }
}

fn install(plan: &Plan) -> Result<(), String> {
    // /D va al final y sin comillas, aunque la ruta tenga espacios: asi lo lee NSIS.
    let mut installer = Command::new(&plan.installer)
        .raw_arg(format!("/S /UPDATE /D={}", plan.dir.display()))
        .spawn()
        .map_err(|error| format!("installer {}", error.raw_os_error().unwrap_or(-1)))?;
    let end = Instant::now() + INSTALL_LIMIT;
    loop {
        match installer.try_wait() {
            // Termina con 0 aunque un antivirus no le deje crear el desinstalador.
            Ok(Some(status)) if status.success() && ENTRIES.iter().all(|entry| plan.dir.join(entry).exists()) => return Ok(()),
            Ok(Some(status)) => return Err(format!("installer {}", status.code().unwrap_or(-1))),
            _ if Instant::now() < end => thread::sleep(Duration::from_millis(250)),
            _ => {
                let _ = installer.kill();
                let _ = installer.wait();
                return Err("timeout".into());
            }
        }
    }
}

fn open(dir: &Path) -> io::Result<std::process::Child> {
    Command::new(dir.join("OptiHelx.exe")).arg(UPDATED).current_dir(dir).spawn()
}

fn server_log() -> PathBuf {
    std::env::temp_dir().join("optihelx-server.log")
}

/// Abrio si su servidor dice la version nueva y la ventana ya cargo la interfaz. Si se cierra antes,
/// no se sabe: vuelve la anterior, que es lo seguro.
fn check(plan: &Plan) -> Result<(), String> {
    let launched = SystemTime::now();
    let mut app = open(&plan.dir).map_err(|_| "opens".to_owned())?;
    let version = format!("\"version\":\"{}\"", plan.version);
    let node = plan.dir.join("_up_/resources/node/node.exe");
    let end = Instant::now() + OPEN_LIMIT;
    let mut gone: Option<Instant> = None;
    while Instant::now() < end {
        let health = crate::get(crate::SERVER_PORT, "/api/health").unwrap_or_default();
        if health.contains(&version) && health.contains("\"window\":true") {
            return Ok(());
        }
        if !matches!(app.try_wait(), Ok(None)) {
            break;
        }
        // La ventana vacia el registro justo antes de lanzar el servidor, y no lo lanza dos veces. En un
        // equipo lento puede tardar en llegar ahi: hasta entonces, que no este no dice nada.
        let started = fs::metadata(server_log()).and_then(|log| log.modified()).is_ok_and(|time| time >= launched);
        if !started || !processes(&node).is_empty() {
            gone = None;
        } else if gone.get_or_insert_with(Instant::now).elapsed() > GONE_LIMIT {
            break;
        }
        thread::sleep(Duration::from_millis(500));
    }
    Err("opens".into())
}

/// Cierra la app instalada en `dir`. Su servidor y lo que lanzo mueren con ella (Job Object).
fn close_app(dir: &Path) -> Result<(), String> {
    let app = dir.join("OptiHelx.exe");
    let node = dir.join("_up_/resources/node/node.exe");
    let servers = processes(&node).len();
    let end = Instant::now() + CLOSE_LIMIT;
    loop {
        let running = processes(&app);
        if running.is_empty() {
            break;
        }
        if Instant::now() > end {
            return Err("close".into());
        }
        for pid in running {
            // SAFETY: el handle se comprueba y se cierra aqui mismo.
            unsafe {
                let process = OpenProcess(PROCESS_TERMINATE | PROCESS_SYNCHRONIZE, 0, pid);
                if !process.is_null() {
                    TerminateProcess(process, 1);
                    WaitForSingleObject(process, 5000);
                    CloseHandle(process);
                }
            }
        }
    }
    // El servidor tarda un instante en morir; una tarea programada no muere y se vera despues.
    let settle = Instant::now() + Duration::from_secs(5);
    while servers > 0 && !processes(&node).is_empty() && Instant::now() < settle {
        thread::sleep(Duration::from_millis(100));
    }
    Ok(())
}

/// Los procesos que corren exactamente ese ejecutable.
fn processes(exe: &Path) -> Vec<u32> {
    let Ok(wanted) = exe.canonicalize() else { return Vec::new() };
    let mut found = Vec::new();
    // SAFETY: estructuras propias con su tamaño declarado; cada handle se comprueba y se cierra.
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot == INVALID_HANDLE_VALUE {
            return found;
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut more = Process32FirstW(snapshot, &mut entry);
        while more != 0 {
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, entry.th32ProcessID);
            if !process.is_null() {
                let mut path = [0u16; 1024];
                let mut len = path.len() as u32;
                if QueryFullProcessImageNameW(process, 0, path.as_mut_ptr(), &mut len) != 0 {
                    let path = PathBuf::from(String::from_utf16_lossy(&path[..len as usize]));
                    let same_name = path.file_name().zip(wanted.file_name()).is_some_and(|(a, b)| a.eq_ignore_ascii_case(b));
                    if same_name && path.canonicalize().is_ok_and(|p| p == wanted) {
                        found.push(entry.th32ProcessID);
                    }
                }
                CloseHandle(process);
            }
            more = Process32NextW(snapshot, &mut entry);
        }
        CloseHandle(snapshot);
    }
    found
}

/// Si el equipo se apaga a mitad, el proximo inicio de sesion retoma la actualizacion.
fn run_once(set: bool) -> bool {
    const KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\RunOnce";
    if !set {
        return reg(&["delete", KEY, "/v", "OptiHelxUpdate", "/f"]);
    }
    let Ok(exe) = std::env::current_exe() else { return false };
    // Windows guarda el registro con retraso, y un corte de luz perderia esto. SAFETY: clave predefinida.
    reg(&["add", KEY, "/v", "OptiHelxUpdate", "/d", &format!("\"{}\" {APPLY}", exe.display()), "/f"])
        && unsafe { RegFlushKey(HKEY_CURRENT_USER) } == 0
}

fn reg(args: &[&str]) -> bool {
    Command::new("reg.exe").args(args).creation_flags(CREATE_NO_WINDOW).status().is_ok_and(|status| status.success())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("optihelx-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn put(dir: &Path, version: &str) {
        fs::create_dir_all(dir.join("_up_/server")).unwrap();
        for file in ["OptiHelx.exe", "uninstall.exe", "_up_/server/server.js"] {
            fs::write(dir.join(file), version).unwrap();
        }
    }

    fn versions(dir: &Path) -> Vec<String> {
        ["OptiHelx.exe", "uninstall.exe", "_up_/server/server.js"].map(|f| fs::read_to_string(dir.join(f)).unwrap_or_default()).to_vec()
    }

    #[test]
    fn vuelve_la_version_anterior_entera_y_sin_restos() {
        let dir = folder("vuelta");
        put(&dir, "vieja");
        fs::write(dir.join("ajeno.txt"), "del usuario").unwrap();
        set_aside(&dir).unwrap();
        fs::write(dir.join(PREVIOUS).join(COPY), "a medias").unwrap();
        assert!(!dir.join("_up_").exists(), "la nueva se instala en limpio");
        assert!(dir.join("OptiHelx.exe").exists(), "el acceso directo no sigue al respaldo");
        // El instalador se corto: puso el ejecutable y un archivo que la vieja no tenia.
        fs::write(dir.join("OptiHelx.exe"), "nueva").unwrap();
        fs::create_dir_all(dir.join("_up_")).unwrap();
        fs::write(dir.join("_up_/nuevo.js"), "nueva").unwrap();

        restore(&dir).unwrap();

        assert_eq!(versions(&dir), ["vieja"; 3]);
        let mut left: Vec<_> = fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
        left.sort();
        let extra = dir.join("_up_/nuevo.js").exists();
        fs::remove_dir_all(&dir).unwrap();
        assert_eq!(left, ["OptiHelx.exe", "_up_", "ajeno.txt", "uninstall.exe"]);
        assert!(!extra);
    }

    #[test]
    fn retomar_tras_un_apagado_no_pierde_la_version_buena() {
        let dir = folder("apagado");
        put(&dir, "vieja");
        set_aside(&dir).unwrap();
        put(&dir, "a medias");
        set_aside(&dir).unwrap();
        assert_eq!(versions(&dir.join(PREVIOUS)), ["vieja"; 3]);

        // Un segundo apagado, ahora con una entrada ya devuelta.
        fs::rename(dir.join("_up_"), dir.join("roto")).unwrap();
        fs::rename(dir.join(PREVIOUS).join("_up_"), dir.join("_up_")).unwrap();
        restore(&dir).unwrap();
        restore(&dir).unwrap();
        let after = versions(&dir);
        fs::remove_dir_all(&dir).unwrap();
        assert_eq!(after, ["vieja"; 3]);
    }

    #[test]
    fn se_conserva_lo_que_el_instalador_no_trae() {
        let dir = folder("extras");
        put(&dir, "vieja");
        fs::create_dir_all(dir.join("_up_/gaming-optimizer/reports")).unwrap();
        fs::write(dir.join("_up_/gaming-optimizer/reports/changes.json"), "[1]").unwrap();
        set_aside(&dir).unwrap();
        put(&dir, "nueva");
        let open = fs::File::open(dir.join(PREVIOUS).join("_up_/gaming-optimizer/reports/changes.json")).unwrap();
        assert!(keep_extras(&dir).is_err(), "con el diario abierto no se puede pasar, y hay que saberlo");
        drop(open);
        keep_extras(&dir).unwrap();
        let journal = fs::read_to_string(dir.join("_up_/gaming-optimizer/reports/changes.json"));
        let after = versions(&dir);
        fs::remove_dir_all(&dir).unwrap();
        assert_eq!(journal.unwrap(), "[1]");
        assert_eq!(after, ["nueva"; 3]);
    }

    #[test]
    fn cancelada_antes_de_empezar_no_hace_nada() {
        let dir = folder("plan");
        assert!(claim(&dir).is_none());
        fs::write(dir.join("plan.txt"), "C:\\a b\\x.exe\n1.14.1\n1.14.0\nC:\\Mi app\nNo se pudo.\n\nInstala a mano.").unwrap();
        let plan = claim(&dir).unwrap();
        assert!(!dir.join("plan.txt").exists(), "ya no se puede cancelar");
        assert!(claim(&dir).is_some(), "en marcha y sin plan: la corto un apagado y se retoma");
        fs::remove_dir_all(&dir).unwrap();
        assert_eq!((plan.version.as_str(), plan.current.as_str()), ("1.14.1", "1.14.0"));
        assert_eq!(plan.dir, PathBuf::from("C:\\Mi app"));
        assert_eq!(plan.last_resort, "No se pudo.\n\nInstala a mano.");
        assert!(parse("C:\\x.exe\n1.14.1").is_none());
    }

    #[test]
    fn encuentra_un_proceso_por_su_ruta_exacta() {
        let me = std::env::current_exe().unwrap();
        assert!(processes(&me).contains(&std::process::id()));
        assert!(processes(&me.with_file_name("otro.exe")).is_empty());
    }
}
