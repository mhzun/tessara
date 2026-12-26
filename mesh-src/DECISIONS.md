# DECISIONS

本文件记录本次无人值守部署中所有自行拍板的默认值与选型。

## 执行通道

1. **无 SSH，只用 1Panel API。** 所有服务器操作通过 `POST /api/v2/files/upload`（上传脚本）+ `POST /api/v2/cronjobs`（一次性任务）+ `POST /api/v2/files/content`（轮询日志）完成。
2. **cronjob 的 `executor` 必须是真实可执行文件**（`/bin/bash`），`script` 字段是**脚本路径**而不是脚本内容——这是 1Panel v2 的实际行为（`exec: "shell": executable file not found in $PATH` 即由此而来）。脚本文件通过 files/upload 投递。
3. **构建全部在服务器 Docker 内完成**（`mcr.microsoft.com/dotnet/sdk:8.0`、`node:20-alpine`、`mcr.microsoft.com/playwright:v1.66.0-noble`）。执行机是 Windows，没有 node/npm/git/openssl。

## 房间码与端到端加密

4. **房间码 = 4 段 × 4 位 base32**（Crockford 风格字母表 `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`，无 0/1/I/O）。
5. **前两段是公开房间号**（`XXXX-XXXX`），用于 Worker DO 分片与中转 URL；**后两段是秘密半段**，只参与 HKDF salt，永不发送给 Worker/中转。
6. **密钥协商：ECDH(P-256) → HKDF-SHA256（salt = 完整房间码）→ AES-256-GCM。** 密钥按方向派生（`host->guest` / `guest->host`），避免两端用同一密钥复用 nonce；每帧带 8 字节大端计数器，同时作为 AAD；接收端做 256 窗口重放保护。Worker/中转只见到密文。

## 语音与隧道

7. **DTLS-SRTP 的偏离（已知）**：直连路径实现为「ECDH 派生密钥 + RTP 头作 AAD + AES-256-GCM 帧保护」的 SRTP 风格加密，**没有实现完整的 DTLS 1.2 握手**。原因：无人值守 + 无头服务器，完整 DTLS 握手（证书链、握手状态机、重传）风险过高。密钥协商原语与 DTLS-SRTP 相同（ECDH + HKDF）。
8. **无头 ECS 没有声卡**：`mesh-peer` 使用 `SineWaveCapture`（440 Hz 合成）+ `NullRenderer` 走完整链路（合成 PCM → Opus → RTP → 加密 → 传输）。真实设备实现为 `PulseAudioCapture/Renderer`（parec/pacat）与 `WasapiAudioCapturer/Renderer`（NAudio，Windows-only 项目 `MeshEngine.Windows`，不在服务器构建）。
9. **Opus 参数**：48 kHz / 2 ch / 20 ms / 32 kbps，Concentus 2.2.3 纯托管实现，启用 inband FEC。
10. **抖动缓冲**：60 ms 基线，按 RFC 3550 抖动估计自适应，clamp 30–200 ms；重复包丢弃，缺口上报给解码侧。
11. **中继帧头按字段列表实现为 5 字节**（`0xAA 0x55` + 类型 1B + 长度 2B 大端）。规格文字写的是「4B」，但它列出的字段相加是 5 字节，以字段列表为准。
12. **隧道**：信令交换监听地址/协议/Token（`hello` 消息携带候选），UDP 打洞优先，失败回落 WS tunnel 帧；最小可用 TCP 127.0.0.1:8080 → 对端 127.0.0.1:9090，隧道帧 `[streamId 4B][op 1B][data]`，单块 ≤ 16 KiB。

## Worker / 后端

13. **限流**：HTTP 60 req/min/room，超限 429；WS 消息另设 1200 msg/min/room 的防滥用上限（不计入 60，否则实时音频会被误杀）。两者都写进代码，不绕过免费版额度。
14. **DO 休眠**：使用 `acceptWebSocket`（休眠）而非 `adoptWebSocket`，socket 元数据放在 `serializeAttachment` 里，唤醒后可重建 peer 列表。
15. **满 2 端拒第三端**：relay 与 signaling 都是 HTTP 409。
16. **后端额外提供 `/ws/relay/{code}`**，这样路径徽标 `Relay(Self)` 才有真实含义；`/ws/room/{code}` 仅在 Worker 不可达时用于信令。
17. **STUN 反射候选**：Worker 下发 `cf-connecting-ip` 与 STUN 服务器列表（`stun.cloudflare.com:3478`、`stun.l.google.com:19302`）；端上自行 STUN 绑定获取 srflx 候选。

## 部署与站点

