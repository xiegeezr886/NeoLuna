# 有限签名 profile：从源码到配置

v0.4.0 为两个固定 Linux AppInfo 提供显式可选的无需签名命令清单。它解决的是把某些普通上线/查询命令错误地送去强制签名的问题，不提供签名算法，也不是已经验证能登录的配置。

## 核对方法

固定源码提交为 `20b7f21d5854cb7fd56c2a0bbc14a2cdd0219f61`，运行包为 `@acidify/core` 1.7.3。

1. 从 `LoginOps.kt`、`SystemOps.kt`、NeoLuna 适配器及核心初始化组件追踪登录、联系人与基本收发路径。
2. 读取 18 个服务定义，得到 16 个不同命令；OIDB 命令按 `OidbServiceBase.kt` 中的十六进制编号规则还原。
3. 对照 `UrlSignProvider.kt`、`LagrangeUrlSignProvider.kt`：Linux provider 对不在 Linux 需签名清单中的命令返回 `null`。
4. 只把已追踪到、且上游 Linux 策略无需签名的 9 个命令列入 profile。不把全部未知命令视为无需签名。
5. 与固定 JS 分发文件中的服务构造函数逐项核对，同时核查文件 SHA-256 与需签名清单。服务和流程源码的原路径、行号、文件哈希保存在 `src/backends/command-catalog.json`。

这是针对当前适配器基本路径的静态核对，不是完整调用图、全协议覆盖或 QQ 服务端认可的证明。任何一个签名服务报错，都不会自动改变这个清单。

## 9 个无需签名的候选命令

| 命令 | 当前路径中的用途 |
| --- | --- |
| `trpc.qq_new_tech.status_svc.StatusService.Register` | 上线登记、核心传输恢复后的登记 |
| `Heartbeat.Alive` | 短周期保活 |
| `trpc.qq_new_tech.status_svc.StatusService.SsoHeartBeat` | 状态心跳 |
| `HttpConn.0x6ff_501` | 上线后初始化媒体通道信息 |
| `OidbSvcTrpcTcp.0x9154_1` | 上线及定时刷新表情信息 |
| `OidbSvcTrpcTcp.0xfd4_1` | 好友列表及账号映射 |
| `OidbSvcTrpcTcp.0xfe5_2` | 群列表 |
| `OidbSvcTrpcTcp.0xfe7_3` | 群成员列表及账号映射 |
| `OidbSvcTrpcTcp.0xfe1_2` | 用户信息查询、UID 与 QQ 号映射 |

扫码登录 `wtlogin.trans_emp`、`wtlogin.login`，NTLogin 密钥交换和续约，获取 client key 的 `OidbSvcTrpcTcp.0x102a_1`，以及 `MessageSvc.PbSendMsg` 均保留签名要求。尤其不能因为 client key 属于初始化查询，就将它误归类为无需签名。

## 使用方法

查看可用 profile 或导出审核报告：

```powershell
node scripts/inspect-signing-profile.js --list
node scripts/inspect-signing-profile.js --profile linux-39038-basic
node scripts/inspect-signing-profile.js --profile linux-46494-basic --output data/profile-review.json
```

这些命令不会联网，也不会写入网关配置。导出的 JSON 是审核报告，包含命令决策与源码位置；输出路径的父目录需存在，工具拒绝覆盖已有文件。

| profile | 必须匹配的 AppInfo | 对应 AppInfo 来源 |
| --- | --- | --- |
| `linux-39038-basic` | 固定包完整的 Linux `3.2.19-39038` 身份 | `--profile linux-39038` |
| `linux-46494-basic` | 固定包完整的 Linux `3.2.26-46494` 身份 | `--profile linux-46494` |
| `linux-54395-basic` | 官方 RPM 完整的 Linux `3.2.35-54395` 身份 | `docs/verification/appinfo-linux-54395.json` |

实际选择以签名服务经过核查的协议身份为依据，不能仅因为示例用了某版本就认为该版本当前可登录。三份 profile 的命令清单相同，但绑定的 AppInfo 不同。

