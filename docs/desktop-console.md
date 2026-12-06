# 桌面控制台

`desktop/` 是一个 Tauri 2 + Vue 3 的桌面程序：把[本地网页控制台](web-console.md)整体装进一个窗口，窗口可以收进系统托盘；登录和设备确认的二维码由它自己的窗口显示。控制台服务器没在运行时，它自己启动 `node scripts/console.js`。

## 来源与许可

按 WurstB-Plus 下载器（`WurstB-Plus/downloader/Frontend`）的做法**直接使用 Axolotl Launcher 的源码**（修订 `dae3f4c`，GPL-3.0-only），不另造一套样式：

| Axolotl 仓库里的路径 | 落点 | 原样 / 改编 |
| --- | --- | --- |
| `packages/ui/src/components/base/buttons/`：`Button.vue`、`ButtonFrame.vue`、`IconButton.vue`、`types.ts` | `desktop/src/vendor/axolotl/buttons/` | 原样。SHA-256 记在 `NOTICE.md`，`pnpm test` 逐个核对 |
| `packages/assets/icons/` 的 8 个图标 | `desktop/src/vendor/axolotl/icons/` | 原样。不含 Modrinth 或 Axolotl 的品牌图标，NeoLuna 的标志是本项目自己的 |
| `apps/app-frontend/src/components/home/home-widget.css` | `desktop/src/vendor/axolotl/home-widget.css` | 原样 |
| `apps/app-frontend/src/components/home/HomeLaunchCard.vue` | `desktop/src/vendor/axolotl/HomeLaunchCard.vue` | 改编：保留舞台卡片的网格和光晕 CSS，内容换成控制台状态 |
| `apps/app/src/lightweight_mode.rs` | `desktop/src-tauri/src/tray.rs` | 改编：`TrayIconBuilder::with_id`、带代数计数和 50 ms 去抖的菜单重建、左键恢复窗口；Minecraft 实例换成了二维码窗口和两个托盘开关 |
| `apps/app/src/main.rs` 的单实例插件 | `desktop/src-tauri/src/main.rs` | 同样的用法：第二次启动把窗口找回来 |

因此 `desktop/` 整体按 **GPL-3.0-only** 分发。GPL 全文和原仓库各自的 COPYING 随页面一起打包（`desktop/public/licenses/`）。仓库其余部分的许可状态不变。

## 一次二维码只开一个窗口、只响一遍铃

桌面端和网关通过控制台服务器打招呼，谁都不用知道对方的进程：

1. 桌面端运行期间每秒 `GET /api/qr`。这个请求同时告诉服务器“桌面端在听”（3 秒内有请求就算）。
2. 网关（`src/qr-alert.js`）拿到二维码时先 `GET /api/desktop`。有人在听，网关就什么都不做——不开自己那个置顶窗口，也不响铃。
3. 桌面端轮询到 `present: true` 就建二维码窗口并响铃：登录响 1 声，设备确认响 3 声、之后每 30 秒再响 1 声直到被应答或窗口被关掉，和网关自己的提醒一样。声音也是网关的那几个系统音效文件。托盘菜单里的“二维码出现时响铃”可以把铃声关掉。
4. 桌面端不在时，网关照旧开自己的窗口并响铃（Windows 上是一个置顶的 PowerShell 窗口，见[技术路线 v5](risk-control-route-v5.md)）。

规矩只有一条：**谁开窗口谁响铃**。这样一次二维码不会被显示两遍或响两遍；而跑在 WSL 里的网关在 Windows 桌面上既开不出窗口也放不出声音，有了桌面端两样都有。

说过的“我在听”必须兑现：二维码窗口万一建不出来，桌面端把图片写进 `data/desktop/logs/`，用系统看图程序打开，并在日志里记下原因。铃声在尝试开窗口之前就响了，所以建不出来也有声。

## 窗口与托盘

| 操作 | 结果 |
| --- | --- |
| 关闭主窗口（×） | 收进系统托盘，程序继续轮询二维码。托盘菜单里的“关闭窗口时最小化到托盘”可以关掉这个行为 |
| 最小化主窗口 | 收进系统托盘。托盘菜单里的“最小化时收进托盘”可以关掉 |
| 托盘图标左键、菜单“显示 NeoLuna 控制台” | 窗口回来；已被关闭的话重新建一个 |
| 菜单“显示二维码” | 只在有待扫码的二维码时出现；把它关掉以后可以用它找回来 |
| 菜单“二维码出现时响铃” | 开关桌面端的铃声（默认开）。关掉以后二维码只弹窗口 |
| 再启动一次 | 不产生第二个进程，只把窗口找回来 |
| 菜单“退出”、状态页“退出” | 程序退出，并**只结束它自己启动的**控制台服务进程。网关进程从来不是它碰的 |

