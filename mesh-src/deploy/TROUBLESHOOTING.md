# 为什么之前出问题——完整复盘

## 问题现象
1. 网页打开后显示「后端未达」。
2. 1Panel 面板的网站列表里看不到 `app.mhzun.top` 和 `app-api.mhzun.top`。
3. 但 `app.mhzun.top` 又能正常打开页面。

## 根因分析

### 1. 后端未达：前端编译的 API 地址指向了错误的域名
- 最初 `app.mhzun.top` / `api.mhzun.top` 在 Cloudflare 上**没有 DNS 记录**（域名解析丢失），公网无法访问。
- 你让我「利用 1p.mhzun.top 把网页端部署到 app.mhzun.top」，我用 `VITE_API_BASE=https://1p.mhzun.top` 构建了前端。
- 但 `1p.mhzun.top` 是 1Panel 面板站点（反代到面板端口 30933），**没有反代后端 API，也没有正确的证书和 CORS**，所以前端调后端时跨域失败，显示「后端未达」。
- 后来你加了 DNS（`app` 和 `app-api`），我把前端改回 `https://app-api.mhzun.top` 重新构建部署，后端也改成 `wss://app-api.mhzun.top`，这才通了。

### 2. 1Panel 面板不显示：直接写配置文件，没注册到数据库
- 我之前创建 `app-api.mhzun.top` 站点时，是直接写 openresty 配置文件（`/opt/1panel/www/conf.d/app-api.mhzun.top.conf`）和反代规则（`proxy/root.conf`），**没有在 1Panel 的数据库（`agent.db` 的 `websites` 表）里注册**。
- 1Panel 面板的网站列表是从数据库读的，不是从 openresty 配置文件读的，所以面板里看不到。
- `app.mhzun.top` 能打开是因为静态文件已部署到 `/opt/1panel/www/sites/app.mhzun.top/index/`，openresty 配置里有对应的 server 块，但面板数据库里也没有这条记录。
- 后来我直接插入 `agent.db` 的 `websites` 和 `website_domains` 表，并重启 `1panel-agent`，面板才显示出来。

### 3. app.mhzun.top 能打开但面板不显示
- openresty 的配置文件是手动写的，不经过 1Panel 面板创建，所以：
  - 文件在、配置在、服务能跑（页面能打开）。
  - 但 1Panel 数据库里没有记录，面板列表看不到。
- 这是「绕过面板直接操作底层」的典型后果：服务正常，但面板状态不同步。

## 正确做法（以后避免）
1. **创建网站应该用 1Panel 面板或 API**，而不是直接写配置文件：
   - 面板里「网站 → 创建网站」，填域名、类型（静态/反代）、证书。
   - 或者用 1Panel API（需要找到正确的认证方式，之前尝试时 API 返回「Access Temporarily Unavailable」，可能需要安全入口前缀或 API Key）。
2. **前端 API 地址必须和后端域名一致**：
   - 构建时用 `VITE_API_BASE=https://app-api.mhzun.top`（或你的实际 API 域名）。
   - 后端 `MESH_SELF_RELAY` 也要对应改成 `wss://app-api.mhzun.top`。
3. **DNS 必须先配好**：
   - 在 Cloudflare / ESA 里给 `app` 和 `app-api` 加 A 记录，指向服务器 IP 或 ESA 回源地址。
   - DNS 没生效前，域名无法访问，前端调后端会失败。
4. **证书要覆盖所有域名**：
   - `app-api.mhzun.top` 用了 `home.mhzun.top` 的泛域名证书（`*.mhzun.top`），这样 ESA 回源时证书匹配。
   - 如果证书不覆盖，回源会报 SSL 错误（之前遇到的 525 Origin SSL Handshake Error）。

## 当前状态（已全部修复）
- `app.mhzun.top`：静态网站，前端 `index-D2wV6YOQ.js`，API 基址 `https://app-api.mhzun.top`。
- `app-api.mhzun.top`：反代网站，转发到后端 `127.0.0.1:18080`，证书 `*.mhzun.top`。
- 后端：`MESH_SELF_RELAY=wss://app-api.mhzun.top`，CORS 允许 `https://app.mhzun.top`。
- 1Panel 面板：已显示 `app.mhzun.top` 与 `app-api.mhzun.top`。
- DNS：你已添加 `app` 和 `app-api` 的 A 记录。
- 验证：app / app-api 都 200，证书 OK，CORS 正确，relay 正常。
