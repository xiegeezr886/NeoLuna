# 第四轮静态分析落地的验证记录

对应 [docs/round4-conformance.md](../../round4-conformance.md)。这一条只改签名口径与诊断输出，不动协议、不动账号数据。

## 1 改了什么

| 文件 | 改动 |
| --- | --- |
| `src/backends/official-sign-list.json` | 官方签名引擎自建指令名单（四条副本、并集 167 条），绑定 `3.2.35-54395` 的模块 SHA-256；`note` 改成已核实的口径（名单建好后从未被查询，消费点未定位） |
| `src/backends/signing-policy.js` | `OFFICIAL_ENGINE_LIST` 口径的判定与报告；`verifySigningPolicy()` 强制"官方名单必须覆盖固定策略的 94 条" |
| `src/config.js`、`src/preflight.js` | `signer.signScope` 取值与绑定校验；预检记录 `official_engine_list_scope` |
| `scripts/extract-engine-sign-list.py` | 从固定模块重扫四条窗口并校验模块 hash；`--check` 与仓库 JSON 逐项比对 |
| `scripts/inspect-signing-profile.js` | `--official-list` 打印每个编目服务的决定（**本轮修掉一个把 key 写成 `values.officialList` 的 bug，见 §4**） |
| `src/signer-probe.js` | `CONTRACT_PASSED` 增加 `token_bytes` / `extra_bytes` / `signer_context`，把"固定模块不建签名上下文"变成可观测输出 |
| `config.acidify.example.json` | 显式写出 `"signScope": "ALL_COMMANDS"`（默认口径） |
| `src/backends/acidify-worker.js`、`scripts/session-report.js` | 会话健康快照记录 `signing: {scope, protocol_version, profile, explicit_unsigned}`；`pnpm report` 打 `Signing` 一行，口径为 `OFFICIAL_ENGINE_LIST` 时加一条提示 |
| 文档 | `docs/round4-conformance.md`（新增）、`docs/signing-profiles.md`（新增一节）、`docs/local-signer.md`、`docs/signer-integration.md`、`docs/personal-account-stability.md`、`README.md` |

## 2 名单提取自检

```text
$ python3 scripts/extract-engine-sign-list.py --module <wrapper.node> --check
module            w5.node  sha256 dc5209e20002735e...
list A           98 commands  0x351fbc3-0x35214fb  blocks 1
list A           98 commands  0x66716ee-0x6673014  blocks 1
list B           160 commands  0x685a521-0x685d846  blocks 2
list B           159 commands  0x685f89c-0x6862d2a  blocks 2
signed (union)    167
linux policy      94/94 required commands covered
check             official-sign-list.json matches this module
```

四个条数与合并稿 §1.1 完全一致（甲 98/98、乙 160/159、并集 167）。策略覆盖 94/94 说明这个口径不会把固定策略里必签的命令判成免签。

## 3 编目服务的判定

```text
$ node scripts/inspect-signing-profile.js --official-list
signature_required                 8
unsigned_by_official_engine_list  10   （9 条不同命令，0xfe1_2 被两个服务共用）
```

10 个免签入口与 `linux-*-basic` profile 的 9 条命令逐一相同：`Register`、`Heartbeat.Alive`、`SsoHeartBeat`、`HttpConn.0x6ff_501`、`0x9154_1`、`0xfd4_1`、`0xfe5_2`、`0xfe7_3`、`0xfe1_2`。两个口径在编目面上互为旁证。

## 4 修掉的一个 bug

`scripts/inspect-signing-profile.js` 用 `parseArgs` 声明了 `'official-list'`，取值却写成 `values.officialList`（`parseArgs` 不做驼峰映射）。结果 `--official-list` 永远落进 `PROFILE_ARGUMENTS_INVALID`，`test/unsigned-profiles.test.js:182` 一直是红的。改为 `values['official-list']` 后该文件 10/10 通过，`--official-list` 退出码 0。

## 4 端到端：`--check` 走一遍新口径

用仓库里的 54395 配置复制一份、只把 `signer.signScope` 改成 `OFFICIAL_ENGINE_LIST`，跑离线预检（不登录、不连签名服务，占位 token 只过形状校验）：

