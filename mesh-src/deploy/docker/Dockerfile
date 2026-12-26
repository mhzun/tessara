# Tessara：前端页面 + 后端（房间注册表、信令与中继兜底）打在一个镜像里，同源对外提供服务。
# 构建（在仓库根目录执行）：
#   docker build -f deploy/docker/Dockerfile -t tessara:0.10.0 .

# ── 前端 ───────────────────────────────────────────────────────────────────
FROM node:22-alpine AS web
WORKDIR /web
COPY frontend/package.json frontend/package-lock.json frontend/.npmrc ./
RUN npm ci
COPY frontend/ ./
# 默认同源部署：页面与后端在同一个地址上，不需要任何构建参数。
RUN npm run build

# ── 后端 ───────────────────────────────────────────────────────────────────
FROM mcr.microsoft.com/dotnet/sdk:8.0 AS api
WORKDIR /src
COPY backend/MeshSignal.csproj ./
RUN dotnet restore
COPY backend/ ./
RUN dotnet publish -c Release -o /app/publish

# ── 运行 ───────────────────────────────────────────────────────────────────
FROM mcr.microsoft.com/dotnet/aspnet:8.0
WORKDIR /app
# 健康检查要用 curl；镜像里其余东西都来自官方 aspnet 基础镜像。
RUN apt-get update \
    && apt-get install -y --no-install-recommends curl \
    && rm -rf /var/lib/apt/lists/*
COPY --from=api /app/publish ./
COPY --from=web /web/dist ./wwwroot

# 可在运行时用环境变量覆盖（见 .env.example）：MESH_CF_RELAY / MESH_SELF_RELAY /
# MESH_STUN_SERVERS / MESH_TURN_URL / MESH_TURN_USER / MESH_TURN_PASS / MESH_ALLOWED_ORIGINS。
ENV ASPNETCORE_URLS=http://0.0.0.0:8080 \
    MESH_STATIC_DIR=/app/wwwroot \
    DOTNET_EnableDiagnostics=0
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD curl -fsS http://127.0.0.1:8080/healthz || exit 1

USER $APP_UID
ENTRYPOINT ["dotnet", "MeshSignal.dll"]