主窗口记着自己的位置和大小（`data/desktop/window.json`），只记这三样和是否最大化：记下“可见”会让下次启动的窗口直接出现，而不是等页面加载完。

### 二维码窗口

- 无系统边框，置顶，居中。后台进程拿不到前台焦点，置顶是让二维码不靠焦点也能被看见的办法。
- 图片按整数倍绘制（每个设备像素对应整数个图片像素，最近邻采样），放不进时才平滑缩小；相机读的是清晰的模块。
- 设备确认的挑战带截止时间，窗口显示剩余秒数。
- 二维码文件消失后先显示“已扫码，正在确认…”，约 4 秒内看网关是否上线：上线显示“已确认，登录成功”，否则显示“二维码已失效”，2.5 秒后关闭。
- 自己关掉窗口后，同一张二维码不再弹出；新的二维码会重新弹出。
- 扫过之后标题只留“QQ 登录”或“设备确认”，提示换成“请在手机上完成确认”，不再叫人去扫码。

## 控制台界面

主窗口里是 `desktop/src/console` 自己写的一套 Vue 控制台（Tauri + Vue，不复制网页控制台的源码），样式和分类照着网页控制台（SnowLuma WebUI）对齐，取值直接读它的样式定义：

- **配色**是网页控制台的角色色值：浅色背景 `oklch(98.3% .007 255)`、侧栏 `oklch(95.2% .018 262)`；深色是它的 `.dark` 一套（背景 `oklch(14.5% .021 263)`、卡片 `oklch(19% .025 263)`、侧栏 `oklch(11.5% .02 264)`）。侧栏顶部有一层品牌色渐变（`color-mix(sidebar 84%, primary)`，34% 处淡出）。
- **画布**嵌在外壳里：左上角 16 px 圆角，底色加两层很淡的品牌/紫色光晕，外面一圈阴影；页面内容宽 1280 px（窗口 ≥1536 px 时 1600 px）居中，顶栏内容用同一把尺子，所以标题和第一张卡片的左边缘对齐。
- **侧栏**是流内的图标轨：64 px 与 248 px 之间用 0.26 s 过渡，打开时推着页面走而不是盖上去；里面的内容始终按 248 px 排版，由侧栏裁切、文字淡出，宽度动画期间不重排。当前页的高亮是一块会滑动的元素（弹簧手感，约 0.42 s），钻进图标轨时缩成图标那一列。
- **动效**用网页控制台的数值：页面进场 0.22 s（`cubic-bezier(.16,1,.3,1)`，上浮 10 px，退场 −8 px）、标题切换 0.18 s（左右 8 px）、分段控件与主题开关的高亮滑动、按钮按下缩到 0.96、卡片悬停上浮 2 px、事件行 0.2 s 淡入、网关在线时状态点呼吸。
- **换主题**用 View Transitions：从按下的那颗按钮画一个圆，0.5 s 把新主题擦出来。浏览器没有这个 API，或系统要求“减少动效”时，直接换。

## 安全边界

- **主窗口是桌面端自己的页面。** 控制台服务器拒绝被 iframe 嵌入、也拒绝跨站请求，所以主窗口不内嵌它：页面只经 `console_overview`、`console_actions`、`console_check`、`console_export_events` 几条命令向 Rust 要数据，由 Rust 去问 `127.0.0.1:6712`。capability（`desktop/src-tauri/capabilities/local-pages.json`）只写给 `main` 和 `qr` 两个窗口，权限是窗口的最小集（关、最小化、最大化、拖拽）加 `core:default`。
- **页面拿不到消息内容。** 控制台给的是计数和时间，页面也发不出写网关的请求。
- **状态页不直接访问服务器。** 它的来源是桌面端自己的地址，不是 `127.0.0.1`，所有请求经 Rust 转发。
- **页面只拿到图片。** `/api/qr` 返回 data URL，不带文件路径。
- 页面有 CSP；没有启用 `withGlobalTauri`。

## 文件

桌面端写的东西都在一个地方，和网关的数据放在一起：

```text
data/desktop/
  settings.json          三个托盘开关（第一次改动时才写入，之前用的是默认值）
  window.json            主窗口的位置、大小、是否最大化
  logs/desktop.log       桌面端日志：启动、控制台服务的来去、每张二维码的来去（出现、被扫、结果）
  logs/console-server.log  它启动的控制台服务的输出
  webview/               WebView2 的用户数据
```

主窗口记住的是边框的位置和页面的大小（和 Axolotl 用的 window-state 插件一样）：`set_size` 定的是页面，把边框大小也记进去会让窗口每启动一次大一圈（2026-12-05 实测 1792×1196 回来变成 1814×1252）。

