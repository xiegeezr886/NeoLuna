# 签名服务接入与诊断（v0.4.0）

本轮补齐的是签名接口适配与故障定位。程序仍不提供签名算法，没有验证任何真实签名服务、QQ 登录或消息收发。所有 HTTP 测试仅访问测试自己启动的回环服务器。

## 从保存源码确认的差异

| 格式 | 请求 | 成功响应必需字段 | 版本依据 |
| --- | --- | --- | --- |
| `legacy` | `cmd, seq, src` | `version, value.sign/token/extra` | 响应声明必须匹配配置 |
| `signserver` | `cmd, seq, src` | `value.sign/token/extra` | 通常只有配置声明 |
| `lagrange-v2` | `command, seq, body, uin, guid, qua` | `code=0, value.sec_sign/sec_token/sec_extra` | 通常只有配置声明 |

三个格式的签名字节必须非空，所有字节字段必须是偶数长度十六进制。只要响应提供了 `version`，就要求与配置相同。`signserver` 不会作为 legacy 校验失败后的回退选项，必须显式选择。响应版本一致也只是服务自述，不是版本或签名有效性的独立证明。

保存的 `nimeng1299--SignServer/src/main.rs`（提交 `c0b515853d6f8de5b28c757d4cdccb8e145f8dc9`）只有 `POST /`，`RespBody` 只有 `value`。该快照没有提供版本探测或健康检查路由，因此诊断工具不会凭空请求 `/health` 或 `/appinfo`。这个服务实现依赖官方 `wrapper.node`；本轮仅使用其接口定义，没有编译、加载或执行它。

v2 请求结构及 QUA 规则来自保存的 Acidify 提交 `20b7f21d5854cb7fd56c2a0bbc14a2cdd0219f61`：`common/LagrangeUrlSignProvider.kt`、`internal/LagrangeClient.kt` 和 `acidify-docs/content/docs/yogurt/signing.mdx`。QUA 按 AppInfo 的平台和版本组成，例如 Linux `3.2.19-39038` 对应 `V1_LNX_NQ_3.2.19_39038_GW_B`。程序校验用户填写的 QUA，不自动猜选协议版本。

以上源码均位于 `research/2026-12-01/phase2/`。它们是版本固定的研究证据，不说明当前服务端仍支持这些版本。

## 独立配置

将根目录 `config.signer.example.json` 复制为 `config.signer.local.json`。它的内容等同于网关配置中的 `acidify` 对象，必要字段是 `appInfoPath` 和 `signer`；相对路径以配置文件所在目录为基准。无需填写 `account`、`reverseWs`、`dataDir` 或 OneBot token。若服务需要鉴权，在 signer 中填写 `tokenEnv` 并设置对应环境变量。

```powershell
node scripts/probe-signer.js --config config.signer.local.json
```

此命令使用实际固定核心进行离线预检，核查 AppInfo、版本声明、QUA、命令策略及核心文件指纹。构造核心对象之前先取消协程作用域，阻止其构造时启动连接任务。它不创建运行数据、不读取已有会话、不调用 signer，也不启动协议子进程。成功结果为 `OFFLINE_CHECK_PASSED`，不能表示签名服务可用。

如需实际请求，将服务认可的测试样本保存为 `data/signer-fixture.json`：

| 样本字段 | 要求 |
| --- | --- |
| `command` | 准确命令名，最长 256 个 ASCII 字符，仅字母、数字、下划线、点和连字符 |
| `seq` | JSON 整数，范围 -2147483648 至 2147483647 |
| `body` | 偶数长度十六进制，解码后最多 1 MiB |
| `uin` | v2 必填，正整数，推荐十进制字符串，不能超过 JS 安全整数范围 |
| `guid` | v2 必填，32 个十六进制字符，对应 16 字节 |

不提供可直接向未知服务发送的伪造登录包。用户提供的样本仅发往配置 URL；v2 样本账号和 GUID 不会被用于登录。本工具不验证样本是否真的是该命令的有效协议包。未知字段、非法 hex、越界数字在发请求前拒绝。

```powershell
node scripts/probe-signer.js --config config.signer.local.json --fixture data/signer-fixture.json --request
```

每次至多调用一次配置的完整 URL。请求超时覆盖响应正文读取，响应上限 64 KiB；任何重定向均拒绝，失败响应的流会被取消。没有公共服务回退、自动重试或自动版本探测。

