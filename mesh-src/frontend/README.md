# Tessara · 远程联机工具 UI

房间码联机、在线房间列表、端口转发隧道、语音频道、设置的完整界面，**已经接到真实后端与原生引擎**
（不再有演示数据）。视觉全部由 [Liquid Glass UI](https://github.com/bilalgursen/liquid-glass)（WebGL2 液体玻璃）绘制，
React 19 + Vite 8 + Tailwind CSS v4。

> 原始界面原型包里的 `src/data/mock.ts` 已删除：类型在 `src/data/types.ts`，游戏目录在 `src/data/catalog.ts`，
> 后端请求在 `src/core/api.ts`。原型自带的 [API.md](./API.md) 与 [SPEC.md](./SPEC.md) 描述的是另一套后端，
> 与实际实现不一致的地方见两篇文档开头的「实现说明」。

![大厅](./docs/screenshots/lobby.jpg)

---

## 快速开始

```bash
npm install
npm run dev        # http://127.0.0.1:5178
npm run build      # 产物在 dist/
npm run preview
npm run typecheck  # tsc --noEmit
```

- 需要 Node 20+。
- 端点默认同源（页面与后端在同一个地址上，Docker 镜像就是这样跑的）。分开部署时用环境变量指定：
  `VITE_API_BASE`（后端地址）、`VITE_RELAY_BASE`（Cloudflare Worker 地址）。
  运行起来之后，后端 `/v1/config` 下发的地址（环境变量 `MESH_CF_RELAY` / `MESH_SELF_RELAY`）优先。
- 路由是 hash 路由：`#/lobby`、`#/room`、`#/tunnel`、`#/voice`、`#/settings`
- 桌面壳：`npm run tauri dev` / `npm run tauri build`（见 `src-tauri/`）。

---

## 五个页面

| 路由 | 页面 | 主要内容 |
| --- | --- | --- |
| `#/lobby` | 大厅 | 房间码加入、创建房间、在线房间列表（筛选/排序/刷新）、网络卡片、在线好友、房间动态 |
| `#/room` | 房间 | 成员与语音状态、游戏启动、隧道吞吐、端口映射、房间聊天、房间规则、离开确认 |
| `#/tunnel` | 隧道 | 连接状态、滑动断开、连接模式、节点与测速、端口映射增删、诊断日志、打洞步骤 |
| `#/voice` | 语音 | 输入/输出设备、电平表与灵敏度、语音激活/按键说话、降噪开关、音量、成员个人音量、快捷键 |
| `#/settings` | 设置 | 账户与头像色、默认房间、隧道与端口、网络自检、主题与玻璃染色、快捷键、关于与清除缓存 |

更多截图在 `docs/screenshots/`。

---

## 目录结构

```
src/
├─ main.tsx                 入口
├─ styles.css               设计令牌（颜色/字号/缓动）、极光背景、页面切换、滚动条
├─ app/
│  ├─ App.tsx               外壳：路由、页面切换、错误边界、Toast 容器、底部状态条
│  ├─ TopBar.tsx            顶栏：Logo、导航 Tabs、搜索、网络状态、通知、个人资料、窗口按钮
│  ├─ Backdrop.tsx          极光背景 / 自定义背景图（玻璃要“有东西可折射”）
│  ├─ WindowControls.tsx    桌面壳的最小化 / 最大化 / 关闭
│  ├─ glass.ts              页面内容换掉后通知玻璃引擎重拍
│  ├─ labels.ts             链路与信令的展示文案
│  ├─ router.ts             hash 路由
│  └─ ui.tsx                纯元素：Panel / Avatar / Chip / Sparkline / LineChart / LevelMeter …
├─ screens/
│  ├─ Lobby.tsx  Room.tsx  Tunnel.tsx  Voice.tsx  Settings.tsx
├─ core/                    与框架无关的核心层
│  ├─ api.ts                后端 HTTP（房间注册表、心跳、好友、在线、邀请、配置、版本）
│  ├─ crypto.ts framing.ts  ECDH→HKDF→AES-GCM、线协议帧
│  ├─ signaling.ts relay.ts 信令（自建→Cloudflare→HTTP 轮询）与中继（同一个顺序）
│  ├─ peer.ts               一个端：握手、密钥、链路 RTT、聊天、档案
│  ├─ session.ts            房间会话：链路 + 语音 + 心跳 + 聊天 + 端口映射 + 诊断
│  ├─ actions.ts            动作层：界面只调用这里的函数
│  ├─ state.ts store.ts     全局状态与订阅
│  └─ profile.ts storage.ts log.ts useInputValue.ts
├─ voice/                   浏览器语音：采集 / 播放 worklet、Opus 编解码、电平与统计
├─ desktop/bridge.ts        桌面壳桥接（托盘、端口映射、启动游戏、快捷键、自启）
├─ data/                    types.ts（数据模型）、catalog.ts（游戏目录）
└─ components/liquid-glass/ 玻璃组件库（原样拷贝，勿改）
```

### 关于 `components/liquid-glass/`

这是 Liquid Glass UI 的组件源码，**逐字拷贝，不要修改**。要改外观只能用文档里的 props、
`className`（`bg-*`、尺寸、定位）和 CSS 变量 `--glass-tint`。
每个组件的 props 在文件顶部注释里，完整文档：<https://liquidglass.onemorethink.dev/docs>。

它依赖 `@ui-sdk/core`、`@ui-sdk/react`（beta 版本，**版本号不要动**）、`radix-ui`、`cn`、`@hugeicons/*`。

---

## 这套 UI 的规则（改界面时请遵守）

1. **玻璃只给控件。** 按钮、Tabs、输入框、滑块、开关、菜单、弹层是玻璃；
   栏目、面板、表格、侧边栏是普通元素（`Panel`，`bg-[var(--panel)]` + 1px 描边）。
   `GlassCard` 只用于“浮在颜色/动效上的小卡片”（大厅右上角的网络卡片）。
2. **一行一个高度。** 40px 行用 `size="md"`，48px 行用 `lg`；`GlassSelect` / `GlassSearch`
   固定 48px，所以和它们同行的按钮必须是 `lg`。
3. **按钮间距 ≥ 8px**，否则玻璃会“融化”成一坨。成组的动作用 `GlassButtonGroup`。
4. **每个屏幕最多一个 `GlassActionButton`**（大厅=创建房间，房间=启动游戏，隧道=重新测速，关于=检查更新）。
5. **图标给动作，文字给选择。** 纯图标按钮必须有 `aria-label`。
6. **清晰玻璃下面要有颜色。** 极光背景（`Backdrop`）就是为此存在的；不要把玻璃放在纯色空面板上。
7. 每个滚动列都带 `[&>*]:shrink-0`，否则面板会被压扁、互相重叠（这是踩过的坑）。

设计令牌都在 `src/styles.css`：`--panel`、`--panel-border`、`--hairline`、`--text-strong/soft/faint`、
`--aurora-*`、`--shimmer-*`。字号用 `text-[11px]`~`text-[34px]` 直接写，标题 `tracking-[-0.03em]`。

---

## 组件映射（要加新界面时照这个选）

| 需求 | 组件 | 引入位置 |
| --- | --- | --- |
| 普通按钮 / 图标按钮 | `GlassButton` | `@/components/liquid-glass` |
| 有进度和结果的主操作 | `GlassActionButton` | 同上 |
| 分段选择（主题、模式、筛选） | `GlassTabs` | 同上 |
| 相关动作的工具栏 | `GlassButtonGroup` + `Item` | 同上 |
| 滑动确认（断开隧道） | `GlassSlideToConfirm` | 同上 |
| 浮在动效上的小卡片 | `GlassCard` | 同上 |
| 文本输入（房间码、昵称、端口） | `GlassInput` | `…/glass-input` |
| 下拉选择（节点、设备、协议） | `GlassSelect` | `…/glass-select` |
| 菜单（筛选、排序、更多） | `GlassMenu` + 各 Item | `…/glass-menu` |
| 浮层（通知、成员音量） | `GlassPopover` + 各部分 | `…/glass-popover` |
| 需要整页等待的确认 | `GlassDialog`（`alert` 用于不可撤销） | `…/glass-dialog` |
| 开关 / 滑块 | `Switch` / `RangeSlider` | `…/controls/Switch`、`…/controls/RangeSlider` |
| 消息提示 | `toast()` + 根部一个 `GlassToaster` | `…/glass-toast` |
| 搜索（房间/游戏/好友） | `GlassSearch` | `…/glass-search` |

`GlassDialog`、`GlassMenu`、`GlassSelect`、`GlassPopover`、`GlassInput`、`GlassSearch`、`GlassToaster`
**不在** index 里，必须从各自文件引入。

---

## 与真实后端的关系

| 界面上的东西 | 真实来源 |
| --- | --- |
| 房间码 | 后端 `POST /v1/rooms` 分配的 4 段 × 4 位房间码；公开半段给中继，秘密半段只参与密钥派生 |
| 在线房间 / 人数 / 房主 | 后端房间注册表 + 成员心跳（`GET /v1/rooms`） |
| 好友 / 在线 / 邀请 | 后端 `POST /v1/presence`、`/v1/friends`、`/v1/invites`（8 位好友码，无登录） |
| 成员 / 昵称 / 设备名 | 信令名册 + 密封控制帧里的 `profile` |
| 聊天 | 密封控制帧 `chat` / `chat-ack`，不经服务器落盘 |
| 链路 / RTT / 吞吐 / 帧计数 | 浏览器实测：信令与中继类型、`ping/pong`、中继字节数、密封帧计数 |
| 语音 | `getUserMedia`（3A）+ RNNoise worklet + WebCodecs Opus + RTP，经密封链路 |
| 端口映射 | 本机保存配置；桌面壳在链路就绪时真正监听并转发 |
| 昵称 / 头像 / 设备名 | 存在本机（localStorage）；加入房间后随心跳登记到后端注册表，房间里的对端、大厅的房间列表与好友列表都能看到 |
| 自定义背景 | 只存在本机（IndexedDB） |

一个房间在协议层最多两台设备（Worker 与自建后端都按 2 端拒绝第三端），界面按真实上限显示。

---

## 已知限制

- 浏览器不能做 UDP 打洞，也不能监听本机端口：页面上的语音与转发固定走中继，端口映射与启动游戏需要桌面端。
- 没有虚拟网卡：引擎实现的是端口转发，局域网广播发现不会跨过隧道。
- 弹层（下拉、菜单、通知）由玻璃引擎在 `requestAnimationFrame` 里逐项淡入；
  用无头浏览器截图时可能拍到空白列表，真实浏览器里正常。
- 弹层表面是浅色玻璃（组件库固定），深色主题下与页面形成“浅色浮层”的对比，这是有意保留的。
- 最小宽度 1024px（桌面工具定位），更窄的窗口横向滚动。
- 文案全部中文、无 i18n 框架。

---

## 许可

界面组件来自 Liquid Glass UI（MIT）。Tessara 的产品命名、文案与页面结构为本项目自有。
