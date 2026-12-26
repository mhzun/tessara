//! Tessara 壳（桌面与安卓共用）。
//!
//! 页面（React）负责协议、加密与界面；这里只做页面做不到的事：
//!   - 端口映射（桌面与安卓都有）：在本机监听 TCP / UDP 端口，把数据交给页面经加密链路转发，
//!     并把对端发来的隧道帧接到本机回环地址上的服务；
//!   - 桌面专属：托盘常驻、窗口控制、启动游戏、导出诊断文件、全局快捷键与开机自启。
//!
//! 壳不持有任何密钥：它只搬运字节，密封与解密封都在页面里完成。

use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream, UdpSocket};
use tokio::sync::mpsc::{self, UnboundedSender};

#[cfg(desktop)]
use std::sync::atomic::AtomicBool;
#[cfg(desktop)]
use tauri::Manager;
#[cfg(desktop)]
use tauri::menu::{MenuBuilder, MenuItemBuilder};
#[cfg(desktop)]
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
#[cfg(desktop)]
use tauri::{WebviewWindow, WindowEvent};
#[cfg(desktop)]
use tauri_plugin_autostart::MacosLauncher;

#[cfg(mobile)]
mod native;
#[cfg(mobile)]
mod udp;
use tokio::task::JoinHandle;

const OP_OPEN: u8 = 1;
const OP_DATA: u8 = 2;
const OP_CLOSE: u8 = 3;
/// 单块上限，与引擎的 TunnelFrame.MaxChunk 一致。
const MAX_CHUNK: usize = 16 * 1024;
/// UDP 映射里，一个客户端多久没有数据就回收它的流。
const UDP_IDLE: Duration = Duration::from_secs(60);

#[derive(Clone, Serialize)]
struct FramePayload {
    #[serde(rename = "streamId")]
    stream_id: u32,
    op: u8,
    data: Vec<u8>,
}

#[derive(Deserialize)]
struct PortSpec {
    id: String,
    local: u16,
    proto: String,
    target: String,
}

#[derive(Serialize)]
struct PortStatus {
    id: String,
    ok: bool,
    error: String,
}

struct StreamEntry {
    tx: UnboundedSender<Vec<u8>>,
}

#[derive(Default)]
struct Tunnel {
    /// 本端流的编号空间：host 置最高位，guest 不置（与引擎一致）。
    role_bit: AtomicU32,
    counter: AtomicU32,
    streams: Mutex<HashMap<u32, StreamEntry>>,
    tasks: Mutex<Vec<JoinHandle<()>>>,
}

#[cfg(desktop)]
#[derive(Default)]
struct AppFlags {
    /// 关闭 / 最小化时是否隐藏到托盘（由页面的设置开关决定）。
    tray: AtomicBool,
}

#[cfg(desktop)]
type SharedFlags = Arc<AppFlags>;

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl Tunnel {
    fn next_id(&self) -> u32 {
        self.role_bit.load(Ordering::Relaxed) | (self.counter.fetch_add(1, Ordering::Relaxed) & 0x7FFF_FFFF)
    }

    fn emit(app: &AppHandle, stream_id: u32, op: u8, data: Vec<u8>) {
        let _ = app.emit("tunnel-frame", FramePayload { stream_id, op, data });
    }

    fn register(&self, id: u32, tx: UnboundedSender<Vec<u8>>) {
        lock(&self.streams).insert(id, StreamEntry { tx });
    }

    fn unregister(&self, id: u32) {
        lock(&self.streams).remove(&id);
    }

    fn send(&self, id: u32, data: Vec<u8>) {
        if let Some(entry) = lock(&self.streams).get(&id) {
            let _ = entry.tx.send(data);
        }
    }

    fn stop_all(&self) {
        let tasks = std::mem::take(&mut *lock(&self.tasks));
        for task in tasks {
            task.abort();
        }
        // 丢掉所有写端，流任务随之结束并向页面发 Close。
        lock(&self.streams).clear();
    }
}

