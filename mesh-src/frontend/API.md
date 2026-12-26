# Tessara 后端契约（v1）

> **实现说明**：这份契约随界面原型一起提供，描述的是「有账号、6 位房间码、WebRTC 语音」的另一套后端，
> **与本仓库的实际实现不一致**，保留只为对照界面设计。实际实现见 `../DECISIONS.md`（第 42 条起）与 `src/core/api.ts`：
> 没有账号与令牌；房间码是 4 段 × 4 位；语音走「WebCodecs Opus + 密封中继」而不是 WebRTC；
> 房间注册表、成员心跳、好友、在线、邀请是内存态接口（`/v1/rooms`、`/v1/rooms/{code}/heartbeat`、`/v1/presence`、`/v1/friends`、`/v1/invites`、`/v1/version`）。


- Base URL：`https://api.tessara.app/v1`（开发：`http://127.0.0.1:8787/v1`）
- 信令 WebSocket：`wss://api.tessara.app/v1/ws?token=…`
- 编码：JSON / UTF-8；时间戳为 Unix 毫秒；ID 为 ULID。
- 认证：`Authorization: Bearer <access_token>`（游客令牌 7 天，账号令牌 30 天刷新）。

---

## 1. 认证（最小可用）

### `POST /auth/guest`
无账号进入，返回游客身份。

```json
// req
{ "device": { "name": "DESKTOP-9F3K", "os": "windows", "version": "0.9.4" } }
// res 200
{
  "token": "eyJ…",
  "user": { "id": "usr_01J…", "name": "北岛", "initial": "北", "color": "#7c9cff", "guest": true }
}
```

### `POST /auth/refresh` · `POST /auth/logout`
`refresh` 用 `refresh_token` 换新 `token`；`logout` 使当前设备令牌失效。

### `GET /me/devices` · `DELETE /me/devices/:id`
设备列表（当前设备 `current: true`）与退出指定设备。

### `PATCH /me`
```json
{ "name": "北岛", "color": "#7c9cff" }
```

---

## 2. 房间

### 2.1 创建 `POST /rooms`
```json
// req
{ "name": "北岛的房间", "game": "eldenring", "max": 8, "locked": false,
  "voice": true, "mode": "auto", "region": "sha", "note": "刚创建" }
// res 201
{ "room": { /* Room */ }, "join_token": "jwt…" }
```

服务端负责：分配 6 位房间码（`ABCDEFGHJKLMNPQRSTUVWXYZ23456789`，唯一，24h 有效）、
创建房间记录、把创建者设为主机（`role: "host"`）。

### 2.2 按码加入 `POST /rooms/join`
```json
// req
{ "code": "AQ7-3M2", "password": null }
// res 200
{ "room": { /* Room */ }, "join_token": "jwt…", "virtual_ip": "10.42.0.2" }
```
错误：`404 ROOM_NOT_FOUND`（房间不存在/已关闭）、`403 ROOM_LOCKED`（需要邀请或密码）、
`409 ROOM_FULL`、`410 ROOM_CLOSED`。

### 2.3 公开列表 `GET /rooms`
查询参数：`game`、`region`、`mode`（p2p/relay）、`voice=true`、`sort=ping|players|new`、
`cursor`、`limit`（默认 20，最大 50）。

```json
{
  "rooms": [ { "id": "rm_01J…", "code": "AQ7-3M2", "name": "幽影树之夜 · 二周目",
               "game": "eldenring", "host": "白露", "hostColor": "#8b7bff",
               "region": "上海", "ping": 12, "players": 3, "max": 8,
               "locked": true, "mode": "p2p", "tags": ["无 mod","语音"],
               "note": "打到女武神，缺一个坦", "voice": true } ],
  "cursor": "eyJvIjoyMH0",
  "total": 128,
  "online": 312
}
```
> `ping` 是**相对当前用户**的估算延迟，由服务端按节点距离与最近一次探测给出，前端直接显示。

### 2.4 房间详情 `GET /rooms/:id`
返回 `room` + `members`（见 2.6）+ `tunnel`（见 3.1）+ `ports`（见 3.4）。

### 2.5 修改 / 踢人 / 结束
- `PATCH /rooms/:id`：`{ name?, max?, locked?, voice?, note? }`（仅主机）
- `POST /rooms/:id/kick`：`{ user_id }`（仅主机）
- `POST /rooms/:id/transfer`：`{ user_id }`（主机迁移）
- `DELETE /rooms/:id`：结束房间（仅主机），所有成员收到 `room.closed`
- `POST /rooms/:id/leave`：成员离开；主机离开时按 `host_migrate` 规则迁移