17.1. **relay.example.com 的绑定方式（实测修正）**：本账号的 Cloudflare API Token **没有 Zone DNS:Edit**（`/zones/{id}/dns_records` 读写均返回 403 `Authentication error`），因此无法按原计划直接写 CNAME 记录。改用 **Workers Custom Domain**（`PUT /accounts/{id}/workers/domains`，hostname=relay.example.com、service=mesh-relay）——Cloudflare 自行创建橙云 DNS 记录并签发证书，流量直达 Worker；同时保留 `relay.example.com/*` 的 zone 路由。该域名现由 Cloudflare 直接服务（`/` → 302、`/healthz` → 200、`/signal/{roomId}` → DO 响应）。
17.2. **泛解析现状与任务描述不同**：`*.example.com` 实际是 CNAME 到阿里云 ESA（`all.example.com.a1.initaj.com`），不是直接 A 记录到 203.0.113.10；因此 `api.example.com` / `app.example.com` 的流量路径是 客户端 → ESA 边缘 → 源站（openresty）。只要源站用通配证书正确响应，ESA 回源即可成功。
17.3. **workers.dev 在本机与服务器均不可达**（连接超时），所以 Worker 只能通过 `relay.example.com` 这个自定义域名访问——这也是必须用 Custom Domain 而不是 CNAME 到 workers.dev 的另一个原因。

18. **HTTPS 复用面板里已有的 `*.example.com` 通配证书**（`websiteSSLID=2`，Let's Encrypt，2027-03-09 到期），不重新申请 ACME。
19. **静态站目录**：`openresty` 容器只挂载 `/opt/1panel/www`，无法直接服务 `/opt/mesh/app`，因此 `/opt/mesh/app` 是指向 `/opt/1panel/www/sites/app.example.com/index` 的**符号链接**——应用目录路径符合要求，实际文件位于 openresty 可见的位置。
20. **前端脚手架**等价于 `npm create vite@latest mesh-app -- --template vue-ts`（目录名 `frontend`，包名 `mesh-app`），未使用交互式 `create-vite`（无人值守环境无法应答提示）。
21. **liquid-glass**：使用用户提供的 `liquid-glass-main.zip`，解压到 `src/styles/liquid-glass/`，`main.ts` 引入其入口 `src/styles.css`（Tailwind v4），并覆盖 `--glass-bg` / `--glass-blur` / `--glass-border`；另备 `standalone.css` 作为无法处理 Tailwind 入口时的兜底。
22. **mesh-peer 打包为 self-contained linux-x64**，直接在宿主机运行（便于 iptables 与 127.0.0.1 隧道验收）。

## 验收

23. **验收 D 的 iptables 解释**：字面「DROP 443/UDP 出站」会同时切断 CF 中转与面板 API 访问，使 D 必然失败且有锁死风险。实际执行三条规则——`OUTPUT -p udp -j DROP` + `--dport 53 ACCEPT` + `--sport 53 ACCEPT`——阻断直连 UDP/打洞、保留 DNS 双向（只放行 dport 53 会连 systemd-resolved 的本地 stub 响应一起丢掉，导致整个 DNS 解析超时），并带 300 秒自动恢复守护，测完立即恢复并断言规则已清空。
24. **UI 截图**：Playwright 容器 `--network host` 打开 `https://app.example.com`，断言 `.glass-card` 与「创建房间」按钮，截图落 `/tmp/mesh-ui.png`。`mcr.microsoft.com/playwright:v1.66.0-noble` 只带浏览器不带 npm 包，因此把 `playwright@1.66.0` 装到 `/opt/mesh-src/out/pw` 并挂载进检查容器。
24.1. **验收 E 的端口偏离（已知）**：本机 `8080` 已被既有容器占用（home 站后端的 `docker-proxy`，绑定 `0.0.0.0:8080`，禁止改动），`python3 -m http.server` 无法绑定该端口。隧道源服务改用 `127.0.0.1:8081`，对端监听仍是 `127.0.0.1:9090`，链路与验收内容（目录列表）不变。
24.2. **实现过程中修掉的三个真实缺陷**（均已验证）：
  - STUN `XOR-MAPPED-ADDRESS` 解析：family 字节在 value+1（value[0] 是保留字节），修正后能拿到 srflx 候选 `203.0.113.10:<port>`；
  - 中继路径竞态：Worker 的 DO 在对端 socket 未挂载时会丢帧，改为连接后等待 DO 的 `joined`/`peer-joined` 通告再发送；
  - 隧道连接竞态：对端本地 TCP 尚未连上时到达的数据帧会被丢弃，改为按流排队，连接建立后冲刷。
  另外，音频会话创建前到达的帧会在 `MeshNode` 里排队并在会话创建后回放，避免「先发的一端丢头几帧」。
