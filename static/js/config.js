/* =====================================================================
 *  config.js —— 全局配置（你以后只改这里）
 *  考研个人网站 · 免费三端同步
 * ===================================================================== */

window.APP_CONFIG = {
  /* ⭐ 应用版本号（每次代码改动必须升级，前端会自动检测版本变化并清空旧缓存）
   *    命名规则：v主版本.次版本.补丁（如 v1.0.5）
   *    主版本=大改版 / 次版本=新功能 / 补丁=bug修复 */
  APP_VERSION: "v1.154.0",

  /* ---------------------------------------------------------------
   *  Supabase 三端同步配置
   *  ---------------------------------------------------------------
   *  ⚠️ 默认用「本地存储 + 同浏览器多标签同步」即可立即使用。
   *  要手机/电脑/平板「跨设备」实时同步，需：
   *    1) 去 https://supabase.com 免费注册，新建一个 project；
   *    2) 在 Project Settings → API 找到 URL 和 anon public key；
   *    3) 把下面的 SUPABASE_URL / SUPABASE_ANON_KEY 填上；
   *    4) 在 Supabase SQL Editor 执行本仓库 sql/schema.sql 建表。
   *  不填也能用（数据存在本机浏览器），只是不能跨设备。
   * ------------------------------------------------------------- */
  SUPABASE_URL: "https://nkwwtlgpfvhzetjsssvj.supabase.co",
  SUPABASE_ANON_KEY: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5rd3d0bGdwZnZoemV0anNzc3ZqIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODc3NDI2MDUsImV4cCI6MjEwMzMxODYwNX0.UCXhEKqe08d4h74w9hExZe9XGKjIzZVQXQFHLYcddS8",

  /* 单用户标识：跨设备用同一个 user_id 即可共享同一份数据。
   * 你可以三端都填同一个固定字符串（如 "chenbenzhen"）。 */
  USER_ID: "kaoyan_user_default",
  SYNC_CHANNEL: "kaoyan-sync",     // BroadcastChannel 同浏览器多标签同步频道名

  /* ⭐ 拉取超时（毫秒）：supabase-js 默认**不设超时**，弱网/被墙时请求会一直挂着，
   *   表现为「同步按钮点了没反应、永远停在同步中」。所有读路径统一套这个超时。
   *   超时后本轮跳过（不落地半截数据），下一轮自然重试。默认 10000，改小更灵敏、改大更耐心。 */
  SYNC_TIMEOUT_MS: 10000,

  /* ⭐ 写入超时（毫秒，v1.22.5）：同样因为 supabase-js 不设超时——写入挂住会把
   *   「开始/暂停/停止」的串行队列卡死（后面每一次点击都排队等它 → 表现"暂停后卡死、
   *   点了没反应、按钮全灰"）。超时按"结果未知"处理：**不回滚本地**（回滚会抹掉你刚
   *   做的操作），标记待重推后由心跳/轮询自愈。默认 8000，弱网可调大（如 15000）。 */
  SYNC_WRITE_TIMEOUT_MS: 8000,

  /* 考研初试日期（默认占位，改成你的真实日期） */
  EXAM_DATE: "2026-12-19",

  /* ★ v1.27.5 小倒数日（首页倒计时卡副行展示）：主倒数日=考研初试（恒定，避免麻木），
   * 小倒数日=阶段性节点，日期到了自动消失/显示「今天」
   * ★ v1.44.0 新增 monthEnd 类型：`{ monthEnd: true }` = 「距离本月结束还有 X 天」，
   *   日期**自动跟随当月最后一天**（10 月 → 10-31，11 月 → 11-30…），跨月自动重置、永不过期，
   *   不用每月手改配置。label 里的「本月」会在渲染时替换成实际月份（如「10月结束」）。
   *   两种写法可混用：固定日期用 date，滚动月末用 monthEnd。 */
  MINI_COUNTDOWNS: [
    { label: "出科理论考试", date: "2026-10-11" },
    { label: "本月结束", monthEnd: true },
    { label: "六级考试", date: "2026-12-12" }
  ],

  /* 每日目标学习时长（小时），用于首页进度与学霸指数 */
  DAILY_GOAL_HOURS: 8,

  /* ⭐ 学习大块（按三餐切分，符合你的「大块学习」心智模型）
   * 2026.11.15 起按《小本子规则部考研时间课程表》执行：
   * 早块 = 上午自习 8:30~12:30；午块 = 午餐后 12:30~18:00（含午餐/午休/下午自习）；晚块 = 晚自习 18:30~24:00
   * （起床 8:30 普通日；前一天凌晨 1 点后上床的按 9:00，仅作息对照不入配置）
   * 改这里即可调整你的作息边界（24 小时制 HH:MM，支持 "24:00" 表示午夜）。 */
  TIME_BLOCKS: {
    /* ★ v1.73.0（用户 2026.10.19 批准）：wake 08:00 → 07:00，与作息表「7:00 起床」对齐。
     *   07:00–08:00 是起床（实习日）段；改前 wake=08:00 使这一小时不在任何大块内，
     *   通话置后推断（call.js blockHasStudyAfter）对它完全沉默（"尚未确认垃圾时间"），
     *   勾了垃圾时间就直接放行。改后归入上午大块：机器主动提示「本大块后面还排着学习」
     *   （建议不接·可一键绕过）；勾「当前是垃圾时间」仍可接，实际权限不变。
     *   归块统计只认 study 类记录（起床段记 meal/prep），统计数字不受影响。 */
    /* ★ v1.127.0（规则部 2026.11.15 新表）：wake 07:00→08:30、lunch 12:00→12:30、
     *   sleep 23:40→24:00（晚自习延长到 24:00），dinner 18:00 不变。
     *   下方 v1.73.0 的注释是修订轨迹，保留原样不回改。 */
    /* ★ v1.144.0（用户 2026-11-20 指定）：sleep 24:00 → **23:40**。
     *   「每日的晚自习结束时间改为 23 点 40 分」，作息表同步：18:30–23:40 晚上自习、
     *   23:40–00:30 洗漱（这段并入原 00:00–00:30 的洗漱段）。0:30 上床不变。
     *   ⚠️ 这里是「晚块终点」的唯一配置源：clock.js 距睡觉倒计时、home.js 加时自习窗口
     *      （晚自习结束后才算加时）、通话侧 23:40 起切延展段，全都读它。
     *   ⚠️ 仍允许写 "24:00" 表示午夜，toMin 得 1440，判定分支已支持；本版不用。 */
    wake:   "08:30",   // 上午大块起点（对齐 11.15 作息表 8:30 起床；不是自习起点）
    lunch:  "12:30",   // 午餐（早块结束 / 午块起点）
    dinner: "18:00",   // 晚餐（午块结束 / 晚块起点）
    sleep:  "23:40"    // 每日自习结束（晚块终点；23:40~00:30 洗漱，0:30 上床）
  },
  /* 每块每日目标学习时长（小时）。三块合计≈每日目标，可按你节奏改。 */
  BLOCK_GOAL_HOURS: { morning: 3, afternoon: 2.5, evening: 2.5 },

  /* 主题色（洛天依蓝） */
  THEME_COLOR: "#66ccff",
  THEME_COLOR_DARK: "#3399ee",

  /* ⭐ 时间记录系统 · 分类体系（对标爱时间/时间日志）
   * category = 一级分类（大类），sub_category / tag = 二级标签（细项）
   * 颜色用于时间轴、饼图等可视化。 */
  TIME_CATEGORIES: [
    { key: "study",    label: "学习", color: "#0d9488", icon: "book-open",  countTowardGoal: true,
      subs: [
        { key: "xizong",  label: "学西医综合", color: "#0d9488" },
        { key: "english", label: "学英语",     color: "#14b8a6" },
        { key: "politics",label: "学政治",     color: "#2dd4bf" },
        { key: "study_other", label: "学习其他", color: "#99f6e4" },
        { key: "enter_state", label: "进入学习状态", color: "#0d6b4d" }
      ]
    },
    { key: "work",     label: "工作", color: "#1e40af", icon: "briefcase",  countTowardGoal: false,
      subs: [
        { key: "intern",  label: "实习",     color: "#3b82f6" },
        { key: "sidejob", label: "副业",     color: "#60a5fa" },
        { key: "class_committee", label: "班委", color: "#2563eb" },   // v1.22.3 新增
        { key: "research", label: "科研",    color: "#1d4ed8" },       // v1.22.3 新增
        /* ★ v1.98.0（用户 2026-10-26 指定）：跑 AI 归入「工作」而非「学习」——
         *   等待模型跑完的时间里仍然是工作时间占用，但它**不是**有效学习时长，
         *   放在 work 下才不会被统计进备考时长；单独给靛蓝色，和副业/科研一眼分开。
         *   ⚠️ key 必须全局唯一：另一个 rule_break 在 call 分类下已存在（历史遗留），
         *     本次新增一律用全新键，不与任何既有 sub 重名。 */
        { key: "ai_run",   label: "跑AI",    color: "#6366f1" }        // v1.98.0 新增
      ]
    },
    { key: "internship", label: "实习", color: "#0891b2", icon: "briefcase", countTowardGoal: false,
      /* 独立「实习」分类（v1.11.5，用户指定）：与旧「工作」并存，旧数据不迁移。
       * 默认项 intern_general 用新键，避免与 work>intern 撞键（catMeta 按键搜索会串）。 */
      subs: [
        { key: "intern_general",  label: "实习",             color: "#0891b2" },
        { key: "write_records",   label: "书写病历",         color: "#0e7490" },
        { key: "teach_effective", label: "教学活动（有效）", color: "#06b6d4" },
        { key: "teach_costly",    label: "教学活动（费时）", color: "#67e8f9" },
        { key: "self_improve",    label: "自我提升",         color: "#22d3ee" },
        { key: "finish_tasks",    label: "完成任务",         color: "#a5f3fc" },
        { key: "exam_prep",       label: "备考",             color: "#0369a1" },   // v1.22.3 新增
        /* ★ v1.98.0（用户 2026-10-26 指定）：实习细分补齐「查房 / 讲座」——
         *   原先只有「书写病历 / 教学活动 / 自我提升」等，查房这种每天固定占用的
         *   科室活动只能记成笼统的「实习」，看不出时间花在哪。
         *   讲座单独一根：它是被动输入，和有效动手工作的性质不同，日后好分开看。 */
        { key: "ward_round",      label: "查房",             color: "#0c4a6e" },   // v1.98.0 新增
        { key: "lecture",         label: "讲座",             color: "#38bdf8" }    // v1.98.0 新增
      ]
    },
    { key: "meal",     label: "吃饭", color: "#ea580c", icon: "utensils",   countTowardGoal: false,
      subs: [
        { key: "regular", label: "正餐",     color: "#ea580c" },
        { key: "snack",   label: "吃零食",   color: "#f97316" }
      ]
    },
    /* ★ v1.132.0（用户 2026-11-16）：新增二级「洗漱」并设为**默认** ——
     *   首页「08:30–09:00 起床（普通日）」的一键跳转改指 家务·洗漱
     *   （原为「吃饭 · 正餐」，v1.62.0 的旧口径）。「洗澡」退为非默认项。
     *   ⚠️ def 只有「洗漱」一个；defaultSubOf() 靠它决定切到「家务」时预选哪个，
     *      也给「二级可取消、只记一级」的回落提供锚点（见 timer.js renderSubCatPicker）。 */
    { key: "housework",label: "家务", color: "#78350f", icon: "home",       countTowardGoal: false,
      subs: [
        { key: "wash_up",     label: "洗漱",     color: "#92400e", def: true },
        { key: "shower",      label: "洗澡",     color: "#a16207" },
        { key: "brush_teeth", label: "刷牙",     color: "#b45309" },
        { key: "laundry",     label: "洗衣服",   color: "#ca8a04" },
        { key: "cleaning",    label: "打扫卫生", color: "#d97706" }
      ] },
    { key: "sports",   label: "运动", color: "#ca8a04", icon: "dumbbell",   countTowardGoal: false, subs: [] },
    { key: "commute",  label: "通勤", color: "#6b7280", icon: "bus",        countTowardGoal: false,
      subs: [
        { key: "commute_general", label: "通勤",         color: "#6b7280", def: true },
        { key: "wash_commute",    label: "洗漱+通勤",    color: "#9ca3af" }
      ] },
    /* 休息用**紫罗兰**色系（v1.22.3 用户反馈：原来的绿和学习/自习的青色太像，
     * 分类色在计时芯片与统计里分不出。学习=青绿，休息=紫，一眼可辨） */
    { key: "rest",     label: "休息", color: "#7c3aed", icon: "coffee",     countTowardGoal: false,
      /* v1.22.1：默认项「休息」= 休息副站联动所用（startRest / rest.js 识别时带此二级） */
      subs: [
        { key: "rest_general", label: "休息",   color: "#7c3aed", def: true },
        { key: "music",        label: "听音乐", color: "#8b5cf6" }
      ] },
    { key: "entertain",label: "娱乐", color: "#db2777", icon: "gamepad-2",  countTowardGoal: false,
      subs: [
        { key: "game",       label: "游戏",         color: "#f472b6" },
        { key: "video",      label: "刷视频",       color: "#e879f9" }
      ]
    },
    /* ★ v1.143.0（用户 2026-11-19 指定）：通话边界的二级要能与「其他」区分开 ——
     *   ① 「违规」改名「违规通话行为」：它说的是**一通电话本身违规**（接了不该接的、
     *      超时硬聊），是具体行为，不是笼统的"这段时间违规"；
     *   ② 新增「规则部特殊允许的通话行为」：规则部事先/事后认定这通电话没问题，
     *      记下来是为了事后复盘时**不把它当违规**看，而不是事后改账。
     *   ⚠️ key 全局唯一：`call_allowed` 是新键；`rule_break` 与 other 分类下的同名键
     *      历史遗留（两处 label 不同，取标签时必须带上一级分类，见 rec-edit.js 的 catHint）。 */
    { key: "call",     label: "通话边界", color: "#66ccff", icon: "phone",      countTowardGoal: false,
      subs: [
        { key: "linyuchen", label: "通话", color: "#3399ee" },
        { key: "rule_break", label: "违规通话行为", color: "#ef4444" },
        /* ★ v1.144.0（用户 2026-11-20 指定）：配色与「通话」一致（#3399ee）。
         *   原 v1.143.0 给了绿色 #10b981 —— 绿色在本站是**学习**色（study 一级
         *   #0d9488 及其浅色子项），通话域用绿会让人一眼以为是学习记录。
         *   ⚠️ 「特殊允许」只是性质标签，与「通话」同色不代表它算另一种时长；
         *      区分靠文字标签，不靠颜色（同域同色才符合"一个域一个色系"的视觉直觉）。 */
        { key: "call_allowed", label: "规则部特殊允许的通话行为", color: "#3399ee" }
      ]
    },
    { key: "other",    label: "其他", color: "#a16207", icon: "layers",     countTowardGoal: false,
      subs: [
        { key: "other",         label: "其他",             color: "#a16207" },
        { key: "rule_analyze",  label: "规则部分析事件",   color: "#ca8a04" },
        /* ★ v1.143.0（用户 2026-11-19 指定）：原名「违反规则部的事件」。
         *   改成「违反规则部的时间」是为了和通话边界下的「违规通话行为」**一眼分开**：
         *   这一条是笼统的"这段时间我违规了"（刷手机、拖延、破功等），
         *   那一条是具体的"这通电话不该接"。同 key 不同义，标签必须带分类看。 */
        { key: "rule_break",    label: "违反规则部的时间", color: "#1c1917" },
        { key: "study_materials", label: "整理学习资料等", color: "#ea580c" },
        /* ★ v1.98.0（用户 2026-10-26 指定）：外出采买单独一根，别混进笼统的「其他」。 */
        { key: "shopping",        label: "购物",           color: "#f59e0b" }    // v1.98.0 新增
      ]
    },
    { key: "sleep",    label: "睡觉", color: "#1e40af", icon: "moon",       countTowardGoal: false,
      subs: [
        { key: "long_sleep", label: "长睡觉", color: "#2563eb", def: true },
        { key: "nap",        label: "小憩",   color: "#3b82f6" },
        { key: "noon_rest",  label: "午休",   color: "#60a5fa" },
        /* ★ v1.147.0（用户 2026-11-29 指定）：起床确认 → 下床打卡的间隔记录。
         *   source = "wake_check"，起止 = T0(已确认起床) → T1(已下床)，
         *   只在 T1 落下时才写这条记录；撤销下床走 Store.deleteTimeRecord() 标准出口。
         *   ⚠️ 用全新 key，不与任何既有二级重名（catMeta 按 key 全局扫会串）。 */
        { key: "wake_gap",   label: "起床间隔", color: "#93c5fd" }
      ]
    }
  ],
  /* 常用标签（打标签用，对标时间日志） */
  COMMON_TAGS: ["高效", "低效", "专注", "摸鱼", "西综", "英语", "政治", "刷题", "背书", "听课", "Anki", "实习碎片时间", "实习大块时间", "普通碎片时间"],

  /* 「开始吃饭」默认时长（分钟，分度值 5） */
  MEAL_DEFAULT_MINUTES: 30,
  MEAL_STEP_MINUTES: 5,
  /* 三餐对应的块切换：早块→午饭→午块，午块→晚饭→晚块 */
  MEAL_OF_BLOCK: { morning: "lunch", afternoon: "dinner" },

  /* 任务与时间记录联动（任务计时→专注时长累计/完成状态更新）。
   * 必须保持 true：设为 false 时任务页「开始/完成」只改一半状态（曾导致任务永远卡在
   * 计时中、专注时长恒为 0）。不要随意关闭。 */
  TASKS_LINK_TO_TIME_RECORDS: true,

  /* =====================================================================
   * ★ v1.147.0 起床打卡（用户 2026-11-29 指定）——所有阈值/开关集中此处，改数字即可。
   *   流程：主页按钮「已确认起床」→ 倒计时 →「已下床」→ 记录 T0→T1 间隔。
   *   规则源 = 11.15 时间表起床段 note（此处只放机器判定参数，原文仍在 schedule-data.js）。
   * ⚠️ 可逆可调：enabled=false 一键关掉整块（UI 隐藏、不写任何数据）；阈值改这里不用翻代码。
   * ⚠️ 不自动记违规：autoViolation 恒 false —— 违规目前「手动记录、只展示提醒」，
   *    绝不接 violation.js 的 viol- 前缀（那会触发 2 天惩罚期，与本功能无关）。 */
  WAKE_CHECK: {
    enabled: true,               // 总开关：false = 卡片隐藏、按钮无副作用
    countdownMin: 15,            // 倒计时总时长（分钟）；沿用现有 UI.buzz/beep，不新增提醒机制
    vibrateAtMin: 10,            // 第 N 分钟短提醒（一次性守卫；仅当前页可见时触发）
    normalMaxMin: 15,            // 间隔 ≤ 此值 = 正常，不提醒违规
    noNapOverMin: 25,            // 间隔 > 此值 = 取消当日午睡（时间轴红标 + 顶部提示条）
    offBedDeadline: "10:00",     // 下床时刻 > 此点 = 取消当日午睡（与上一条独立、任一命中）
    showFrom: "06:00",           // 卡片展开窗口起点（06:00–11:00）；窗口外默认折叠，可点开补记
    showTo: "11:00",             // 窗口终点；之外卡片折叠成一行，顶部仍留「今日未打卡 · 补记」
    autoViolation: false         // 恒 false：违规手动登记、仅展示，不写 viol- 行
  }
};