### 2.6 成员模型
```json
{ "id": "usr_01J…", "name": "白露", "initial": "白", "color": "#8b7bff",
  "role": "guest", "voice": "on", "ping": 12, "device": "BAILU-PC", "volume": 120 }
```
`voice`: `speaking | on | muted`（`speaking` 由服务端根据语音活动检测节流推送，≥300ms 一次）。

---

## 3. 隧道

### 3.1 状态 `GET /tunnel`
```json
{
  "connected": true,
  "mode": "auto",                       // auto | direct | relay
  "transport": "p2p",                   // p2p | relay
  "node": { "id": "sha", "label": "上海", "country": "CN", "ping": 12, "load": 0.38 },
  "virtual_ip": "10.42.0.2",
  "subnet": "10.42.0.0/24",
  "mtu": 1380,
  "nat": "full-cone",                   // full-cone | restricted | port-restricted | symmetric | unknown
  "cipher": "chacha20-poly1305",
  "since": 1765520000000
}
```

### 3.2 连接 / 断开
- `POST /tunnel/connect`：`{ "mode": "auto", "node": "sha" }` → 返回同上（`connected: true`）
- `POST /tunnel/disconnect` → `{ "connected": false }`
- `POST /tunnel/mode`：`{ "mode": "relay" }`（热切换，不断开虚拟网卡）

### 3.3 节点测速 `GET /tunnel/nodes`
```json
{ "nodes": [ { "id": "sha", "label": "上海", "country": "CN", "ping": 12, "jitter": 2, "loss": 0.001, "load": 0.38 } ] }
```

### 3.4 端口映射
- `GET /tunnel/ports` → `{ "ports": [ { "id": "pt_01J…", "local": 7777, "proto": "UDP", "target": "10.42.0.2", "note": "泰拉瑞亚" } ] }`
- `POST /tunnel/ports`：`{ "local": 7777, "proto": "UDP", "target": "10.42.0.2", "note": "泰拉瑞亚" }`
  错误：`409 PORT_IN_USE`、`422 INVALID_PORT`（1–65535）、`422 INVALID_TARGET`（必须在房间子网内）
- `DELETE /tunnel/ports/:id`

### 3.5 诊断 `POST /tunnel/diagnose`
同步执行（≤8s），返回逐步结果，前端逐条渲染成时间轴：
```json
{ "steps": [
  { "at": 1765520100000, "tone": "ok",   "text": "虚拟网卡 tessara0 状态正常，收发包 0 错误" },
  { "at": 1765520100500, "tone": "ok",   "text": "节点 上海 · SHA-3 握手 12 ms，抖动 2 ms" },
  { "at": 1765520101100, "tone": "warn", "text": "老陈 的链路抖动 18 ms，已切回中继" }
] }
```

### 3.6 打洞流程（客户端 + 服务端协作）
1. 客户端采集候选：本机网卡 IPv4/IPv6、STUN 反射地址（`stun:stun.tessara.app:3478`）。
2. `POST /tunnel/candidates`：`{ "candidates": [{ "type": "host|srflx|relay", "ip": "…", "port": 51820 }] }`
3. 服务端把候选广播给房间内其他成员（WS `tunnel.candidates`），并做端口预测。
4. 双端向对方候选发握手包；成功后 `POST /tunnel/transport`：`{ "transport": "p2p" }`。
5. 失败或超时（3s）→ 回退中继，`transport: "relay"`，日志追加 warn。

---

## 4. 语音

语音本身走 WebRTC P2P（或经 SFU 中继），服务端只做信令与状态。

### 4.1 参数
| 项 | 值 |
| --- | --- |
| 编解码 | Opus，48 kHz，立体声（省流量模式 32 kHz / 16 kHz 单声道） |
| 码率 | 48–64 kbps（`maxaveragebitrate: 64000`） |
| 特性 | DTX、FEC、`echoCancellation`、`noiseSuppression`、`autoGainControl` 按设置开关 |
| 拓扑 | ≤4 人 P2P 网状；>4 人走 SFU 中继 |

### 4.2 信令（WS）
```jsonc
// client → server
{ "t": "voice.join",  "room": "rm_01J…", "muted": false }
{ "t": "voice.state", "muted": true, "deafened": false, "ptt": false }
{ "t": "voice.signal","to": "usr_01J…", "data": { "sdp": "…", "type": "offer" } }
{ "t": "voice.ice",   "to": "usr_01J…", "data": { "candidate": "…" } }
{ "t": "voice.leave" }

// server → client
{ "t": "voice.peer",   "user": "usr_01J…", "joined": true }
{ "t": "voice.signal", "from": "usr_01J…", "data": { … } }
{ "t": "voice.ice",    "from": "usr_01J…", "data": { … } }
{ "t": "voice.level",  "user": "usr_01J…", "level": 0.62, "speaking": true }  // 10Hz，仅房间内
```