25. **G 基线**：阶段 1 记录既有 4 站点 HTTP 码与 6 容器状态，阶段 4 结束后逐项比对。

## 收尾

26. **流水线执行方式**：`deploy-all.sh` 存在且幂等；本次无人值守执行按阶段逐个运行同一套脚本（stage1 → stage5），便于单阶段重试，避免一次失败直接触发回滚 + 关机。
27. **关机任务**：1Panel cronjob（`executor=/bin/bash`，`script=/tmp/mesh-jobs/mesh-shutdown.sh`），脚本带标记文件守卫 `/opt/mesh-src/.shutdown-armed`——触发后删除标记再 `sleep 60; shutdown -h now`，因此即使任务被再次调度也是空操作。脚本内**不含任何凭据**。
28. **凭据**：仅构建期使用；stage5 打印轮换提示、删除构建期 cronjob、清 shell history、`unset` 环境变量。所有 websites/ssl 查询都剔除 `privateKey` / `pem` 字段，不打印、不落盘。

## 复查缺口修复与语音优化（本轮，全部在本机完成，未部署）

29. **浏览器语音通道**：页面里实现完整链路 `getUserMedia(3A 约束) → AudioWorklet(RNNoise + 20 ms 帧) → WebCodecs Opus → RTP → WebCrypto(ECDH+HKDF+AES-GCM) → 中继 WS`，接收端 `WS → 解密 → AudioDecoder → 播放 worklet(60 ms 预缓冲)`。浏览器无法 UDP 打洞，媒体路径固定为 `Relay(CF)`，回退 `Relay(Self)`。本机实测（无头 Edge + 自建后端 + `mesh-peer.exe`）：浏览器↔引擎双向音频、真实音量条、隧道开关全部通过。
30. **原生端密钥协商改为原始共享密钥**：`ECDiffieHellman.DeriveKeyMaterial` 默认会过一遍 SHA-256 KDF，而 WebCrypto `deriveBits` 返回的是原始 x 坐标，两者不一致导致浏览器帧全部解不开。引擎改用 `DeriveRawSecretAgreement`，与文档描述的「ECDH → HKDF」一致，也与浏览器互通。原生端与旧版本引擎不再互通（尚未对外发布，无影响）。
31. **hello 必须可靠应答**：引擎收到任何 `hello` 都立即回一条自己的 `hello`（绕过 250 ms 限流，且握手完成后也回）。原来「握手完成后不再回 + 限流」会让后加入的浏览器永远拿不到公钥。
32. **角色分配**：信令服务器给先到者 `host`，后到者 `guest`；浏览器只认 `joined` 里自己的 `role`，若房间里另有 `host` 则自动降级为 `guest` 并重新派生方向密钥。`peer-joined`/`pong` 里的 `role` 是对端的，不能当自己的。
33. **隧道开关**：浏览器发加密控制帧 `{t:"ctrl",tunnel:true|false}`，引擎 `SetTunnelAsync` 实际启停监听/目标并回发状态，UI 只显示引擎确认的状态。信令里的明文 `ctrl` 不再用于开关。
34. **TURN（RFC 5766）**：引擎新增最小 TURN 客户端（Allocate 长时凭据、CreatePermission、Send/Data indication、Refresh），打洞失败后先试 TURN 再落到 WS 中继，路径徽标 `Relay(TURN)`。TURN 地址来自 `--turn` 或后端 `/v1/config`。要求两端都配置 TURN（relayed↔relayed）。用本地 TURN stub 实测通过。
35. **HTTP 信令信箱**：Worker DO 与自建后端都支持 `POST {t:'join'|'send'|'leave'}` 与 `GET ?peer=<id>`（取走信箱）。WS 侧广播同时写入 HTTP 端的信箱；Worker 把 HTTP 端与信箱存进 DO storage，休眠后不丢。前端在两个 WS 都连不上时退到 HTTP 轮询。
36. **后端 peer 键**：`room.Peers` 原先只按 `peerId` 存，同一端号的信令与中继两条 WS 会互相覆盖，成员列表因此变空。改为 `kind:peerId` 复合键。
37. **Windows 语音两种方案**（`tools/win-audio/`，引擎经 `DuplexPipeAudio` 以管道接入，`mesh-peer --audio apm|dfn`）：
    - `apm_duplex.py`：WebRTC APM（AEC+NS+AGC）。PyPI 的 `webrtc-audio-processing` 没有 Windows 轮子，改用带 cp312 win_amd64 轮子的 `aec-audio-processing`。
    - `dfn_duplex.py`：DeepFilterNet3 实时降噪。不走 torch 版（`deepfilternet` 依赖的 `torchaudio.backend.common` 在 torchaudio ≥ 2.9 已移除，且 `init_df` 依赖 git），改为 ONNX 导出图 + DeepFilterLib + onnxruntime，逐 hop 流式。
