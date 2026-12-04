<div align="center">

# 近意词 Synconym

各自想一个词同时揭晓，从上一轮的词继续靠近，直到想到一起的实时联机猜词游戏。

[![在线体验](https://img.shields.io/badge/在线体验-syn.xlumi.cn-2563eb?style=flat-square)](https://syn.xlumi.cn)
![Node](https://img.shields.io/badge/Node.js-%3E%3D20-339933?style=flat-square)
![License](https://img.shields.io/badge/license-AGPL--3.0-dc2626?style=flat-square)

</div>

## 🎮 玩法模式

无需注册或下载，打开页面创建房间，把 **5 位房号** 或邀请链接发给朋友就能开局：

- 🤝 **经典模式（自由 / 主题，已上线）**：支持 2–4 人同房。每轮同时写词、统一繁简与全半角后揭晓——写出同一个词直接相遇，否则进入 5 秒全票「算相遇」投票，没相遇则下一轮往彼此的方向继续靠近；支持 20 个预设主题、禁止重复词、90 秒断线保位、崩局投票与重赛分流
- ⚡ **狂意模式 · Livonym 即时竞猜（已上线）**：支持 3–8 人轮流出题，出题人实时流式打字描述秘密词（自动拦截谜底字眼），其余玩家抢猜与弹幕互动，支持房间密码与词库冷却
- 🌀 **狂意模式 · Blitz 极速闪电（已上线）**：固定 2 人对写，每轮 8 秒边打边存、3 秒揭晓，写出一致的词当场结算；没有提交、准备与投票，打满 12 轮仍未相遇直接断电，按消耗轮次评 S / A / B / C 档
- 🧪 **规划中的狂意模式**：**Shiritori**、**Impostor**、**Bridge** 目前仅在模式页展示规则设计，服务端尚未开放创建房间
- 🪪 **轻量化身份档案**：首次进入自动分配随机「形容词的水果」昵称（支持随时改名），可在首页进入档案页（`/?me`）翻看对局记录或重置身份

## 🚀 自托管运行

应用为单进程 Node.js 服务，静态页面与 WebSocket 共用同一端口，无外部数据库依赖：

```bash
npm install
npm start        # 默认启动在 http://localhost:3000
```

- **Node 版本要求**：需 **Node.js 20+**，`better-sqlite3` 锁定在 `^12`（升级至 13.x 在 Node 20 上会崩溃）
- **常用环境变量**：`PORT`（`3000`）、`PUBLIC_URL`（邀请链接公网地址）、`DB_PATH`（默认 `data/synconym.db`，挂载持久卷请指向文件而非整个 `data/`）、`MAX_ROOMS`、`WS_MAX_PAYLOAD`
- **健康检查与反代**：提供 `GET /healthz`；反向代理需转发 `/ws` 的 WebSocket Upgrade 头并启用 HTTPS
- **开发模式**：`npm run dev` 开启改动自动重启与 `/__mock` 界面模拟器（内含测试机器人房间 `99999`）；`npm test` 运行测试套件

## 📚 相关文档与许可

| 文档 | 内容 |
|---|---|
| [DEPLOY.md](DEPLOY.md) | Docker、systemd、Caddy/Nginx 反代、配置优先级与备份升级 |
| [CONTRIBUTING.md](CONTRIBUTING.md) | 贡献流程与 DCO 1.1（`git commit -s`）签名要求 |
| [Agents/DESIGN.md](Agents/DESIGN.md) | 完整玩法规则、消息协议与视觉交互规范 |
| [LICENSE](LICENSE) · [NOTICE.md](NOTICE.md) | GNU AGPL-3.0-only 许可全文与第三方依赖声明（修改后对外提供服务须公开对应源码） |