### 4.3 每用户音量
本地存储（`localStorage.tessara.volumes`：`{ [userId]: 0..200 }`），不上传。

---

## 5. WebSocket 事件总表

连接：`wss://…/v1/ws?token=…&room=rm_01J…`（进房后带上 `room`；大厅用不带 room 的连接订阅公开列表）。

### 5.1 client → server
| `t` | 载荷 | 说明 |
| --- | --- | --- |
| `ping` | `{}` | 每 20s，服务端回 `pong` |
| `room.subscribe` | `{ "room": "rm_…" }` | 订阅房间事件 |
| `chat.send` | `{ "room": "rm_…", "text": "…" }` | 发送聊天（≤2000 字） |
| `chat.typing` | `{ "room": "rm_…" }` | 节流 3s |
| `voice.*` | 见 4.2 | 语音信令 |
| `tunnel.candidates` | `{ "candidates": [...] }` | 见 3.6 |

### 5.2 server → client
| `t` | 载荷 | 触发 |
| --- | --- | --- |
| `room.state` | `{ room, members, tunnel, ports }` | 订阅成功 / 全量快照 |
| `room.member` | `{ member, action: "join"\|"leave"\|"update" }` | 成员变化 |
| `room.updated` | `{ room }` | 房间属性变化（人数、锁定、模式） |
| `room.closed` | `{ reason }` | 主机结束房间 / 房间过期 |
| `room.host` | `{ user_id }` | 主机迁移 |
| `chat.message` | `{ message }` | 新消息（含自己的回声） |
| `tunnel.transport` | `{ transport, reason }` | 直连 ↔ 中继切换 |
| `tunnel.metric` | `{ up, down, rtt, jitter, loss, at }` | 每 2s |
| `tunnel.candidates` | `{ from, candidates }` | 打洞候选交换 |
| `tunnel.log` | `{ at, tone, text }` | 诊断/异常日志（前端时间轴） |
| `voice.level` | `{ user, level, speaking }` | 10Hz |
| `presence` | `{ online, rooms }` | 大厅统计，30s 一次 |

---

## 6. 错误格式

```json
{ "error": { "code": "ROOM_FULL", "message": "房间已满（8/8）", "retryable": false } }
```

| HTTP | code | 前端表现 |
| --- | --- | --- |
| 400 | `INVALID_CODE` | 错误 toast：房间码格式不对 |
| 403 | `ROOM_LOCKED` | 提示需要邀请/密码 |
| 404 | `ROOM_NOT_FOUND` | 警告 toast：房间不存在或已关闭 |
| 409 | `ROOM_FULL` | 提示换房间或让房主扩容 |
| 409 | `PORT_IN_USE` | 端口映射弹窗内联错误 |
| 410 | `ROOM_CLOSED` | 回大厅 + toast |
| 422 | `INVALID_PORT` / `INVALID_TARGET` | 表单内联错误（字段抖动） |
| 429 | `RATE_LIMITED` | toast + `Retry-After` 倒计时 |
| 503 | `RELAY_UNAVAILABLE` | 隧道页提示切换节点 |

所有可重试错误前端应保留用户输入，不刷新页面。

---

## 7. 最小联机时序

```
A: POST /rooms                → room{code:"AQ7-3M2"} + join_token
A: WS connect(room)           → room.state
B: POST /rooms/join {code}    → room + join_token + virtual_ip 10.42.0.3
B: WS connect(room)           → room.state
A/B: POST /tunnel/candidates  → WS tunnel.candidates 互发
A/B: 握手成功 → POST /tunnel/transport {transport:"p2p"}
    → WS tunnel.transport → 双方 UI 显示“直连 P2P”
A/B: voice.join → 互发 offer/answer/ice → 音频通
A: POST /tunnel/ports {7777,UDP} → B 的 WS 收到 ports 更新
A: chat.send → 双方 WS chat.message
B: POST /rooms/:id/leave      → A 收到 room.member{action:"leave"}
```

---

## 8. 验收

- 房间码：大小写不敏感、自动补 `-`、24h 过期、不可枚举（顺序随机）。
- 加入耗时：同区域 < 1.5s，跨区域 < 3s（含打洞）。
- 隧道：直连成功率 ≥ 85%（全锥形/受限 NAT），其余自动中继且 UI 明确标注。
- 语音：端到端 < 100ms（同区域），丢包 3% 下可懂。
- 所有 WS 断线自动重连（指数退避 1s→30s），重连后拉 `room.state` 全量快照。
- 服务端不得记录聊天正文与语音内容；诊断包只含元数据。