38. **DeepFilterNet 流式的三个坑**（均已实测修正）：
    - 导出的 ONNX 图假设被 tract「脉冲化」，onnxruntime 不会保留时间状态：把每个时间卷积前的零填充节点换成外部输入（提供历史帧），把每个 GRU 的初始/末态改成图输入/输出，由调用方携带状态（enc 1 个、erb_dec 2 个、df_dec 2 个 GRU）。
    - libdf 的 Python 绑定 `analysis/synthesis` 默认每次调用都 reset，流式必须显式传 `reset=False`，否则单帧合成输出恒为 0。
    - 与离线 `enhance()` 对齐评估时延迟方向别写反（输出比输入晚 3 hop = 30 ms）。修正后实测：真实语音 + 5 dB 噪声 SNR 1.97 → 13.44 dB（离线参考 13.70 dB），RTF ≈ 0.2。
39. **AudioWorklet 构建**：AudioWorkletGlobalScope 里没有 `self`，而 Vite 默认的 IIFE worker 格式会把 `import.meta.url` 改写成 `self.location.href`，模块因此在 `registerProcessor` 之前抛错且 `addModule` 不报错。改用 `worker: { format: 'es' }`，并保留一个前置 shim 兜底。播放 worklet 收到的 `ArrayBuffer` 需先包成 `Float32Array`。
40. **前端端点可配置**：`VITE_API_BASE` / `VITE_RELAY_BASE` 可在构建时覆盖（默认仍是 `api.example.com` / `relay.example.com`），本机 E2E 用它指向本地后端；`frontend/dist` 是默认端点的生产构建。
41. **本轮验证**（全部本机，未部署到服务器或 Cloudflare）：引擎↔引擎 P2P 音频 40/40 与隧道开关、TURN 路径 40/40、浏览器↔引擎双向语音与隧道开关、Worker 信令信箱 8 项、`--audio apm` 与 `--audio dfn` 各 150 帧收发。

## 换上新 UI、补齐功能与桌面壳（本轮，全部在本机完成，未部署）

42. **前端整体换成新的 React UI**：`mesh-src/frontend` 由 Vue 3 换成 React 19 + Vite 8 + Tailwind v4 + Liquid Glass UI（用户给的 `tessara-ui.zip`，`src/components/liquid-glass/` 逐字保留）。旧 Vue 前端连同 dist 备份在 `G:\UserData\Temp\tessara-legacy-frontend-20261213`；原型里的 `src/data/mock.ts` 删除，类型与游戏目录拆到 `src/data/types.ts`、`src/data/catalog.ts`。与框架无关的模块移植到 `src/core`（api / crypto / framing / signaling / relay / peer / session / actions / state）与 `src/voice`（worklets + Opus 会话）。原型自带的 `API.md`、`SPEC.md` 描述的是另一套后端，已在两份文档开头标注「实现说明」。
43. **房间码仍是 4 段 × 4 位**：新 UI 规格写的是 6 位。协议里房间码的前两段是公开房间号（要交给中继），后两段是秘密半段（只参与 HKDF salt）；6 位会让整个码都变成公开房间号。保持协议不变，输入框改为 19 字符宽。
44. **一个房间仍是两台设备**：Worker 的 DO 与自建后端都按 2 端拒绝第三端，界面按真实上限显示 `n/2`。
45. **没有虚拟网卡**：引擎实现的是端口转发，浏览器不能监听本机端口。界面把「虚拟网卡 / 虚拟 IP / 子网 / MTU / NAT」换成真实指标（公开房间号、链路类型、信令类型、RTT、密封帧计数、吞吐、语音抖动与丢包）；端口映射配置保存在本机，只有桌面壳会真正监听。
46. **登录去掉，身份留在本机**：昵称、头像（首字 + 颜色，或上传后压到 256 像素的图片）、设备名存在 localStorage；自定义背景压到最长边 2560 存在 IndexedDB。身份是一个随机生成的 8 位好友码，没有鉴权，只为联机时互相认人。
47. **后端新增（全部内存态，重启即清空）**：房间注册表（名称 / 游戏 / 上锁 / 语音 / 房主）、成员心跳（15 s 一次，45 s 超时）、公开列表、加入校验（`ROOM_LOCKED` / `ROOM_FULL`）、加入申请、在线状态、好友（双向）、邀请、`/v1/version`。既有端点与线协议不变。
48. **密封控制帧扩展**：`ping/pong`（链路 RTT）、`profile`（对端昵称 / 设备名；引擎回 `engine: true`）、`chat` + `chat-ack`、`voice`（对端静音）。引擎收到 `chat` 打印一行并回执；浏览器之间直接互通。对端换了密钥（重连）时重新派生；重连带上上次的角色，免得先到者被服务器重新判成 guest；对端离开后本端升为房主。
49. **隧道 Open 帧可带目标**：`host:port`（可选 `udp://` 前缀），只接受回环地址；空负载保持旧行为。引擎新增 `--tunnel-open-target`，桌面壳按映射的目标发 Open。
50. **桌面壳（Tauri v2）**：`frontend/src-tauri`。窗口在代码里创建（无边框 + DWM 圆角）；托盘常驻（显示 / 退出，左键切换显示）；「最小化到托盘」开关决定最小化与关闭是隐藏还是退出；端口映射由 Rust 在本机监听 TCP / UDP，字节交给页面密封后转发，对端发来的流按目标接本机回环服务；启动游戏、全局快捷键、开机自启、导出诊断文件。桌面壳不持有任何密钥。
51. **CSP 关闭**（`app.security.csp = null`）：WebView2 里 AudioWorklet、blob: 背景图、WebSocket 都要宽松策略；应用只加载自己的打包产物。
52. **本轮修掉的缺陷**（都是 E2E 跑出来的）：
    - 采集 worklet 改双声道时把帧内偏移按调用次数累加，语音每 9.6 s 才出一帧；
    - 抖动估计把第一个包当差值，`jitterMs` 出现百万级；
    - 切页退场计时被 effect 清理，旧页面永远留在 DOM；
    - 粘贴后立刻点按钮读到旧值（动作改读 ref）；
    - 房间心跳的 `seen` 占位成员与真实成员重复，房间假满员、离开后仍显示满员；
    - 档案帧在对端密钥就绪前到达会被丢掉且不重发，成员名显示成「对端 xxxxxx」；
    - 重连后服务器按「房间里已有人」把先到者判成 guest，两端方向密钥对不上；
    - 好友关系是单向的，对方列表里看不到；
    - 好友集合在另一条请求添加时被并发枚举会抛异常，改为在锁里取快照再读。
