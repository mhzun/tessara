# Tessara 部署文档

Tessara 是一个「房间码联机」工具：两台设备用 16 位房间码配对，语音、聊天与端口转发都经端到端加密的链路传输。
整套服务由两部分组成，**第一部分是必需的，第二部分可选**：

| 部分 | 作用 | 必需 |
| --- | --- | --- |
| Docker 镜像 | 页面 + 后端（房间注册表、信令、中继兜底），同源对外提供服务 | 是 |
| Cloudflare Worker | 可选的边缘中继 / 信令 | 否 |

> **最重要的一条**：要联机的两个人必须打开**同一个地址**（也就是连同一个后端）。
> 房间列表、好友与房间码都保存在后端内存里；各自在自己电脑上起一份 Docker 是互相看不到的。
> 常见做法是一个人把镜像跑在公网服务器上（或者自己家里并做端口映射），两个人都打开他的地址。

本文档里的所有地址、域名都是占位符，请换成你自己的。

---

## 一、Docker（必需）

### 1. 准备

- 一台能跑 Docker 的机器（Linux / macOS / Windows 都可以），内存 512 MB 以上。
- 如果拿到的是镜像包（`tessara-0.10.0.tar.gz`，就在本目录），先加载（gzip 压缩的包可以直接加载）：

  ```bash
  docker load -i tessara-0.10.0.tar.gz
  ```

  加载完成后 `docker images` 应能看到 `tessara:0.10.0`。这个包是用 Docker 29 导出的，
  里面同时带了旧版 `manifest.json`、层是 gzip 压缩，所以 Docker 19.03 及以上都能直接加载。
  传到别人手里之前可以先校验完整性：

  ```bash
  sha256sum tessara-0.10.0.tar.gz
  # 应为 c172c20bff5d7d85361d6b22501933086a91a1707bcc0c829a221245ea92dbf9
  ```

  包里的镜像是 **linux/amd64**（x86_64）。ARM 机器（树莓派、苹果 M 系列）请用下面的源码构建，
  多阶段 Dockerfile 会按本机架构拉基础镜像。

  只有源码的话自己构建（在仓库根目录执行）：

  ```bash
  docker build -f deploy/docker/Dockerfile -t tessara:0.10.0 .
  ```

### 2. 启动

把 `deploy/docker/` 下的 `docker-compose.yml`、`.env.example`、`Caddyfile` 放到同一个目录，
`cp .env.example .env` 后按需修改，然后：

```bash
docker compose up -d
docker compose ps          # STATUS 应为 healthy
curl http://127.0.0.1:8080/healthz
```

浏览器打开 `http://<服务器地址>:8080` 就是完整的 Tessara。

### 3. 配置项（`.env`）

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `TESSARA_PORT` | `8080` | 容器映射到本机的端口 |
| `MESH_CF_RELAY` | 空 | Cloudflare Worker 地址（`wss://…`）；填了页面才显示「Cloudflare」连接方式 |
| `MESH_STUN_SERVERS` | 内置三个 | 打洞用的 STUN，逗号分隔 |
| `MESH_TURN_URL` / `MESH_TURN_USER` / `MESH_TURN_PASS` | 空 | TURN（UDP 中继），见下文「三、可选：TURN」 |
| `MESH_ALLOWED_ORIGINS` | `*` | 允许跨域访问后端的页面来源；同源部署用不到 |
| `TESSARA_DOMAIN` | 空 | 用内置 Caddy 时，证书签给哪个域名 |

改完配置后 `docker compose up -d` 生效。

### 4. HTTPS

浏览器只在安全上下文（`https://` 或 `localhost`）里提供麦克风与 WebCrypto，所以**公网使用一定要配 HTTPS**。两种做法：

**做法 A：自带的 Caddy（最省事）**

把域名的 A 记录解析到这台机器，放行 80 / 443 端口，在 `.env` 里写 `TESSARA_DOMAIN=app.example.com`，然后：

```bash
docker compose --profile tls up -d
```

Caddy 会自动申请并续期证书，并把 HTTP 与 WebSocket 一起转给容器。

**做法 B：自己的 Nginx / 1Panel / 宝塔**

把 443 端口反代到 `127.0.0.1:8080`，记得放行 WebSocket 升级：

```nginx
location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_buffering off;
    proxy_read_timeout 3600s;     # 房间是长连接，别让反代提前掐断
}
```

### 5. 升级与数据

- 升级：加载新的镜像包后 `docker compose up -d`。
- 后端是**内存**存储：房间、好友、在线状态在容器重启后清空，重新创建即可；页面上的昵称、头像、设置存在浏览器本地，不受影响。

---

## 二、Cloudflare Worker（可选）

