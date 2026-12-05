# 技术路线 v5：判定落在"这台设备是什么"，不在"这次会话怎么用"

> **2026-12-05 实号结果：本文 §2 的预测没有得到它的第一个样本支持。** WSL2 里的会话（`platform_consistent: true`、设备名与主机名一致、零请求）在线 84 分钟后被以同样的"登录已失效"踢线。五次下线的合表、签名链路复核与出路见 [技术路线 v6](risk-control-route-v6.md)；实号记录见 [2026-12-05（WSL2）](verification/v0.12.0/live-2026-12-05-wsl.md)。本文的机制（`PLATFORM_MISMATCH` 硬拦截、`identity` 记录）保留。

日期：2026-12-04。本文不修改 [v3](risk-control-route-v3.md) / [v4](risk-control-route-v4.md) 的机制结论，也不撤销它们的实现。它处理的是一件更上游的事：**v4 之后第一轮实号，服务端给出的理由不是"要验证"，而是"设备存在外挂"。**

## 1. 证据

### 1.1 手机端原文（2026-12-04）

| 字段 | 值 |
| --- | --- |
| 标题 | 已登录设备风险提醒 |
| 正文 | 你登录过的设备存在安全隐患……平台已对风险设备进行下线处理。建议你重新安装并使用官方版本 QQ |
| **风险类型** | **设备存在外挂或其他软件影响 QQ 正常使用** |
| 设备名称 | `Monlt11` |
| 登录应用 | QQ 桌面版-Linux |
| 最后登录 | 2026-12-04 11:14:24 |

### 1.2 本机同一个会话的记录

`data/live-[ACCOUNT]-54395/`：

| 项 | 值 | 换算（北京时间） |
| --- | --- | --- |
| `online_since` | 1796346864710 | 09:14:24 |
| 第 1 次续期 `last_attempt_at` | 1796361264002 | **11:14:24** |
| 第 2 次续期 `last_attempt_at` | —（`successes=2`） | 13:14:24 |
| `last-offline.time` | 1796366480 | 14:41:20 |
| 分类 | `KICKED_SESSION_EXPIRED`（"你的账号当前登录已失效，请重新登录。"） | — |
| `verification.attempts_24h` | **0** | — |
| `risk.counts` | read 1 / message 16 / management 0 / sensitive 0，`blocked=0` | — |
| 设备名（凭证内） | `Monlt11` | — |

三条从对账里直接得出的事实：

1. **截图里的"最后登录 11:14:24"就是第一次续期时刻，不是首次登录（09:14:24）。** 服务端把 `renewSession()` 的 EasyLogin 记成了一次登录，设备列表的"最后登录"随每次续期前移。**续期不是维护动作，它在服务端就是登录。**
2. **这一次从未进入验证道**：`attempts_24h=0`，`verification.state=idle`，没有任何 `140022011`。v3 的 L1（接住验证）与本次下线**无关**。
3. **判定理由是设备级、且是定性描述**："设备存在外挂或其他软件"，不是"可疑登录"、不是"新设备"、不是"安全验证"。它对应的是"这台设备上跑的不是官方客户端"，而不是"这次会话的行为像机器人"。

行为层这一次已经是干净的：5 小时 27 分、17 个请求、零拦截。**再收参数不会改变这条判定。**

## 2. 结论

**本地能改的只剩一件事：让"这台设备"在服务端看来是自洽的——声明 Linux，就必须真的从 Linux 内核发出 TCP；设备名必须是那台 Linux 会产生的名字；AppInfo/版本/签名三者同源。**

不能改的仍然不能改：签名上下文是否被判定为官方实现（v2 §2 第 5 层）、构建是否在支持期内（第 6 层）。所以环境一致化的上限是**把"设备存在外挂"降级为"未识别的第三方客户端"**，不是变成官方客户端。