53. **对旧版后端降级**：新 UI 默认指向已部署的 `api.example.com` / `relay.example.com`，而本轮没有部署。旧后端没有房间注册表、心跳、好友、在线、邀请与版本接口，UI 把这些端点的 404 / 405 当作「功能未开通」而不是「后端不可达」，并在本机合成最小房间信息，所以创建 / 凭码加入 / 语音 / 聊天 / 隧道开关 / 链路 RTT 仍然可用；房间列表与好友面板显示「需要部署新版后端」。用只实现旧端点的桩后端验证过。
54. **本轮验证**（全部本机，未部署到服务器或 Cloudflare）：
    - 换 UI 前的基线：Worker 信箱 8/8、引擎↔引擎 P2P 40/40 与隧道开关、TURN 40/40、浏览器↔引擎语音与隧道、`--audio apm` / `dfn` 各 150 帧。
    - 后端接口 39 项：注册表、心跳、公开列表、上锁、申请、好友、满员、邀请、离开、HTTP 信令、引擎端占位。
    - 引擎↔引擎回归 40/40；Open 帧带目标正反两例。
    - 新 UI 浏览器↔浏览器 25 项：建 / 加房间、端到端加密、角色、双向语音、RTT、成员昵称、聊天与回执、大厅列表、诊断、端口映射增删、滑动断开 / 重连、好友与邀请、自定义背景、五页切换、离开房间、HTTP 轮询兜底。
    - 新 UI 浏览器↔引擎 9 项：档案、RTT、语音、聊天回执、引擎隧道开关、诊断。
    - 桌面壳 13 项：内嵌页面、设备名、链路与语音、引擎隧道、TCP 端口映射端到端、UDP 本机监听、诊断、断开后端口关闭、全局快捷键、开机自启、关闭隐藏到托盘、关掉开关后退出。
    - 旧版后端桩 7 项。
    - 产物：`out/signal`、`out/peer-win`、`out/peer-linux` 重新发布；`frontend/dist` 是默认端点的生产构建；桌面壳在 `frontend/src-tauri/target/release/tessara-desktop.exe`。

## 局域网直连（本轮，全部在本机完成，未部署）