`linux-54395-basic` 的 AppInfo 不像前两份那样可以从 `@acidify/core` 1.7.3 的 `AppInfo.Bundled` 导出——该包早于这个构建。它取自官方 `QQ_3.2.35_261103_x86_64_01.rpm` 的 `resources/app/package.json`（`version` 与 `buildVersion`）和 `appid.linux`，其余字段沿用同一平台上一份已验证身份。**`SubAppId = appid.linux` 这个映射当时是推断，2026-12-03 已由一次实号登录证实**：账号 [ACCOUNT] 用该身份成功上线并通过账号核对，见 [验证记录](verification/v0.8.0/README.md)。

### 身份字段的出处

`scripts/appinfo-from-package.py` 把这个过程做成可复现的：直接读官方包，再从客户端自己的 `wrapper.node` 里核对常量，任一校验不过就拒绝输出。

```powershell
python scripts/appinfo-from-package.py --package QQ_3.2.35_261103_x86_64_01.rpm --output data/acidify/appinfo.json
```

| 字段 | 出处 | 校验 |
| --- | --- | --- |
| `CurrentVersion` / `AppClientVersion` | 包内 `package.json` 的 `version` / `buildVersion` | 两者必须一致 |
| `SubAppId` | 包内 `package.json` 的 `appid.linux` | 无（该值只存在于包元数据） |
| `AppId` | 平台常量 `1600001615` | 在 `wrapper.node` 中出现 18 次 |
| `MainSigMap` | 平台常量 `169742560` | 在 `wrapper.node` 中以结构体初始化立即数 `0x0a1e10e0` 出现 |
| `PackageName` / `WtLoginSdk` | 平台常量 | `com.tencent.qq`、`nt.wtlogin` 字符串存在于 `wrapper.node` |
| `MiscBitmap` / `PtVersion` / `SsoVersion` / `SubSigMap` / `NTLoginType` / `Os` / `Kernel` / `VendorOs` | 同一平台已验证 profile | **无法从包内证明**，只能由登录间接证明 |

2026-12-03 用该工具从 RPM 重新生成的 AppInfo 与仓库里的 `docs/verification/appinfo-linux-54395.json` **逐字节一致**，说明这套值不是手填出来的。

在网关配置的 `acidify.signer` 或独立签名配置的 `signer` 中添加：

```json
{
  "unsignedProfile": "linux-39038-basic",
  "unsignedCommands": []
}
```

上面只是要合入 signer 对象的两个字段；仍需保留完整 URL、格式、版本声明等原字段。未设置 `unsignedProfile` 时，不会自动启用任何 profile。手动 `unsignedCommands` 与 profile 合并去重；它们都不能覆盖必须签名的命令。

绑定检查覆盖整个 AppInfo 对象，包含 AppId、SubAppId、位图、内核等字段。字段顺序不影响检查，字段新增、缺失或值变化会拒绝使用 profile。其他系统或版本没有自动推导的豁免清单。

预检会报告 `unsigned_profile`、`explicit_unsigned_commands`、`profile_unsigned_commands`、`effective_unsigned_commands`，区分手动数量、profile 数量和去重后的生效数量。真实后端状态也会显示选中的 `unsigned_profile`。

## 与官方客户端二进制的交叉核对

清单是从 Acidify 源码抄的，所以还欠一步：**这个清单对应的命令，真实的 Linux 客户端里有没有**。`scripts/audit-signing-policy.py` 直接扫官方 `wrapper.node` 的字符串做比对。

```powershell
python scripts/audit-signing-policy.py --module <unpacked>/opt/QQ/resources/app/wrapper.node
```

2026-12-03 对 `3.2.35-54395` 的结果：

| 项 | 数量 |
| --- | --- |
| 清单里的 Linux 命令 | 94 |
| 在二进制里找到 | **84** |
| 没找到 | 10 |
| 客户端有、清单没列 | 408 |

