# v0.12.0 验证记录

版本：`0.12.0`（`package.json` / `desktop/package.json` / `data/console-ui/package.json` 三处同步）。技术路线：[v5](../../risk-control-route-v5.md)。

这一版只做一件事：**把 NeoLuna 自己发出去的 HTTP 请求，改成真实客户端会发出的样子**，并顺带把接口面梳理清楚。协议侧（41 个动作）没有动——那些走的是 `@acidify/core` 的 NTQQ 二进制协议，形态由核心与本地签名决定。

## 1. 接口面盘点

`pnpm list:actions` 的 46 个动作，按底层传输分类：

| 传输 | 数量 | 动作 |
| --- | --- | --- |
| `@acidify/core` 协议方法（OIDB / 服务） | **41** | 群资料、成员、禁言、踢人、公告、精华、群文件（9 个）、好友、戳一戳、资料点赞、申请处理 …… |
| NeoLuna 自己发 HTTP（Qzone） | **5** | `get_qzone_msg_list`、`send_qzone_msg`、`delete_qzone_msg`、`comment_qzone`、`like_qzone` |
| 图片下载（CDN） | 2 个动作间接使用 | `get_image` / `get_media_url` 拿到 URL 后由 `media.js` 下载 |

**结论**：自造 HTTP 只有两处——Qzone 与图片下载。其余 41 个动作没有"请求形态"可调，它们的可见性由核心的协议实现与签名上下文决定。

## 2. 改了什么

### 2.1 Qzone 改走 PC 网页 CGI

| 项 | 之前 | 现在 |
| --- | --- | --- |
| 首选域名 | `h5.qzone.qq.com`（手机 H5 接口） | **`user.qzone.qq.com`**（PC 网页 CGU，`/proxy/domain/taotao.qzone.qq.com/cgi-bin/…`） |
| 请求头 | `Cookie`、`Referer`、`Content-Type` | 加 `User-Agent`（Chrome 131 / Win64）、`Accept`、`Accept-Language: zh-CN`、`Origin`、`Sec-Fetch-Site: same-origin`、`Sec-Fetch-Mode: cors`、`Sec-Fetch-Dest: empty`；`Content-Type` 仅 POST 携带 |
| 回退 | `-10000` 时 h5 → user | 反过来：user → h5（`taotao.qq.com` 路由） |

理由：真实用户在 PC 上就是在浏览器里发空间，所以"Web + PSKey + `g_tk`"这条路径本身不异常；异常的是原来那条请求 **没有 UA、走手机 H5 域名、TLS 指纹是 Node**。改完之后至少与"某人在 PC 浏览器里发说说"同形。

### 2.2 图片下载共用同一个 UA

`src/media.js` 原来是裸 `fetch`，没有任何请求头。现在与 Qzone 共用 `src/util.js` 的 `BROWSER_UA` 常量，并带上 `Accept: image/avif,image/webp,image/*,*/*;q=0.8`。

CDN 本来不校验 UA，这一条是为了**同一个进程不要一条路径像浏览器、另一条像脚本**。

### 2.3 私有网络允许明文 `ws`（接 AstrBot 时暴露的）

`src/config.js` 的 `endpoint()` 原来只把 `127.0.0.1/localhost` 当本地，`ws://172.21.224.1:6199`（WSL → 宿主）会被 `Remote endpoints require TLS` 拒绝。现在：

```text
ok   ws://172.21.224.1:6199/...   ok   ws://192.168.1.5:6700/
ok   ws://10.0.0.2:6700/          deny ws://example.com:6700/
deny ws://203.0.113.9:6700/
```

规则：回环 + RFC1918（`10/8`、`172.16/12`、`192.168/16`、`169.254/16`）放行明文；**公网域名与公网 IP 仍强制 TLS**。域名一律按远程处理（DNS 可能解析到任何地方）。

### 2.4 顺带修掉一个测试自身的 bug

`test/desktop.test.js` 的目录遍历在递归里已经切过路径前缀，外层又切一次，导致嵌套文件全变成空字符串——"没有未登记的 vendored 文件"这条断言一直在空列表上通过。改成先收集绝对路径、只在最外层切一次，修完后它真的开始检查（13 个已登记文件逐字节核对）。

## 3. 验证

