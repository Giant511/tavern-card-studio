/**
 * 功能哨兵（v0.1.3 生产反馈「新 MSI 缺 F5 界面」的防线）。
 *
 * ## 这个文件补的是哪个洞
 *
 * `auditDist` 只回答「产物**有没有内容**」：入口在根、总量达标、引用的资源存在、
 * 没有 0 字节文件。它**不回答「内容是不是这一版」** —— 一个两天前的 dist 只要
 * 结构完整，照样全绿。`auditShellAssets` 也只回答「exe 里有没有这些资源键」。
 *
 * 于是存在一个真实的空档：vite build 失败被忽略 / `--skip-ui` 复用了旧 dist /
 * 切了分支没重编 —— 三种情况下 dist 都"健康"，打进 MSI 的却是旧界面。
 *
 * 哨兵就是补这个：在 dist 里**断言近期交付的功能特征字符串还在**。
 *
 * ## 为什么必须在 tauri build 之前查
 *
 * Tauri 把前端产物 brotli 压缩后内嵌进 exe（见 bundle-health.mjs 顶部）。
 * 一旦进了 exe，任何界面文案在二进制里都是 **0 命中** —— 拿 MSI/exe 直接搜索
 * 得出的"缺功能"结论是假阴性（本仓库踩过：白屏那次也是被 0 命中骗过）。
 * dist 是明文，这一步正好落在「明文还在」的窗口里。
 *
 * ## 三条实现约束（都是踩过的坑）
 *
 * 1. **不扫 `.map`**：sourcemap 的 `sourcesContent` 里存着源码原文。
 *    打包产物把文案丢了但 sourcemap 还在时，扫 .map 会假绿 —— 那正是要抓的故障。
 * 2. **不只看 `index.html`**：它是外壳（<5 KB），界面文案在 `assets/*.js` 里。
 *    真实判据是"整个 dist 的构建产物里出现过"，范围放宽到全部 js/css/html。
 * 3. **文案按「用户在界面上看得见的原文」写**：压缩后注释会被剥掉，所以命中
 *    就等于"存在这个字符串字面量"，不是"源码里提过一嘴"。
 *
 * ## 维护规则
 *
 * 删功能、改文案 → 同步改这张表。**找不到就红**，逼人当场表态；
 * 这条红线是故意的：静默失效的检查等于没有检查。
 * `test/feature-sentinels.test.mjs` 还会双向校验「表里的文案在 client/src 里确实存在」，
 * 防止文案改名后哨兵变成一个永远查不到的孤儿（那时构建会红，但原因难查）。
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** 参与扫描的扩展名（构建产物） */
const SCAN_EXTENSIONS = ['.js', '.css', '.html'];

/** 明确排除的：sourcemap 里存着源码原文，扫它等于扫源码，会假绿 */
const EXCLUDE_SUFFIXES = ['.map'];

/**
 * 哨兵清单。
 *
 * 字段：
 *   feature  需求编号（与需求文档一致）
 *   title    这一条功能的一句话说明（报告里直接用）
 *   since    该功能首次进入交付物的版本
 *   expect   至少要命中的界面原文，每条都写明"在哪看得见"
 *
 * `text` 必须是**界面上真实出现的连续字符串**。不要写变量名、不要写注释里的词。
 *
 * @type {ReadonlyArray<{
 *   feature: string, title: string, since: string,
 *   expect: ReadonlyArray<{ text: string, where: string }>,
 * }>}
 */