`ok=true, result=CONTRACT_PASSED` 表示本次服务响应满足已配置格式。`version_evidence=CONFIGURATION_ONLY` 表示响应没有版本字段；`MATCHING_RESPONSE_DECLARATION` 表示响应声明与配置相同。两者的 `signature_validity` 都是 `NOT_TESTED`。返回的签名字节不会写入报告。报告另带 `signature_bytes` / `token_bytes` / `extra_bytes` 三个长度与 `signer_context` 判读：固定模块在裸 `dlopen` 下不建签名上下文，`token`/`extra` 为空属正常；非空会标成 `UNEXPECTED_TOKEN_OR_EXTRA`，意思是有东西填充了上下文，先查清再用。依据见 [本机签名服务](local-signer.md#签名响应里的三个长度)。

## 命令策略

固定核心的 Linux 清单有 94 条、Mac 清单有 432 条，去重并集为 432 条。`CommandWhitelist` 在这里指**需要签名**的命令，不是可豁免命令。

配置加载时从 AppInfo 派生平台，不能在 signer 配置中手动覆盖。需签名清单中的命令不允许放入 `unsignedCommands`；其他命令仍默认请求签名，仅用户显式填写、逐条核查过的命令或显式选择的 profile 允许不签名。无法识别平台时使用保守并集，这不代表已验证该平台。

空豁免清单仍可能阻断实际登录：某些按固定核心策略不需签名的命令可能被签名服务拒绝。可显式选用 `unsignedProfile: "linux-39038-basic"` 或 `"linux-46494-basic"`，获得绑定完整 AppInfo 的 9 条有限豁免；说明和命令证据见 `signing-profiles.md`。工具不会将报错命令自动加入豁免表。这些 profile 只经过源码与安装包核对，仍未验证实际登录。

离线预检核对 `@acidify/core` 版本、完整分发文件 SHA-256 和嵌入的两份命令数组，防止固定策略与实际依赖漂移。来源与原许可文本保存在 `docs/licenses/`；这项核对不等于对依赖完成安全审计。

## 诊断结果

| 结果或错误码 | 含义与处理方向 |
| --- | --- |
| `PROBE_ARGUMENTS_INVALID` | CLI 参数不合法，运行 `--help` 查看用法 |
| `PROBE_CONFIG_INVALID` | 配置/AppInfo 文件、字段、token、协议身份或签名策略不满足要求 |
| `PROBE_FIXTURE_REQUIRED` / `PROBE_FIXTURE_INVALID` | 显式请求缺少有效样本；没有调用服务 |
| `PROBE_PREFLIGHT_FAILED` | 实际核心构造、依赖版本/指纹或公开 API 核查失败 |
| `SKIPPED_UNSIGNED_COMMAND` | 样本命令在显式豁免表中；没有调用服务，不能当作服务检查成功 |
| `SIGNER_VERSION_MISSING` | legacy 响应缺少版本；先核对服务源码/文档，确认是否应显式使用 signserver 格式 |
| `SIGNER_VERSION_MISMATCH` | 响应版本声明与 AppInfo/配置不一致，停止接入并核查 |
| `SIGNER_TIMEOUT` / `SIGNER_NETWORK_ERROR` | 请求或正文读取超时，或连接/TLS/传输失败 |
| `SIGNER_HTTP_ERROR` / `SIGNER_REDIRECT` | HTTP 非成功响应，或服务要求重定向；检查完整 URL 和服务鉴权 |
| `SIGNER_REJECTED` | 服务返回非成功业务码；不把该命令自动标记为无需签名 |
| `SIGNER_INVALID_RESPONSE` / `SIGNER_INVALID_HEX` | 响应 JSON 结构或字节字段不符合所选格式 |
| `SIGNER_EMPTY_SIGNATURE` / `SIGNER_RESPONSE_TOO_LARGE` | 签名为空，或响应超过限制 |
| `SIGNER_INVALID_REQUEST` | 请求命令、序号、正文、GUID 等无效 |
| `SIGNER_FAILED` | 无法归类的签名内部失败，仍停止协议子进程 |

CLI 成功退出码为 0，失败或跳过请求为 1。错误输出不会回显 URL、token、响应内容或解析器中的私密输入片段。

真实协议运行时，同一 HTTP 校验实现负责签名。失败会先同步写入固定错误码，再以 70 退出协议子进程；错误不会被抛回 Acidify 的捕获后继续发包分支。网关通过 `get_status.neoluna.signer_failure` 和 `last_failure` 暴露原因；在途动作仍返回 `OUTCOME_UNKNOWN`，不自动重发。