| 层 | v5 能做什么 | 本次事件的证据 |
| --- | --- | --- |
| 1 行为画像 | 已经足够干净 | 17 个请求、零拦截，仍被踢 |
| 2 传输与网络指纹 | **能改（唯一有实质动作的一层）**：TCP 来自声明的那个内核 | 声明 Linux、宿主 Windows |
| 3 设备档案 | **能改**：设备名 + GUID 与真实环境一致 | `Monlt11` + `QQ桌面版-Linux` 互相矛盾 |
| 4 票据生命周期 | 能调（v4 已做） | 两次续期都成功 |
| 5 签名上下文 | 改不动 | — |
| 6 客户端身份 | 改不动 | — |

## 3. 本轮实现的硬约束

### 3.1 平台不一致不再只是警告

`src/preflight.js` 新增：

```json
"identity": { "device_name": "Linux-PC", "guid_prefix": null,
              "appinfo_platform": "Linux", "appinfo_version": "3.2.35-54395",
              "declared_client_os": "linux", "worker_host": "win32", "platform_consistent": false },
"platform_consistency": { "declared": "linux", "worker_host": "win32",
                          "consistent": false, "allow_foreign_platform": false, "blocking": true },
"blockers": [{ "code": "PLATFORM_MISMATCH", "message": "Run the protocol worker on the platform AppInfo declares (Linux): bare metal, a VM with a routed NIC, or WSL2. …" }]
```

- **`--live` 会被 `PLATFORM_MISMATCH` 拒绝启动。**
- `--check` 仍然只打印报告并退出 0（它是一次只读检查，不是启动）。
- 显式豁免：`"acidify": { "allowForeignPlatform": true }`。设了它就等于承认"这个号可能被当成非官方设备"，v4 的行为层手段仍然生效，但平台这一项不再作为可调项。

注意 `--check` 不读账号目录，所以这里的 `device_name` 是**接下来要用的名字**；凭证里实际发送的名字看 `session-health.json` 的 `identity.device_name`。本机当前两者不同：配置解析为 `Linux-PC`，凭证里仍是更早写入的 `Monlt11`——**首次在新环境下启动会用 `Linux-PC` 覆盖它**（同一 GUID 的设备改名，不新建档案）。

理由：**声明平台与宿主平台不一致，是唯一一个既在服务端可见、又完全由本地决定、而且已经被服务端点名过的组合。** 它是可控项里唯一还没对齐的那个。

### 3.2 设备名不再借宿主主机名

`src/device-name.js`：当 AppInfo 声明的平台与本机不一致时，默认设备名不再是 `hostname()` 派生，而是 `Linux-PC`，并要求显式配置。

本机的情况正好是反例：宿主主机名 `MONLT的暗影精灵` 被剥成 `MONLT`，而凭证里留着更早写入的 `Monlt11` —— 两者都不是一台真实 Linux 桌面会报出的名字，却和"QQ 桌面版-Linux"写在同一条设备记录里。

新增 `identityReport()`，把"服务端会看到的三件事"合成一条记录：`device_name` / `guid_prefix` / `appinfo_platform` + `worker_host` + `platform_consistent`。它同时出现在：

- `--check` 的 `identity` 块；
- `data/[DATA]/session-health.json` 的 `identity` 字段（被踢时的现场快照，随 `last-offline.json` 一起保留）。

**这条记录的意义是：以后每次下线，都能一眼看出"当时服务端看到的是不是一个自洽的设备"。**

## 4. 三条承载路径

### R-A：WSL2（推荐，成本最低）

本机当前**未安装 WSL**（`wsl --status` 提示需要 `wsl --install`），所以这是一条待执行路径，不是已完成项。

```powershell
wsl --install -d Ubuntu            # 装完重启一次
wsl                                # 进入发行版
# 发行版内（Ubuntu 24.04，Node 24）：
sudo apt update && sudo apt install -y curl git
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash - && sudo apt install -y nodejs
cd /mnt/c/Users/<you>/Documents/NeoLuna && pnpm install --frozen-lockfile --ignore-scripts
```

