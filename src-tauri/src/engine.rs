//! Length-prefixed JSON sidecar client (same protocol as native/engine_server).

use parking_lot::Mutex;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::Arc;
use std::thread;
use tauri::{AppHandle, Emitter, Manager};

const MAX_FRAME: u32 = 32 * 1024 * 1024;

pub struct Engine {
    child: Mutex<Option<Child>>,
    stdin: Mutex<Option<ChildStdin>>,
}

impl Engine {
    pub fn start(app: &AppHandle) -> Result<Arc<Self>, String> {
        let exe = locate_sidecar(app)?;
        let lib_dir = exe
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(|| PathBuf::from("."));

        let data_dir = app_data_dir(app);
        std::fs::create_dir_all(&data_dir).map_err(|e| e.to_string())?;
        let userdata = data_dir.join("userdata");
        std::fs::create_dir_all(&userdata).map_err(|e| e.to_string())?;

        let mut command = Command::new(&exe);
        command
            .arg("--serve")
            .current_dir(&lib_dir)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .env("AIO_DATA_DIR", &userdata);

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = command
            .spawn()
            .map_err(|e| format!("spawn aio-engine failed: {e} ({})", exe.display()))?;

        let mut stdout = child.stdout.take().ok_or("engine stdout missing")?;
        let stderr = child.stderr.take();
        let stdin = child.stdin.take().ok_or("engine stdin missing")?;

        if let Some(mut err) = stderr {
            let log_path = data_dir.join("session").join("engine.log");
            let _ = std::fs::create_dir_all(data_dir.join("session"));
            thread::spawn(move || {
                let mut file = std::fs::OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(log_path)
                    .ok();
                let mut buf = [0u8; 4096];
                loop {
                    match err.read(&mut buf) {
                        Ok(0) => break,
                        Ok(n) => {
                            if let Some(f) = file.as_mut() {
                                let _ = f.write_all(&buf[..n]);
                            }
                        }
                        Err(_) => break,
                    }
                }
            });
        }

        let ready = read_frame_from(&mut stdout).map_err(|e| format!("engine ready frame: {e}"))?;
        if !ready.contains("\"ready\"") {
            return Err(format!("unexpected engine ready frame: {ready}"));
        }

        let engine = Arc::new(Self {
            child: Mutex::new(Some(child)),
            stdin: Mutex::new(Some(stdin)),
        });

        let app_handle = app.clone();
        thread::spawn(move || {
            let mut stdout = stdout;
            loop {
                match read_frame_from(&mut stdout) {
                    Ok(payload) => {
                        let _ = app_handle.emit("aio-engine", payload);
                    }
                    Err(_) => break,
                }
            }
        });

        Ok(engine)
    }

    pub fn send_raw(&self, payload: &str) -> Result<(), String> {
        let mut guard = self.stdin.lock();
        let stdin = guard.as_mut().ok_or("engine stdin closed")?;
        write_frame(stdin, payload)
    }

    pub fn shutdown(&self) {
        if let Some(mut stdin) = self.stdin.lock().take() {
            let _ = stdin.flush();
        }
        if let Some(mut child) = self.child.lock().take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn write_frame(stdin: &mut ChildStdin, payload: &str) -> Result<(), String> {
    let bytes = payload.as_bytes();
    if bytes.len() > MAX_FRAME as usize {
        return Err("frame too large".into());
    }
    let len = (bytes.len() as u32).to_le_bytes();
    stdin.write_all(&len).map_err(|e| e.to_string())?;
    stdin.write_all(bytes).map_err(|e| e.to_string())?;
    stdin.flush().map_err(|e| e.to_string())
}

fn read_frame_from(mut reader: impl Read) -> Result<String, String> {
    let mut len_buf = [0u8; 4];
    reader
        .read_exact(&mut len_buf)
        .map_err(|e| e.to_string())?;
    let length = u32::from_le_bytes(len_buf);
    if length > MAX_FRAME {
        return Err("frame too large".into());
    }
    let mut payload = vec![0u8; length as usize];
    if length > 0 {
        reader
            .read_exact(&mut payload)
            .map_err(|e| e.to_string())?;
    }
    String::from_utf8(payload).map_err(|e| e.to_string())
}

fn locate_sidecar(app: &AppHandle) -> Result<PathBuf, String> {
    let exe_name = if cfg!(target_os = "windows") {
        "aio-engine.exe"
    } else {
        "aio-engine"
    };

    // 1) Next to the current executable (bundled externalBin layout).
    if let Ok(mut path) = std::env::current_exe() {
        path.pop();
        let candidate = path.join(exe_name);
        if candidate.is_file() {
            return Ok(candidate);
        }
        let candidate = path.join("binaries").join(exe_name);
        if candidate.is_file() {
            return Ok(candidate);
        }
    }

    // 2) Resource dir.
    if let Ok(resource) = app.path().resource_dir() {
        let candidate = resource.join(exe_name);
        if candidate.is_file() {
            return Ok(candidate);
        }
    }

    // 3) Repo layout: native/build-engine/ (dev / packaging machines).
    let mut path = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    path.pop();
    let candidate = path.join("native").join("build-engine").join(exe_name);
    if candidate.is_file() {
        return Ok(candidate);
    }

    Err(format!(
        "aio-engine not found (looked next to app, in resources, and in native/build-engine). \
Build the engine first, then copy it to src-tauri/binaries/ with the target-triple suffix."
    ))
}

pub fn app_data_dir(app: &AppHandle) -> PathBuf {
    if let Ok(dir) = app.path().app_data_dir() {
        return dir;
    }
    #[cfg(target_os = "windows")]
    {
        if let Some(base) = dirs::data_local_dir() {
            return base.join("All-In-One Finder");
        }
    }
    #[cfg(target_os = "macos")]
    {
        if let Some(base) = dirs::data_dir() {
            return base.join("All-In-One Finder");
        }
    }
    #[cfg(target_os = "linux")]
    {
        if let Some(base) = dirs::data_dir() {
            return base.join("all-in-one-finder");
        }
    }
    std::env::temp_dir().join("All-In-One Finder")
}

pub fn session_dir(app: &AppHandle) -> PathBuf {
    let dir = app_data_dir(app).join("session");
    let _ = std::fs::create_dir_all(&dir);
    dir
}
