# Batch Dashboard

[简体中文](./README.md) | English

> A lightweight visual dashboard for managing Windows batch scripts (`.bat` / `.cmd` / `.lnk`) and background services, featuring a hot-inheritable Gateway + Persistent Daemon architecture, real-time ConPTY web terminals, Windows Job Object process-tree control, 24h performance telemetry, event/schedule automation rules, and remote screen monitoring.

## Features

- **Two-Tier Hot-Inheritable Architecture**: Decouples the Web Gateway (default port `51773`) from the persistent Process Daemon (`127.0.0.1:51774`). Restarting the Web Gateway hot-inherits the running daemon with zero interruption to active services.
- **Windows Job Object Process-Tree Control & Console Hiding**: Uses Win32 `JobObject` (`ctypes`) and `pywinpty` (`ConPTY`) to track and atomically terminate entire child process trees (including detached `start` child processes while protecting user web browsers), automatically hides child console windows, and resolves `.lnk` shortcuts cleanly.
- **Multi-Tab Interactive Web Terminals**: Powered by `xterm.js` with full ANSI color rendering, instant ring-buffer output replay, automatic UTF-8 (`chcp 65001`) detection, dynamic terminal resizing, and interactive stdin input.
- **Flexible Lifecycle Modes & Multi-Trigger Automation Engine**:
  - Supports **Manual (`manual`)**, **Auto Keep-Alive (`keep_alive`)**, and **Scheduled (`scheduled`)** startup modes with drag-and-drop ordering;
  - Includes a standalone **Automation & Scheduled Tasks** engine triggered by **schedules/intervals**, **terminal output keywords/regex**, or **service status transitions** to run headless command sequences.
- **24-Hour Multi-Granularity Performance Board & Quick Web Access**: Samples per-service CPU, memory, disk read/write throughput, and listening TCP ports every 2 seconds (`3m` / `10m` / `1h` / `24h` charts), and probes port numbers noted in service remarks for one-click HTTP access.
- **Adaptive WebP Screen Monitor & Remote Input**: Streams live desktop frames on demand using `mss` with static-frame skipping and RTT-based adaptive quality, supporting remote mouse clicks, scroll wheel, and full Unicode keyboard input.

## Requirements

- **OS**: Windows 10 / Windows 11 (64-bit; requires Win32 Job Objects, ConPTY, and `user32` APIs)
- **Runtime / Dependencies**:
  - Python `3.10+`
  - Node.js `18+` (with `npm`, required to build the frontend bundle)

## Quick Start

### Run from Source

1. **Clone the repository**:
   ```bash
   git clone https://github.com/czr27/batch-dashboard.git
   cd batch-dashboard
   ```

2. **Configure optional environment & templates**:
   - Copy `.env.example` to `.env` and customize ports or your default scripts folder if needed:
     | Parameter | Description | Default / Placeholder |
     | :--- | :--- | :--- |
     | `BATCH_DASHBOARD_HOST` | Web Gateway bind host | `0.0.0.0` |
     | `BATCH_DASHBOARD_PORT` | Web Gateway HTTP/WS port | `51773` |
     | `BATCH_DAEMON_PORT` | Persistent local daemon port (`127.0.0.1` only) | `51774` |
     | `BATCH_DEFAULT_BATS_DIR` | Optional shortcut folder in the built-in file browser | `D:\scripts\bats` |
   - Optionally copy `data/services.example.json` to `data/services.json` and `data/automations.example.json` to `data/automations.json` as starter templates (they will also be created automatically when you add items in the UI).

3. **One-click launch on Windows (Recommended)**:
   Double-click `启动批处理看板.bat`. On first run it will automatically:
   - Create `.venv` and install Python dependencies from `requirements.txt`;
   - Run `npm install && npm run build` inside `frontend/` if `frontend/dist/index.html` is not yet built;
   - Start the server headlessly and open `http://127.0.0.1:51773` in your browser.

4. **Manual CLI launch / Development mode**:
   ```powershell
   # 1. Create virtualenv and install backend dependencies
   python -m venv .venv
   .\.venv\Scripts\pip install -r requirements.txt

   # 2. Build frontend production assets
   cd frontend
   npm install
   npm run build
   cd ..

   # 3. Start the server
   .\.venv\Scripts\python run_server.py --port 51773
   ```
   For frontend hot-reload development, run `npm run dev` inside `frontend/` while the backend is running (Vite dev server runs on port `5173` and proxies `/api` and `/ws` to `127.0.0.1:51773`).

## Project Structure

```text
Batch Dashboard/
├── backend/
│   ├── main.py              # Web Gateway (51773): SPA hosting, API/WS proxy, file browser & screen stream
│   ├── daemon.py            # Persistent Daemon (51774): holds service lifecycles, PTYs & metrics
│   ├── process_manager.py   # ConPTY I/O, process-tree sampling, keep-alive, scheduler & 24h metrics
│   ├── job_object.py        # Win32 Job Object wrapper, console hider & batch .lnk resolver
│   ├── automation.py        # Automation engine (schedule / terminal keyword / status change triggers)
│   ├── remote_input.py      # Win32 SendInput mouse & Unicode keyboard injection
│   ├── models.py            # Pydantic data models
│   └── store.py             # Atomic JSON persistence for service configs
├── frontend/
│   ├── src/
│   │   ├── App.tsx          # Dashboard shell, live WebSocket sync & tab workspace
│   │   ├── api.ts           # REST & WebSocket client helpers
│   │   ├── types.ts         # TypeScript interfaces
│   │   └── components/      # ServiceList, TerminalTab, PerformanceBoard, QuickAccess, ScreenMonitor, AutomationTab
│   ├── package.json
│   └── vite.config.ts
├── data/
│   ├── services.example.json     # Sanitized sample service configuration
│   └── automations.example.json  # Sanitized sample automation rules
├── .env.example             # Environment variable template
├── requirements.txt         # Python dependencies
├── run_server.py            # Server launcher script
└── 启动批处理看板.bat          # One-click Windows bootstrap & launcher script
```

## Changelog

### v1.0.0 (2026-11-27)
- Initial public release featuring the decoupled Web Gateway + Persistent Daemon architecture, Windows Job Object process-tree management, interactive ConPTY web terminals, auto keep-alive and scheduled execution, multi-trigger automation rules, 24-hour performance telemetry charts, quick port health probing, and adaptive WebP remote screen control.

## Support & Sponsor

If you find this project helpful, please consider giving it a **⭐ Star** in the top-right corner! Your support keeps this project alive and growing. You can also buy the author a coffee via WeChat Sponsor ☕:

<p align="center">
  <img src="https://raw.githubusercontent.com/czr27/.github/main/assets/wechat-sponsor.jpg" width="260" alt="WeChat Sponsor QR Code" />
</p>