也可以直接用本仓的脚本（会自动装 Node、把项目复制到 WSL 原生盘、部署签名器、校验平台一致性）：

```powershell
# 管理员 PowerShell，一次
powershell -ExecutionPolicy Bypass -File .\scripts\wsl\install-wsl2.ps1

# 重启后，普通 PowerShell
wsl -d Ubuntu -- sh /mnt/c/Users/<you>/Documents/NeoLuna/scripts/wsl/bootstrap-neoluna.sh
```

要点：

- **`process.platform` 在 WSL2 里是 `linux`**，TCP 由 WSL2 的 Linux 内核发出，不再经过 Windows 协议栈；`PLATFORM_MISMATCH` 自然消失。
- **应用侧不绑任何实现。** NeoLuna 只是 OneBot v11 反向 WebSocket 的**客户端**：`src/` 里没有一行 AstrBot 依赖（全仓唯一提到它的是一句注释），`reverseWs.url` + token 换掉就是对端换成 AstrBot、NapCat 适配器、自写机器人——协议不变。
- **零外部依赖的首验。** `node scripts/live-test.js --config <cfg> --live` 会自己起一个 OneBot v11 反向 WS 服务端（`src/live-observer.js`）并注入随机 token，**不需要任何外部应用**就能验证"能不能登录、签名能不能用"。WSL 迁移的第一次实号验证应该走这条，先把协议侧跑通，再接应用。
- **跨系统接应用时的唯一接缝。** WSL2 里的 `127.0.0.1` 指向 WSL 自己。若应用跑在 Windows 上：用 `ip route show default | awk '{print $3}'` 取宿主地址填 `reverseWs.url`，并让应用的反向 WS 监听 `0.0.0.0`（AstrBot 对应 `data/AstrBot/data/cmd_config.json` 的 `ws_reverse_host`）。这是网络位置问题，不是协议问题。
- **签名器一并放进 WSL**：`signer/` 里的 `wrapper.node` 与 `AppInfo` 必须同源（v2 已论证三者同换）。
- **出口 IP 仍是家宽**，与手机一致——这是 WSL2 相比 VPS 的关键优势。
- 设备名改成 WSL 的真实主机名（`uname -n`，通常是 Windows 机器名；含中文时显式配一个英文名，如 `ubuntu`）。

### R-B：裸 Linux / VM 桥接网卡（最干净）

VM 必须用 **bridged/路由** 网卡，**不能用 NAT**：NAT 下协议 TCP 仍然由宿主的用户态网络代发，指纹回到宿主（这也是现有签名 VM 的做法，`--check` 的 warning 里已经写明）。

### R-C：继续在 Windows 上跑（降级，已支持）

```json
"acidify": { "allowForeignPlatform": true, "deviceName": "Linux-PC" }
```

接受"被判定为非官方设备"的后果，依靠 v1–v4 的行为层手段把发现时间往后推。**这是明确的降级选项，不是等价方案。**

## 5. 续期频率要按"登录次数"重算

`renewSession()` 每次成功都会在服务端留下一次登录记录（§1.2 第 1 条）。所以：

| `intervalMs` | 6 小时内的登录次数（含首次登录） | 备注 |
| --- | --- | --- |
| 2h（默认） | 4 | v3/v4 的默认 |
| 3h | 3 | `ttlHint` 观测到票据能活更久时可以往这里调 |
| 6h | 2 | 只在实号证明票据能活过 6 小时之后 |

调整方式：先看 `offline-history.jsonl` 的 `credential_age_ms` 分布。**如果票据从来没活过 2 小时，调大间隔只会让每次续期都撞在票据失效之后，反而更容易触发验证要求。** 这也是 v4 加 `ttlHint`（按已观测最短寿命的 80% 收紧）的原因——两个方向都要有数据支撑，不能靠感觉。