export const FEATURE_SENTINELS = [
  {
    feature: 'F5',
    title: '令牌体系理顺：legacy 全局令牌收进「高级 · 兼容模式」折叠区',
    since: '0.1.1',
    expect: [
      {
        text: '高级 · 兼容模式',
        where: '设置面板 › 高级折叠区标题（原先是常驻的令牌输入框）',
      },
      {
        text: '全局令牌（legacy）',
        where: '折叠区里的字段标签（≤v0.1.1 服务端才用得到）',
      },
    ],
  },
  {
    feature: 'F6',
    title: '八板块：新增「初始场景」「对话示例」两个字段板块',
    since: '0.1.3',
    expect: [
      { text: '对话示例', where: '板块标题（chat-examples → mes_example）' },
      { text: '初始场景', where: '板块标题（initial-scene → first_mes / alternate_greetings）' },
    ],
  },
  {
    feature: 'T12.5',
    title: 'PNG 卡：导出格式多一项「PNG 角色卡」，并带卡面选择步骤',
    since: '0.1.4',
    expect: [
      { text: 'PNG 角色卡', where: '导出对话框 › 格式选择第三项（json / png / txt）' },
      { text: '默认卡面', where: '卡面区段里"内置模板"那一项的名字' },
      { text: '打开图库目录', where: '卡面区段与设置面板里的按钮' },
    ],
  },
  {
    feature: 'T12.4',
    title: 'PNG 卡：导入时按扩展名分流（无数据块不当作失败）',
    since: '0.1.4',
    expect: [
      {
        text: '不含角色卡数据',
        where: '打开一张没有 ccv3/chara 的 PNG 时状态栏给出的解释',
      },
      /*
       * 2026-11-17：这条原来是「已打开 PNG 卡」，改成同名覆盖/异名新建后
       * 那句话变成了两个分支（「已新建…并打开 PNG 卡」/「已覆盖同名卡…」）。
       *
       * 挑「已覆盖同名卡」而不是「并打开」：前者是**这次修复独有的文案**，
       * 一旦它不见了就说明"同名覆盖"这条路被改掉了 —— 哨兵该盯的是这个。
       */
      { text: '已覆盖同名卡', where: '打开一张与已开标签同名的 PNG 卡时的状态栏文案' },
    ],
  },
  {
    feature: 'G3-2',
    title: '世界书：导出前硬阻断（会丢内容时不允许导出）',
    since: '0.1.5',
    expect: [
      {
        text: '世界书条目未能解析，导出将丢失内容，请先修复格式',
        where: '导出面板的硬阻断标题（导出按钮同时被禁用）',
      },
      {
        text: '导出已阻止',
        where: '闸门标题前缀 —— 用来和「审计未通过」（可绕过）区分开',
      },
    ],
  },
  {
    feature: 'G3-1',
    title: '审计：标准 ST 卡不再误报「旧格式卡片」',
    since: '0.1.5',
    expect: [
      {
        text: '旧格式卡片：本卡为六板块格式',
        where: '仅当两个字段都为空时才出现的 info（文案本身不变，判据变了）',
      },
    ],
  },
  {
    feature: 'G5',
    title: '预设持久化：导入即保存，重启仍在',
    since: '0.1.5',
    expect: [
      {
        text: '没能保存到预设库',
        where: '写盘失败时的状态栏警告 —— 这条文案在，说明"失败不静默"这条约束还在',
      },
      {
        text: '预设库尚未加载完成',
        where: '库还没读进来就导入时的提示（防覆盖磁盘上已有预设）',
      },
    ],
  },
  {
    feature: 'G6',
    title: '另存为支持 ST JSON / TXT / PNG 三种格式',
    since: '0.1.5',
    expect: [
      { text: 'ST 角色卡 JSON', where: '另存为对话框的第一个格式选项' },
      { text: '以后都用这个格式保存', where: '另存为对话框的跳过询问勾选项' },
      { text: '此后对该卡点「保存」将按', where: '另存为 TXT/PNG 后状态栏的持续生效说明' },
      { text: '已保存（', where: '另存为成功后的状态栏前缀（带上所选格式名）' },
    ],
  },
  {
    feature: 'F16',
    title: '本地回环反向代理 + 右侧常驻 ST 面板（v0.1.6 / T14.1 T14.3 T14.4）',
    since: '0.1.6',
    expect: [
      { text: '推送当前卡', where: '面板底部的主按钮（与四状态对话框共用同一条推送链路）' },
      { text: '安装 / 启动向导', where: '面板底部的次要按钮（面板只管用，安装与启动是向导的职责）' },
      {
        text: '本地代理未启动，点「重新加载」重试',
        where:
          '有壳但代理起不来时的兜底提示（v0.1.6 缺陷二改的措辞：原来那句' +
          '「本地代理没能启动」只说状态、不给下一步，而这里的正确动作就是重试）',
      },
      {
        text: '浏览器里没有本地代理能力',
        where: '无壳时的提示 —— 与上一句必须分开：说成"启动失败"会让人去查网络和权限',
      },
      {
        text: '已重新加载 SillyTavern 面板',
        where: '推送成功后的刷新提示（T14.4 的刷新信号）',
      },
      {
        text: '收起 SillyTavern 面板（不影响代理）',
        where: '面板头部折叠按钮的 title（折叠只省地方，代理还在跑）',
      },
      { text: '拖动调整宽度，双击复位', where: '拖宽手柄的提示（宽度会记住）' },
    ],
  },
  {
    feature: 'G7',
    title: '世界书布尔字段可写中文（常驻：是）+ when 存在性条件',
    since: '0.1.5',
    expect: [
      {
        text: '已忽略，',
        where: '布尔字段认不出来时的警告措辞（后面紧跟"字段保持缺省"）',
      },
      {
        text: '不是布尔值',
        where: '同一条警告的开头 —— 说明"不猜"，只报错不替换',
      },
    ],
  },
  {
    feature: 'F15',
    title: '一键推送本地 SillyTavern（探测 / 一键安装 / 启动 / 推送四状态）',
    since: '0.1.5',
    expect: [
      { text: '在 SillyTavern 中测试', where: 'ST 面板标题（顶栏按钮与卡片右键共用同一个入口）' },
      { text: '没检测到本地 SillyTavern', where: '状态一：未安装时的标题（下面是安装指引）' },
      { text: '帮你启动 SillyTavern？', where: '状态二：已装未运行时的询问（不静默启动）' },
      {
        text: '已推送为 PNG · 在 ST 中 F5 刷新可见',
        where:
          '状态四：推送完成后的状态栏文案（G8 改的：JSON 时代那句"刷新即可看到"对 JSON 是假的，' +
          'ST 的文件夹扫描不读 .json）',
      },
      {
        text: '已更新 ST 里的这个角色',
        where:
          '状态四的另一半（v0.1.7 修订一：更新式推送）。同 cardId 再推现在是**覆盖**原文件，' +
          '不是新建 —— 所以必须跟"已推送"分开说：用户看到一模一样的文件名配"已推送"，' +
          '会怀疑是不是又建了一个角色。这句话还点明"聊天记录不受影响"，那正是改完设定最担心的事',
      },
      { text: '一键安装 SillyTavern', where: '状态一的显式安装按钮（不做静默下载）' },
    ],
  },
  {
    feature: 'F0',
    title: 'ST 地址可配置（v0.1.6 / T14.0）：仅回环 + 保存前真实性校验',
    since: '0.1.6',
    expect: [
      { text: 'SillyTavern 地址', where: '设置面板 › 该分区的标题' },
      {
        text: 'ST 没开，先保存地址再说（跳过检测）',
        where: '地址输入框下方的显式勾选项 —— 不勾就必须检测通过才能保存',
      },
      {
        text: '内嵌代理仅支持本机 ST',
        where: '填了非回环地址时的拒绝理由（说明为什么只能本机）',
      },
      {
        text: '远程 ST 请用「打开 SillyTavern」在浏览器里访问',
        where: '同一条拒绝理由的后半句 —— 给用户一条出路，而不是只说"不行"',
      },
    ],
  },
  {
    feature: 'F25',
    title: '世界书条目标题落进 ST 认的 comment（v0.1.6）',
    since: '0.1.6',
    expect: [
      {
        text: '导入 SillyTavern 后可直接看到',
        where:
          '导出说明里的一行（只在真的补过条目时出现）。ST 的世界书面板把标题读的是 ' +
          'comment、完全不读 name，而我们的 TXT 把显示名写成 name —— ' +
          '不补的话从 TXT 起手的卡导进 ST 后每条标题都是空白',
      },
    ],
  },
  {
    feature: 'F24',
    title: '卡片级信息可编辑（作者 / 版本 / 创作说明 / 标签 / 系统提示 / 世界书说明，v0.1.6）',
    since: '0.1.6',
    expect: [
      {
        text: '卡片信息…',
        where:
          '顶栏按钮。这八个字段原来一个编辑入口都没有 —— 从示例卡起手时，' +
          'creator_notes 会一路导出成「示例卡片，用于 round-trip 与规则联动测试。」',
      },
      {
        text: '设为新卡默认值',
        where:
          '对话框底部的按钮（用户原话「最好是用户可以自定义」）：把作者这类' +
          '每张卡都一样的字段存成默认值，新建卡自动带上；它**不改当前卡**',
      },
      {
        text: '以下几项可能不是你填写的内容',
        where:
          '对话框顶部的继承提示 —— 只提示、不拦保存（用户完全可能就想用这个值）',
      },
    ],
  },
  {
    feature: 'F22',
    title: 'webview 读不到 ST 时不再诬指"代理/安全软件"（2026-10-27 证伪）',
    since: '0.1.6',
    expect: [
      {
        text: 'webview 内读取被响应头策略拒绝',
        where:
          'ST 探测里"TCP 通、webview fetch 失败"时的说明。旧文案说"可能被代理/安全软件挡住"，' +
          '实测证明主因是 ST 自己发的 Cross-Origin-Resource-Policy: same-origin（跨源 no-cors 读取' +
          '一律失败），网络完全通 —— 那句话让排查方向偏了整整一轮',
      },
    ],
  },
  {
    feature: 'F20',
    title: '回环被环境拦截时给出可照做的指引（v0.1.6 真机缺陷二复发）',
    since: '0.1.6',
    expect: [
      {
        text: '本机回环被拦截',
        where:
          '代理端口在监听、但一条连接都没进来时的面板提示（2026-10-27 真机复发后改写：' +
          '点名要放行 msedgewebview2.exe —— 按进程放行的规则里"填 127.0.0.1"无处可填）',
      },
      {
        text: '请求已到达本地代理',
        where:
          '同一次自检的另一种结论：请求到了壳、但 webview 仍读不到（实测为响应头策略，' +
          '不是 ST 没开）。必须与"被环境拦截"分开 —— 前者要日志，后者要改白名单，' +
          '混成一句会让用户去做错的事',
      },
    ],
  },
  {
    feature: 'F21',
    title: '收起之后还能展开（v0.1.6 真机缺陷四）',
    since: '0.1.6',
    expect: [
      {
        text: '展开 SillyTavern 面板',
        where:
          '折叠态那个按钮的 aria-label / title —— 收起与展开共用一个按钮，' +
          '文案必须跟着状态反过来（旧实现写死 setCollapsed(true)，折叠态点它没反应）',
      },
    ],
  },
  {
    feature: 'F18',
    title: '到达规范化：标准格式数据 + 自定义预设不再报"解析不出"（v0.1.6 缺陷一）',
    since: '0.1.6',
    expect: [
      {
        text: '已按当前预设',
        where:
          '取回/打开/导入一张"写法与当前预设不同"的卡时的提示（后面紧跟「重新排版」）—— ' +
          '它是"格式不匹配 → 自动转换"这件事在界面上唯一的痕迹；' +
          '有它才说明这条走的是 info，而不是被报成 error',
      },
    ],
  },
  {
    feature: 'F17',
    title: '设置页显示客户端版本（装完/升级后一眼核对是不是这一版）',
    since: '0.1.6',
    expect: [
      {
        text: '客户端版本 v',
        where:
          '设置 › 诊断 分区的第一行 —— 版本号从 client/package.json 内联，' +
          '与 MSI 的 ProductVersion 同源；v0.1.5 时"包名一版、内部另一版"没人发现',
      },
    ],
  },
  {
    feature: 'F15-探测',
    title: '「ST 在跑却报未运行」生产缺陷：判定改到壳侧 TCP',
    since: '0.1.5',
    expect: [
      {
        text: '没有应答',
        where: '状态二/状态栏：探测失败时的措辞（与「未安装」明确分开）',
      },
      {
        text: 'webview 内读取被响应头策略拒绝',
        where:
          'TCP 通但 webview 读不到时的提示 —— 这条文案在，说明"判定只看 TCP、浏览器只做诊断"还在。' +
          '2026-10-27 改写：旧文案是「可能被代理/安全软件挡住」，实测证明主因是 ST 自己的 ' +
          'Cross-Origin-Resource-Policy，那句话把排查方向带偏过一整轮',
      },
      {
        text: '这个目录里没有 start.bat，而系统 PATH 里找不到 node.exe',
        where: '启动失败且是「程序不存在」时的翻译（生产缺陷里日志 0 字节的那条现场）',
      },
    ],
  },
  {
    feature: 'T15.7',
    title: '上下文预算提示：AI 响应配置页显示预算与上次用量',
    since: '0.1.7',
    expect: [
      {
        text: '上下文预算',
        where: '聊天设置 → AI 响应配置（表单顶部）',
      },
      {
        text: '超了就自动略过最早的对话',
        where: '同上，预算框副标题（说明超了会怎样）',
      },
    ],
  },
  {
    feature: 'T18',
    title: '本地卡导入：卡片页可以直接从手机里选 PNG / JSON 导入卡片',
    since: '0.1.8',
    expect: [
      {
        text: '从手机导入卡片',
        where: '卡片 Tab 顶部动作行（原「开场与示例」之上）',
      },
      {
        text: 'PNG 卡或 JSON 卡。TXT 请在桌面端导入。',
        where: '同上，动作行下方的说明',
      },
    ],
  },
  {
    /*
     * v0.2.0 主功能。**桌面端与安卓端各登记一条** —— 两端是两份独立产物：
     * 桌面端进 MSI，安卓端进 APK。只登记一端的话，另一端的构建绿了
     * 也不代表这个功能在里面。
     *
     * ★ 桌面端这条查的是「角色提示词」板块的标题与说明段首句。
     *   为什么挑这两句：标题恒在（板块折叠时也渲染），说明句紧随其后，
     *   两者同时命中基本等于"这一块真的被打进去了"。
     *   不查输入框的 placeholder —— 它随草稿/已保存两态变化，不稳。
     */
    feature: 'v0.2.0-提示词-桌面',
    title: '桌面端「角色提示词」板块：编辑角色专属提示词与开关/正文覆盖',
    since: '0.2.0',
    expect: [
      {
        text: '角色提示词',
        where: '左栏第九块（世界书之后）的板块标题',
      },
      {
        text: '专属条目',
        where: '板块内第一段的标题',
      },
      {
        text: '覆盖全局',
        where: '板块内第二段的标题',
      },
    ],
  },
  {
    feature: 'v0.2.0-提示词-安卓',
    title: '安卓端「提示词管理」：全局 / 本角色两档作用域',
    since: '0.2.0',
    expect: [
      {
        text: '只这个角色',
        where: '提示词页作用域切换条的右档副标题',
      },
      {
        text: '改动只留在这个角色上',
        where: '同一页的汇总条副标题（角色作用域）',
      },
      {
        text: '这些设置存在角色卡里',
        where: '同一页的上限计数条下方',
      },
    ],
  },
  {
    /*
     * 修「自签证书被拒」（2026-11-17）。三条各钉一处，合起来等于
     * "证书这条路真的通了"，而不只是"代码编译过了"：
     *
     *   ① 确认框标题        —— 说明有出口（原来只有一句"无法连接"）
     *   ② 门禁那一档        —— 说明"连不上"不再被说成"已就绪"
     *   ③ 探测结果那半句    —— 说明面板认得出证书问题
     *
     * ★ 为什么不挑 `server_http_request` 这个命令名：它是 ASCII，
     *   而 Tauri 的 dist 是 brotli 压缩后嵌进壳里的（memory §150），
     *   在 .msi / .so 里搜不到任何压缩后的串。哨兵只查 dist，
     *   所以这里必须挑**前端真的渲染出去的中文**。
     */
    feature: 'v0.2.0-自签证书-桌面',
    title: '桌面端：自签证书不再一律拒连，确认风险后可继续同步',
    since: '0.2.0',
    expect: [
      {
        text: '这个服务器的证书不受信任',
        where: '首次探测到自签证书时弹出的确认框标题',
      },
      {
        text: '连不上服务端：同步暂时用不了',
        where: '设置页同步门禁在探测失败时的那行说明',
      },
      {
        text: '确认风险后可以继续',
        where: '同一个设置页里探测结果那一行（证书类失败的尾句）',
      },
    ],
  },
  {
    /*
     * v0.2.2：生成中断时的提醒（`shared/src/chat/stream.ts` 的 `finalizeOutput`）
     *
     * 为什么要盯这句话：它出现的前提是**整条 `sawDone` 链路都在工作**
     * （Rust 的 `StreamOutcome.saw_done` → 桥的 `done.sawDone` →
     * `StreamState.sawEnd` → 这个文案）。任何一环被改掉，用户就又回到
     * "半截回复显示成完整回复"的状态，而那种情形在界面上**看不出来** ——
     * 只有运维对账时才发现少了一半。
     *
     * 同一次改动还有「发送」按钮在生成中变「停止」，但那是两个字、
     * 过短（`validateRegistry` 要求 ≥4 字符），改由
     * `test/chat-stop-button.test.mjs` 做结构判据。
     */
    feature: 'v0.2.2-生成中断可见',
    title: '流式生成被上游掐断时明确指出"回复可能不完整"，并提供停止按钮',
    since: '0.2.2',
    expect: [
      {
        text: '回复可能不完整',
        where: '上游没发结束标记就断连时，回复落定后的提示条',
      },
    ],
  },
  {
    /*
     * 桌面端「登录设备」（2026-11-26）。
     *
     * 三条都挑前端真的渲染出去的中文。服务端的会话端点名是 ASCII，dist 被
     * brotli 压进壳里之后，在 exe/MSI 里搜不到（memory §150）。
     */
    feature: 'v0.2.3-登录设备',
    title: '桌面端：账户面板能看登录设备、退出单台、退出其它设备',
    since: '0.2.3',
    expect: [
      {
        text: '登录设备',
        where: '账户面板 → 登录设备 → 区块标题',
      },
      {
        text: '退出其它设备',
        where: '同一区块底部的按钮',
      },
      {
        text: '当前设备',
        where: '会话列表里当前会话的标记',
      },
    ],
  },
  {
    /*
     * 安卓端账户页（2026-11-28）。仓库 Tab 改名为账户，原仓库与令牌内容保留，
     * 新增账户自助与登录设备。挑的都是页面真渲染的中文。
     */
    feature: 'v0.2.4-安卓账户',
    title: '安卓端：仓库页改成账户页，能看登录设备并退出其他设备',
    since: '0.2.4',
    expect: [
      {
        text: '登录设备',
        where: '安卓账户页 → 登录设备 → 区块标题',
      },
      {
        text: '修改用户名',
        where: '账户自助的改名按钮',
      },
      {
        text: '退出其他设备',
        where: '登录设备区块底部的按钮',
      },
    ],
  },
];