/// 解析隧道目标：可选的 `udp://` / `tcp://` 前缀 + `host:port`。只接受回环地址，
/// 对端不能借隧道让本机去连别的网段。
fn parse_target(raw: &str) -> Result<(bool, SocketAddr), String> {
    let raw = raw.trim();
    let (udp, rest) = match raw.strip_prefix("udp://") {
        Some(rest) => (true, rest),
        None => (false, raw.strip_prefix("tcp://").unwrap_or(raw)),
    };
    let (host, port) = rest.rsplit_once(':').ok_or("目标缺少端口")?;
    let host = host.trim_matches(|c| c == '[' || c == ']');
    let port: u16 = port.parse().map_err(|_| "端口无效")?;
    if port == 0 {
        return Err("端口无效".into());
    }

    let ip: IpAddr = if host.eq_ignore_ascii_case("localhost") {
        IpAddr::V4(Ipv4Addr::LOCALHOST)
    } else {
        host.parse().map_err(|_| "地址无效")?
    };
    if !ip.is_loopback() {
        return Err("只允许回环地址".into());
    }
    Ok((udp, SocketAddr::new(ip, port)))
}

/// 一条 TCP 流：socket 与页面之间双向搬运，结束时向页面发 Close。
async fn pump_tcp(app: &AppHandle, tunnel: &Arc<Tunnel>, id: u32, mut socket: TcpStream) {
    let (tx, mut rx) = mpsc::unbounded_channel::<Vec<u8>>();
    tunnel.register(id, tx);
    let mut buf = vec![0u8; MAX_CHUNK];

    loop {
        tokio::select! {
            read = socket.read(&mut buf) => match read {
                Ok(0) | Err(_) => break,
                Ok(n) => Tunnel::emit(app, id, OP_DATA, buf[..n].to_vec()),
            },
            data = rx.recv() => match data {
                Some(bytes) => {
                    if socket.write_all(&bytes).await.is_err() {
                        break;
                    }
                }
                None => break,
            },
        }
    }

    tunnel.unregister(id);
    let _ = socket.shutdown().await;
    Tunnel::emit(app, id, OP_CLOSE, Vec::new());
}

fn spawn_tcp_listener(app: AppHandle, tunnel: Arc<Tunnel>, listener: TcpListener, payload: String) -> JoinHandle<()> {
    tokio::spawn(async move {
        loop {
            let (socket, _) = match listener.accept().await {
                Ok(accepted) => accepted,
                Err(_) => break,
            };
            let id = tunnel.next_id();
            let app = app.clone();
            let tunnel = tunnel.clone();
            let payload = payload.clone().into_bytes();
            tokio::spawn(async move {
                Tunnel::emit(&app, id, OP_OPEN, payload);
                pump_tcp(&app, &tunnel, id, socket).await;
            });
        }
    })
}

fn spawn_udp_listener(app: AppHandle, tunnel: Arc<Tunnel>, socket: Arc<UdpSocket>, payload: String) -> JoinHandle<()> {
    tokio::spawn(async move {
        let mut buf = vec![0u8; 64 * 1024];
        let mut clients: HashMap<SocketAddr, (u32, Instant)> = HashMap::new();
        let mut sweep = tokio::time::interval(Duration::from_secs(5));

        loop {
            tokio::select! {
                received = socket.recv_from(&mut buf) => {
                    let (n, from) = match received {
                        Ok(value) => value,
                        Err(_) => break,
                    };

                    let id = match clients.get_mut(&from) {
                        Some((id, seen)) => {
                            *seen = Instant::now();
                            *id
                        }
                        None => {
                            let id = tunnel.next_id();
                            clients.insert(from, (id, Instant::now()));
                            let (tx, mut rx) = mpsc::unbounded_channel::<Vec<u8>>();
                            tunnel.register(id, tx);
                            let socket = socket.clone();
                            tokio::spawn(async move {
                                while let Some(bytes) = rx.recv().await {
                                    if socket.send_to(&bytes, from).await.is_err() {
                                        break;
                                    }
                                }
                            });
                            Tunnel::emit(&app, id, OP_OPEN, payload.clone().into_bytes());
                            id
                        }
                    };
                    Tunnel::emit(&app, id, OP_DATA, buf[..n].to_vec());
                }
                _ = sweep.tick() => {
                    let now = Instant::now();
                    let expired: Vec<SocketAddr> = clients
                        .iter()
                        .filter(|(_, (_, seen))| now.duration_since(*seen) > UDP_IDLE)
                        .map(|(addr, _)| *addr)
                        .collect();
                    for addr in expired {
                        if let Some((id, _)) = clients.remove(&addr) {
                            tunnel.unregister(id);
                            Tunnel::emit(&app, id, OP_CLOSE, Vec::new());
                        }
                    }
                }
            }
        }
    })
}

