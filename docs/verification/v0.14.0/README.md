# v0.14.0 验证记录

版本：`0.14.0`。声明位置：`package.json`、`desktop/package.json`、`desktop/src-tauri/Cargo.toml` 与同目录 `Cargo.lock` 里的 `neoluna-desktop` 条目；`desktop/src-tauri/tauri.conf.json` 的 `version` 指向 `../../package.json`，跟随上面；`src/version.js` 直接读 `package.json`，不单独写死。

这一版把 2026-12-06 一整天的风控现场收进代码与文档：看门狗不再对着账号冷却空转、被策略拒绝的启动不再被记成失败、挑战通道不再有"既 blocking 又 online"的视图、outbox 有了上限，`pnpm report` 能逐行打出每次会话结束。协议侧动作没有新增。

## 1 相对 0.13.0 的变化

| 面 | 内容 | 位置 |
| --- | --- | --- |
| 看门狗读冷却 | 冷却的时点从账号自己的 `safety.sqlite` 读（`max(loginNotBefore, offlineNotBefore)`），不再依赖某个进程顺手写的 `session-health.json` 快照；日志写明来源与剩余秒数 | `scripts/gateway-keepalive.sh` |
| 被拒启动不计失败 | `keepalive.state` 增加第 4 行（启动前 `gateway.log` 的字节偏移），只有这次启动写过 `STARTUP_FAILED … (LOGIN_COOLDOWN)` 时才不涨退避 streak | 同上、`test/keepalive.test.js` |
| 认得自己的网关 | `pgrep` 模式允许程序名前有目录前缀（`systemd-run` 会把 `node` 解析成 `/usr/local/bin/node`），启动器形状的诱饵仍不命中；`wait_for_pid` 由 5 s 放宽到 10 s | 同上 |
| 挑战通道顺序 | `onChange` 在 `status.blocking` 时先置 `awaiting_user`，再发 `verification` 快照：同一 IPC 通道，顺序即因果 | `src/backends/acidify-worker.js` |
| 空 push 口径 | `offlineReason()` 带 `push_state`（`TEXT` / `EMPTY` / `NO_SEPARATOR`），`last-offline.json` 与 `offline-history.jsonl` 都记它 | `src/backends/login-errors.js`、`acidify-worker.js` |
| 台账逐行可读 | `sessionLedger()` + `pnpm report --sessions`：时间 / 在线 / 票龄 / 分类 / `push_state`；`--json` 时同一数组在 `ledger` | `src/offline-history.js`、`scripts/session-report.js` |
| outbox 上限 | `pruneOutbox()`：`sent=1` 留 2000、`sent=0` 留 5000，每 64 次写入触发一次 | `src/store.js` |
| 诊断带原因 | `Diagnostic:` 行附带 message（例如冷却还剩多少毫秒） | `src/cli.js` |
| 桌面托盘 | `present()` 以 shell 对 `NIM_MODIFY` 的回答为准；被拒时 `refused()` 指出"程序完整性级别低于任务栏"这一种原因，`integrity.rs` 读本进程的完整性标签 | `desktop/src-tauri/src/{tray,integrity,selftest}.rs` |
| 运行树对齐 | 网关真正运行的 WSL 树一度停在 12-06 早上（缺 `sessionLedger`、`signScope`、`signatureRequired`），已整体对齐；此后按本轮改动同步或整树同步 | `docs/risk-control-fixes.md` §16 |
| 桌面检查跳过 | `test/desktop.test.js` 在没有 `desktop/` 的运行部署树上跳过（判据 `desktop/src-tauri/tauri.conf.json`），Windows 树仍 4/4 通过 | `test/desktop.test.js` |

## 2 验证

```text
# Windows（本机 Node 24.21.0）
node --test --test-concurrency=1 test/*.test.js
tests 334 / pass 330 / fail 0 / skipped 4

# WSL 运行树（对齐后）
tests 334 / pass 327 / fail 0 / skipped 7

# CI：Portable release（tag v0.14.0）
build(darwin-x64) build(linux-x64) build(android-arm64) build(win-x64)
build(darwin-arm64) build(linux-arm64)  → 全部 success
publish                                → success（22:24:13，7 个资产）

# 本机构建（带签名模块）
python scripts/build-portable.py all
python scripts/check-portable.py verify <target>   # 六个全部 Verified
python scripts/check-portable.py smoke win-x64     # Passed: win-x64, v24.23.0, SQLite 3.54.1
```

跳过项都是"这台机器上没有这个前提"：Windows 跳过 4 条 keepalive（bash + pgrep），WSL 跳过 4 条 desktop 与 3 条 Windows-only。

## 3 发布产物

Actions 的 checkout 里没有 `data/signer-env/`，所以工作流构建出来的是**只有源码**的归档（win-x64 34.8 MB、桌面 38.8–43.8 MB）。本机在 `data/signer-env/module-3.2.35-54395/` 在位时构建的那一批内嵌 `signer/module/wrapper.node` 与两个伴随库，已替换发布页上的资产；`SHA256SUMS.txt` 与替换后的文件一致。

| 归档 | 大小 | 内嵌签名模块 |
| --- | --- | --- |
| `NeoLuna-v0.14.0-win-x64.zip` | 86.5 MB | 是 |
| `NeoLuna-v0.14.0-darwin-arm64.tar.gz` | 90.1 MB | 是 |
| `NeoLuna-v0.14.0-darwin-x64.tar.gz` | 91.4 MB | 是 |
| `NeoLuna-v0.14.0-linux-x64.tar.gz` | 95.2 MB | 是 |
| `NeoLuna-v0.14.0-linux-arm64.tar.gz` | 43.5 MB | 否（arm64 加载不了 x86_64 模块） |
| `NeoLuna-v0.14.0-android-arm64.tar.gz` | 1.2 MB | 否（Termux 用 bionic） |

```text
dd257f5df46a4338a26cdb5f62cd27084083f5f08a391313865e9ce942eaae29  NeoLuna-v0.14.0-android-arm64.tar.gz
64481931909dc2c8abe53d0ed65b3e5cc97e152fddf2abbaf4a9e53170b83f26  NeoLuna-v0.14.0-darwin-arm64.tar.gz
88e9eb2cd4bb51693b6546da918c98059dc0a5f91bfcea497fc66fcc56431c5a  NeoLuna-v0.14.0-darwin-x64.tar.gz
bb377058db1573473bb5a39f98eb4d087eed7510fe3afd68c80a89e61b418131  NeoLuna-v0.14.0-linux-arm64.tar.gz
5479881ff82d0bc3410fb09b615f8e3df79ad5f5470fadb21156d2ca87787270  NeoLuna-v0.14.0-linux-x64.tar.gz
5db4a53d76b6bc87f8b59cace1622725201e6527519b20f8b1ed6b1592e36f2c  NeoLuna-v0.14.0-win-x64.zip
```

## 4 没有验证到的

- 看门狗在**新的**冷却到期后自动上线，本机只观察到一次（20:44:47 → 20:45:56 复用凭据上线）；`fail_streak` 清零后没有再经历第二次冷却。
- 计划重启（`NEOLUNA_PLANNED_SECONDS=14400`）在新会话上的计时：20:45:56 上线，下一次计划重启在 00:45:56。
- 带内嵌模块的归档只在 Windows 上做了原生烟测；macOS / Linux 归档的启动器实跑由 CI 的无模块版本覆盖，这两批不是同一次构建。