55. **局域网直连 = WebRTC DataChannel**：浏览器与桌面壳共用 `frontend/src/core/direct.ts`。两端在同一局域网时 ICE 选中本机地址候选对，语音、聊天与端口转发直接在两台设备之间传，不再经过中继；不在同一局域网但能打洞时显示「P2P 直连」。握手（`rtc-offer` / `rtc-answer` / `rtc-ice`）经现有信令通道明文转发，服务器只加 `from`，Worker 与后端都不用改。DataChannel 里走的仍是与中继完全相同的密封帧（`0xAA 0x55` + 类型 + 长度 + 密文），直连不降低加密强度。
56. **发起时机与通道优先级**：收到对端档案并确认它是浏览器后，由信令房主发起（6 秒内没收到档案也试一次）；对端是原生引擎时不做，引擎之间本来就是 UDP P2P。直连打开后发送优先走直连，接收端不区分来源；中继保持连接作兜底，两条通道都断了才算链路断开。链路就绪条件放宽为「中继或直连任一可用」。
57. **限制**：两端要在同一局域网（或能 NAT 打洞）。跨网段、开了 AP 隔离或防火墙拦了浏览器的 UDP 时，协商 20 秒超时后回到中继，界面显示「直连不可用」。浏览器没给麦克风权限时用 mDNS 主机名隐藏本机地址，需要局域网内能解析 mDNS（无头验收加 `--disable-features=WebRtcHideLocalIpsWithMdns`）。
58. **本轮验证**（全部本机，未部署到服务器或 Cloudflare）：新 UI 浏览器↔浏览器 28 项全过（新增局域网直连建立、掐掉中继后语音继续、掐掉中继后聊天继续），浏览器↔引擎 9 项与桌面壳 13 项回归全过且仍走中继。产物：`frontend/dist`（默认端点）与 `frontend/src-tauri/target/release/tessara-desktop.exe` 已按最终代码重新构建。

## 重新部署上线（应用户要求，供测试）

59. **服务器是全新部署**：第一次部署的容器、镜像、站点与 `/opt/mesh-src` 都已不在（服务器只剩 1p / home / pan / ai-geteway 四个站点）。这次后端在本机发布 `linux-x64` 自包含包（`out/signal-linux`）上传到 `/opt/mesh/signal`，用 systemd 服务 `mesh-signal` 跑在 `127.0.0.1:18080`——服务器上没有 .NET 运行时，也不做构建。`api.example.com`（反代）与 `app.example.com`（静态）的 vhost 直接写在 `/opt/1panel/www/conf.d/`，**不经过 1Panel 的网站管理**（没有面板 API Key），所以面板的网站列表里看不到这两个站点。服务器上没有部署原生引擎，浏览器与桌面壳的测试不需要它。
60. **证书**：泛域名 `*.example.com` 的证书已不在面板里，只有 `1p.example.com` 的单域名证书。用 acme.sh（装在 `/opt/mesh/acme`，`--no-cron`）走 HTTP-01 签了一张含 `api.example.com` + `app.example.com` 的证书，2027-03-13 到期，没有配置自动续期。HTTP-01 能成是因为：阿里云 ESA 在边缘强制 HTTPS（HTTP 被 301 到 HTTPS），而 Let's Encrypt 会跟随跳转；ESA 回源时不校验源站证书。证书签发前的临时自签证书同样能通，说明 ESA 确实不校验回源证书。
61. **Cloudflare**：用本机的 wrangler 登录凭据（`%APPDATA%\xdg.config\.wrangler`，OAuth）部署 `mesh-relay`，并用 `--domains relay.example.com` 绑成 Workers 自定义域——Cloudflare 自动建了记录和证书。在此之前 `relay.example.com` 走的是阿里云 ESA 泛域名（指向源站，没有对应 vhost，所以是 525）。Worker 源码没改。
62. **公网验证**：两台浏览器经 `https://app.example.com` → `Relay(CF)` / 信令 CF 建链，局域网直连建立，聊天与语音互通；本机 DNS 缓存未过期时页面自动落到 `Relay(Self)`，同样可用。服务器上的临时文件已清掉；测试结束后按用户要求清理 `/opt/mesh`、两个站点、vhost 与 systemd 服务。
63. **自建中继「测速可以但连不上」的根因是角色判定**：后端按 `room.Peers.IsEmpty`（信令 + 中继全部连接）判角色。同一个端的中继 WS 先于信令 WS 落地时（ESA 多边缘节点，两条连接的落地顺序不保证），先到者的信令连接被判成 guest，后到者也是 guest；两端都用 guest→host 密钥，链路显示就绪但一帧都解不开——没有对端档案、RTT 为空、聊天与语音都不通。Worker 按同类型连接数判角色，没有这个问题，但它在「带 guest 角色重连进空房间」时也会与之后新加入的端撞成两个 guest。两端统一改成：显式带角色就照用（引擎固定 host、浏览器重连带上次的角色），否则与已有信令端互补。验证：按四种落地顺序探测角色（本机后端、线上后端、线上 Worker 全部互补），本机 API 39 项、浏览器↔浏览器 28 项、浏览器↔引擎 9 项回归全过，线上自建与 CF 两条中继路径的冒烟全过。