```text
pnpm test                              311 / 311 pass
test/qzone.test.js                     7 / 7 pass
  · 首选 origin = https://user.qzone.qq.com
  · User-Agent 匹配 /Mozilla\/5\.0 .*Chrome\//
  · Sec-Fetch-Site: same-origin, Origin 正确
  · -10000 回退到 h5，两条路由都失败时报告 (user code …; h5 code …)
test/media.test.js                     5 / 5 pass
test/desktop.test.js                   4 / 4 pass
```

六个归档：

```text
Verified: win-x64 / darwin-arm64 / darwin-x64 / linux-arm64 / linux-x64 / android-arm64
Passed: win-x64,  v24.23.0, SQLite 3.54.1     ← Windows 原生
Passed: linux-x64, v24.23.0, SQLite 3.54.1    ← WSL2 的 Linux 里
```

`SHA256SUMS.txt`：

```text
11589427a9780b647bd6b81d2730d784d8cf1c9ea80527a2d401fa543a7791e2  NeoLuna-v0.12.0-android-arm64.tar.gz
1991bb9cb45d3708a92a44988f79d493f53602613ab24ceefe5072095a29df81  NeoLuna-v0.12.0-darwin-arm64.tar.gz
2e613a69d91c3aec01a58cf585cc1ae0ef8f548d6c6a7da3336f208b1db6f348  NeoLuna-v0.12.0-darwin-x64.tar.gz
ae4e5f3d8b3e170f464ddc082cd19be4856eaa6d001033c225fc239a619f5045  NeoLuna-v0.12.0-linux-arm64.tar.gz
97564d2d4544ea3884a7e255cd52633247f02051b3da9d85d964f88b109c6d4f  NeoLuna-v0.12.0-linux-x64.tar.gz
c8751c6ed62aeded7fdd29f9784299abdf1444c3c4fd8aed9a688ac1278d7818  NeoLuna-v0.12.0-win-x64.zip
```

## 4. 未验证（不宣称）

| 项 | 状态 |
| --- | --- |
| Qzone 真实发布/删除/评论 | **未验证**——改动只在单元测试里被检验过，没有在实号上发过说说 |
| 新请求头能否被服务端接受 | 未验证；`Sec-Fetch-*` 对 CGI 是冗余头，风险低但未实测 |
| darwin / linux-arm64 / android 归档实跑 | 未验证（只有结构检查） |
| 续期链路、验证挑战、设备级判定 | 仍按 [v5](../../risk-control-route-v5.md) 的口径：未拿到长周期样本 |
| 图片下载的新 UA | 未在真实 CDN 上复测 |

## 5. 与 0.11.0 的关系

0.11.0 是"装到别的机器上要几步"，0.12.0 是"发出去的请求像不像人"。两者都不改变协议身份与风控上限：核心与签名仍是第 5、6 层，本地改不动。

## 6. 桌面控制台（同一版本里的另一项工作）

与请求形态无关，随这一版一起进来：`desktop/`（Tauri 2 + Vue 3，界面和托盘直接使用 Axolotl Launcher 的源码），见[桌面控制台](../../desktop-console.md)。原始输出在 [desktop-console.txt](desktop-console.txt)。

> 追记（0.13.0 时补）：桌面端当时只在本机运行，没有进仓库，也没有随 0.12.0 发布。它正式入库并随 0.13.0 发布，记录见 [v0.13.0](../v0.13.0/README.md)。

```text
cargo test（desktop/src-tauri）            21 / 21 pass
pnpm check:desktop  发布版 exe             10 / 10 ok（内嵌控制台、托盘、二维码窗口、自己启动控制台服务）
pnpm check:desktop  调试版 exe             10 / 10 ok
实机（WSL2 里的真实控制台服务）            主窗口即真实控制台；关闭/最小化进托盘；再启动只找回窗口；/api/desktop listening
二维码窗口与铃声（合成二维码夹具）          置顶无边框；三个状态显示正确；出现时响铃，设备确认 30 秒后再响
```

**未验证**：真实的登录二维码或设备确认二维码还没有在桌面端的窗口里出现过——WSL2 里的网关在 14:38:33 被踢下线后没有再登录。该次会话（84 分钟、零请求、环境自洽）的记录见 [实机验证记录 2026-12-05](live-2026-12-05-wsl.md)，它对 v5 的意义见 [技术路线 v6](../../risk-control-route-v6.md)。
