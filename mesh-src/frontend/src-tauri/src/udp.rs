//! 原生 UDP 通道（安卓）：候选地址收集、STUN 探测、打洞与收发。
//!
//! 页面负责密封与解密封（WebCrypto，与桌面引擎逐字节一致），这里只搬运字节：
//!   - `udp_open`        绑定一个 UDP 套接字（0.0.0.0:0），返回本机端口；
//!   - `udp_candidates`  收集候选地址（本机 IPv4 + 回环 + STUN 映射地址）；
//!   - `udp_start`       开始收包循环，收到数据报就以 `udp-frame` 事件交给页面；
//!   - `udp_send`        把一个已密封的帧发给某个地址（打洞与正式发送都用它）；
//!   - `udp_close`       停掉收包循环并释放套接字。
//!
//! 与桌面引擎（MeshEngine.UdpPath）一致：STUN 探测要在收包循环开始之前做完，
//! 否则绑定响应会被收包循环当成普通数据报拿走。

use std::io::ErrorKind;
use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4, ToSocketAddrs, UdpSocket};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

const STUN_MAGIC: [u8; 4] = [0x21, 0x12, 0xA4, 0x42];
const STUN_TIMEOUT: Duration = Duration::from_millis(2000);
const READ_TIMEOUT: Duration = Duration::from_millis(400);

#[derive(Default)]
pub struct Udp {
    socket: Mutex<Option<Arc<UdpSocket>>>,
    running: Arc<AtomicBool>,
}

#[derive(Serialize, Clone)]
pub struct Candidate {
    ip: String,
    port: u16,
}

#[derive(Serialize, Clone)]
struct FramePayload {
    data: Vec<u8>,
    ip: String,
    port: u16,
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 12 字节的 STUN 事务号：只要求每次请求都不同，用 /dev/urandom 拿。
fn transaction_id() -> [u8; 12] {
    use std::io::Read;
    let mut id = [0u8; 12];
    if let Ok(mut file) = std::fs::File::open("/dev/urandom") {
        let _ = file.read_exact(&mut id);
    }
    if id == [0u8; 12] {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|value| value.as_nanos())
            .unwrap_or(0);
        id[..8].copy_from_slice(&(nanos as u64).to_be_bytes());
    }
    id
}

fn build_binding_request(transaction: &[u8; 12]) -> [u8; 20] {
    let mut request = [0u8; 20];
    request[1] = 0x01; // Binding Request
    request[4..8].copy_from_slice(&STUN_MAGIC);
    request[8..20].copy_from_slice(transaction);
    request
}

/// 解析 Binding Success Response 里的 XOR-MAPPED-ADDRESS（只认 IPv4）。
fn parse_binding_response(data: &[u8], transaction: &[u8; 12]) -> Option<SocketAddr> {
    if data.len() < 20 || data[0] != 0x01 || data[1] != 0x01 {
        return None;
    }
    if data[4..8] != STUN_MAGIC || data[8..20] != transaction[..] {
        return None;
    }

    let mut position = 20;
    while position + 4 <= data.len() {
        let kind = ((data[position] as u16) << 8) | data[position + 1] as u16;
        let length = (((data[position + 2] as u16) << 8) | data[position + 3] as u16) as usize;
        let value = position + 4;
        if value + length > data.len() {
            break;
        }
        if kind == 0x0020 && length >= 8 && data[value + 1] == 0x01 {
            let port = (((data[value + 2] as u16) << 8) | data[value + 3] as u16) ^ 0x2112;
            let mut ip = [0u8; 4];
            for (index, byte) in ip.iter_mut().enumerate() {
                *byte = data[value + 4 + index] ^ STUN_MAGIC[index];
            }
            return Some(SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::from(ip), port)));
        }
        position = value + ((length + 3) & !3);
    }
    None
}

/// `stun:host:port` → IPv4 地址；解析不了就跳过这个服务器。
fn resolve_stun(raw: &str) -> Option<SocketAddr> {
    let trimmed = raw.trim();
    let without_scheme = trimmed
        .strip_prefix("stun:")
        .or_else(|| trimmed.strip_prefix("stuns:"))
        .unwrap_or(trimmed);
    without_scheme
        .to_socket_addrs()
        .ok()?
        .find(|address| address.is_ipv4())
}

/// 本机所有网卡上的 IPv4 地址（不含回环）。
#[cfg(unix)]
fn local_ipv4() -> Vec<Ipv4Addr> {
    let mut out = Vec::new();
    unsafe {
        let mut head: *mut libc::ifaddrs = std::ptr::null_mut();
        if libc::getifaddrs(&mut head) != 0 {
            return out;
        }
        let mut cursor = head;
        while !cursor.is_null() {
            let entry = &*cursor;
            if !entry.ifa_addr.is_null() && (*entry.ifa_addr).sa_family as i32 == libc::AF_INET {
                let sin = &*(entry.ifa_addr as *const libc::sockaddr_in);
                let ip = Ipv4Addr::from(u32::from_be(sin.sin_addr.s_addr));
                if !ip.is_loopback() {
                    out.push(ip);
                }
            }
            cursor = entry.ifa_next;
        }
        libc::freeifaddrs(head);
    }
    out.sort();
    out.dedup();
    out
}

