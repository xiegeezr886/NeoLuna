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

## 独立签名服务

`signer/native.c` 的原生调用方式基于 `nimeng1299/SignServer` 的 `src/sign.c` 和 `symbols.c`，提交 `c0b515853d6f8de5b28c757d4cdccb8e145f8dc9`，Copyright (C) 2025 Moew72，AGPL-3.0。原许可见 `signer/LICENSE`，相关源码标注 `AGPL-3.0-only`。

修改包括固定模块哈希校验、函数可执行段核对、输入输出边界及加载错误处理；HTTP 服务、鉴权、调用超时和 readiness 由本项目新增。上游保存在 `research/2026-12-01/phase2/nimeng1299--SignServer/`。

原版 QQ 组件、QEMU、Debian 镜像与依赖在 `data/signer-env/`，没有赋予它们 AGPL 许可。QEMU 随包许可在 `tools/ucrt64/share/licenses/`；QQ 组件仍遵循原始权利条款。来源和哈希见 `docs/local-signer.md`。
