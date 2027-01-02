# 分机器部署

当下载机运行 qBittorrent 和 Web UI，但最终媒体库在 NAS 或另一台机器上时，使用这个部署方式。Agent 运行在媒体库机器上，从下载节点拉取完成文件，并写入本机媒体库目录。

单机部署优先使用根目录 `compose.yaml`。

升级时先停止 agent，更新服务端后再启动同版本的 agent。每次传输都需要有效租约。服务端最多尝试 5 次，之后需手动重试。原有的 `MOVE_AGENT_JOB_ATTEMPTS` 不再生效。

## 目录

- `deploy/server/`：下载机，运行 qBittorrent 和 Web/API server。
- `deploy/agent/`：媒体库机器，只运行 mover agent。
- `SERVER_USERNAME` 和 `SERVER_PASSWORD` 都可以自定义，但两端必须一致。

Web/API 只建议暴露在可信 LAN 或 VPN 内。不要暴露 qBittorrent 或内部文件服务。

## 下载机

```bash
cd deploy/server
cp .env.example .env
```

编辑 `.env`：

```env
SERVER_USERNAME=<两端共用用户名>
SERVER_PASSWORD=<两端共用密码>
```

启动：

```bash
docker compose up -d
```

Web UI 使用 `http://<下载机地址>:3000`。Agent 应直连 Express API：`http://<下载机地址>:3001`，避免大文件经 Web BFF 二次转发。

## 媒体库机器

```bash
cd deploy/agent
cp .env.example .env
```

编辑 `.env`：

```env
SERVER_USERNAME=<两端共用用户名>
SERVER_PASSWORD=<两端共用密码>
DOWNLOAD_SERVER_URL=http://<下载机地址>:3001
HOST_LIBRARY_ROOT=/media/Bangumi
```

启动：

```bash
docker compose up -d
docker compose logs -f agent
```

文件入库后，qBittorrent 会继续做种；达到分享率或做种时间限制并停止后，下载节点再删除 qBittorrent 任务和源文件。
