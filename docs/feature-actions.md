# 功能动作与脚本

NeoLuna 0.7.0。以下实现已经过本地适配器、数据库、替代核心子进程和 OneBot WebSocket 测试，尚未通过真实 QQ 账号验收。运行仍需要匹配的 AppInfo 和经过核查的签名服务；新增功能未扩大签名豁免清单。

`acidify.risk` 可以把 QQ 空间全部动作、群文件上传与变更、群公告、精华列为敏感面：开启该层且 `allowSensitive` 为 `false` 时，这些请求在进入协议核心前返回 `SENSITIVE_ACTION_BLOCKED`（retcode 1405）。0.6.0 到 0.9.0 这是默认行为；**0.10.0 起该层默认关闭**，这些动作不再被本地拦截。这不是接口缺失，而是可选的本地策略；原因与恢复代价见 [个人号协议路线的风控面复核与调整](risk-control-route.md)。

消息封装使用 OneBot v11 的 `action`、`params`、`echo`，响应保持 `status/retcode/data/echo`。群公告、群文件、精华、回应、QQ 空间属于扩展动作，参数和返回值不承诺与所有其他框架一致。

离线查看 46 个功能动作的必填参数、默认值和底层方法：

```powershell
pnpm list:actions
```

已连接的应用可以调用 `neoluna_get_actions` 和 `neoluna_get_capabilities`。基本消息、好友/群/成员列表、状态、版本、`get_msg` 沿用 README 中的接口；上述 46 个动作是额外功能。

## 消息与媒体

`send_private_msg`、`send_group_msg`、`send_msg` 支持以下发送段：

| 段 | `data` | 限制 |
| --- | --- | --- |
| `text` | `text` | 非空消息，总 JSON 长度不超过 64 KiB |
| `at` | `qq`：QQ 号或 `all` | 仅群消息 |
| `face` | `id` | 非负 int32 |
| `reply` | `id`：本地 OneBot 消息 ID | 必须属于同一会话，且未标记撤回 |
| `image` | `file` | PNG、JPEG、GIF；从文件头读取尺寸 |
| `record` | `file`、`duration` | 已编码 SILK V3，时长单位为秒；不自动转码 |
| `video` | `file`、`thumb`、`width`、`height`、`duration` | MP4，缩略图使用支持的图片格式；调用方提供真实尺寸和秒数 |
| `json` | `data`：JSON 字符串 | 卡片内容不保证被 QQ 接受 |

上传来源只接受 `<dataDir>/uploads/` 内的相对路径，或 `base64://...`。每个文件最多 16 MiB；拒绝目录外路径、目录外符号链接、任意 HTTP URL 和 `file://`。不会读取官方 QQ 安装目录。OneBot 单请求帧另有 256 KiB 上限，大文件应使用上传目录中的相对路径。图片格式识别只提取头部信息，不是完整图片或视频解码器。

```json
{"action":"send_group_msg","params":{"group_id":20001,"message":[{"type":"text","data":{"text":"图片示例"}},{"type":"image","data":{"file":"example.png"}}]},"echo":"image-1"}
```

`delete_msg` 以本地 `message_id` 查找实际会话和协议序列号，再调用私聊/群撤回。结果未知不会自动重试。

接收支持文字、提及、表情、回复、图片、语音、视频、文件、转发引用、JSON、Markdown 和商城表情。接收媒体的 `file` 是核心的资源句柄；`get_image {file}` 获取并验证图片，缓存到 `<dataDir>/downloads/`，返回 `file`（绝对路径）、`filename`、`size`、`url`、尺寸。只下载指定 QQ 媒体域名的 HTTPS 地址，不跟随重定向。`get_media_url {file}` 返回资源下载 URL，不下载文件；文件消息使用下表的文件 URL 动作。

回复引用若尚无唯一的本地映射，会保留为 `neoluna_reply`，包含原始 `sequence`（Acidify 还附带 `sender/time`）。Acidify 按会话、发送者、序号和时间精确匹配，不伪造 OneBot ID。未映射的撤回通知为 `neoluna_unmapped_recall`，`message_id=null`。只有唯一映射的消息才发送标准撤回 ID。转发内容的深度拉取与合并转发发送尚未实现。

## 群管理与联系人