## 6. 与 v3 / v4 的关系

| 议题 | v3 | v4 | v5 |
| --- | --- | --- | --- |
| 主要假设 | 验证要求没人接 | v3 的实现没接上 | 判定在设备身份，不在会话行为 |
| 触发证据 | 手机安全提示 + 定时踢线 | 同 v3 | 手机"设备存在外挂"弹窗 + 零验证尝试 |
| 续期 | 唯一的验证传感器 | 默认开启、去机械化 | **同时是一次服务端登录，频率要按登录算** |
| 平台一致性 | 只是 `--check` 的 warning | 同 v3 | **`--live` 硬拦（`PLATFORM_MISMATCH`）** |
| 设备名 | 取宿主主机名 | 同 v3 | **平台不一致时不再借宿主名**；`identity` 落盘 |
| 结论 | 验证不再等于掉线 | + 减少验证被触发的概率 | **要真正改变判定，只能换承载内核** |

v3/v4 的机制不删：它们处理的是"服务端愿意给你一次确认机会"的那类下线和"验证要求"那类事件。v5 处理的是另一类——**服务端不给机会，直接定性**。

## 7. 仍然做不到的

1. **第 5、6 层改不动。** 签名上下文与客户端身份仍在固定依赖内部；环境一致化只能消除"自相矛盾"，不能证明"是官方实现"。
2. **"第三方实现"这件事本身消不掉。** 只要协议不是官方客户端产生，这类判定的风险就存在；v5 是把它推迟、把它降级，不是消除。
3. **官方两套设备确认路径只有一套。** 二维码以外的密码/AuthNewDevice 路径在外发版里被关闭（v3 §1.1）。
4. **本轮没有实号验证。** 平台硬闸与 `identity` 只做了离线验证；WSL2 方案尚未安装、未跑过实号。
5. **`Monlt11` 这个设备名已经在服务端的历史里。** 换环境会生成新的设备档案（GUID 不变时是同一设备的新记录）；旧的"风险设备"记录不会因为改名而消失。

## 8. 操作手册

1. **先跑 `node src/cli.js --config <cfg> --check`**，看 `platform_consistency.consistent`：
   - `true` → 继续；
   - `false` → 按 §4 选一条承载路径，或显式 `allowForeignPlatform: true` 接受降级。
2. **看 `identity` 块**：`device_name` 是否是那台机器真实会产生的名字；`appinfo_platform` 与 `worker_host` 是否一致。
3. **搬到 WSL2/裸 Linux 后，第一次登录前**把 `deviceName` 显式设成该环境的 `uname -n`（含中文就换个英文名，如 `debian`）。
4. **被踢后**对照三份文件：`last-offline.json`（分类与原文）、`session-health.json`（`identity` + `renewal.successes` + `verification`）、手机截图。若截图说"设备存在外挂"而 `attempts_24h=0`，就是本文这一类，不要再调 `verification.*`。
5. **不要在被判"风险设备"后立刻重登。** 换环境后重新建立设备档案也需要时间窗。2026-12-05 起离线退避（30min→1h→2h→4h→6h，短会话直接到顶）与登录预算默认关闭，这个节奏要由运维者自己掌握；要恢复它们，按[个人号接入路线与稳定性调整](personal-account-stability.md)显式配置。

## 9. 相关文件

- `src/preflight.js`：`identity` / `platform_consistency` / `blockers`
- `src/device-name.js`：平台不一致时的默认名、`identityReport()`
- `src/cli.js`：`--live` 的 `PLATFORM_MISMATCH` 拦截
- `src/backends/acidify-worker.js`：`session-health.json` 写入 `identity`
- `src/config.js`：`acidify.allowForeignPlatform`
- [v4 路线](risk-control-route-v4.md)、[v3 路线](risk-control-route-v3.md)、[v2 路线](risk-control-route-v2.md)
- [本地签名环境](local-signer.md)（签名器与协议进程同源的要求）