/** 递归列出目录下所有文件（相对路径，正斜杠） */
function listFiles(dir, base = '') {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = base === '' ? entry.name : `${base}/${entry.name}`;
    if (entry.isDirectory()) out.push(...listFiles(join(dir, entry.name), rel));
    else out.push({ rel, path: join(dir, entry.name), bytes: statSync(join(dir, entry.name)).size });
  }
  return out;
}

/** 该文件是否参与哨兵扫描 */
export function isScannable(rel) {
  if (EXCLUDE_SUFFIXES.some((suffix) => rel.endsWith(suffix))) return false;
  return SCAN_EXTENSIONS.some((ext) => rel.endsWith(ext));
}

/**
 * 在 dist 的构建产物里查哨兵。
 *
 * @param {string} distDir
 * @returns {{
 *   ok: boolean,
 *   results: Array<{feature: string, title: string, text: string, where: string,
 *                   hits: number, file: string|null}>,
 *   problems: string[],
 *   scanned: { files: number, bytes: number, skipped: number },
 * }}
 */
export function checkSentinels(distDir) {
  const problems = [];
  const all = listFiles(distDir);
  if (all.length === 0) {
    return {
      ok: false,
      results: [],
      problems: [`产物目录不存在或为空：${distDir}`],
      scanned: { files: 0, bytes: 0, skipped: 0 },
    };
  }

  const scannable = all.filter((file) => isScannable(file.rel));
  const skipped = all.length - scannable.length;
  if (scannable.length === 0) {
    return {
      ok: false,
      results: [],
      problems: [`没有可扫描的构建产物（${all.length} 个文件全是 .map）`],
      scanned: { files: 0, bytes: 0, skipped },
    };
  }

  // 一次性读进内存：dist 只有几 MB，比逐条哨兵反复读盘快得多
  const contents = scannable.map((file) => ({
    rel: file.rel,
    text: readFileSync(file.path, 'utf8'),
  }));

  const results = [];
  for (const group of FEATURE_SENTINELS) {
    for (const item of group.expect) {
      let hits = 0;
      let firstFile = null;
      for (const content of contents) {
        const count = content.text.split(item.text).length - 1;
        if (count > 0) {
          hits += count;
          if (firstFile === null) firstFile = content.rel;
        }
      }
      results.push({
        feature: group.feature,
        title: group.title,
        text: item.text,
        where: item.where,
        hits,
        file: firstFile,
      });
      if (hits === 0) {
        problems.push(
          `${group.feature} 哨兵缺失：「${item.text}」（应出现在 ${item.where}）` +
            ` —— 说明 dist 不是当前这一版，别打包`,
        );
      }
    }
  }

  return {
    ok: problems.length === 0,
    results,
    problems,
    scanned: {
      files: scannable.length,
      bytes: scannable.reduce((sum, file) => sum + file.bytes, 0),
      skipped,
    },
  };
}

