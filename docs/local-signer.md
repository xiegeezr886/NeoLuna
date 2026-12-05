# 本地独立签名环境

截至 2026-12-02，环境已经运行。网关和协议子进程运行在 Windows，签名服务运行在便携 QEMU 的 Debian 12 VM 中。未安装 WSL、未改宿主系统组件、未修改现有 QQ 客户端或读取其会话。

```mermaid
flowchart LR
  O[OneBot v11 应用] <--> N[NeoLuna 网关]
  N <-->|IPC| P[独立协议进程]
  P <-->|账号自身会话| Q[QQ 服务端]
  P --> T[宿主回环 18081]
  T -->|SSH 转发| S[VM 回环 8080 签名服务]
  S --> M[官方模块副本]
```

签名是以命令名、序号、包正文为输入生成的逐包校验数据，不是需要用户申请的固定字符串。**本方案仍依赖原版官方库副本，并非完全独立实现的签名算法。** 库加载到 VM 内自己的 Python/C 服务进程中，没有附加 QQ 进程、修改代码页或向客户端注入代码。

## 组件与运行边界

| 组件 | 本机路径 / 配置 |
| --- | --- |
| 便携 QEMU | `data/signer-env/tools/ucrt64/bin/`，实测版本 11.1.3 |
| VM | Debian 12 amd64，2 GB RAM、2 vCPU、12 GB overlay |
| 加速 | 本机使用 WHPX；启动脚本也接受 `-Acceleration tcg` |
| VM 文件 | `data/signer-env/vm/disk.qcow2`、`seed.iso`；seed 以只读 virtio 磁盘挂载 |
| SSH / QMP | 宿主回环 `22222` / `22990`；控制脚本核对 VM 名称 |
| 签名服务 | `/opt/neoluna-signer`，`neoluna-signer.service`，独立 `neoluna-sign` 用户 |
| 接口 | VM `127.0.0.1:8080`，经 SSH 转发为宿主 `127.0.0.1:18081` |
| 协议 | `legacy`；签名服务按 `module.json` 选构建，目前支持 `3.2.19-39038` 与 `3.2.35-54395` |

VM 无宿主共享目录。systemd 设置 `NoNewPrivileges`、只读系统目录、隔离临时目录和设备、512 MB 内存限制，并将服务网络限制为 localhost。VM 本身仍有 NAT 网络用于包管理，不是整台 VM 断网。这个 NAT 是 QEMU 的用户态网络：虚拟机发出的 TCP 在 QEMU 内被终结，再由 Windows 宿主的协议栈重新发起，所以把协议进程搬进这台 VM 并不会改变 QQ 看到的 TCP 指纹（[技术路线 v5](risk-control-route-v5.md) §4）。SSH 仅密钥认证，后续连接严格匹配已保存主机密钥。

HTTP 接口和 health 均需 Bearer token。加载前校验三个原生文件硬编码 SHA-256、版本以及函数偏移所在可执行段；签名调用有 4 秒 OS alarm。崩溃或超时不会生成伪造成功结果，服务配置 `Restart=no`。

## 来源与哈希

调用方式依据保存的 `nimeng1299/SignServer`，提交 `c0b515853d6f8de5b28c757d4cdccb8e145f8dc9`。入口偏移是**每个构建各自的属性**，写死在本项目的 `signer/server.py` 里并随 `module.json` 校验：`3.2.19-39038` 为 `0x5ADE220`，`3.2.35-54395` 为 `0x6856284`。来源和 AGPL-3.0 文本保留于 `signer/native.c`、`signer/LICENSE`。HTTP 层、输入校验、鉴权、就绪检查由本项目编写。

原版包为 `linuxqq_3.2.19-39038_amd64.deb`。腾讯旧地址返回 404，取回存档包并核对历史 AUR 打包记录 SHA-512 完全一致：

```text
原腾讯地址：https://dldir1.qq.com/qqfile/qq/QQNT/c773cdf7/linuxqq_3.2.19-39038_amd64.deb
存档：https://aur-repo.taotieren.com/atzlinux/pool/non-free/l/linuxqq/linuxqq_3.2.19-39038_amd64.deb
历史记录：https://github.com/Misaka13514-AUR/repo/commit/a2eb4e7916714c47e77e38bfe7ee76f8ad43787e
SHA-512：49175b7a0197cb5730962bd8e0c77e7a84bb5a546f6780322f9278600700ba0a625544dd0704ad579bcfdf5bd934eaef7d69c2998d0c7ff481477db44c50aca5
```

只提取 `./opt/QQ/resources/app/` 同目录下的以下文件；包内还有其他目录的 `libbugly.so`，不能混用。