async fn open_one(app: &AppHandle, tunnel: &Arc<Tunnel>, spec: &PortSpec) -> Result<JoinHandle<()>, String> {
    if spec.local == 0 {
        return Err("端口无效".into());
    }
    let (udp, target) = parse_target(&spec.target)?;
    let udp = udp || spec.proto.eq_ignore_ascii_case("udp");
    let payload = if udp { format!("udp://{target}") } else { target.to_string() };
    let bind = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), spec.local);

    if udp {
        let socket = UdpSocket::bind(bind).await.map_err(|error| format!("无法监听 UDP {}：{error}", spec.local))?;
        Ok(spawn_udp_listener(app.clone(), tunnel.clone(), Arc::new(socket), payload))
    } else {
        let listener = TcpListener::bind(bind).await.map_err(|error| format!("无法监听 TCP {}：{error}", spec.local))?;
        Ok(spawn_tcp_listener(app.clone(), tunnel.clone(), listener, payload))
    }
}

/// 对端开了一条流到本机：按它给的目标（只允许回环）连接本机服务。
fn open_peer_stream(app: &AppHandle, tunnel: &Arc<Tunnel>, id: u32, data: &[u8]) {
    let raw = String::from_utf8_lossy(data).trim().to_string();
    let (udp, target) = match parse_target(&raw) {
        Ok(value) => value,
        Err(reason) => {
            eprintln!("[tessara] 拒绝隧道目标 {raw:?}：{reason}");
            Tunnel::emit(app, id, OP_CLOSE, Vec::new());
            return;
        }
    };

    let app = app.clone();
    let tunnel = tunnel.clone();
    tokio::spawn(async move {
        if !udp {
            match TcpStream::connect(target).await {
                Ok(socket) => pump_tcp(&app, &tunnel, id, socket).await,
                Err(_) => Tunnel::emit(&app, id, OP_CLOSE, Vec::new()),
            }
            return;
        }

        let socket = match UdpSocket::bind(SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 0)).await {
            Ok(socket) => socket,
            Err(_) => {
                Tunnel::emit(&app, id, OP_CLOSE, Vec::new());
                return;
            }
        };
        let (tx, mut rx) = mpsc::unbounded_channel::<Vec<u8>>();
        tunnel.register(id, tx);
        let mut buf = vec![0u8; 64 * 1024];
        loop {
            tokio::select! {
                received = socket.recv_from(&mut buf) => match received {
                    Ok((n, _)) => Tunnel::emit(&app, id, OP_DATA, buf[..n].to_vec()),
                    Err(_) => break,
                },
                data = rx.recv() => match data {
                    Some(bytes) => {
                        if socket.send_to(&bytes, target).await.is_err() {
                            break;
                        }
                    }
                    None => break,
                },
            }
        }
        tunnel.unregister(id);
        Tunnel::emit(&app, id, OP_CLOSE, Vec::new());
    });
}

/* ── 命令 ───────────────────────────────────────────────────────────────── */

#[tauri::command]
fn device_name() -> String {
    #[cfg(desktop)]
    {
        std::env::var("COMPUTERNAME")
            .or_else(|_| std::env::var("HOSTNAME"))
            .unwrap_or_else(|_| "桌面端".into())
    }
    #[cfg(mobile)]
    {
        "安卓端".into()
    }
}

#[cfg(desktop)]
#[tauri::command]
fn set_tray_enabled(flags: State<'_, SharedFlags>, enabled: bool) {
    flags.tray.store(enabled, Ordering::Relaxed);
}

#[cfg(desktop)]
#[tauri::command]
fn window_hide_to_tray(window: WebviewWindow) {
    let _ = window.hide();
}

#[cfg(desktop)]
#[tauri::command]
fn window_minimize(window: WebviewWindow) {
    let _ = window.minimize();
}

#[cfg(desktop)]
#[tauri::command]
fn window_toggle_maximize(window: WebviewWindow) -> bool {
    let maximized = window.is_maximized().unwrap_or(false);
    if maximized {
        let _ = window.unmaximize();
    } else {
        let _ = window.maximize();
    }
    !maximized
}

