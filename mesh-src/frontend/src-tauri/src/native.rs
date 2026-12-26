//! 安卓原生能力：设备名、后台保活（前台服务）、本地通知、震动、扫码、运行时权限。
//!
//! 页面经 `plugin:tessara-native|<命令>` 调用；这里把调用转给 Kotlin 插件 `TessaraPlugin`。
//! 只在安卓上编译与注册（桌面壳不需要这些能力）。

use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use tauri::plugin::{Builder, PluginHandle, TauriPlugin};
use tauri::{Manager, State, Wry};

pub struct Native(PluginHandle<Wry>);

#[derive(Serialize)]
struct KeepAliveArgs {
    title: String,
    text: String,
}

#[derive(Serialize)]
struct NotifyArgs {
    id: i32,
    title: String,
    body: String,
}

#[derive(Serialize)]
struct VibrateArgs {
    ms: i64,
}

#[derive(Serialize)]
struct PermissionsArgs {
    permissions: Vec<String>,
}

#[derive(Deserialize)]
struct DeviceNameResponse {
    name: String,
}

#[derive(Deserialize)]
struct ScanResponse {
    text: String,
}

#[tauri::command]
pub fn native_device_name(plugin: State<'_, Native>) -> Result<String, String> {
    plugin
        .0
        .run_mobile_plugin::<DeviceNameResponse>("deviceName", ())
        .map(|response| response.name)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn native_start_keep_alive(plugin: State<'_, Native>, title: String, text: String) -> Result<(), String> {
    plugin
        .0
        .run_mobile_plugin::<()>("startKeepAlive", KeepAliveArgs { title, text })
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn native_update_keep_alive(plugin: State<'_, Native>, title: String, text: String) -> Result<(), String> {
    plugin
        .0
        .run_mobile_plugin::<()>("updateKeepAlive", KeepAliveArgs { title, text })
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn native_stop_keep_alive(plugin: State<'_, Native>) -> Result<(), String> {
    plugin
        .0
        .run_mobile_plugin::<()>("stopKeepAlive", ())
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn native_notify(plugin: State<'_, Native>, id: i32, title: String, body: String) -> Result<(), String> {
    plugin
        .0
        .run_mobile_plugin::<()>("notify", NotifyArgs { id, title, body })
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn native_vibrate(plugin: State<'_, Native>, ms: i64) -> Result<(), String> {
    plugin
        .0
        .run_mobile_plugin::<()>("vibrate", VibrateArgs { ms })
        .map_err(|error| error.to_string())
}

/// 调起相机扫码；返回扫到的文本（用户取消时为空串）。
#[tauri::command]
pub fn native_scan_qr(plugin: State<'_, Native>) -> Result<String, String> {
    plugin
        .0
        .run_mobile_plugin::<ScanResponse>("scanQr", ())
        .map(|response| response.text)
        .map_err(|error| error.to_string())
}

/// 申请运行时权限；返回「别名 → 状态」（granted / prompt / prompt-with-rationale / denied）。
#[tauri::command]
pub fn native_request_permissions(plugin: State<'_, Native>, permissions: Vec<String>) -> Result<HashMap<String, String>, String> {
    plugin
        .0
        .run_mobile_plugin::<HashMap<String, String>>("requestAppPermissions", PermissionsArgs { permissions })
        .map_err(|error| error.to_string())
}

#[derive(Deserialize)]
struct BatteryStatus {
    unrestricted: bool,
}

/// 后台保活是否已经不受电池优化限制（加入白名单）。
#[tauri::command]
pub fn native_battery_unrestricted(plugin: State<'_, Native>) -> Result<bool, String> {
    plugin
        .0
        .run_mobile_plugin::<BatteryStatus>("batteryStatus", ())
        .map(|response| response.unrestricted)
        .map_err(|error| error.to_string())
}

/// 打开系统的电池优化设置，让用户把 Tessara 加进白名单。
#[tauri::command]
pub fn native_open_battery_settings(plugin: State<'_, Native>) -> Result<(), String> {
    plugin
        .0
        .run_mobile_plugin::<()>("openBatterySettings", ())
        .map_err(|error| error.to_string())
}

#[derive(Deserialize)]
struct DeepLinkResponse {
    url: String,
}

/// 取走待处理的深链（`tessara://join/房间码`）；没有就返回空串。
#[tauri::command]
pub fn native_deep_link(plugin: State<'_, Native>) -> Result<String, String> {
    plugin
        .0
        .run_mobile_plugin::<DeepLinkResponse>("deepLink", ())
        .map(|response| response.url)
        .map_err(|error| error.to_string())
}

/// 注册安卓原生插件（Kotlin 侧 `TessaraPlugin`）。
///
/// 命令本身注册在应用的 `invoke_handler` 里：插件命令要过能力清单（ACL），应用命令不需要。
pub fn init() -> TauriPlugin<Wry> {
    Builder::new("tessara-native")
        .setup(|app, api| {
            let handle = api.register_android_plugin("app.tessara.android", "TessaraPlugin")?;
            app.manage(Native(handle));
            Ok(())
        })
        .build()
}
