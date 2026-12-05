# 第四轮静态分析的落点：8 条差异里哪一条真能改

> 依据：[第四轮静态分析（合并稿）](../research/2026-12-05/phase4/第四轮静态分析.md) §1、§3、§4，以及 [C 分册（名单消费点与自检 flag 下游）](../research/2026-12-05/phase4-zcode/C-sign-entry.consumers.md)。
> 一句话：**8 条差异里只有第 1 条（多签 50 条）能在 NeoLuna 层改**，本轮把它做成显式开关；其余 7 条落在 `@acidify/core` 或官方 `wrapper.node` 里，只能记录、不能改。

对象是 `wrapper.node` 的 `3.2.35-54395`（sha256 `dc5209e20002735e…`，152,431,496 字节）与 `3.2.19-39038`。全部结论来自静态证据：没有启动网关、没有登录 QQ、没有向 QQ 发包；唯一的动态动作是签名器合成探测（只发往 `127.0.0.1`）。

## 1 八条差异的落点

| # | 差异（合并稿 §3） | 官方侧证据 | 服务端可见 | NeoLuna 落点 | 本轮处置 |
| --- | --- | --- | --- | --- | --- |
| 1 | NeoLuna 给 50 条出站指令附签，官方引擎名单与 Acidify 上游都不签 | 名单甲 98 条（`0x351fbc3–0x35214fb`、`0x66716ee–0x6673014`）、名单乙 160/159 条（`0x685a521–0x685d846`、`0x685f89c–0x6862d2a`），并集 167 条 | **是**（逐包 reserve 字段 24） | `src/backends/official-sign-list.json` + `signing-policy.js` + `config.signer.signScope` | **已做**：新增 `OFFICIAL_ENGINE_LIST` 口径，默认仍是原来的"名单外照签" |
| 2 | 没有刷票子系统；换票 = 一次完整 EasyLogin | `SsoNTLoginRefreshTicket` 在 54395 有 5 处 `.text` 引用与整套定时器日志，39038 为 0 | 是 | `src/session-renewal.js`（排期依据 = 凭据签发时间；抖动只提前；票据年龄来自 `offline-history`） | **记录**：文档写明"每次续期在服务端等于一次登录"；核心没有构造 NTLogin 信封的能力，不做 |
| 3 | 五条 `trpc.o3.*` 与 `RefreshTicket`/`RefreshA2` 从不发送 | 五条指令两版各 1 次、均在引擎名单头部；`SsoEstablishShareKey` 由签名安全组件初始化时发出（社区日志） | 是（若官方发送） | 无（核心零调用、无 proto） | **不做**：没有 proto 与初始化约定，凭猜发包比不发风险大 |
| 4 | 登记发 `StatusService.Register` 且只填 4 字段，而非 `SsoInfoSync` | 两条指令两版都有完整串；Lagrange 已迁到 `RegisterProxy.SsoInfoSync` | 是 | 核心 `sendOnlinePacket` 写死 | **不做**：改不动，且不能只换指令名不换结构 |
| 5 | 心跳固定 10 s / 270 s、无抖动、丢弃服务端 Interval | 官方有 `Heartbeat.Ping` 串与两个定时器 | 是（时序 + 报文形态） | 核心 `PacketContext`/`Alive` | **不做**：需要改核心 |
| 6 | 签名器无初始化：不建立 o3 信道，token / extra 恒空，自检 flag 落 1 | 自检 flag 三态（`.data` 初值 `0xFFFFFFFF`），唯一读点在 `0x6e558a3`，只把某缓冲第 5 字节的 bit3 置位 | 未知 | `signer/native.c`（裸 `dlopen` + 直调入口） | **记录**：token/extra 为空是结构性的，不是故障；见 §4 |
| 7 | 被踢后不停心跳、不注销、还会自动重连重登记 | KickNT 报文只有 `Uin`/`IsSameDevice`/`TipsInfo`/`TipsTitle`，无原因码 | 是 | `src/backends/acidify-worker.js` 的 `bot.onBotOffline` | **已满足**：收到下线即停续期、落 `last-offline.json` 与 `offline-history.jsonl`、`NEOLUNA_OFFLINE:<category>`，然后 `fatal('ACCOUNT_OFFLINE', 75)` 退出，进程内不再重连。核心只把 `reason` 字符串交给适配层（`BotOfflineEvent.reason`），`isSameDevice`/`Uin` 取不到，所以"同设备重登"只能从文案间接判断 |
| 8 | 设备档案与逐包常量写死（`Ubuntu 22.04.4 LTS`、trace `00-`、桌面也置 `msgType` 32、单 SSO 地址、TLV 常量） | §1.8 各行偏移 | 是 | 核心；NeoLuna 只有 `acidify.deviceName` 一个字段可改（`src/device-name.js`） | **不做**：其余都在核心与官方模块里 |

## 2 落地的那一条：`signScope: OFFICIAL_ENGINE_LIST`

