# v0.13.0 验证记录

版本：`0.13.0`。声明位置：`package.json`、`desktop/package.json`、`desktop/src-tauri/Cargo.toml` 与同目录 `Cargo.lock` 里的 `neoluna-desktop` 条目、`data/console-ui/package.json`（本机文件，不入库）。`desktop/src-tauri/tauri.conf.json` 的 `version` 指向 `../../package.json`，跟随上面；`src/version.js` 直接读 `package.json`，不单独写死。

这一版把**第四轮静态分析的结论落进产品**，并把桌面控制台纳入仓库；协议侧动作没有新增。

## 1 相对 0.12.0 的变化

| 面 | 内容 | 位置 |
| --- | --- | --- |
| 签名口径 | 官方签名引擎自建的指令名单（`3.2.35-54395`，四条副本、并集 167 条）固化为数据；可选的 `signScope: OFFICIAL_ENGINE_LIST`；配置、预检、`inspect --official-list` 三处同口径 | `src/backends/official-sign-list.json`、`signing-policy.js`、`config.js`、`preflight.js`、`scripts/inspect-signing-profile.js`、`scripts/extract-engine-sign-list.py` |
| 口径留痕 | 每个会话的健康快照记录 `signing: { scope, protocol_version, profile, explicit_unsigned }`；`pnpm report` 打出 `Signing` 一行并与 `signing-scope/baseline.json` 对照，按口径分组统计被踢次数 | `src/backends/acidify-worker.js`、`src/signing-scope.js`、`scripts/signing-scope.js`、`scripts/session-report.js`、`src/offline-history.js` |
| 启动失败取码 | worker 把致命码写在 stderr，IPC 可能先关；启动尚未落定时改等子进程 `close`（另有 250 ms 兜底），不再把 `WORKER_IPC_DISCONNECTED` 当成真实原因 | `src/backends/acidify.js` |
| 签名诊断 | 探针输出 `signature_bytes`/`token_bytes`/`extra_bytes` 与 `signer_context`：固定模块在裸 `dlopen` 下不建签名上下文，非空即标 `UNEXPECTED_TOKEN_OR_EXTRA` | `src/signer-probe.js` |
| 桌面控制台 | Tauri 2 + Vue 3，vendored Axolotl Launcher（GPL-3.0-only，`NOTICE.md` 登记 15 条未改动文件的 SHA-256 与改编文件），托盘、二维码窗口、自带控制台服务；`desktop/` 有自己的 `.gitignore` | `desktop/`、`test/desktop.test.js`、`scripts/desktop-selftest.mjs`、`docs/desktop-console.md` |
| 公开仓库整理 | 真实账号、路径里的用户名换成占位符；本机抓取物（浏览器配置目录、会话导出、含访问码的脚本）写入 `.gitignore` | 见提交 `07e999e` 与 `.gitignore` |
| 便携包 | `scripts/build-portable.py` 的正向文件清单补上第四轮新增的 `src/backends/official-sign-list.json` 与 `src/signing-scope.js`（缺前者会让归档里的 `src/cli.js` 一启动就 `ERR_MODULE_NOT_FOUND`）；并新增构建期校验：暂存目录里每个相对 import 都必须能在包内解析，否则构建直接失败并点名缺哪个文件 | `scripts/build-portable.py` |

## 2 验证

```text
node --test --test-concurrency=1 test/*.test.js
tests 325 / pass 322 / fail 0 / skipped 3

python3 scripts/extract-engine-sign-list.py --module <wrapper.node> --check
list A   98 commands  0x351fbc3-0x35214fb  blocks 1
list A   98 commands  0x66716ee-0x6673014  blocks 1
list B  160 commands  0x685a521-0x685d846  blocks 2
list B  159 commands  0x685f89c-0x6862d2a  blocks 2
signed (union)    167      linux policy  94/94 required commands covered
check             official-sign-list.json matches this module

node scripts/inspect-signing-profile.js --official-list
SIGNATURE_REQUIRED 8 / UNSIGNED_BY_OFFICIAL_ENGINE_LIST 10（9 条不同命令，0xfe1_2 被两个服务共用）

node src/cli.js --check（signScope=OFFICIAL_ENGINE_LIST，占位 token）
sign_scope              OFFICIAL_ENGINE_LIST
unknown_command_behavior UNSIGNED_UNLESS_IN_OFFICIAL_ENGINE_LIST
official_engine_list    applies_to_protocol true, signed_commands 167, live_verified false
effective_unsigned_commands 9      network_started false
```