| 动作 | 主要参数 |
| --- | --- |
| `get_group_info` | `group_id`，可选 `no_cache=false` |
| `get_group_member_info` | `group_id, user_id`，可选 `no_cache=false` |
| `get_stranger_info` | `user_id`；通过核心直接查询 |
| `set_group_name` | `group_id, group_name` |
| `set_group_card` | `group_id, user_id, card`；空字符串清除 |
| `set_group_admin` | `group_id, user_id, enable=true` |
| `set_group_ban` | `group_id, user_id, duration=1800`；0 解除，最大 2592000 秒 |
| `set_group_whole_ban` | `group_id, enable=true` |
| `set_group_kick` | `group_id, user_id, reject_add_request=false, reason=""` |
| `set_group_special_title` | `group_id, user_id, special_title=""`；`duration` 仅接受 -1 |
| `set_group_leave` | `group_id`；`is_dismiss=true` 明确拒绝 |
| `delete_friend` | `user_id, block=false` |
| `send_like` | `user_id, times=1`；1–10 次资料卡赞 |
| `group_poke` / `friend_poke` | 群：`group_id,user_id`；好友：`user_id` |

管理权限由 QQ 服务端决定。核心调用后的错误保守记录为 `OUTCOME_UNKNOWN`；并非所有服务端拒绝都能在当前适配中可靠区分为“绝对未执行”。

## 好友与入群申请

`get_friend_requests {is_filtered=false,limit=20}` 返回申请数组。`get_group_requests {start_sequence?,is_filtered=false,count=20}` 返回 `{next_sequence,requests}`；序列号保持十进制字符串。

申请通过账号隔离的 SQLite 记录生成不透明 `flag`。以下两条动作用事件或列表中的原始 flag：

```json
{"action":"set_friend_add_request","params":{"flag":"事件中的 flag","approve":true}}
{"action":"set_group_add_request","params":{"flag":"事件中的 flag","sub_type":"add","approve":false,"reason":"拒绝原因"}}
```

申请人请求加入群、管理员审核他人邀请入群、他人邀请机器人自己入群，分别映射为核心事件类型 1、22 和专用邀请接口。机器人自己受邀时 OneBot `sub_type=invite`，前两者为 `add`。

处理前原子占用 flag；成功后为 `done`，进程中断或结果未知为 `unknown`，两者都不能直接重复审批。重启不会将 `processing` 恢复成可重试状态。

核心好友审批仅接受 UID，不接受请求序列号。因此好友事件会先查询正常/过滤列表中的时间标识；无法唯一识别时报告诊断，应用可主动刷新列表。审批前再次核对时间，发现申请已替换则返回 `REQUEST_STALE`。这不能消除“核对后、提交前”服务端又改变申请的竞态；底层没有原子版本检查接口。未知状态保持阻断，不因新列表自动恢复。

固定核心对“拒绝被过滤的好友申请”没有发包实现，NeoLuna 明确返回 `UNSUPPORTED_ACTION`。设置好友备注、主动发送加好友/入群申请也未暴露可用接口，不宣称支持。

## 群公告、文件、精华和回应

| 动作 | 主要参数/结果 |
| --- | --- |
| `_get_group_notice` | `group_id`；公告数组，含 `notice_id, sender_id, publish_time, message` |
| `_send_group_notice` | `group_id,content`，可选 `image`、`show_edit_card`、`show_tip_window`、`confirm_required`、`is_pinned`；返回 `notice_id` |
| `_del_group_notice` | `group_id,notice_id` |
| `get_group_root_files` | `group_id,start_index=0`；返回 `{files,folders}` |
| `get_group_files_by_folder` | `group_id,folder_id,start_index=0` |
| `upload_group_file` | `group_id,file,name,folder="/"`；返回 `file_id` |
| `upload_private_file` | `user_id,file,name`；返回 `file_id` |
| `get_group_file_url` | `group_id,file_id`；返回 `url` |
| `get_private_file_url` | `user_id,file_id,file_hash,is_self_send=false` |
| `rename_group_file` | `group_id,file_id,new_name,folder_id="/"` |
| `move_group_file` | `group_id,file_id,parent_directory="/",target_directory` |
| `delete_group_file` / `set_group_file_permanent` | `group_id,file_id` |
| `create_group_file_folder` | `group_id,name`；返回 `folder_id` |
| `rename_group_file_folder` | `group_id,folder_id,new_name` |
| `delete_group_folder` | `group_id,folder_id` |
| `set_essence_msg` / `delete_essence_msg` | `message_id`：已保存的群消息 |
| `get_essence_msg_list` | `group_id,page=0,page_size=20`；返回 `{is_end,messages}` |
| `set_msg_emoji_like` | `message_id,emoji_id,emoji_type=1,set=true`；`set=false` 移除回应 |