三处防线，从数据到判定：

| 层 | 位置 | 作用 |
| --- | --- | --- |
| 数据 | `src/backends/official-sign-list.json` | 四条名单副本的地址区间、逐条命令名、并集 167 条，以及策略覆盖：`linux` 的 94 条全部被覆盖 |
| 提取 | `scripts/extract-engine-sign-list.py` | 从固定 `wrapper.node` 重扫这四条窗口**并校验模块 sha256**；`--check` 与仓库里的 JSON 逐项比对 |
| 判定 | `signing-policy.js` | `signatureRequired(cmd, signer)`：先看固定策略（必签），再看显式豁免，最后在 `OFFICIAL_ENGINE_LIST` 且协议版本匹配时按名单判 |
| 校验 | `config.js` / `preflight.js` | `signScope` 只接受两个取值；`OFFICIAL_ENGINE_LIST` 要求 `protocolVersion: 3.2.35-54395`（唯一有名单的构建）；预检把 `official_engine_list_scope` 记进 checks |
| 观察 | `scripts/inspect-signing-profile.js --official-list` | 离线打印每个编目服务的决定，不联网 |
| 切换 | `scripts/signing-scope.js enable/revert/status` | 先按原字节备份、再改一个字段、用 `--check` 同一条校验链重载、跑离线预检写基线；切换进 `ledger.jsonl` |
| 留痕 | `src/backends/acidify-worker.js` 的 `sessionHealth()`、`scripts/session-report.js` | 会话健康快照记录 `signing: {scope, protocol_version, profile, explicit_unsigned}`；每次会话结束的那行 `offline-history.jsonl` 也带上 `signing`；`pnpm report` 打出 `Signing` 一行、与基线比对，并按口径拆分下线计数。被踢之后能确认当时用的是哪个口径 |

影响面（`--official-list` 的实际输出）：

```text
list A   98 条   0x351fbc3-0x35214fb   blocks 1
list A   98 条   0x66716ee-0x6673014   blocks 1
list B  160 条   0x685a521-0x685d846   blocks 2
list B  159 条   0x685f89c-0x6862d2a   blocks 2
signed (union) 167    linux 策略覆盖 94/94
18 个编目服务：8 个 SIGNATURE_REQUIRED / 10 个 UNSIGNED_BY_OFFICIAL_ENGINE_LIST（9 条不同命令）
```

- 对**编目过的服务**（18 个服务入口、16 条不同命令），官方名单与 `linux-*-basic` profile 的判定**完全一致**：8 个入口判为需签，10 个入口（9 条不同命令）判为免签，且免签的就是 profile 那 9 条（`Register`、`Heartbeat.Alive`、`SsoHeartBeat`、`HttpConn.0x6ff_501`、`0x9154_1`、`0xfd4_1`、`0xfe5_2`、`0xfe7_3`、`0xfe1_2`）。两个口径在这里互为旁证。
- 差别只在**核心能发的 80 条出站指令**上：其中 50 条官方名单里没有，`OFFICIAL_ENGINE_LIST` 会让它们**不带签名发出去**（原来照签）。零业务请求的会话里，这 50 条实际只碰到主动下线的 `StatusService.UnRegister`。
- 默认不变。要启用，在 `acidify.signer` 里加两行：

```json
"protocolVersion": "3.2.35-54395",
"signScope": "OFFICIAL_ENGINE_LIST"
```

回退就是删掉 `signScope`（或写回 `ALL_COMMANDS`）——它是纯配置，不写数据、不改凭据。

**这是实号实验**：换口径会改变服务端看到的签名分布，本轮没有在实号上验证过，也没有抓包证据说明官方 Linux 客户端真的不签那 50 条。

## 3 为什么它是"推断"而不是"复刻官方"

合并稿 §1.1 的推断是"名单就是引擎判定要不要签名的集合"，标注依据是名字出现在签名引擎内、顺序与已知白名单同源。C 分册把这层推断压得更紧了一步，方向是**收紧**：

| 事实 | 证据 |
| --- | --- |
| 名单乙在两个站点被建成 `std::unordered_set<std::string>` | 区间构造 `0x685c91b`、`0x6861df4` |
| 建完之后全模块只有 `_M_assign`×1、析构×1、插入链×1 组、`clear`×1 | `0x685d8f5`、`0x685d979`、`0x68e2f8e→0x68e2fbe`、`0x68e372a` |
| **没有任何"只查不插"的调用点**；`std::hash` 内核 `_ZSt11_Hash_bytes` 对这张集合只算过 1 次，且算在插入路径里 | 全 `.text` PLT 级统计 |
| 模块内唯一按字符串键做成员测试的是**有序**的 `std::set<std::string>`：`find` 仅 2 处，都是"遍历 `vector<string>` 逐个 find"的过滤循环 | `0x6ea33a0`、`0x6eb9054` |
| 名单甲（98 条）根本不建哈希集合：每条名字按三个偏移被引用（完整串 + 两个更短视图）填进栈表 | `[0x351fb20, 0x35217c0)` 内 0 次 `_Hashtable` 调用 |

