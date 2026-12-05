# v0.11.0 验证记录

版本：`0.11.0`（`package.json` → `src/version.js` → `#nl` 状态输出）。技术路线：[v5](../../risk-control-route-v5.md)。

v0.11.0 是**发布形态**的一版：协议与策略层沿用 v4/v5 的结论，主要变化在"装到别的机器上要几步"。

## 1. 本轮改了什么

| 领域 | 改动 | 落点 |
| --- | --- | --- |
| 平台一致性 | 声明平台 ≠ 宿主平台时 `--live` 拒绝启动（`PLATFORM_MISMATCH`），`--check` 仍退出 0 | `src/preflight.js`、`src/cli.js`、`acidify.allowForeignPlatform` |
| 设备身份 | 平台不一致时默认设备名不再借宿主主机名；身份三元组写进 `session-health.json` 的 `identity` | `src/device-name.js`、`acidify-worker.js` |
| 发布目标 | 新增 **Android（Termux）** 目标；`build-portable.py all` 现在产出六个归档 | `scripts/build-portable.py`、`packaging/install-termux.sh` |
| 启动器 | 有 `./runtime/node` 就用它，没有就回退 PATH 里的 `node` | `packaging/launch.sh` |
| 签名服务 | **按运行端内嵌**：x86_64 目标带 `signer/module/wrapper.node`；arm64/Android 带源码 + `MODULE-NOT-BUNDLED.txt` | `stage_signer_module()`、`packaging/setup-signer.sh|.ps1` |
| 包内文档 | 每个归档根目录的 `README.md` 按平台生成（不再是同一份通用文档） | `packaging/readme/*.md`、`stage_readme()` |
| 校验 | 新增 `check-portable.py verify`（结构检查，任何平台可跑） | `scripts/check-portable.py` |
| Windows 环境准备 | 启用 WSL2 → 装 Ubuntu → 建 `Neoluna/admin` → systemd | `scripts/wsl/install-wsl2.ps1`、`provision-ubuntu.sh`、`bootstrap-neoluna.sh` |

## 2. 离线验证（已覆盖）

```text
tests.tap        # node --test --test-reporter=tap test/*.test.js
# tests 307
# pass 307
# fail 0
```

六个归档全部 `verify` 通过，`win-x64` 在原生平台 `smoke` 通过：

```text
Verified: win-x64, NeoLuna-v0.11.0-win-x64
Verified: darwin-arm64, NeoLuna-v0.11.0-darwin-arm64
Verified: darwin-x64, NeoLuna-v0.11.0-darwin-x64
Verified: linux-arm64, NeoLuna-v0.11.0-linux-arm64
Verified: linux-x64, NeoLuna-v0.11.0-linux-x64
Verified: android-arm64, NeoLuna-v0.11.0-android-arm64
Passed: win-x64, v24.23.0, SQLite 3.54.1        ← Windows 原生
Passed: linux-x64, v24.23.0, SQLite 3.54.1      ← WSL2 的 Linux 里跑 linux 归档
```

### 2.1 重建原因：`endpoint()` 的 TLS 策略

2026-12-05 接 AstrBot 时发现：`ws://172.21.224.1:6199/ws`（WSL → 宿主）被 `Remote endpoints require TLS` 拒绝，因为当时只把 `127.0.0.1/localhost` 当本地。改法：回环 + RFC1918（`10/8`、`172.16/12`、`192.168/16`、`169.254/16`）允许明文 `ws/http`，**公网域名与公网 IP 仍然强制 TLS**。

```text
ok   ws://172.21.224.1:6199/...   ok   ws://192.168.1.5:6700/
ok   ws://10.0.0.2:6700/          deny ws://example.com:6700/
deny ws://203.0.113.9:6700/
```

六个归档已按这版代码重建（上表校验和为新值），并确认包内 `src/config.js` 含 `ownNetwork` 实现。

