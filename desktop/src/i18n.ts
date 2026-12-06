// Three languages, as the Axolotl tray has them (apps/app/src/lightweight_mode.rs):
// Simplified Chinese, Traditional Chinese and English. The shell picks the same
// three in Rust, so the tray menu and the pages always agree.
export type Locale = 'zh-CN' | 'zh-TW' | 'en'

/** What the shell reports about the console server on 127.0.0.1. */
export type Phase =
  | 'connecting' // first attempt; not yet sure whether the server is there
  | 'starting' // the server process was started and has not answered yet
  | 'up'
  | 'failed' // it kept exiting, or something else is on the port
  | 'no-home' // the NeoLuna directory was not found, so nothing can be started
  | 'no-node' // Node.js was not found, so nothing can be started

const columns: Record<Locale, number> = { 'zh-CN': 0, 'zh-TW': 1, en: 2 }

export function detectLocale(language: string): Locale {
  if (/^zh[-_](TW|HK|MO|Hant)/i.test(language)) return 'zh-TW'
  if (/^zh/i.test(language)) return 'zh-CN'
  return 'en'
}

export const locale: Locale =
  typeof navigator === 'undefined' ? 'en' : detectLocale(navigator.language)

const messages = {
  loading: ['正在读取状态…', '正在讀取狀態…', 'Reading status…'],
  'phase.connecting': ['正在连接控制台服务…', '正在連線主控台服務…', 'Connecting to the console service…'],
  'phase.starting': ['正在启动控制台服务…', '正在啟動主控台服務…', 'Starting the console service…'],
  'phase.up': ['控制台已连接', '主控台已連線', 'Console connected'],
  'phase.failed': ['控制台服务启动失败', '主控台服務啟動失敗', 'The console service failed to start'],
  'phase.no-home': [
    '找不到 NeoLuna 目录，无法启动控制台服务',
    '找不到 NeoLuna 目錄，無法啟動主控台服務',
    'The NeoLuna directory was not found, so the console service cannot be started',
  ],
  'phase.no-node': ['找不到 Node.js，无法启动控制台服务', '找不到 Node.js，無法啟動主控台服務', 'Node.js was not found, so the console service cannot be started'],
  retry: ['重试', '重試', 'Retry'],
  hideToTray: ['隐藏到托盘', '隱藏到系統匣', 'Hide to tray'],
  exit: ['退出', '結束', 'Quit'],
  consoleAt: ['控制台地址', '主控台位址', 'Console address'],
  trayHint: [
    '关闭或最小化窗口后，NeoLuna 会留在系统托盘里，继续显示登录二维码。',
    '關閉或最小化視窗後，NeoLuna 會留在系統匣裡，繼續顯示登入 QR 碼。',
    'After the window is closed or minimized, NeoLuna stays in the system tray and keeps showing login QR codes.',
  ],
  close: ['关闭', '關閉', 'Close'],
  'window.minimize': ['最小化', '最小化', 'Minimize'],
  'window.maximize': ['最大化', '最大化', 'Maximize'],
  'window.restore': ['还原', '還原', 'Restore'],
  'qr.login': ['QQ 登录：请用手机 QQ 扫码', 'QQ 登入：請用手機 QQ 掃描 QR 碼', 'QQ login: scan with QQ on your phone'],
  'qr.loginKind': ['QQ 登录', 'QQ 登入', 'QQ login'],
  'qr.challenge': ['设备确认：请立即用手机 QQ 扫码', '裝置確認：請立即用手機 QQ 掃描 QR 碼', 'Device confirmation: scan with QQ on your phone now'],
  'qr.challengeKind': ['设备确认', '裝置確認', 'Device confirmation'],
  'qr.remaining': ['剩余 {n} 秒', '剩餘 {n} 秒', '{n} s left'],
  'qr.hint': ['打开手机 QQ → 右上角 ＋ → 扫一扫', '開啟手機 QQ → 右上角 ＋ → 掃一掃', 'Open QQ on your phone → ＋ → Scan'],
  'qr.confirmHint': ['请在手机上完成确认', '請在手機上完成確認', 'Finish the confirmation on your phone'],
  'qr.note': ['扫码并确认后，这个窗口会自动关闭。', '掃描並確認後，這個視窗會自動關閉。', 'This window closes by itself once the scan is confirmed.'],
  'qr.waiting': ['正在获取二维码…', '正在取得 QR 碼…', 'Getting the QR code…'],
  'qr.checking': ['已扫码，正在确认…', '已掃描，正在確認…', 'Scanned, confirming…'],
  'qr.confirmed': ['已确认，登录成功', '已確認，登入成功', 'Confirmed, logged in'],
  'qr.expired': ['二维码已失效', 'QR 碼已失效', 'This QR code has expired'],
  'qr.expiredNote': [
    '如果登录仍在进行，新的二维码会自动显示在这里。',
    '如果登入仍在進行，新的 QR 碼會自動顯示在這裡。',
    'If the login is still going on, the next QR code appears here by itself.',
  ],
  'qr.imageAlt': ['登录二维码', '登入 QR 碼', 'Login QR code'],

  // The console. Its sections and their words are those of the local web console.
  'nav.label': ['导航', '導覽', 'Navigation'],
  'nav.overview': ['总览', '總覽', 'Overview'],
  'nav.overview.sub': ['网关状态与近期活动', '閘道狀態與近期活動', 'Gateway status and recent activity'],
  'nav.node': ['节点信息', '節點資訊', 'Node'],
  'nav.node.sub': ['后端、账号与连接自检', '後端、帳號與連線自檢', 'Backend, account and connection self-check'],
  'nav.logs': ['日志', '日誌', 'Logs'],
  'nav.logs.sub': ['最近事件与筛选导出', '最近事件與篩選匯出', 'Recent events, filters and export'],
  'nav.actions': ['动作目录', '動作目錄', 'Action library'],
  'nav.actions.sub': ['OneBot 请求模板', 'OneBot 請求範本', 'OneBot request templates'],
  'nav.settings': ['系统设置', '系統設定', 'Settings'],
  'nav.settings.sub': ['外观与自动刷新', '外觀與自動重新整理', 'Appearance and auto refresh'],
  'nav.pin': ['钉住侧栏', '釘住側欄', 'Pin the sidebar'],
  'nav.unpin': ['取消钉住侧栏', '取消釘住側欄', 'Unpin the sidebar'],
  'nav.edit': ['编辑导航', '編輯導覽', 'Edit navigation'],
  'nav.finish': ['完成编辑', '完成編輯', 'Done editing'],
  'nav.hint': [
    '在侧栏中拖动或隐藏栏目。窄窗口可先打开左上角菜单。',
    '在側欄中拖曳或隱藏欄目。窄視窗可先開啟左上角選單。',
    'Drag or hide sections in the sidebar. On a narrow window, open the menu in the top-left first.',
  ],
  'nav.hide': ['隐藏{name}', '隱藏{name}', 'Hide {name}'],
  'nav.show': ['显示{name}', '顯示{name}', 'Show {name}'],
  'nav.always': ['{name}总是显示', '{name}總是顯示', '{name} is always shown'],
  'nav.menu': ['打开导航', '展開導覽', 'Open navigation'],
  'nav.close': ['收起导航', '收起導覽', 'Close navigation'],
  'sidebar.tagline': ['OneBot v11 控制台', 'OneBot v11 主控台', 'OneBot v11 console'],
  'sidebar.account': ['账号', '帳號', 'Account'],
  'sidebar.footer': [
    '由 Tauri 与 Vue 构建，只读连接本机控制台服务。',
    '由 Tauri 與 Vue 建構，唯讀連線本機主控台服務。',
    'Built with Tauri and Vue; a read-only connection to the local console service.',
  ],
  'state.online': ['账号在线', '帳號線上', 'Account online'],
  'state.offline': ['观测离线', '觀測離線', 'Observed offline'],
  'state.unknown': ['无近期心跳', '無近期心跳', 'No recent heartbeat'],
  'state.onlineAt': ['最近心跳 {time}', '最後心跳 {time}', 'Last heartbeat {time}'],
  'state.offlineAt': ['离线记录 {time}', '離線記錄 {time}', 'Seen offline {time}'],
  'state.unknownAt': ['尚无可用的观测记录', '尚無可用的觀測記錄', 'No observation on record yet'],
  'storage.ready': ['可读取', '可讀取', 'Readable'],
  'storage.missing': ['尚无数据库', '尚無資料庫', 'No database yet'],
  'storage.unavailable': ['暂不可读', '暫不可讀', 'Unreadable'],
  'banner.missing': [
    '此配置还没有消息数据库，启动对应网关后即可查看统计。',
    '此設定還沒有訊息資料庫，啟動對應閘道後即可查看統計。',
    'This configuration has no message database yet; start its gateway to see statistics.',
  ],
  'banner.unavailable': [
    '消息数据库暂时不可读，请稍后刷新。',
    '訊息資料庫暫時無法讀取，請稍後重新整理。',
    'The message database cannot be read right now; refresh later.',
  ],
  'banner.unreachable': [
    '无法读取控制台服务，当前保留上次读取的数据。可点击右上角刷新重试。',
    '無法讀取主控台服務，目前保留上次讀取的資料。可點選右上角重新整理重試。',
    'The console service cannot be read, so what was read last is kept. Click refresh in the top-right to try again.',
  ],
  'pill.connected': ['已连接', '已連線', 'Connected'],
  'pill.interrupted': ['读取中断', '讀取中斷', 'Read interrupted'],
  'top.present': ['展示模式', '簡報模式', 'Presentation mode'],
  'top.presentTitle': [
    '展示模式（隐藏侧栏与顶栏，Esc 退出）',
    '簡報模式（隱藏側欄與頂欄，Esc 離開）',
    'Presentation mode (hides the sidebar and top bar; Esc leaves)',
  ],
  'top.exitPresent': ['退出展示模式', '退出簡報模式', 'Exit presentation mode'],
  'top.refresh': ['刷新数据', '重新整理資料', 'Refresh data'],
  'theme.system': ['跟随系统', '跟隨系統', 'Follow system'],
  'theme.light': ['浅色', '淺色', 'Light'],
  'theme.dark': ['深色', '暗色', 'Dark'],

  // Overview
  'stat.received': ['累计收信', '累計收信', 'Received'],
  'stat.received.sub': ['本地已记录的接收消息', '本機已記錄的接收訊息', 'Messages received and recorded locally'],
  'stat.actions': ['动作记录', '動作記錄', 'Actions'],
  'stat.actions.sub': ['已记入操作日志', '已記入操作日誌', 'Written to the action log'],
  'stat.pending': ['待投递事件', '待投遞事件', 'Pending events'],
  'stat.pending.sub': ['等待写入 OneBot 连接', '等待寫入 OneBot 連線', 'Waiting to be written to the OneBot connection'],
  'stat.requests': ['待处理申请', '待處理申請', 'Open requests'],
  'stat.requests.sub': ['好友或群申请', '好友或群申請', 'Friend or group requests'],
  'traffic.title': ['消息流量', '訊息流量', 'Message traffic'],
  'traffic.sub': ['按北京时间统计每小时收到的消息', '按北京時間統計每小時收到的訊息', 'Messages received per hour, Beijing time'],
  'traffic.range': ['图表时间范围', '圖表時間範圍', 'Chart time range'],
  'traffic.rangeTitle': ['最近 {n} 小时', '最近 {n} 小時', 'Last {n} hours'],
  'traffic.received': ['条接收消息', '條接收訊息', 'messages received'],
  'traffic.peak': ['峰值', '尖峰', 'Peak'],
  'traffic.hour': ['当前小时', '目前小時', 'This hour'],
  'traffic.average': ['平均', '平均值', 'Average'],
  'traffic.perHour': ['条/时', '條/時', 'per hour'],
  'traffic.chart': ['逐小时接收量，共 {n} 条', '每小時接收量，共 {n} 條', 'Received per hour, {n} in total'],
  'gateway.sub': ['NeoLuna 外置网关 · OneBot v11', 'NeoLuna 外掛閘道 · OneBot v11', 'NeoLuna external gateway · OneBot v11'],
  'node.runCheck': ['运行连接自检', '執行連線自檢', 'Run connection self-check'],
  'activity.title': ['最近事件', '近期事件', 'Recent events'],
  'activity.all': ['全部事件', '所有事件', 'All events'],
  'activity.empty': ['暂无可用事件记录', '暫無可用事件記錄', 'No events on record yet'],

  // Node
  'node.backend': ['运行后端', '執行後端', 'Backend'],
  'node.backend.acidify': ['Acidify · 外置协议进程', 'Acidify · 外掛協定程序', 'Acidify · external protocol process'],
  'node.account': ['当前账号', '目前帳號', 'Account'],
  'node.protocol': ['协议标准', '協定標準', 'Protocol'],
  'node.storage': ['消息存储', '訊息儲存', 'Message store'],
  'check.tcp': ['OneBot 本机端口', 'OneBot 本機連接埠', 'OneBot local port'],
  'check.tcp.reachable': ['可连接', '可連線', 'Reachable'],
  'check.tcp.unreachable': ['未连接', '未連線', 'Not reachable'],
  'check.tcp.skipped': ['未配置回环端点', '未設定迴圈端點', 'No loopback endpoint configured'],
  'check.state': ['账号观测', '帳號觀測', 'Account observation'],

  // Logs
  'log.title': ['事件日志', '事件日誌', 'Event log'],
  'log.sub': ['最近 {n} 条事件和诊断，只显示摘要。', '最近 {n} 條事件和診斷，只顯示摘要。', 'The last {n} events and diagnostics, summaries only.'],
  'log.export': ['导出摘要', '匯出摘要', 'Export summary'],
  'log.exported': ['已导出：{name}', '已匯出：{name}', 'Exported: {name}'],
  'log.exportFailed': ['导出失败：{reason}', '匯出失敗：{reason}', 'Export failed: {reason}'],
  'log.filter': ['事件类型', '事件類型', 'Event type'],
  'filter.all': ['全部类型', '全部類型', 'All types'],
  'filter.message': ['消息', '訊息', 'Messages'],
  'filter.request': ['申请', '申請', 'Requests'],
  'filter.notice': ['通知', '通知', 'Notices'],
  'filter.diagnostic': ['诊断', '診斷', 'Diagnostics'],
  'filter.other': ['其他事件', '其他事件', 'Other events'],
  'ev.message.group': ['收到群消息', '收到群組訊息', 'Group message received'],
  'ev.message.private': ['收到私聊消息', '收到私訊訊息', 'Private message received'],
  'ev.message': ['收到消息', '收到訊息', 'Message received'],
  'ev.notice': ['通知事件', '通知事件', 'Notice'],
  'ev.request': ['申请事件', '申請事件', 'Request'],
  'ev.event': ['网关事件', '閘道事件', 'Gateway event'],
  'ev.diagnostic': ['网关诊断', '閘道診斷', 'Gateway diagnostic'],
  'chip.pending': ['待投递', '待投遞', 'Pending'],
  'chip.written': ['已写入 OneBot', '已寫入 OneBot', 'Written to OneBot'],
  'chip.diagnostic': ['诊断记录', '診斷記錄', 'Diagnostic record'],
  'chip.message': ['消息 #{id}', '訊息 #{id}', 'Message #{id}'],
  'rel.now': ['刚刚', '剛剛', 'Just now'],
  'rel.minutes': ['{n} 分钟前', '{n} 分鐘前', '{n} min ago'],
  'rel.hours': ['{n} 小时前', '{n} 小時前', '{n} h ago'],
  'rel.days': ['{n} 天前', '{n} 日前', '{n} days ago'],

  // Actions
  'act.sub': [
    '查找 OneBot 扩展动作，查看参数并复制请求模板；模板不会被执行。',
    '尋找 OneBot 擴充動作，查看參數並複製請求範本；範本不會被執行。',
    'Find OneBot extension actions, inspect their parameters and copy a request template; templates are never executed.',
  ],
  'act.search': ['搜索动作名或参数', '搜尋動作名稱或參數', 'Search action names or parameters'],
  'act.type': ['动作类型', '動作類型', 'Action type'],
  'act.all': ['全部动作', '全部動作', 'All actions'],
  'act.read': ['读取', '讀取', 'Read'],
  'act.write': ['写入', '寫入', 'Write'],
  'act.showing': ['显示 {shown} / {total} 个扩展动作', '顯示 {shown} / {total} 個擴充動作', 'Showing {shown} of {total} extension actions'],
  'act.params': ['{n} 个参数', '{n} 個參數', '{n} parameters'],
  'act.none': ['没有匹配的动作', '沒有符合的動作', 'No matching actions'],
  'act.close': ['关闭详情', '關閉詳情', 'Close details'],
  'act.dialog': ['动作详情', '動作詳情', 'Action details'],
  'act.required': ['{name} · 必填', '{name} · 必要', '{name} · required'],
  'act.optional': ['{name} · 可选', '{name} · 選填', '{name} · optional'],
  'act.copy': ['复制模板', '複製範本', 'Copy template'],
  'act.copied': ['已复制', '已複製', 'Copied'],

  // Settings
  'set.title': ['外观与刷新', '外觀與重新整理', 'Appearance and refresh'],
  'set.sub': ['这些设置只保存在当前桌面应用。', '這些設定只保存在目前的桌面應用程式。', 'These settings are saved only in this desktop app.'],
  'set.theme': ['颜色主题', '顏色主題', 'Colour theme'],
  'set.theme.sub': ['深色、浅色，或跟随系统', '暗色、淺色，或跟隨系統', 'Dark, light, or follow the system'],
  'set.refresh': ['自动刷新', '自動重新整理', 'Auto refresh'],
  'set.refresh.sub': ['重新读取本地观测数据的间隔', '重新讀取本機觀測資料的間隔', 'How often the local observations are read again'],
  'set.refresh.manual': ['仅手动刷新', '僅手動重新整理', 'Manual only'],
  'set.refresh.every': ['每 {n} 秒', '每 {n} 秒', 'Every {n} s'],
  'set.pin': ['钉住桌面侧栏', '釘住桌面側欄', 'Pin the sidebar'],
  'set.pin.sub': ['保持侧栏展开，而不是悬停时才展开', '保持側欄展開，而不是滑鼠懸停時才展開', 'Keep the sidebar open instead of expanding it on hover'],
  'set.nav': ['侧栏栏目顺序与可见性', '側欄欄目順序與可見性', 'Sidebar order and visibility'],
  'set.nav.sub': ['拖动排序，或隐藏不常用的页面', '拖曳排序，或隱藏不常用的頁面', 'Drag to reorder, or hide pages you rarely use'],
  'set.about': ['关于这个界面', '關於這個介面', 'About this console'],
  'set.about.name': ['NeoLuna 控制台', 'NeoLuna 主控台', 'NeoLuna console'],
  'set.about.text': [
    '数据来自本机的控制台服务，只读连接，不包含消息内容。界面由 Tauri 与 Vue 构建。',
    '資料來自本機的主控台服務，唯讀連線，不包含訊息內容。介面由 Tauri 與 Vue 建構。',
    "Data comes from this computer's console service over a read-only connection and carries no message content. The interface is built with Tauri and Vue.",
  ],
  'set.about.source': [
    '托盘与窗口壳来自 Axolotl Launcher，图标来自 Lucide；本程序以 GPL-3.0-only 发布。',
    '系統匣與視窗外殼來自 Axolotl Launcher，圖示來自 Lucide；本程式以 GPL-3.0-only 發布。',
    'The tray and window shell come from Axolotl Launcher, the icons from Lucide; this program is released under GPL-3.0-only.',
  ],
  'set.about.licences': ['查看许可全文', '檢視授權全文', 'View the licence texts'],
  // The close button's three answers, and the dialog that asks which one.
  'set.close': ['关闭窗口时', '關閉視窗時', 'When closing the window'],
  'set.close.sub': ['询问，或直接收进托盘、退出', '詢問，或直接收進系統匣、結束', 'Ask, hide to the tray, or quit'],
  'set.close.ask': ['询问', '詢問', 'Ask'],
  'set.close.tray': ['收进托盘', '收進系統匣', 'Tray'],
  'set.close.quit': ['退出', '結束', 'Quit'],
  'close.title': ['选择关闭 NeoLuna 的方式', '選擇關閉 NeoLuna 的方式', 'How should NeoLuna close?'],
  'close.sub': ['收进托盘时，网关仍在后台运行，二维码来时照常弹窗响铃。', '收進系統匣時，閘道仍在背景執行，二維碼來時照常彈窗響鈴。', 'In the tray the gateway keeps running, and a QR still opens its window and rings.'],
  'close.remember': ['记住我的选择', '記住我的選擇', 'Remember my choice'],
  'close.quit': ['直接关闭', '直接關閉', 'Quit now'],
  'close.tray': ['隐藏至托盘', '隱藏到系統匣', 'Hide to tray'],
  'close.hint': ['之后可以在「系统设置」或托盘菜单里改', '之後可在「系統設定」或系統匣選單裡改', 'Change this later in Settings or the tray menu'],
} as const satisfies Record<string, readonly [string, string, string]>

export type MessageKey = keyof typeof messages

export function translate(locale: Locale, key: MessageKey, vars: Record<string, string | number> = {}): string {
  const text: string = messages[key][columns[locale]]
  return text.replace(/\{(\w+)\}/g, (match, name: string) => (name in vars ? String(vars[name]) : match))
}

export const t = (key: MessageKey, vars: Record<string, string | number> = {}) => translate(locale, key, vars)

export const messageKeys: readonly MessageKey[] = Object.keys(messages) as MessageKey[]