跳过的 3 条都是需要真的开窗口的桌面用例：`the QR window is always on top…`、`the runner really executes a console program it starts`、`the QR window really runs to its deadline…`（无 GUI 时按设计 `# SKIP`）。

这一轮的原始输出另存为 [round4-signing-scope.md](round4-signing-scope.md)（名单提取自检、编目服务判定、`--check` 端到端、桌面三项修复的来龙去脉）。

六个便携包在本机构建并校验（Node 运行时取自 `dist/cache` 里已校验过的归档）：

```text
build linux-x64     → dist/v0.13.0/assets/NeoLuna-v0.13.0-linux-x64.tar.gz
check smoke  linux-x64   Passed: linux-x64, v24.23.0, SQLite 3.54.1
verify win-x64 / darwin-arm64 / darwin-x64 / linux-arm64 / android-arm64
                     → Verified: <target>, NeoLuna-v0.13.0-<target>
```

同一套流程在**模拟 CI 的干净副本**上又跑了一遍（只拷 tracked + 未忽略文件、先 `pnpm install --frozen-lockfile --ignore-scripts`、没有 `data/`、没有官方模块）：六个目标照样构建并校验通过，linux-x64 的 smoke 也通过，归档里是 `signer/MODULE-NOT-BUNDLED.txt`，归档 README 写明"未内嵌官方模块"。这正是打 tag 后 GitHub Actions 会走的路径。

`smoke` 需要在本机原生执行，所以只有 linux-x64 真正跑起来过；其余五个只做结构校验（与 CI 里各平台 runner 的原生 smoke 互补）。

## 3 未验证（不宣称）

| 项 | 状态 |
| --- | --- |
| `OFFICIAL_ENGINE_LIST` 在实号上的效果 | **未验证**：没有登录，也没有抓包；那 50 条在官方名单外的指令是否真的可以不带签名，仍只有静态证据 |
| 名单的消费点 | 未定位：名单在 54395 里被建成 `unordered_set<std::string>` 后从未被查询，模块内唯一的字符串成员测试发生在有序集合上（见 `docs/round4-conformance.md` §3） |
| 便携包 | 六个归档本机构建并校验；从仓库（CI）构建的归档只带签名服务源码、不带官方模块（模块不随仓库分发），归档 README 与 `signer/MODULE-NOT-BUNDLED.txt` 会说明；**归档没有在 macOS / Windows / arm64 上真跑过** |
| 网页控制台 | 页面版本号是构建时写死的常量，`data/console-ui` 不在仓库里；本版重建前端并重启控制台服务后显示 0.13.0，过程见 [网页控制台](../../web-console.md#页面上的版本号从哪来) |
| 桌面端 | 本版**没有重跑** `cargo test` 与 `pnpm check:desktop`（需要 Rust 工具链与真实窗口）；数字引用自 0.12.0 的记录 |
| 签名服务实机 | 探针的新字段只在回环夹具上跑过；真实签名服务的取值未采集 |

## 4 与 0.12.0 的关系

0.12.0 改的是"自己发出去的 HTTP 请求像不像人"（Qzone CGI、浏览器头、私有网络明文 `ws`）。0.13.0 改的是"签名与留痕"：把官方引擎自己的名单做成可选口径，并让每次下线都能回答"当时用的是哪个口径"。协议身份、心跳、登记包这类必须改核心的部分仍然没动，依据见 [第四轮静态分析的落点](../../round4-conformance.md)。