`verify` 逐项核对：归档根目录名、无操作者数据（`data/`、`*.local.json`）、必需文件、启动器、自带运行时（`node` / `node.exe`）、**内嵌签名模块的 SHA-256**、`README.md` 里的平台名与版本号、退役后端未混入。

## 3. 归档

| 归档 | 体积 | 内嵌 `wrapper.node` | Node 运行时 |
| --- | --- | --- | --- |
| `NeoLuna-v0.11.0-win-x64.zip` | 86.5 MB | 是（给 WSL2 用） | 自带 |
| `NeoLuna-v0.11.0-darwin-arm64.tar.gz` | 90.1 MB | 是（给 bridged Linux VM 用） | 自带 |
| `NeoLuna-v0.11.0-darwin-x64.tar.gz` | 91.4 MB | 是 | 自带 |
| `NeoLuna-v0.11.0-linux-x64.tar.gz` | 95.2 MB | 是 | 自带 |
| `NeoLuna-v0.11.0-linux-arm64.tar.gz` | 43.5 MB | 否（x86_64 模块加载不了） | 自带 |
| `NeoLuna-v0.11.0-android-arm64.tar.gz` | 1.2 MB | 否（Termux 是 bionic） | Termux 提供 |

`SHA256SUMS.txt`（2026-12-05 重建后）：

```text
b88175bb7ec70049c9d1c7f98c2a2a54b648430ba61b02205d58177054772018  NeoLuna-v0.11.0-android-arm64.tar.gz
b65d78828ddb871ef064153cc61d5e1363b3798f2fe00fe5c0e6af70c495cae2  NeoLuna-v0.11.0-darwin-arm64.tar.gz
98b7f3bb12aadcd2228e51ecc840d43911d501b2bbf7bfb3b1184e9d272e0769  NeoLuna-v0.11.0-darwin-x64.tar.gz
9e807652988e17b975a17db93171be5bec8780a8b94b8b2f669f1f21616775e8  NeoLuna-v0.11.0-linux-arm64.tar.gz
db81efe5cdf4881d5c42782ac2a300196b214801ac619029bbd081e91ecda905  NeoLuna-v0.11.0-linux-x64.tar.gz
97bddfcedc61b1e7a125ec00f02e464018f92aae694c017a42bdcd4541b41fd9  NeoLuna-v0.11.0-win-x64.zip
```

## 4. WSL2 承载路径（本轮已跑通）

2026-12-05 在本机装好 WSL2 并完成部署，全过程不需要手工介入（除 UAC 与代理）：

| 步骤 | 结果 |
| --- | --- |
| 启用 WSL 功能 | 管理员执行，重启后 `Microsoft-Windows-Subsystem-Linux: Enabled` |
| 安装 WSL 组件 | `wsl --update` 在旧存根上无输出退出；改用 GitHub Release 的 `wsl.3.0.5.0.x64.msi`（350 MB，经本机代理 1.56 MB/s 下载），`msiexec /qn` 安装后 `wsl --version` 显示 `3.0.5.0`、内核 `6.18.58.1-1` |
| 安装发行版 | `wsl --install -d Ubuntu --no-launch`，`wsl -l -v` → `Ubuntu Stopped 2` |
| 建默认用户 | `provision-ubuntu.sh`：`uid=1000(Neoluna)`，sudo 免密，`/etc/wsl.conf` 写入 systemd + default user，重启发行版后 `whoami` = `Neoluna` |
| 内核 | `6.18.58.1-microsoft-standard-WSL2` |
| systemd | `systemd=yes`（`/run/systemd/system` 存在） |
| 运行时 | Node `v24.21.0`（复用 `dist/cache` 里构建便携包时已校验过的 tarball）、pnpm `12.26.0` |
| 依赖 | `pnpm install --frozen-lockfile` → `Lockfile passes supply-chain policies`，3 个包，2.4s |
| 签名器 | `wrapper.node` SHA-256 `dc5209e2…70328` 校验通过；systemd 单元 active，监听 `127.0.0.1:8080`；`SIGNER_READY: authenticated health and pinned module identity verified (3.2.35-54395)` |
| 平台一致性 | **`platform_consistent: true`**，`blockers: []` |