结论：**这张名单在 54395 里只被填、不被查**。所以 `OFFICIAL_ENGINE_LIST` 的准确定义是"按官方引擎自己构造的名单推断出的口径"，不是"复刻了官方的判定逻辑"——那个判定点还没找到（要么在有序集合那两处，要么不在本模块）。`official-sign-list.json` 与预检输出里都写着这句话，请按这个口径读它。

两个顺带更正（合并稿 §6 已记录）：`0x68110f7..0x6ebe0e0` 不是"无 FDE"，而是**整段共用一条 FDE** `[0x68110d0, 0x6ebe0e0)`；自检 flag 也不是布尔，初值 `0xFFFFFFFF`，`dladdr` 失败或 `dli_fname` 为空时不写。

## 4 改不动的七条，为什么不做

| 差异 | 为什么不动 |
| --- | --- |
| 刷票（#2） | 需要在 NTLogin 信封里构造 `SsoNTLoginRefreshTicket` 并接服务端下发的 `next_refresh`/`expire`。`@acidify/core` 1.7.3 没有这个服务定义，也没有公开的封装能力；自己拼包等于在登录服务上做未经验证的实验 |
| o3 指令（#3） | 五条指令没有 proto，也没有"初始化签名安全组件"的约定。已知它们由官方 fekit 初始化时发出，而 NeoLuna 的签名器是裸 `dlopen` + 直调入口，没有初始化 |
| 登记包（#4） | `sendOnlinePacket` 在核心内写死；换成 `SsoInfoSync` 需要同时补齐 `SyncFlag`/`AppState`/`C2CSyncInfo` 等字段，只改指令名会让报文结构与服务端预期不符 |
| 心跳（#5） | 固定 10 s/270 s 在 `PacketContext`/`Alive` 里，抖动与 Interval 采纳都要改核心调度 |
| 签名器初始化（#6） | 自检 flag 的写法在官方模块内部；在外部构造"调用者位于 `wrapper.node` 内"的路径需要有效 wrapper 对象实例，可行性未验证，且没有已证的收益 |
| 逐包常量（#8） | osVer/trace/msgType/TLV/QUA 全在核心的 `GenerateDeviceInfo`/`GenerateTrace`/`SsoPacker` 里；NeoLuna 只把 `deviceName` 交给核心（真 Linux 客户端发主机名） |
| 被踢行为（#7） | NeoLuna 侧已经比 Acidify 原行为保守：进程收到下线就退出，不停心跳、不重登记、不自建重连 |

## 5 复核

```text
# 1) 名单与固定模块逐项一致（需要 binutils；只读文件，不加载模块）
python3 scripts/extract-engine-sign-list.py --module <wrapper.node> --check
#    期望：list A 98/98、list B 160/159、signed (union) 167、linux 策略 94/94

# 2) 编目服务的决定（离线，不联网）
node scripts/inspect-signing-profile.js --official-list

# 3) 配置与预检口径
node src/cli.js --check            # checks 里应出现 signing_policy_fingerprint、command_catalog；
                                   # 配了 OFFICIAL_ENGINE_LIST 时还会有 official_engine_list_scope
#    期望（本轮实测）：sign_scope=OFFICIAL_ENGINE_LIST、unknown_command_behavior=
#    UNSIGNED_UNLESS_IN_OFFICIAL_ENGINE_LIST、official_engine_list.applies_to_protocol=true、network_started=false

# 4) 会话留痕
node scripts/session-report.js --data <dataDir> --json   # signing.scope / protocol_version / profile / explicit_unsigned
node scripts/session-report.js --data <dataDir>          # 文本模式打 Signing 一行

# 5) 口径切换与回退（只改一个配置字段，先备份再改，离线预检，流水留痕）
node scripts/signing-scope.js enable --config <config>
node scripts/signing-scope.js status --config <config>
node scripts/signing-scope.js revert --config <config>

# 6) 回归
node --test --test-concurrency=1 test/*.test.js
```

## 6 未验证（不宣称）

| 项 | 状态 |
| --- | --- |
| 官方 Linux 客户端是否真的不签那 50 条 | **未验证**：名单是静态构造物，消费点没找到（§3），也没有抓包 |
| 名单里的 167 条是否等于官方客户端全部会发的指令 | 未验证：合并稿 §4 第 8 条（39038 未取全）与第 9 条（`0x9154_1` 之类由模板拼接的 Oidb 名）仍在 |
| `OFFICIAL_ENGINE_LIST` 在实号上的效果 | **未验证**：本轮没有登录，也没有用它跑过会话 |
| 刷票、o3 指令、登记包、心跳在服务端的实际影响 | 未验证：都需要抓包或官方客户端行为观测 |
| 自检 flag 那一位是否上行 | 未验证：只追到"置 bit3"，没追到报文 |
