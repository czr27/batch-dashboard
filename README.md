# Batch Dashboard 批处理与后台服务管理看板

简体中文 | [English](./README_EN.md)

> 面向 Windows 的轻量级批处理（`.bat` / `.cmd` / `.lnk`）与后台服务集中可视化管理看板，采用「Web 网关 + 常驻守护进程」双层热继承架构，兼具实时 Web 终端、进程树级管控、24 小时性能监控、自动化规则引擎与远程屏幕控制能力。

## 功能特性

- **双层热继承架构（网关重启不断连）**：Web 网关（默认端口 `51773`）与常驻进程守护引擎（`127.0.0.1:51774`）解耦运行；重启 Web 网关时自动热继承既有守护引擎，正在运行的业务服务零中断。
- **Windows Job Object 进程树精准接管与无黑窗运行**：通过 `ctypes` 封装内核级 `WinJobObject` 配合 `pywinpty`（ConPTY），完整追踪并原子化终止批处理内部 `start` 派生的全部子孙进程（同时自动保护系统浏览器进程不被误杀），支持自动隐藏子进程控制台黑窗及一键解析 `.lnk` 快捷方式。
- **多标签实时交互式 Web 终端**：基于 `xterm.js` 提供彩色 ANSI 实时输出流、环形缓冲区历史秒级回放、UTF-8（`chcp 65001`）自动检测适配、窗口尺寸同步与交互式键盘输入。
- **灵活的运行策略与多维自动化引擎**：
  - 单服务支持 **手动启动（`manual`）**、**崩溃自动保活（`keep_alive`）**、**定时/周期调度（`scheduled`）** 三种模式及拖拽排序；
  - 独立「自动化与计划任务」模块支持按 **定时/间隔**、**终端输出关键字/正则匹配**、**服务状态变更** 自动触发自定义无黑窗批处理命令序列。
- **24 小时多粒度性能看板与 Web 快速访问**：以 2 秒精度实时统计各服务进程树的 CPU、内存、磁盘读写速率与监听端口（支持 `3m` / `10m` / `1h` / `24h` 历史趋势图）；自动识别服务备注中的端口号并检测 HTTP/TCP 连通性，支持一键打开对应本地 Web 页面。
- **自适应 WebP 远程屏幕监控与键鼠注入**：基于 `mss` 桌面抓屏、静态画面跳帧与 RTT 自适应画质推送低延迟画面，支持在浏览器内直接执行鼠标点击、滚轮滚动及全字符集（含中文与特殊符号）键盘输入。

## 环境要求

- **操作系统**：Windows 10 / Windows 11（64 位，依赖 Win32 Job Object、ConPTY 与 `user32` API）
- **运行环境**：
  - Python `3.10+`
  - Node.js `18+`（含 `npm`，首次构建前端静态资源时使用）

## 快速开始

### 从源码运行

1. **克隆仓库**：
   ```bash
   git clone https://github.com/czr27/batch-dashboard.git
   cd batch-dashboard
   ```

2. **初始化可选配置**：
   - 将根目录 `.env.example` 复制为 `.env`，按需调整监听端口或常用批处理目录：
     | 参数名 | 说明 | 默认/示例值 |
     | :--- | :--- | :--- |
     | `BATCH_DASHBOARD_HOST` | Web 网关监听地址 | `0.0.0.0` |
     | `BATCH_DASHBOARD_PORT` | Web 网关访问端口 | `51773` |
     | `BATCH_DAEMON_PORT` | 本地常驻守护引擎端口（仅绑定 `127.0.0.1`） | `51774` |
     | `BATCH_DEFAULT_BATS_DIR` | 文件浏览器默认收藏的批处理脚本目录（可选） | `D:\scripts\bats` |
   - 如需预置示例服务或自动化规则，可将 `data/services.example.json` 复制为 `data/services.json`、将 `data/automations.example.json` 复制为 `data/automations.json`（不复制也会在首次添加服务时自动创建）。

3. **一键启动（推荐）**：
   直接双击运行根目录下的 `启动批处理看板.bat`。脚本会自动完成以下初始化并打开浏览器访问 `http://127.0.0.1:51773`：
   - 自动创建 `.venv` 虚拟环境并安装 `requirements.txt` 依赖；
   - 若尚未构建前端静态产物，自动进入 `frontend/` 执行 `npm install && npm run build`；
   - 后台无黑窗拉起看板服务并打开浏览器。

4. **手动命令行启动 / 开发模式**：
   ```powershell
   # 1. 安装后端依赖
   python -m venv .venv
   .\.venv\Scripts\pip install -r requirements.txt

   # 2. 构建前端生产包
   cd frontend
   npm install
   npm run build
   cd ..

   # 3. 启动服务
   .\.venv\Scripts\python run_server.py --port 51773
   ```
   若需前端热更新开发，可在保持后端运行的同时在 `frontend/` 下执行 `npm run dev`（开发服务器默认端口 `5173`，已内置 `/api` 与 `/ws` 代理转发至 `51773`）。

## 目录结构

```text
Batch Dashboard/
├── backend/
│   ├── main.py              # Web 网关 (51773)：前端托管、API/WS 代理、本地文件浏览与远程屏幕流
│   ├── daemon.py            # 常驻守护引擎 (51774)：持有服务生命周期、终端与监控状态
│   ├── process_manager.py   # ConPTY 终端读写、进程树采样、自动保活、定时调度与 24h 指标聚合
│   ├── job_object.py        # Win32 Job Object 封装、子控制台隐藏与 .lnk 快捷方式批量解析
│   ├── automation.py        # 自动化与计划任务引擎（定时 / 终端关键字 / 状态变更触发）
│   ├── remote_input.py      # Win32 SendInput 远程鼠标点击、滚轮与 Unicode 键盘注入
│   ├── models.py            # Pydantic 数据模型定义
│   └── store.py             # 服务配置原子化 JSON 持久化存储
├── frontend/
│   ├── src/
│   │   ├── App.tsx          # 看板主框架、WebSocket 实时同步与多标签路由
│   │   ├── api.ts           # 后端 REST & WebSocket 接口封装
│   │   ├── types.ts         # TypeScript 类型声明
│   │   └── components/      # 服务列表、Web 终端、性能看板、快速访问、远程屏幕、自动化弹窗组件
│   ├── package.json
│   └── vite.config.ts
├── data/
│   ├── services.example.json     # 服务列表脱敏配置示例
│   └── automations.example.json  # 自动化规则脱敏配置示例
├── .env.example             # 环境变量配置模板
├── requirements.txt         # Python 依赖清单
├── run_server.py            # 服务启动入口脚本
└── 启动批处理看板.bat          # Windows 一键初始化与无黑窗启动脚本
```

## 更新日志

### v1.0.0 (2026-11-27)
- 初始公开发布：实现 Web 网关与常驻守护引擎双层架构、Windows Job Object 进程树接管、ConPTY 实时 Web 终端、崩溃保活与定时调度、自动化触发规则、24 小时性能监控面板、Web 端口快速访问及远程屏幕控制功能。

## 支持与赞赏

如果这个项目对你有帮助，欢迎点亮右上角的 **⭐ Star** 支持一下！你的鼓励是持续维护与更新的最大动力。也欢迎通过微信扫码赞赏，请作者喝杯咖啡 ☕：

<p align="center">
  <img src="https://raw.githubusercontent.com/czr27/.github/main/assets/wechat-sponsor.jpg" width="260" alt="微信赞赏码" />
</p>