## 手机端 UI 接入网页前端（本轮）

64. **接入方式**：手机端 UI（别人做的纯 mock 设计稿）放进 `frontend/src/mobile/`（外壳 `app/`、页面 `screens/`），`liquid-glass` 与桌面端共用同一份；`src/mobile.css` 只在 `<html data-ui="mobile">` 下生效。根组件 `src/app/App.tsx` 按 `(max-width: 1023.98px)` 在手机端外壳与桌面端外壳之间切换，两套外壳共用 `src/core/state` 与 `src/core/actions`，路由也共用（`route` + `navigate`），窗口跨过断点只换界面、不丢状态。`index.html` 的 viewport 加了 `viewport-fit=cover`，安全区变量才有效。触觉反馈与媒体查询放在 `src/lib/device.ts`。
65. **与设计稿的差异**（真实产品里没有的一律删掉，不留假 UI）：系统 VPN 授权与虚拟 IP（10.42.0.x）、MTU / DNS / 路由表、局域网发现（mDNS）、桌面主机遥控、已配对设备、蓝牙通话 / 媒体通道、后台保持、系统权限列表、手势提示、「本周联机」统计、假节点（上海 / 东京）。房间码仍是 4 段 × 4 位（设计稿写的是 6 位），输入框 16 格、手机上排两行；一个房间仍是两台设备；端口转发与启动游戏在浏览器里不生效，界面如实标「仅桌面端」；扫码入口只在浏览器支持 `BarcodeDetector` 时出现并用相机真扫。
66. **本轮验证**（本机）：`tsc --noEmit` 0 报错；桌面端浏览器↔浏览器 28 项回归全过；手机视口（390×844）冒烟 16 项全过——手机外壳、底部导航栏、五页切换无横向溢出、16 位房间码、房间页隐藏导航栏、两端建链与端到端加密、聊天、语音互通、离开房间、平板视口（820×1180）左侧竖栏。
67. **已部署到线上**（用户确认后）：默认端点的生产构建覆盖 `app.example.com` 的静态目录 `/opt/1panel/www/sites/app.example.com/index`，旧版本备份在 `/opt/mesh/app-index-backup-20261213-230653.tar.gz`。线上冒烟全过：桌面视口 8 项（Cloudflare Worker 中继、局域网直连、聊天、语音），手机视口 16 项（与本机同一套脚本）。服务器上的其他内容（后端、Worker、证书）没有动；`/opt/mesh` 仍等用户说测试结束再清理。
68. **一个人先到不再判失败**（用户报「还是无法连接自建服务器」）：服务器日志显示 11:56 的两次尝试里电脑创建了房间、手机始终没有加入（手机自 08:52 起没有任何请求），电脑一个人等了 30 秒就被总超时判成「链路超时」。现在超时只在对端在场（名册里有别人或收到 hello）时才开始计时；等待期间显示「等待对端加入」，心跳从进房间就开始（房间留在注册表里）；退房或重连时让等待中的连接立即作废，不再弹过期的失败通知。顺带补了 WebSocket 握手 8 秒超时（边缘节点不回 101 也不报错时落到下一级）与「调用方主动关闭后不再触发回落」。本机桌面 28 项、手机视口 17 项回归全过，已部署到 `app.example.com`（备份 `/opt/mesh/app-index-backup-20261214-122450.tar.gz`），线上桌面 8 项、手机 17 项冒烟全过。
69. **切换「连接方式」立即生效**（用户报「用自建时两边都在等待对端」）：信令按连接方式分属不同服务器（Cloudflare DO 与自建后端各有一份名册），一台在自建、一台还在 Cloudflare 时互相看不到；而切换原本要下次进房间才生效。现在在房间里切换会立刻重建信令与中继（`session.switchRelay`），重连前先停掉上一次的语音会话；隧道页在等待对端时提示「两台设备要选同一种连接方式」。本机桌面 28 项、手机视口 18 项回归全过，已部署到 `app.example.com`（备份 `/opt/mesh/app-index-backup-20261214-130432.tar.gz`），线上桌面 8 项、手机 18 项冒烟全过（两台从 Cloudflare 切到自建后链路恢复 `Relay(Self)`，聊天与语音正常）。

## 手机（仅流量）+ 电脑端到端实测与修复（本轮）