作用：给页面多一个边缘中继 / 信令端点。Cloudflare 在国内有时连不上，所以它只是备选；不配也不影响使用。

1. 准备：Cloudflare 账号，本机 Node 20+，`npx wrangler login`。
2. 把 `deploy/cloudflare/worker.js` 与 `deploy/cloudflare/wrangler.toml` 放进同一个目录。
3. 按注释改 `wrangler.toml`：
   - `name`：Worker 名字，随便起。
   - 想用自己的域名就写 `routes = [{ pattern = "relay.example.com/*", zone_name = "example.com" }]`（域名必须已托管在 Cloudflare）；
     不写就用部署后输出的 `https://<name>.<你的子域>.workers.dev`。
4. 部署：

   ```bash
   npx wrangler deploy
   ```

5. 验证：`curl https://<Worker 地址>/healthz` 应返回 `{"status":"ok","service":"mesh-relay"}`。
6. 接到 Docker：在 `.env` 里写 `MESH_CF_RELAY=wss://<Worker 地址>`，`docker compose up -d`。

说明：

- Worker 用 Durable Object 保存房间（一个公开房间号一个实例），所以同一个房间的两台设备一定落在同一个实例里。
  Durable Object 在免费版与付费版上都可用，额度不同；如果部署时报 Durable Objects 不可用，需要升级到 Workers 付费版。
- 可选环境变量（`[vars]`）：`STUN_SERVERS`（逗号分隔）、`APP_URL`（访问根路径时跳转的页面地址）。

---

## 三、可选：TURN

两台设备会先尝试 WebRTC 打洞直连（延迟最低）。打不通时（双方都是对称 NAT、运营商拦截 UDP）流量走上面的 WebSocket 中继。
如果联机游戏对抖动敏感，可以再配一个 TURN 服务器，让打不通的双方改走 UDP 中继（少了 TCP 的队头阻塞）：

1. 在一台有公网 IP 的服务器上放行 UDP `3478` 与 `49152–65535`，部署 coturn（`turnserver`）。
2. 在 `.env` 里填 `MESH_TURN_URL=turn:turn.example.com:3478`、`MESH_TURN_USER`、`MESH_TURN_PASS`，重启。

不配 TURN 时页面仍可正常使用，只是打不通直连的双方走 WebSocket 中继。

---

## 四、怎么用

1. 两个人都用浏览器打开同一个地址（`https://app.example.com`）。
2. 一方点「创建房间」，把 16 位房间码发给对方；另一方在大厅输入房间码加入。
3. 连接方式选「自动」即可（先用自建，不可达时切到 Cloudflare）。**两台设备必须选同一种方式**，否则互相看不到、两边都显示「等待对端」。
4. 房间里可以聊天、语音；隧道页可以添加端口映射（需要桌面壳，浏览器端不能监听本机端口）。
5. 昵称与头像在「设置 → 个人资料」里改；房间里的对端、大厅的房间列表与好友列表都会看到。

---

## 五、排查

| 现象 | 原因与处理 |
| --- | --- |
| 两边都显示「等待对端」 | 两台设备连的不是同一个后端，或选了不同的连接方式。让两边打开同一个地址、都选「自动」。 |
| 页面上没有「Cloudflare」选项 | `.env` 里没填 `MESH_CF_RELAY`，或填了 `http://`（要 `wss://`）。改完重启容器。 |
| 链路一直卡在「连接信令」 | WebSocket 被网络或反代挡住。检查反代有没有放行 `Upgrade`；或换一种连接方式试试。 |
| 提示麦克风不可用 | 页面不是通过 `https://`（或 `localhost`）打开的。 |
| 语音 / 聊天正常但游戏连不上 | 这是端口转发，不是虚拟网卡：需要桌面壳在隧道页添加端口映射，并把游戏指向映射出来的本机端口。 |
| 容器重启后房间不见了 | 房间是内存存储，重启即清空，重新创建即可。 |
| Cloudflare Worker 地址连不上 | `*.workers.dev` 在部分网络不可达，给 Worker 绑一个自己的域名。 |

---

## 六、安全说明

- 设备之间用 ECDH-P256 → HKDF-SHA256 → AES-256-GCM 端到端加密；所有中继（自建后端、Cloudflare、TURN）只转发密文，看不到内容。
- 房间码后半段从不发给任何中继，只在两端参与密钥派生；中继只知道公开的前半段。
- 没有登录：身份是浏览器随机生成的 8 位好友码；昵称、头像、设备名会登记到后端注册表（内存），只用于在房间、大厅与好友列表里显示。
- 镜像与配置文件里不含任何个人域名或凭据；Worker 代码也不含密钥。TURN 凭据只放在你自己的 `.env` 里。