#[cfg(not(unix))]
fn local_ipv4() -> Vec<Ipv4Addr> {
    Vec::new()
}

/// 向所有 STUN 服务器各发一次 Binding Request，在超时前把映射地址收齐。
fn discover(socket: &UdpSocket, servers: &[String]) -> Vec<SocketAddr> {
    let mut pending: Vec<[u8; 12]> = Vec::new();
    for server in servers {
        let Some(address) = resolve_stun(server) else {
            continue;
        };
        let transaction = transaction_id();
        if socket.send_to(&build_binding_request(&transaction), address).is_ok() {
            pending.push(transaction);
        }
    }
    if pending.is_empty() {
        return Vec::new();
    }

    let _ = socket.set_read_timeout(Some(Duration::from_millis(200)));
    let deadline = Instant::now() + STUN_TIMEOUT;
    let mut found = Vec::new();
    let mut buffer = [0u8; 512];
    while !pending.is_empty() && Instant::now() < deadline {
        let Ok((length, _)) = socket.recv_from(&mut buffer) else {
            continue;
        };
        let data = &buffer[..length];
        let Some(index) = pending
            .iter()
            .position(|transaction| parse_binding_response(data, transaction).is_some())
        else {
            continue;
        };
        if let Some(mapped) = parse_binding_response(data, &pending[index]) {
            found.push(mapped);
        }
        pending.swap_remove(index);
    }
    let _ = socket.set_read_timeout(None);
    found
}

#[tauri::command]
pub fn udp_open(udp: State<'_, Udp>) -> Result<u16, String> {
    let socket = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).map_err(|error| error.to_string())?;
    let port = socket.local_addr().map_err(|error| error.to_string())?.port();
    *lock(&udp.socket) = Some(Arc::new(socket));
    udp.running.store(false, Ordering::Relaxed);
    Ok(port)
}

/// 候选地址：回环 + 本机 IPv4 + STUN 映射地址（去重）。要在 `udp_start` 之前调用。
#[tauri::command]
pub async fn udp_candidates(udp: State<'_, Udp>, stun: Vec<String>) -> Result<Vec<Candidate>, String> {
    let socket = {
        let guard = lock(&udp.socket);
        guard.clone().ok_or("UDP 还没打开")?
    };
    let port = socket.local_addr().map_err(|error| error.to_string())?.port();

    let mut out = vec![Candidate {
        ip: Ipv4Addr::LOCALHOST.to_string(),
        port,
    }];
    for ip in local_ipv4() {
        out.push(Candidate {
            ip: ip.to_string(),
            port,
        });
    }
    for mapped in discover(&socket, &stun) {
        out.push(Candidate {
            ip: mapped.ip().to_string(),
            port: mapped.port(),
        });
    }
    out.dedup_by(|a, b| a.ip == b.ip && a.port == b.port);
    Ok(out)
}

/// 开始收包循环：每个数据报以 `udp-frame` 事件交给页面（带来源地址）。
#[tauri::command]
pub fn udp_start(app: AppHandle, udp: State<'_, Udp>) -> Result<(), String> {
    let socket = {
        let guard = lock(&udp.socket);
        guard.clone().ok_or("UDP 还没打开")?
    };
    if udp.running.swap(true, Ordering::Relaxed) {
        return Ok(());
    }

    let running = udp.running.clone();
    std::thread::spawn(move || {
        let _ = socket.set_read_timeout(Some(READ_TIMEOUT));
        let mut buffer = vec![0u8; 64 * 1024];
        while running.load(Ordering::Relaxed) {
            match socket.recv_from(&mut buffer) {
                Ok((length, from)) => {
                    let _ = app.emit(
                        "udp-frame",
                        FramePayload {
                            data: buffer[..length].to_vec(),
                            ip: from.ip().to_string(),
                            port: from.port(),
                        },
                    );
                }
                Err(error) if matches!(error.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => continue,
                Err(_) => break,
            }
        }
        let _ = socket.set_read_timeout(None);
    });
    Ok(())
}

#[tauri::command]
pub fn udp_send(udp: State<'_, Udp>, data: Vec<u8>, ip: String, port: u16) -> Result<(), String> {
    let socket = {
        let guard = lock(&udp.socket);
        guard.clone().ok_or("UDP 还没打开")?
    };
    let address: SocketAddr = format!("{ip}:{port}").parse().map_err(|_| "地址无效".to_string())?;
    // 打洞期间对端还没开洞，ICMP 不可达是常态：发不出去就算了，不往上抛。
    let _ = socket.send_to(&data, address);
    Ok(())
}

#[tauri::command]
pub fn udp_close(udp: State<'_, Udp>) {
    udp.running.store(false, Ordering::Relaxed);
    *lock(&udp.socket) = None;
}
