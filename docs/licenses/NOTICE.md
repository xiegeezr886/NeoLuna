# Acidify 来源声明

`src/backends/signing-policy.json` 中的 Linux、Mac 命令数组由 `@acidify/core` 1.7.3 分发文件中的 `CommandWhitelist` 提取，并逐项核对了保存的上游源码。

- 上游项目：LagrangeDev/acidify，版权归原项目贡献者。
- 源码提交：`20b7f21d5854cb7fd56c2a0bbc14a2cdd0219f61`。
- 原文件：`acidify-core/src/commonMain/kotlin/org/ntqqrev/acidify/common/CommandWhitelist.kt`。
- 来源 URL：`https://github.com/LagrangeDev/acidify/blob/20b7f21d5854cb7fd56c2a0bbc14a2cdd0219f61/acidify-core/src/commonMain/kotlin/org/ntqqrev/acidify/common/CommandWhitelist.kt`。
- 上游包声明许可：`GPL-3.0-only`。随附原许可文本 `acidify-GPL-3.0.txt`。
- 本地变更：只将命令数组转为 JSON，附加核心版本、文件哈希和来源信息；未修改命令名称。

对应分发文件 SHA-256：`7e940fc47620459e44aa037f3847620a43625eb89c0cdc53c9e71bacaf2bf1de`。

这些数据说明固定版本的命令策略，不代表已经完成 Acidify 的全部行为审计或验证 QQ 服务端兼容性。

v0.4.0 的 `src/backends/command-catalog.json` 进一步整理了同一提交的 18 个服务定义、16 个不同命令、11 处调用流程证据，以及固定包的两套 Linux AppInfo。命令名和协议身份数值来自原项目；用途说明与有限 profile 的组合规则由 NeoLuna 编写。每条服务及流程证据附有原文件相对路径、行号和 SHA-256，适用同一原项目来源声明和许可文本。

test/fixtures/acidify-source/ 仅随附上列固定提交中测试按 SHA-256 核对的 Kotlin 原文件，保留原始字节，用作离线来源验证。该目录同样适用随附的 GPL-3.0-only 许可。