WSL 侧的 `--check` 快照：[preflight-wsl.json](preflight-wsl.json)。

```json
"identity": { "device_name": "Monlt11", "appinfo_platform": "Linux", "appinfo_version": "3.2.35-54395",
              "declared_client_os": "linux", "worker_host": "linux", "platform_consistent": true },
"platform_consistency": { "declared": "linux", "worker_host": "linux", "consistent": true, "blocking": false },
"blockers": []
```

对比 Windows 侧的 [preflight-verification.json](../v0.10.0/preflight-verification.json)（`worker_host: "win32"`、`platform_consistent: false`、`blockers: [PLATFORM_MISMATCH]`），这一项是本轮唯一由"待验证"变成"已达成"的。

### 4.1 部署过程中修掉的两个真问题

| 问题 | 现象 | 修法 |
| --- | --- | --- |
| systemd 的 token 不可读 | `check_ready.py` 以普通用户读 `/opt/neoluna-signer/signer.token`（0400 root）→ `OSError` → `SIGNER_NOT_READY` | 用 `install -m 0600` 复制一份到 `data/signer.token`，就绪检查与 NeoLuna 都用这份 |
| 工作目录漂移 | Step 4 `cd` 进签名器构建目录后没回来，Step 6 报 `Cannot find module .../neoluna-signer-build/src/cli.js` | Step 6 开头 `cd "$TARGET"` |

### 4.2 环境层面的一个注意点

本机有 `127.0.0.1:7897` 的代理，WSL2 的 NAT 模式用不上它（启动时 WSL 自己会提示"检测到 localhost 代理配置，但未镜像到 WSL"）。所以：

- **WSL 内的下载（apt、npm、nodejs.org）走直连**，实测 `archive.ubuntu.com` 1.5–2.3 MB/s，可用；
- 只在 Windows 侧下载 WSL 本体时用了代理，并给 WinHTTP 设过 `netsh winhttp set proxy`（见 §6 的清理项）。

## 5. 未验证（不宣称已完成）

| 项 | 状态 | 需要什么 |
| --- | --- | --- |
| 实号登录（WSL2 内） | **未验证** | 需要手机扫码；`config.wsl.local.json` 已就绪，`./scripts/wsl/run-neoluna.sh --live` 即出二维码 |
| 实号验证 v4 挑战应答 | 未验证 | 服务端要真的下发 `140022011` |
| 实号验证 v5 设备身份 | 未验证 | 同上，看服务端是否还判"设备存在外挂" |
| Android 包首次运行 | 未验证 | 需要一台装了 Termux 的 ARM64 设备 |
| darwin 包 smoke | 未验证 | 需要 macOS 原生 runner（本地只有 win32） |

## 6. 本机遗留项（需要收尾）

- **WinHTTP 代理**：为下载 WSL 组件执行过 `netsh winhttp set proxy proxy-server="127.0.0.1:7897"`。恢复：管理员 PowerShell 运行 `netsh winhttp reset proxy`。
- `dist/cache/wsl.3.0.5.0.x64.msi`（350 MB）：已装完，可删。
- `dist/bootstrap*.log`、`dist/wsl-install*.log`、`dist/wsl-install*.ps1`：部署日志与提权包装脚本，可删。

## 5. 已知事项

- 六个归档的 `README.md` 由 `packaging/readme/` 生成；改安装流程改模板。
- `.ps1` 必须保存为 UTF-8 with BOM（PowerShell 5.1 按 GBK 解析无 BOM 的中文会语法错误）；`.gitattributes` 已用 `-text` 固定。
- `dist/v0.10.0/assets/` 保留了上一版的五个归档与它们的 `SHA256SUMS.txt`，未改动。
