# NeoLuna

NeoLuna 是外置 OneBot v11 网关原型，使用反向 WebSocket 连接机器人应用。协议适配器运行在独立进程，消息与事件保存在网关自己的 SQLite 数据库中。网关不注入已安装的 QQ，不读取其本地聊天数据库。

本地网页控制台：运行 `pnpm console`，打开 <http://127.0.0.1:6712/>，可查看消息流量、筛选事件、搜索动作模板及检查本机连接。指定账号与端口的方法见[控制台使用说明](docs/web-console.md)。

## 离线运行

需要 Node.js 24 或以上版本和 pnpm。在仓库根目录运行：

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm demo
pnpm test
```

演示会启动一个本地 OneBot 应用，模拟收发、查询消息并退出；不连接 QQ。要将自己的 OneBot 应用连接到模拟后端，可以参考 `config.mock.json` 中的反向 WebSocket 地址。示例里的 token 仅用于本机模拟。

## 接口与测试范围

- 基础动作包括状态、登录信息、好友和群列表、消息收发与撤回。`get_msg` 按网关分配的消息编号查询本地已保存记录，不会同步登录前的历史。
- 群管理、申请处理、公告、群文件、精华消息、表情回应及实验性 QQ 空间功能见 [动作说明](docs/feature-actions.md)。用 `pnpm list:actions` 可以查看扩展动作及参数。
- `examples/custom-actions.mjs` 展示如何注册可信本地脚本。`docs/runtime-failures.md` 说明离线、超时和发送结果未知时的处理。

开发环境用普通 QQ 测试账号验证过登录、OneBot 身份查询及一条私聊接收。其余功能的离线测试与实号验收应分别看待。仓库中没有实号数据、第三方 QQ 二进制文件或本机签名服务。

2026-12-02 增加账号互斥、设备信息提前保存、登录与离线冷却、统一业务限额和重复发送拦截，以及票据年龄、心跳错误码和重连诊断。针对约 2.5 小时、6 小时下线且手机 QQ 出现安全提示的反馈，新增的实验性 A1 续期默认关闭；这些改动尚未验证能消除安全验证或保证长期在线。技术路线与参数见[个人号稳定性说明](docs/personal-account-stability.md)，测试结果见[会话维护验证](docs/verification/session-maintenance/README.md)。

## 运行配置

模拟模式开箱可用。真实后端配置需要自己的账号、相匹配的 AppInfo，以及有权使用的外部签名接口；见 `config.acidify.example.json`。将示例复制为 `config.local.json` 并在本机填写，凭据通过所配置的环境变量传入。只想检查配置时执行：

```sh
node scripts/live-test.js --config config.local.json --check
```

该命令不启动登录。只读实号测试入口及可选参数见 `node scripts/live-test.js --help`。不要将运行生成的 `data/`、二维码、数据库或本地配置提交到仓库。

## 依赖与来源

运行时依赖与完整性校验保存在 `pnpm-lock.yaml`。测试所用的少量上游 Kotlin 源码按固定提交和哈希保存，来源及第三方许可见 [NOTICE](docs/licenses/NOTICE.md)。