文件大小以字符串保留 64 位精度。文件列表的核心实现会从 `start_index` 自动继续拉取后续页，大群列表可能触及工作进程 RPC 的 30 秒期限。文件上传不支持 URL 抓取，沿用上传目录和 16 MiB 限制。

精华列表保留 `message_seq`；仅当数据库已有唯一匹配时附上 `message_id`，否则为 `null`。视频精华只能提供核心暴露的缩略图，类型为 `neoluna_video_preview`，不伪造可播放视频。

通知包括管理员变化、进退群、禁言、戳一戳、群文件上传、撤回；群名变化、精华变化和回应使用 `neoluna_group_name`、`neoluna_essence`、`neoluna_reaction` 扩展通知。全群禁言的 `user_id=0,duration=-1` 是扩展表示，并非具体成员的禁言期限。

## QQ 空间

通过自己独立登录的核心获取 `qzone.qq.com` 的 PSKey/SKey，并在工作进程内部组成 Cookie。不会读取官方客户端或浏览器 Cookie；内置动作不向 OneBot 或脚本返回密钥。

| 动作 | 参数 |
| --- | --- |
| `get_qzone_msg_list` | `target_uin?`（默认自己）、`pos=0,num=20`，返回 `{total,msglist}` |
| `send_qzone_msg` | `content,ugc_right=64`；1 所有人、4 好友、64 仅自己；返回 `tid` |
| `delete_qzone_msg` | `tid`，只以自己的身份操作自己的说说 |
| `comment_qzone` | `tid,content,target_uin?`；返回非空 `comment_id` |
| `like_qzone` | `tid,abstime,target_uin?`；`abstime` 为说说发表秒数 |

网页请求路径与字段依据为用户提供的 `SnowLuma-main.zip` 中 `packages/protocol/src/web/qzone.ts`；只作静态接口参考，没有加载或调用原项目桥接代码。原文保存在 `research/2026-12-01/phase4/snowluma-qzone-reference.ts`。这一来源本身也标明部分响应约定未经实号验证，因此这些动作仍标为实验性。

HTTP 固定为指定 HTTPS 地址，禁止重定向，超时 10 秒，响应最多 2 MiB。JSONP 仅作为 JSON 数据解析，不执行远端脚本。必须看到明确的数字成功码；发表、评论还必须取得标识。空响应、HTML 登录页、未知结构和超时均不返回空成功；写操作发生后无法确认时返回 `OUTCOME_UNKNOWN`，不重试。

当前没有实现空间好友动态、图片说说、相册、权限修改、黑名单及取消点赞。不能因为参考代码中存在猜测端点就宣称已支持；这些需要补充对应协议与验证。

## 自定义动作脚本

在网关配置中显式设置：

```json
"scripts": ["examples/custom-actions.mjs"]
```

每个模块导出 `actions` 对象。名称必须以 `custom_` 开头，不允许覆盖内置动作或重复注册。最多 8 个文件、64 个动作；路径相对配置文件解析。在 Acidify 配置的 `scripts` 数组中列出模块即可。

```javascript
export const actions = {
  custom_send_text: async ({ user_id, text }, { call }) => {
    return await call('send_private_msg', { user_id, message: text });
  }
};
```

调用：

```json
{"action":"custom_send_text","params":{"user_id":10002,"text":"hello"},"echo":"script-1"}
```

`call()` 走同一套参数检查、账号状态和动作日志，返回内置动作的 `data`，失败时抛错。必须等待所有调用；脚本返回时仍有未完成操作会标记结果未知。不允许递归调用其他 `custom_` 动作，每次最多 32 次内置调用。

脚本在专用 Node Worker 中执行，每次默认 5 秒期限，结果最多 256 KiB。无限循环、加载失败或超时会终止脚本 Worker，后续脚本调用需重启网关；内置状态查询保持可用。中断脚本不能撤销已经进入协议进程的操作，相关子动作仍会写入自己的日志。

这些是可信本地插件，具有 Node 的文件和网络权限；Worker 和内存限制不是安全沙箱。不要加载会修改、注入或读取官方 QQ 客户端的脚本。运行端没有代码上传、远程 `eval` 或任意核心方法执行动作。`--check` 只核对脚本路径，不导入脚本，也不执行模块顶层代码。

所有外部功能仍受登录、签名和 QQ 当前服务行为影响。可用的下一步是使用具备条件的独立账号做逐项验收；本轮仅运行离线、回环和替代核心测试。