```json
{
  "sign_scope": "OFFICIAL_ENGINE_LIST",
  "unknown_command_behavior": "UNSIGNED_UNLESS_IN_OFFICIAL_ENGINE_LIST",
  "official_engine_list": { "protocol_version": "3.2.35-54395", "signed_commands": 167,
    "module_sha256": "dc5209e20002735e…", "applies_to_protocol": true, "live_verified": false },
  "effective_unsigned_commands": 9,
  "checks_include_scope": true,
  "network_started": false,
  "blockers": null
}
```

配置校验、预检报告与签名判定三处口径一致，且没有联网。

## 5 回归

```text
node --test --test-concurrency=1 test/*.test.js
tests 317 / pass 314 / fail 0 / skipped 3
```

跳过的是三条需要真的开窗口的桌面用例（`# SKIP`：QR 窗口置顶与截止关闭、runner 启动控制台程序），无 GUI 时按设计跳过。

第一次全量运行时 `test/desktop.test.js` 还有三项红，逐条查下来都不是签名问题，而是桌面控制台在加"无边框主窗口 + 自绘标题栏"时留下的配套缺口。本轮一并补齐：

| 断言 | 原因 | 处理 |
| --- | --- | --- |
| Axolotl 逐字节核对 | `NOTICE.md` 已补 `maximize/minimize/restore` 三个图标与 `home-widget.css`（15 条），测试仍按 13 条算；`WindowControls.vue` 已在 NOTICE 的 Adapted 段，但测试的"已改编"清单没加它 | 期望值改为 15 条、Adapted 清单加 `WindowControls.vue` 并改为排序比较（不依赖 readdir 顺序） |
| 能力面 | 主窗口改成无边框后，页面要自己最小化/最大化，于是 `local-pages` 多了 `core:window:allow-minimize`、`core:window:allow-toggle-maximize` | 期望清单补这两条，并在注释里写明"只允许窗口操作；任何触达文件系统、shell、http 插件或控制台端口的权限都必须让这条断言失败" |
| 三语言完整性 | `window.minimize` / `window.maximize` 的简繁两列相同——`最小化`、`最大化` 本来就是同一写法 | 把"简繁必须不同"改成"除 6 个本来就同形的 key 外必须不同"，这 6 个显式列在测试里（`window.minimize`、`window.maximize`、`filter.notice`、`filter.other`、`ev.notice`、`set.refresh.every`），新 key 漏翻仍会被抓住 |
| 许可全文随包发布 | 应用实际用 `?raw` 把 5 份许可**打进 bundle**（`SettingsPage.vue`），测试却去 `public/licenses/` 找文件——那里根本没有 | 改成检查真实机制：五个 `?raw` 导入都在、对应源文件都大于 100 字节；顺带修掉 `icons.ts` 里指向 `public/licenses/` 的过时注释 |

签名相关的三个测试文件单独全绿：

```text
test/signer.test.js              OK
test/unsigned-profiles.test.js   10 / 10 pass
test/signer-probe.test.js        7 / 7 pass（新增 1 条：返回 token 时标 UNEXPECTED_TOKEN_OR_EXTRA）
test/worker-runtime.test.js      41 / 41 pass
```

一次说明（关于偶发）：全量运行中出现过两类偶发失败，都在 `test/worker-runtime.test.js`，单独跑该文件 3 次均 41/41、多数全量运行也全绿。

| 症状 | 原因 | 处理 |
| --- | --- | --- |
| `worker restart during an offline cooldown…` 报 `WORKER_IPC_DISCONNECTED` | worker 把拒绝原因写在 stderr，而 IPC 通道可能先关闭，父进程的启动拒绝于是写进了通用断开码 | `src/backends/acidify.js`：启动尚未落定时，把结束会话推迟到子进程 `close`（stderr 已排空）之后，另有 250 ms 兜底；若 stderr 已先结束会话则不覆盖其 `terminal_failure` |
| `renewal waits for an in-flight send…` 报 `Protocol worker exited before ready` | worker 在启动阶段真的退出了（611 ms 内），负载高时出现一次；父进程拿不到 stderr 里的 `NEOLUNA_*` 标记，因此没有具体原因 | 未改；这是环境负载下的启动期崩溃，不是本轮的签名改动引起（该用例与签名路径无关） |