不放 AppData 的原因：本机的安全软件拒绝“未知程序”写 AppData 下的任何位置，每次新编译出来的 exe 都算未知程序（2026-12-05 实测）。找不到 NeoLuna 目录时改放在可执行文件旁边的 `neoluna-desktop-data/`；也可以用环境变量 `NEOLUNA_DESKTOP_DATA` 指定。

## 启动

```text
neoluna-desktop.exe [--port 6712] [--home <NeoLuna 目录>] [--config <网关配置>] [--node <node.exe>]
```

| 要用到的 | 命令行 | 环境变量 | `config.desktop.local.json` | 自动 |
| --- | --- | --- | --- | --- |
| NeoLuna 目录 | `--home` | `NEOLUNA_HOME` | — | 从当前目录和可执行文件所在目录逐级向上找，含 `scripts/console.js` 和 `package.json` 的那一个 |
| 网关配置 | `--config` | — | `config` | 不指定时由控制台服务器自己选（只有唯一一个账号配置时才行） |
| 端口 | `--port` | — | `port` | 6712 |
| 前端目录 | — | — | `uiDir` | 控制台服务器自己的查找顺序 |
| Node | `--node` | `NEOLUNA_NODE` | — | `PATH` 上的 `node`，其次是 `<NeoLuna 目录>/runtime/node.exe` |

`config.desktop.local.json` 放在 NeoLuna 目录下，和网关配置一样不进仓库；模板是 `config.desktop.example.json`。本机有两个账号配置，服务器自己选不出来，所以这一份是必需的：

```json
{ "port": 6712, "config": "config.astrbot.local.json" }
```

从 `desktop/src-tauri/target/release/` 里直接运行时，NeoLuna 目录是向上找到的，不必带参数。

## 构建

需要 Node.js 24、pnpm 10、Rust 1.94 或更新（Windows 上用 MSVC 工具链）、WebView2 运行时（Windows 11 自带）。

```powershell
cd desktop
corepack pnpm@10 install
corepack pnpm@10 run desktop      # 先构建页面，再 tauri build --no-bundle
```

产物是 `desktop/src-tauri/target/release/neoluna-desktop.exe`，运行时不依赖仓库以外的路径（控制台服务器由它按上表的规则找到）。版本号取自仓库根目录的 `package.json`（`tauri.conf.json` 的 `version` 指向它），状态页显示的就是这个。

本机的 Rust 不在 `PATH` 上，crates 也不在用户目录的 cargo 缓存里；能离线构建的是仓库自带的那份 cargo home（`data/reference/_tools/rust/cargo`，里面有清华镜像和 `TMP`/`TEMP` 的覆盖），另外 `beforeBuildCommand` 需要一个叫得到 `pnpm` 的名字：

```powershell
$env:CARGO_HOME = "<NeoLuna>\data\reference\_tools\rust\cargo"
$env:CARGO_NET_OFFLINE = "true"        # 依赖已经在这份缓存里
$env:PATH = "<rustup 工具链>\bin;$env:PATH"
# PATH 上没有 pnpm 时，放一个 shim（内容：node <pnpm.mjs> %*）再跑
cd desktop
pnpm run desktop
```

本机构建时碰到过三件和安全软件有关的事，处理都写在了相应文件里，处理之后发布版构建通过：

- cargo 直连 crates.io 解析依赖极慢，项目内的 cargo 配置改用清华镜像。
- `link.exe` 在系统 `%TEMP%` 里建不了自己的临时文件（LNK1104），项目内的 cargo 配置把 `TMP`/`TEMP` 指到项目目录。
- `tauri-runtime` 的构建脚本（一个 15 行的小程序）链接出来几分钟内就被没收，带调试信息的同一个脚本没事，所以 `Cargo.toml` 让发布版的构建脚本也带调试信息。

## 验证

```powershell
pnpm check:desktop     # 需要先构建出 exe
```

`scripts/desktop-selftest.mjs` 在 `data/desktop-selftest-*` 下搭一套一次性的夹具：一个假的“NeoLuna 目录”、一个只有六个文件的前端构建、一个指向空数据目录的配置，用**真的** `scripts/console.js` 起一个控制台服务器，再让 exe 跑 `--selftest`。它打开窗口、显示托盘图标约半分钟，不碰真实账号、网关和配置，结束后删掉夹具。