没找到的 10 条全是**旧平台/移动端形态**：`QQConnectLogin.auth`、`ConnAuthSvr.*`、`MsgProxy.SendMsg`、`OidbSvc.0xcd5`、`OidbSvcTcp.0x102a` 等。NT Linux 客户端用的是 `OidbSvcTrpcTcp.*` 这套命名，不用这些。

**方向判断很重要**：清单里有、客户端没有 = 清单覆盖范围更宽，多签一个名是无害的（`policy-superset-of-binary`）。真正危险的方向是反过来——客户端会发、清单却判为无需签名，那样就会**不带签名发出去**。408 条"客户端有但清单未列"就是这份观察名单，不能从字符串判断它们是否真的免签，只能当成待查项。

## 仍然需要的外部能力

- 签名服务仍必须为登录、凭据续约、client key 和发送等命令提供有效签名。profile 不替代签名服务。
- 核心上线后会调用 `TicketContext.getSKey()`，使用自身会话的 client key 访问 QQ HTTPS 接口；此处不是读取官方客户端会话。固定代码还包含票据请求重试、媒体通道查询与表情刷新，因此签名服务可用也不等于完整上线成功。
- 扫码等待确认时还可能访问 `ntlogin.qq.com`。这类 HTTPS 请求不经过 OneBot 网关的 signer。
- 固定 `PacketContext` 会在 TCP 断线后自动重连，已请求上线时再次执行登记和初始化。NeoLuna 没有额外循环调用 `Bot.login` 或自动重发消息，但不能声称整个依赖栈没有自动恢复上线。
- `get_status.online` 依据登录完成/离线事件，无法证明此刻 TCP 连通。当前公开适配没有暴露可靠的逐次传输状态。

源码还显示 `PacketContext` 构造时会启动连接协程。v0.4.0 的离线预检在构造 Bot **之前**取消父作用域，避免依赖构造后取消的调度时序；通过拦截 Node 网络入口并等待后续事件循环，已验证离线预检没有连接尝试。实际 `--live` 启动使用正常作用域。

本轮没有连接 QQ、调用真实签名服务或发送实际消息。该 profile 的验证等级是固定源码与分发文件一致性、配置绑定和本地签名决策测试。

## 另一种口径：官方引擎自己的指令名单（`signScope`）

profile 回答的是"Acidify 上游认为哪些命令不用签"。第四轮静态分析发现官方 Linux 客户端还有一份自己的答案：`wrapper.node` 在签名引擎内部构造两份指令名单，并集 167 条，顺序与 Acidify 的 Linux 白名单同源。把这份名单做成了可选口径，与 profile 并列、**默认不启用**。

| 项 | 值 |
| --- | --- |
| 来源构建 | `3.2.35-54395`（sha256 `dc5209e20002735e…`），只有这一版有名单 |
| 名单副本 | 甲 98 条 ×2（`0x351fbc3`、`0x66716ee`）、乙 160/159 条 ×2（`0x685a521`、`0x685f89c`） |
| 并集 | **167 条** |
| 与固定策略的关系 | `linux` 的 94 条必签命令**全部**在这 167 条里（预检与提取脚本都强制这条） |
| 数据文件 | `src/backends/official-sign-list.json` |
| 复核 | `python scripts/extract-engine-sign-list.py --module <wrapper.node> --check`（校验模块 hash 后逐条重扫） |

启用方式（`acidify.signer` 内，两个字段一起写）：

```json
{
  "protocolVersion": "3.2.35-54395",
  "signScope": "OFFICIAL_ENGINE_LIST"
}
```

### 它与 profile 的关系

对编目过的 18 个服务入口（16 条不同命令），两个口径的判定**完全一致**：8 个入口需签、10 个入口（9 条命令）免签，免签的就是上面那张表的 9 条。差别只在核心还能发的其他指令：80 条出站指令里有 **50 条**不在官方名单中，启用这个口径后它们将**不带签名发出去**（原来照签）。零业务的会话里，这 50 条实际只碰到主动下线的 `StatusService.UnRegister`。逐条清单与偏移见[第四轮静态分析的落点](round4-conformance.md) §1、§2。