修复只影响**启动失败时的错误信息与结束时机**，不改变协议行为。修复后 `test/worker-runtime.test.js` 连跑 3 次 41/41；随后两次全量回归一次 314/317 全绿、一次出现上表第二类偶发，最终一次全量 314/317 全绿。

## 6 未验证（不宣称）

| 项 | 状态 |
| --- | --- |
| `OFFICIAL_ENGINE_LIST` 在实号上的效果 | **未验证**：没有登录，也没有用它跑会话 |
| 官方 Linux 客户端是否真的不签那 50 条 | 未验证：名单的消费点没有找到（`docs/round4-conformance.md` §3） |
| 167 条是否等于官方全部会发的指令 | 未验证：39038 未取全，模板拼接的 Oidb 名不在字符串里 |
| 新诊断字段在真实签名服务上的取值 | 未验证：只用回环夹具跑过（固定模块的历史输出为 sign 48 / token 0 / extra 0，见合并稿 §1.4） |

## 7 补：口径切换的运维路径

上一节之前，切换口径只能手改配置，回退只能凭记忆。这一轮补上工具与留痕，**仍然不登录、不连签名服务**：

| 文件 | 改动 |
| --- | --- |
| `scripts/signing-scope.js` | `enable` / `revert` / `status` 三个动词：备份 → 改一个字段 → 同一套 `loadConfig` 校验重载 → 离线预检 → 写基线；临时文件校验通过才原子改名，失败则写回备份 |
| `src/signing-scope.js` | 纯函数：`scopeOf`、`compareScope`（`match` / `changed` / `no_baseline` / `session_unrecorded`）、`kicksByScope`、`parseLedger` |
| `src/backends/acidify-worker.js` | `offline-history.jsonl` 每行加 `signing`，与 `session-health.json` 同源；`explicit_unsigned` 改用 `configuredUnsignedCount`（profile 合并前的数量，原来会把 profile 的 9 条也数进去） |
| `scripts/session-report.js` | 读基线并与会话快照比对，输出 `Signing baseline` 一行与漂移提示；按口径拆分下线计数（`by_scope`）；只有 `offline-history.jsonl` 时不再误报"没有诊断文件" |
| `test/signing-scope.test.js`、`test/session-report.test.js`、`test/offline-history.test.js` | 6 + 2 条新用例（备份逐字节、拒绝无名单构建、漂移、按口径计数、无备份时报错、不打印 token） |

自检（Windows 主机、54395 AppInfo；`--json` 摘录）：

```text
$ node scripts/signing-scope.js enable --config <临时配置> --json
signing.scope OFFICIAL_ENGINE_LIST   checks 15（含 official_engine_list_scope）   network_started false
blockers ['PLATFORM_MISMATCH']       ← AppInfo 声明 Linux、主机是 Windows，符合预检口径

$ node scripts/signing-scope.js revert --config <临时配置> --json
signing.scope ALL_COMMANDS           restored_from <备份>
配置与切换前逐字节相同（SHA-256 一致）
```

`blockers` 说明这台机器上（Windows 主机 + Linux AppInfo）本来就不能 `--live`，与口径无关；真正的切换要在 WSL2 或 Linux 主机上做。

回归：

```text
node --test --test-concurrency=1 test/signing-scope.test.js   tests 6 / pass 6
node --test --test-concurrency=1 test/session-report.test.js test/offline-history.test.js   tests 16 / pass 16
node --test --test-concurrency=1 test/*.test.js               tests 325 / pass 325 / fail 0
```

`test/worker-runtime.test.js` 里"正常停止也记一行历史"那条加了一句断言：`offline-history.jsonl` 的每行带 `signing`，字段是 `scope` / `protocol_version` / `profile` / `explicit_unsigned`。这是"被踢后能按口径归因"的最小证据。

口径切换依旧是**实号实验**：工具让"改了什么、什么时候改的、改之前预检说什么"可查，不能让这个口径变得安全。`docs/round4-conformance.md` §6 的未验证项一条都没有因此闭合。