/**
 * 表自身的一致性检查（供测试用，构建时也顺手跑一遍）。
 *
 * 三条：文案不能太短（否则到处命中，等于没查）、同组内不许重复、
 * `since` 必须是版本号形态。哨兵表一旦退化，这套检查就废了。
 *
 * @returns {string[]} 问题列表，空数组表示正常
 */
export function validateRegistry() {
  const problems = [];
  if (FEATURE_SENTINELS.length === 0) problems.push('哨兵表是空的');
  for (const group of FEATURE_SENTINELS) {
    if (!/^\d+\.\d+\.\d+$/.test(group.since)) {
      problems.push(`${group.feature} 的 since 不是版本号：${group.since}`);
    }
    if (group.expect.length === 0) problems.push(`${group.feature} 没有任何 expect 项`);
    const seen = new Set();
    for (const item of group.expect) {
      if (item.text.length < 4) {
        problems.push(`${group.feature} 的哨兵过短（<4 字符）：${item.text} —— 满屏都会命中，等于没查`);
      }
      if (seen.has(item.text)) problems.push(`${group.feature} 的哨兵重复：${item.text}`);
      seen.add(item.text);
      if (typeof item.where !== 'string' || item.where.trim() === '') {
        problems.push(`${group.feature} 的哨兵没写「在哪看得见」：${item.text}`);
      }
    }
  }
  return problems;
}