#[cfg(desktop)]
#[tauri::command]
fn window_close(app: AppHandle, window: WebviewWindow, flags: State<'_, SharedFlags>) {
    if flags.tray.load(Ordering::Relaxed) {
        let _ = window.hide();
    } else {
        app.exit(0);
    }
}

#[cfg(desktop)]
#[tauri::command]
fn launch_game(path: String) -> Result<(), String> {
    let exe = std::path::PathBuf::from(&path);
    if !exe.is_file() {
        return Err("找不到这个文件".into());
    }
    let dir = exe.parent().map(|parent| parent.to_path_buf()).unwrap_or_default();
    std::process::Command::new(&exe)
        .current_dir(dir)
        .spawn()
        .map_err(|error| format!("启动失败：{error}"))?;
    Ok(())
}

#[cfg(desktop)]
#[tauri::command]
fn write_text_file(path: String, text: String) -> Result<(), String> {
    std::fs::write(&path, text).map_err(|error| format!("写入失败：{error}"))
}

#[tauri::command]
async fn ports_open(app: AppHandle, tunnel: State<'_, Arc<Tunnel>>, role: String, ports: Vec<PortSpec>) -> Result<Vec<PortStatus>, String> {
    tunnel.stop_all();
    tunnel.role_bit.store(if role == "host" { 0x8000_0000 } else { 0 }, Ordering::Relaxed);

    let mut statuses = Vec::with_capacity(ports.len());
    for spec in ports {
        match open_one(&app, &tunnel, &spec).await {
            Ok(task) => {
                lock(&tunnel.tasks).push(task);
                statuses.push(PortStatus { id: spec.id, ok: true, error: String::new() });
            }
            Err(error) => statuses.push(PortStatus { id: spec.id, ok: false, error }),
        }
    }
    Ok(statuses)
}

#[tauri::command]
fn ports_close(tunnel: State<'_, Arc<Tunnel>>) {
    tunnel.stop_all();
}

#[tauri::command]
fn tunnel_frame(app: AppHandle, tunnel: State<'_, Arc<Tunnel>>, stream_id: u32, op: u8, data: Vec<u8>) {
    match op {
        OP_OPEN => open_peer_stream(&app, &tunnel, stream_id, &data),
        OP_DATA => tunnel.send(stream_id, data),
        OP_CLOSE => tunnel.unregister(stream_id),
        _ => {}
    }
}

/* ── 窗口与托盘（桌面专属） ─────────────────────────────────────────────── */

#[cfg(desktop)]
fn show_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

#[cfg(desktop)]
fn toggle_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        if window.is_visible().unwrap_or(false) {
            let _ = window.hide();
        } else {
            show_main(app);
        }
    }
}

/// Tauri 没有窗口圆角 API：直接调 DWM（只有 Windows 11 生效，Windows 10 保持直角）。
#[cfg(all(desktop, target_os = "windows"))]
fn round_corners(window: &WebviewWindow) {
    use std::ffi::c_void;

    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmSetWindowAttribute(hwnd: *mut c_void, attribute: u32, value: *const c_void, size: u32) -> i32;
    }

    if let Ok(hwnd) = window.hwnd() {
        // DWMWA_WINDOW_CORNER_PREFERENCE = 33，DWMWCP_ROUND = 2
        let preference: u32 = 2;
        unsafe {
            DwmSetWindowAttribute(
                hwnd.0 as *mut c_void,
                33,
                &preference as *const u32 as *const c_void,
                std::mem::size_of::<u32>() as u32,
            );
        }
    }
}