| 检查 | 证明的事 |
| --- | --- |
| `console_embedded` | 服务器已在端口上时，主窗口直接是控制台页面 |
| `console page loaded in the embedded window` | 夹具服务器确实把页面和资源以 200 交给了窗口，并记录导航请求的 `Sec-Fetch-Site` |
| `embedded_console_cannot_call_the_shell` | 控制台页面里调用宿主接口被拒 |
| `own_page_can_call_the_shell` | 同一段探针脚本在桌面端自己的页面里生效（证明探针本身有效） |
| `qr_window_opens_on_top` | 数据目录出现 `login-qr.png` 后，置顶的二维码窗口随之出现 |
| `unanswered_qr_is_reported_expired_and_the_window_closes` | 二维码消失且网关没上线：显示“已失效”，窗口自动关闭 |
| `new_qr_reopens_and_a_login_is_reported_confirmed` | 新二维码重新开窗；二维码消失后 `traffic.json` 被改写（worker 登录成功时立刻做的事）：显示“已确认” |
| `close_puts_the_window_in_the_tray`、`window_returns_from_the_tray` | 关闭按钮把窗口藏进托盘而不是退出，托盘图标在，窗口能回来 |
| `starts_a_console_server_of_its_own` | 夹具服务器被撤走后，桌面端启动了自己的服务器并回到控制台页面；退出后脚本确认端口上没有留下进程 |

另外三处不依赖窗口的检查：`cargo test`（`desktop/src-tauri`）覆盖 HTTP 解析、二维码状态机、铃声的次数与不阻塞调用方、服务管理与设置；`test/desktop.test.js` 核对 vendored 文件的哈希、capability 范围和页面上的两段纯逻辑（整数倍缩放、三种语言）；`vue-tsc --noEmit` 做类型检查。

2026-12-05 的结果：`cargo test` 21 项通过；自检在发布版和调试版上各通过一次。桌面端入库并随 0.13.0 发布时，`pnpm test` 为 325 项通过、0 失败；记录见 [verification/v0.13.0](verification/v0.13.0/README.md)，当时的原始输出仍保留在 [verification/v0.12.0](verification/v0.12.0/README.md)。

### 实机运行

同一天对着真实的控制台服务跑了一次发布版。当时网关和控制台服务在 WSL2 里运行，账号在线，服务已经在 6712 端口上，所以桌面端没有启动任何进程，只是连了上去：

- 主窗口里就是真实的网页控制台（总览页，账号在线，累计收信 18），窗口 1180×760（150% 缩放下连边框 1792×1196）。
- 运行期间 `GET /api/desktop` 是 `{"listening":true}`。
- 点关闭：窗口消失，进程还在，`/api/desktop` 仍是 `listening: true`——在托盘里继续轮询二维码。
- 再启动一次：没有第二个进程，窗口回到原来的位置。
- 最小化：窗口收进托盘。
- 退出后 6712 端口上仍是原来的进程，`data/desktop/logs/` 里只有桌面端自己的日志，没有 `console-server.log`。

二维码窗口则是用一张合成的二维码看过的一次性夹具（不是真实账号的数据目录）：置顶无边框居中、倒计时、「已扫码，正在确认…」、「二维码已失效」都对；日志记下了出现时的一次响铃和 30 秒后的再次响铃，没有播放失败的警告。

```text
a QR is waiting (device check): showing the QR window
the device confirmation is still waiting: ringing again
the QR is gone: checking whether the gateway came online
the QR expired without a login
```

## 尚未做、尚未验证

- 只在 Windows 11 + WebView2 158 上运行过。macOS 和 Linux 的代码路径写了一部分（托盘文案、页面来源的协议名），没有编译过。
- 没有安装包，也没有签名：产物是一个 exe。`tauri build` 不带 `--no-bundle` 可以出 NSIS 安装包，但那需要再过一次本机的安全软件。
- 主窗口用的是系统标题栏。Axolotl 的自绘标题栏需要页面和窗口是同一套前端，内嵌的控制台不是我们的页面。
- 托盘图标可能落在 Windows 11 的溢出区，需要使用者自己把它固定出来。Tauri 的托盘接口没有气泡通知，所以窗口第一次收进托盘时没有提示。
- 二维码窗口只用合成二维码看过（一次性夹具，264 像素的图）；真实的登录二维码到来时的大小和清晰度还没有在窗口里见过。

## 控制台服务也是一个单元（2026-12-06）

控制台服务原先是手工起的，进程一死桌面端就静默失联，没人知道。现在它和签名服务一样是 systemd 单元：`scripts/neoluna-console.service`（`User=Neoluna`、`Restart=always`、`KillMode=process`，读 `config.wsl.local.json` 与 Windows 侧那套 `data/console-ui/dist`）。

```bash
sudo install -m 0644 scripts/neoluna-console.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now neoluna-console
systemctl is-active neoluna-console          # active
curl -H 'x-neoluna-console: 1' http://127.0.0.1:6712/api/overview
```

实测（12:57）：单元 `enabled + active`，进程 `node scripts/console.js --config config.wsl.local.json --ui-dir …`，接口回 `version 0.14.0`、`received 135`。同一套办法也适用于网关本身（`scripts/gateway-keepalive.sh` + `scripts/neoluna-gateway-keepalive.service`）：**只有看门狗起的网关才活在单元的 cgroup 里**，手工用 `setsid` 起的实例会在会话结束时被一起收走——今天踩过两次。