### 为什么它仍然只是"推断口径"

名单确实是官方引擎自己构造的，但**消费它的代码没有找到落点**：在 54395 里这张名单被建成 `std::unordered_set<std::string>` 之后从未被查询（没有"只查不插"的调用点，`std::hash` 对这张集合只算过 1 次且在插入路径里），而模块内唯一的字符串成员测试发生在另一个有序 `std::set<std::string>` 上（`find` 2 处，都是逐元素过滤循环）。所以这个口径的准确说法是"按官方名单推断"，不是"复刻官方判定"。证据与偏移见 [C 分册](../research/2026-12-05/phase4-zcode/C-sign-entry.consumers.md) §2。

### 三个已知边界

- 名单只对 `3.2.35-54395` 成立。换 AppInfo 或换模块版本时，`config.js` 直接拒绝这个口径，`extract-engine-sign-list.py` 也会因 sha256 不符而退出。
- 它**不能**用来把"签名服务报错的命令"变免签：固定策略里的 94 条优先，`unsignedCommands` 与 profile 都不能覆盖它们。
- 它没有在实号上验证过。启用会改变服务端看到的签名分布，属于运维者自己的决定。

每个会话的健康快照都会记下当时的口径（`session-health.json` 的 `signing`），`pnpm report` 会把它打成 `Signing` 一行；被踢之后先看这一行，再决定要不要改口径——同一账号在两个口径下的下线不能混为一谈。

### 启用与回退的操作路径（`scripts/signing-scope.js`）

口径是"改线上发包形态、离线验证不了"的开关，所以切换不手改文件，走工具，并留下三样东西：

| 产物 | 位置 | 用途 |
| --- | --- | --- |
| 配置备份 | `<dataDir>/signing-scope/backups/<时间戳>-<配置文件名>` | 切换前的整份配置，**逐字节**保存；`revert` 直接还原它 |
| 基线 | `<dataDir>/signing-scope/baseline.json` | 切换后重载配置并跑离线预检的结果：口径、协议版本、`checks`、`blockers`、配置 sha256 |
| 流水 | `<dataDir>/signing-scope/ledger.jsonl` | 每次 `enable` / `revert` 一行：时间、动作、`from` / `to` 口径、备份路径、配置 sha256 |

```sh
node scripts/signing-scope.js enable --config config.local.json   # 需要 protocolVersion 3.2.35-54395
node scripts/signing-scope.js status --config config.local.json   # 纸面口径 / 基线 / 漂移 / 每个口径的下线次数
node scripts/signing-scope.js revert --config config.local.json [--from <备份>]
```

- `enable` 的顺序是**先备份、再改字段、再校验**：改动写进同目录的临时文件，用 `loadConfig`（与 `--check` 同一条校验链）重载通过后才原子改名覆盖；校验不过就把备份写回原处并报错，不会留下一份半改的配置。
- `status` 只读。它把配置里的口径与基线比对（`match` / `changed`），并从 `offline-history.jsonl` 按 `signing.scope` 分组统计每个口径的下线与会话数。老行没有这个字段，归到 `UNRECORDED`，不猜。
- `revert` 只认备份，没有备份时明确报 `SCOPE_RESTORE_FAILED`，不擅自把字段写回 `ALL_COMMANDS`——那会掩盖"备份被删了"这件事。

被踢之后的判定链：`pnpm report` 读同一份基线，把会话快照里的实际口径和基线对照。两者不一致时它直接说"这次会话跑在 X，而基线记录的是 Y，配置在会话开始后改过，按 X 归因"；一致时只报口径本身。`offline-history.jsonl` 里出现两个口径时，报告会按口径拆开计数并提示两组分开比较——**一个口径下的被踢不能拿来评价另一个口径**。