#[cfg(all(desktop, not(target_os = "windows")))]
fn round_corners(_window: &WebviewWindow) {}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default();

    // 桌面：文件对话框、全局快捷键、开机自启；安卓：只有文件对话框（它有安卓实现）。
    #[cfg(desktop)]
    {
        // 防多开：必须第一个注册。再次启动时新进程立即退出，已在运行的实例把主窗口唤到前台。
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main(app);
        }));
        builder = builder
            .plugin(tauri_plugin_dialog::init())
            .plugin(tauri_plugin_global_shortcut::Builder::new().build())
            .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, None));
    }
    #[cfg(mobile)]
    {
        builder = builder.plugin(tauri_plugin_dialog::init());
    }

    builder = builder.manage(Arc::new(Tunnel::default()));

    // 安卓：设备名、后台保活、通知、震动、扫码与运行时权限。
    #[cfg(mobile)]
    {
        builder = builder.plugin(native::init());
    }

    #[cfg(desktop)]
    {
        builder = builder.manage(Arc::new(AppFlags::default()));
        builder = builder.invoke_handler(tauri::generate_handler![
            device_name,
            set_tray_enabled,
            window_hide_to_tray,
            window_minimize,
            window_toggle_maximize,
            window_close,
            launch_game,
            write_text_file,
            ports_open,
            ports_close,
            tunnel_frame,
        ]);
    }
    #[cfg(mobile)]
    {
        builder = builder.manage(udp::Udp::default());
        builder = builder.invoke_handler(tauri::generate_handler![
            device_name,
            ports_open,
            ports_close,
            tunnel_frame,
            udp::udp_open,
            udp::udp_candidates,
            udp::udp_start,
            udp::udp_send,
            udp::udp_close,
            native::native_device_name,
            native::native_start_keep_alive,
            native::native_update_keep_alive,
            native::native_stop_keep_alive,
            native::native_notify,
            native::native_vibrate,
            native::native_scan_qr,
            native::native_request_permissions,
            native::native_battery_unrestricted,
            native::native_open_battery_settings,
            native::native_deep_link,
        ]);
    }

    builder
        .setup(|app| {
            #[cfg(desktop)]
            {
                let handle = app.handle().clone();

                // 主窗口在代码里建（而不是写在配置里）：这样才能按环境变量给 WebView2 追加启动参数，
                // 自动化验收靠它接上调试端口。
                let window = tauri::WebviewWindowBuilder::new(app, "main", tauri::WebviewUrl::App("index.html".into()))
                    .title("Tessara")
                    .inner_size(1320.0, 860.0)
                    .min_inner_size(1024.0, 640.0)
                    .center()
                    .resizable(true)
                    .decorations(false)
                    // 语音通话时窗口最小化 / 隐藏到托盘也要继续收发与解码音频：
                    // 默认的后台节流会冻结页面任务，导致听筒里的声音一卡一卡。
                    .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled);
                // Windows（WebView2）不认上面的策略，要用 Chromium 启动参数关掉后台节流；
                // 同时保留 wry 默认会加的那几个禁用特性，免得用 additional_browser_args 时被覆盖掉。
                let mut browser_args = String::from(
                    "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection \
                     --disable-background-timer-throttling --disable-backgrounding-occluded-windows \
                     --disable-renderer-backgrounding",
                );
                if let Ok(args) = std::env::var("TESSARA_WEBVIEW_ARGS") {
                    if !args.trim().is_empty() {
                        browser_args.push(' ');
                        browser_args.push_str(args.trim());
                    }
                }
                let window = window.additional_browser_args(&browser_args).build()?;
                round_corners(&window);

                let tray_enabled = app.state::<SharedFlags>().inner().clone();
                let hidden = window.clone();
                window.on_window_event(move |event| {
                    if let WindowEvent::CloseRequested { api, .. } = event {
                        if tray_enabled.tray.load(Ordering::Relaxed) {
                            api.prevent_close();
                            let _ = hidden.hide();
                        }
                    }
                });

                let show = MenuItemBuilder::with_id("show", "显示 Tessara").build(&handle)?;
                let quit = MenuItemBuilder::with_id("quit", "退出").build(&handle)?;
                let menu = MenuBuilder::new(&handle).item(&show).separator().item(&quit).build()?;

                let mut tray = TrayIconBuilder::with_id("main")
                    .tooltip("Tessara")
                    .menu(&menu)
                    .show_menu_on_left_click(false)
                    .on_menu_event(|app, event| match event.id().as_ref() {
                        "show" => show_main(app),
                        "quit" => app.exit(0),
                        _ => {}
                    })
                    .on_tray_icon_event(|tray, event| {
                        if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                            toggle_main(tray.app_handle());
                        }
                    });
                if let Some(icon) = app.default_window_icon() {
                    tray = tray.icon(icon.clone());
                }
                tray.build(app)?;
            }
            #[cfg(mobile)]
            {
                // 安卓的 WebView 由 Activity 创建，这里不需要建窗口。
                let _ = app;
            }

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Tessara 启动失败");
}