70. **测试方法**：本机构建的前端经 `adb reverse` 喂给手机（`http://localhost:4173`），后端与中继走线上（加 `--local` 时后端也用本机新编译的那份），手机只开流量、电脑走宽带；脚本 `G:\UserData\Temp\mesh-e2e\pw\phone-matrix.cjs`（链路、聊天、头像昵称、语音、切换连接方式、断网重连、切后台）。链路就绪后手机页面每 100 ms 刷新电平，`uiautomator dump` 拿不到空闲状态、元素树残缺，所以手机上的操作按坐标点，页面内容靠截图核对；`input text` 会被中文输入法拿去组字，测试期间临时 `ime disable`、跑完恢复。
71. **头像与昵称对对端可见**：profile 控制帧带上自定义头像（data URL，限 48 KB），手机端 `Avatar` 组件支持图片，房间成员、聊天、隧道页的对端一行都渲染对端头像。顺带修掉两处：动作层换新身份对象后会话仍持有旧引用，改名 / 换头像要退房重进才对端可见；原生引擎收到任何 profile 都会再回一份，浏览器不再回它（否则两端无限互答）。
72. **「自动」改为自建优先**：顺序固定为自建 → Cloudflare → HTTP 轮询（原来是 CF 优先）。两台设备必须落在同一个服务器上才能互相看到，顺序固定就不会错配；国内 CF 中继实测链路 RTT 约 600 ms，自建约 115 ms。隧道页新增「本机到中继 + 对端到中继」的拆解行，解释「测速 70 ms 但用起来 100 多」；测速改成取两次请求里较快的那个（第一次含建连）。
73. **STUN 换成国内可达的**：`stun.hitv.com`、`stun.chat.bilibili.com`、`stun.cloudflare.com`（Google 的在国内解析不了）。手机（仅流量）+ 电脑（宽带）实测从「直连失败」变成 P2P 直连，链路 RTT 从约 115 ms 降到 21–25 ms。TURN 仍需用户在云控制台放行 UDP（服务器入站 UDP 目前全被安全组拦掉，含 3478 与 443）。
74. **断线自动重连**：链路就绪后 12 秒收不到对端任何帧（对端页面被冻结、换网络后旧连接成了黑洞）就判中断；会话按 1/2/4/8/15/30… 秒退避自动重连 10 次，覆盖约三分半钟；只断了一条通道（信令或中继）时各自单独接回。后端同一个端号重连时先移除并 `Abort` 旧连接，否则它占着名额，新连接会被当成第三个端拒绝（room_full）——手机换网络后「再也连不上」就是这个原因；离场时按「键 + 实例」比较后移除，避免把顶替上来的新连接带走。Worker 同样处理。
75. **其它修复**：同一个 WebSocket 上并发 `SendAsync` 会抛 `InvalidOperationException` 把连接带下线（每条连接加发送锁）；多标签页之间不同步设置，旧窗口一次保存就把新值盖回去（监听 `storage` 事件，房间里的链路跟着换）；手机浏览器开「电脑版」时视口被放大到 980 像素会落到桌面外壳（`pointer: coarse` 也走手机外壳）；设置页的「默认中继」原来不触发立即重连；`PingBars` 在延迟未知时无障碍标签写成「999 毫秒」。
76. **本轮验证**：后端同端号重连探针通过；桌面 28 项、手机视口 18 项回归全过；触屏宽视口外壳与多标签页同步探针通过；手机 + 电脑矩阵在本机后端下 10/11 通过（唯一未过的一项是「电脑判链路中断」的判定方式——adb 重启后服务器直接通告对端离开，电脑回到等待对端，属于预期）。
77. **已部署并线上复测**（2026-12-14 16:00 前后，用户确认后执行）：前端覆盖 `app.example.com`（构建 `index-Di8_9UVV.js`，备份 `/opt/mesh/app-index-backup-*.tar.gz`），后端替换 `/opt/mesh/signal` 并重启 `mesh-signal`（旧版留在 `/opt/mesh/signal-backup-*`），Worker 经 wrangler 发布；服务器新增 `/etc/sysctl.d/99-mesh-relay.conf`（BBR + fq、空闲后不降速、`tcp_retries2=8`）。线上电脑端冒烟 11 项全过；手机（仅流量）+ 电脑（宽带）矩阵 11/11 通过：P2P 直连 RTT 26 ms（本机到中继 67 ms、对端到中继 69 ms）、聊天双向、改名换头像对端立刻看到、语音双向、单独切到 Cloudflare 后电脑回到等待对端且不报错、切回自建恢复、飞行模式断网 14 秒后电脑判中断并在恢复网络后 7 秒自动重连、切后台再回来链路仍在。TURN 这次不做（需用户在云控制台放行 UDP）。