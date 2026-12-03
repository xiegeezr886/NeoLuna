# 独立签名环境验证

日期：2026-12-02，Asia/Shanghai。Node 24.22.3，固定 `@acidify/core` 1.7.3、`ws` 8.23.1。

## 证据文件

- `node-tests.txt`：本轮完整 Node 测试输出。
- `login-diagnostics-tests.txt`：错误分类及真实工作进程配合替代核心的 16 项检查输出。
- `signer-contract.json`：冷启动后的本地实际签名契约检查，仅保留字节长度，不含签名内容。
- `module.json`：包内来源路径、原包 SHA-512、原生模块和依赖 SHA-256。
- `msys2-packages.json`：累计便携运行依赖名称、下载地址、长度和 SHA-256；不含凭据。

## 已观察结果

完整 Node 回归：139 项通过，0 失败。最新完整输出保存在 `node-tests.txt`，不是将不同轮次的测试数量相加。

Python 签名服务在 Windows 与 Debian VM 中均通过 9 项测试。VM 内使用 GCC 编译 C 桥，启用 `-Wall -Wextra -Werror`，退出码 0。安装后以 `neoluna-sign` 用户执行带鉴权 readiness，输出 `SIGNER_READY`。

本机独立 VM 正常关机并重新启动，SSH 使用已保存主机密钥重新认证，隧道恢复。冷启动后再次调用真实原生签名入口，返回 32 字节签名；请求样本是本地合成数据，不送至 QQ。

实际检查 systemd 服务为 `active/running`，`NoNewPrivileges=yes`、`ProtectSystem=strict`、`ProtectHome=yes`、`Restart=no`、`MemoryMax=536870912`，网络仅允许 loopback。宿主 SSH、QMP、签名转发均监听 `127.0.0.1`。

早期尝试中，一次仅报告 `LOGIN_FAILED`，另一次明确为 `QR_EXPIRED`。2026-12-02 后续实测中，当前会话报告以下结果（节选自本机只读观察器）：

```jsonl
{"type":"backend_state","state":"online"}
{"type":"account_verified","account":"[ACCOUNT]","message_delivery_tested":false}
{"type":"status","online":true,"good":true,"protocol_connection_observed":false}
```

OneBot v11 的 `get_login_info` 返回预期账号，后续心跳在线。上面的心跳反映协议后端的登录状态；没有单独探测底层 TCP。核验期间未发送测试消息或执行管理操作。

2026-12-02 12:04:57（北京时间，OneBot 事件时间），观察器收到 1 条私聊事件：`message_id=1`，含 1 个消息段。对当前账号的 SQLite 做只读查询，消息与待发事件的编号一致，事件已标记完成 WebSocket 写入。报告不含发送者或正文，未自动回发。

## 不代表的结论

本次实号结果验证了登录、自身身份查询和私聊接收。消息发送、群消息及群操作、空间功能仍待分别验收；本地签名契约也不证明所有 QQ 命令都会接受签名。离线测试里的账号、消息和操作对象均为测试数据。

`data/signer-env/signer.tar`、SSH 私钥、token、账号数据库与二维码不属于这些验证资料，不应复制进此目录。