| 文件 | SHA-256 |
| --- | --- |
| `wrapper.node` | `129a5f92575a3ca86e00e03359df48abb40357234f67813bf5cfb1113022068b` |
| `libbugly.so` | `b4c78ae60326e7c68b9f026d5c43a8db1ad19ab4069a11a3468a498b9ee8599d` |
| `libcrbase.so` | `5c4ef5b297291301eb40c4ae48d31083830132b146bac3c21a68e080ec71fc8e` |

### 第二个构建：3.2.35-54395

2026-12-03 增加对新版官方 Linux 客户端的支持，以应对旧构建可能落后于服务端支持期的问题。

```text
来源：QQ_3.2.35_261103_x86_64_01.rpm（用户提供的官方 RPM）
SHA-512：eee9a1b85f4fefbf32afac2a8cdf583d6a62c3e441ae70bb7d4879913fb810fa8abed1a92836009104eb3c0fd6d827bc2da927f62efd8a0d0c190ca51bc5d45c
包内身份：resources/app/package.json → version 3.2.35-54395、buildVersion 54395、platform linux、appid.linux 537391511
```

| 文件 | SHA-256 | 说明 |
| --- | --- | --- |
| `wrapper.node` | `dc5209e20002735e31a20c9cded0a807d1db4779277dec66c9221ea28a870328` | 152,431,496 字节，ELF64 |
| `libbugly.so` | 与 39038 相同 | 新包内两个依赖的字节未变 |
| `libcrbase.so` | 与 39038 相同 | 同上 |

**入口偏移 `0x6856284` 的确定方式**（不是猜的，也不是运行时扫描的）：

1. 该函数被控制流平坦化混淆，每次编译都会重新随机化其中的立即数，所以按字节匹配整段会失败（实测 32 字节窗口 0 命中）。
2. 先按"参数保存序列"缩小范围：`mov rbx,r8` / `mov [rsp+0x18],ecx` / `mov r14d,edx` / `mov rbp,rsi` / `mov [rsp+0x88],rdi`，与旧构建 `0x5ADE220` 处的五参数序言逐条对应，只是栈帧从 `0x188` 变为 `0x178`。
3. 再用**语义签名**确认：签名结果缓冲区布局 `out+0xff`、`out+0x1ff`、`out+0x2ff` 在两个构建中出现次数完全相同（5 / 1 / 1），偏移量级也一致。混淆不会重排这三个固定偏移，这是比字节匹配更可靠的同一性证据。
4. 新模块的 `.text` 段文件偏移与虚拟地址相差 `0x1000`，函数起始文件偏移 `0x6855284` 对应虚拟地址 `0x6856284`，与 `native.c` 的 `PT_LOAD` 判定一致。

**静态核对之后还做了一次运行验证。** 在隔离 Debian VM 里用同一个桥（`libneoluna-sign.so` 的偏移由参数传入）分别加载两个构建，对同一输入 `wtlogin.trans_emp / seq=1 / body=01020304` 调用：

| 构建 | 入口 | 返回 | 签名长度 |
| --- | --- | --- | --- |
| `3.2.19-39038` | `0x5ADE220` | `code=0` | 32 字节，`c1c7d59b…` |
| `3.2.35-54395` | `0x6856284` | `code=0` | **48 字节**，`bd74e6fa…` |

两个构建都能正常返回、不崩溃、长度字节有效，说明偏移正确。更关键的是**同一输入的签名长度不同（32 → 48 字节）**：签名形态随构建变化，用旧模块给声明为新版的会话签名会产出服务端不接受的形态。这就是"构建、AppInfo、签名模块三者必须一起换"的直接证据。

**2026-12-03 已用实号验证到"服务端接受"这一步**：账号 [ACCOUNT] 以该身份完成扫码登录并上线，服务端没有拒绝登录与初始化阶段的签名。`signature_validity` 因此从 `NOT_VERIFIED_WITH_QQ` 收紧为"登录与初始化命令已被接受，其余命令未逐条验证"——**这仍不等于所有命令的签名都有效**，也没有验证长期在线。记录见 [v0.8.0 验证](verification/v0.8.0/README.md)。

### 提取与切换

```powershell
# 从任何一个受支持的包重新提取（Debian 由脚本内解析，RPM 走 libarchive 的 tar）
python scripts/extract-signer-module.py --package QQ_3.2.35_261103_x86_64_01.rpm --version 3.2.35-54395
python scripts/package-signer.py --version 3.2.35-54395
```

模块目录按构建分开：`data/signer-env/module-3.2.19-39038/`、`data/signer-env/module-3.2.35-54395/`。打包脚本只收入被选中的那一个；签名服务按 `module.json` 的 `version` 选择固定的 profile，未知版本直接拒绝启动。切换构建时，网关侧的 `appInfoPath`、`signer.protocolVersion` 与 `unsignedProfile` 必须一起改，三者不一致会在预检阶段报错。

Debian 基础镜像及核对值：

```text
https://cloud.debian.org/images/cloud/bookworm/20261130-2678/debian-12-genericcloud-amd64-20261130-2678.qcow2
SHA-512：2fc43c1c977c4e1d81aef0789b410e3d2b663aec32bc6b9340e102669b822311608aa93aa5fb9d98b585902134fb850a09e5aeaadfaf43be271d462b938c9397
```

QEMU/DLL 来自 MSYS2 UCRT64。清华镜像包数据库与 MSYS2 主站数据库哈希一致，包逐项验证 SHA-256。累计清单在 `data/signer-env/package-lock.json`，验证目录保留副本。PE 静态扫描和实际启动均通过，包括运行时动态加载的 SDL3。

VM 中 HTTPS 包源证书验证失败，改用 Debian 官方 HTTP 包源，InRelease 签名及包哈希校验保持开启。没有关闭 TLS 校验、导入未知 CA 或允许未认证包。`bootstrap.sh` 保存实际依赖安装步骤；APT 依赖未逐版本锁定，不宣称重建逐字节一致。

## 启动和维护

已部署环境可运行：

```powershell
& ./scripts/start-signer-vm.ps1
& ./scripts/start-signer-tunnel.ps1
node scripts/check-local-signer.js --sample
```

隧道启动前最多等待 180 秒 SSH 就绪，仍核对已保存主机密钥。端口被其他进程占用时退出。`start-qq-test.ps1 -Live` 串起上述入口再开始登录。

修改源码或切换构建后运行 `python scripts/package-signer.py --version <版本>` 重建 `data/signer-env/signer.tar`，并把所选版本写入 `data/signer-env/active-module.json`——本机签名检查据此决定期望身份，不需要手工再填一次。打包器检查版本、模块、依赖哈希和 token，只收入指定 13 个文件，不混入 staging 旧文件。归档包含本机 token 和官方组件，只在本机部署，不作公开发布包。

停止账号测试后，用专用 SSH 密钥和 known_hosts 将归档上传到 `/home/neoluna/signer.tar`，解包到 `/home/neoluna/signer`，运行 `sh /home/neoluna/signer/install.sh`。首次建立 VM 依赖时按 `signer/bootstrap.sh` 执行。安装先运行 9 项测试、编译 C 桥，再安装服务并以服务用户执行带鉴权 readiness，检查通过后才报告 `SIGNER_READY`。

宿主凭据是 `data/signer-env/signer.token` 和 `vm/id_ed25519`；VM token 为 `/etc/neoluna-signer.token`，服务用户拥有，0400。源码与报告不含凭据值。Windows 上实际访问权限依赖用户目录 ACL。

## 验证边界

已实测本地原生签名、鉴权、冷启动和 QQ 二维码返回。诊断输出的 `qq_login=NOT_STARTED` 仅表示该诊断命令本身不登录 QQ。`signature_validity=NOT_VERIFIED_WITH_QQ` 保留；32 字节签名或二维码都不能证明所有命令被 QQ 接受。

### 签名响应里的三个长度

`probe-signer.js --request` 的 `CONTRACT_PASSED` 现在带三个字节数：`signature_bytes`、`token_bytes`、`extra_bytes`，以及一个 `signer_context` 判读。

依据是第四轮静态分析：固定模块的 token 引擎读的是两个惰性单例的字段（`+0x60`、`+0x70/+0x90/+0xb0/+0xc0/+0xf8`），构造时只建空结构。裸 `dlopen` 加载模块、直接调用签名入口的进程里没有填充者，所以 **`token` 与 `extra` 为空是结构性的，不是签名器故障，也不是配置错误**。同一轮还查明入口里的调用方自检把三态写进 `.data`（初值 `0xFFFFFFFF`，`dladdr` 失败或 `dli_fname` 为空时不写）：本地签名器的调用者不在 `wrapper.node` 内，因此落 `1`。

于是：

| 输出 | 含义 |
| --- | --- |
| `signature_bytes: 48` | 固定构建的签名字节数 |
| `token_bytes: 0`、`extra_bytes: 0`、`signer_context: NO_CONTEXT_EXPECTED_FOR_PINNED_MODULE` | 与静态结论一致，正常 |
| `token_bytes` 或 `extra_bytes` 非 0、`signer_context: UNEXPECTED_TOKEN_OR_EXTRA` | 有东西填上了签名上下文；在信任它之前先查清是谁填的、填了什么 |

报告只记录长度，不记录 token/extra 的内容。证据与偏移见[第四轮静态分析的落点](round4-conformance.md) §1 第 6 条。

登录和业务功能状态见 [真实测试说明](live-testing.md)。闭源组件没有做完整行为审计；哈希只证明与指定发行包字节一致。
