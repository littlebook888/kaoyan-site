/* =====================================================================
 *  timer.js —— 计时器核心（正计=打点 / 倒计时 · 三端同跑同控）
 *  三套系统关系：
 *   1. 时间记录系统（time_records）= 主线，所有计时结果都写入这里
 *   2. 正计时 = 打点计时模式：开始=打卡、停止=下班，自动写入时间记录
 *   3. 倒计时 = 独立工具：学/休类结束后默认写入时间记录
 * ===================================================================== */
(function () {
  const C = window.APP_CONFIG;
  const Store = window.Store;
  let at = null;            // 当前活动计时会话
  let mode = "countdown";   // countdown | countup
  let digits = "004500";    // 倒计时设定（保留用于兼容）
  let touched = false;      // 是否已开始输入（首次数字键清空重新输入）
  let selected = "m";       // 选中的单位（拖动/滚轮作用对象）
  let finished = false;

  /* 超时计时器（v1.24.0）：倒计时铃响后没开始下一段 → 悬浮 pill 显示"已超时多久"。
   * 纯设备本地的显示状态：不写 active_timer/Store（铃响后 active_timer 已删除并广播 STOP，
   * 写回会和 10s 停止保护窗、远端停止墓碑打架）；LS 持久化以便刷新后恢复显示；
   * 本机开新计时、或其他设备开始计时（订阅回调收到 at）即清除。 */
  const OT_LS_KEY = "kaoyan:overtime_since";
  let overtimeSince = 0;    // 铃响归零时刻（ms）；0 = 无超时
  let overtimeInfo = null;  // { kind } —— 用于文案（学习/休息/倒计时）
  function saveOvertime() {
    try {
      if (overtimeSince) localStorage.setItem(OT_LS_KEY, JSON.stringify({ since: overtimeSince, kind: (overtimeInfo && overtimeInfo.kind) || "" }));
      else localStorage.removeItem(OT_LS_KEY);
    } catch (e) {}
  }
  function loadOvertime() {
    try {
      const raw = localStorage.getItem(OT_LS_KEY);
      if (!raw) return;
      const v = JSON.parse(raw);
      if (v && typeof v.since === "number" && v.since > 0) {
        overtimeSince = v.since;
        overtimeInfo = { kind: v.kind || "" };
      }
    } catch (e) {}
  }
  function clearOvertime() {
    if (!overtimeSince) return;
    overtimeSince = 0; overtimeInfo = null;
    saveOvertime();
    const pill = document.getElementById("overtimePill");
    if (pill) pill.style.display = "none";
  }
  function overtimeKindText(kind) {
    return kind === "study" ? "学习" : (kind === "break" || kind === "rest") ? "休息" : "倒计时";
  }
  /* ★ v1.93.0 通话边界 · 挂断过渡（用户 2026-10-25 指定）
   *   ① 通话倒计时剩 <3 分钟 → 亮出前往「挂断话术」的链接（不等铃响，那时候人还在通话里）；
   *   ② 铃响后仍没手动处理 → 自动进入**第二轮 3 分钟**挂断过渡：
   *      给"说什么 / 做什么"的实操指南，并宣告规则——超过这 3 分钟即可能构成违规（规则⑬
   *      「3 分钟内必须挂断」· 2026.10.25 起触发情形扩为三种）。
   *   判据复用既有的 overtimeSince（铃响归零时刻），不新增状态机：
   *   它是"铃响后没开下一段"的唯一事实源，且与 LS 持久化、跨设备清除同源。 */
  const HANGOVER_MS = 3 * 60 * 1000;
  const HANGUP_HINT_MS = 3 * 60 * 1000;
  function isCallKind(k) { return k === "call" || k === "call_boundary"; }
  function fmtDur(ms) { return fmt(Math.max(0, Math.round(ms / 1000))); }
  /* ① 倒计时进行中的收尾提示 */
  function renderCallHangupHint(remainingSec, kind) {
    const box = document.getElementById("callHangupHint");
    if (!box) return;
    const on = !!kind && isCallKind(kind) && remainingSec > 0 && remainingSec <= HANGUP_HINT_MS / 1000;
    if (!on) { box.style.display = "none"; return; }
    box.style.display = "";
    const el = document.getElementById("callHangupLeftPre");
    if (el) el.textContent = fmt(remainingSec);
  }
  /* ② 铃响后的挂断过渡（第二轮 3 分钟） */
  function renderCallHangover() {
    const box = document.getElementById("callHangoverBox");
    if (!box) return;
    const kind = (overtimeInfo && overtimeInfo.kind) || "";
    if (!overtimeSince || !isCallKind(kind)) { box.style.display = "none"; return; }
    const elapsed = Date.now() - overtimeSince;
    const left = Math.max(0, HANGOVER_MS - elapsed);
    const over = elapsed >= HANGOVER_MS;
    box.style.display = "";
    const leftEl = document.getElementById("callHangoverLeft");
    if (leftEl) leftEl.textContent = fmt(Math.round(left / 1000));
    const warnEl = document.getElementById("callHangoverWarn");
    if (warnEl) {
      if (over) {
        warnEl.style.display = "";
        warnEl.innerHTML = "⚠️ <b>已超过挂断过渡 3 分钟</b>——按规则⑬「3 分钟内必须挂断」，" +
          "本次<b>可能已构成违规</b>。现在立刻结束通话并如实补记，不要再拖。";
      } else {
        warnEl.style.display = "none";
      }
    }
  }
  function renderOvertimePill() {
    const pill = document.getElementById("overtimePill");
    if (!pill) return;
    if (!overtimeSince) { pill.style.display = "none"; return; }
    const kindEl = document.getElementById("overtimeKind");
    if (kindEl) kindEl.textContent = overtimeKindText(overtimeInfo && overtimeInfo.kind);
    pill.style.display = "";
  }

  // 正计时：当前选中的分类和标签
  let countupCategory = "study";
  let countupSubCategory = "xizong";
  let countupTags = [];
  let countupLabel = "学西医综合";

  // 倒计时：当前选中的分类和标签
  let countdownCategory = "study";
  let countdownSubCategory = "xizong";
  let countdownTags = [];

  // 任务关联（番茄ToDo 风格）
  let linkedTaskId = null;    // 当前计时关联的任务 ID
  let estimateReminded = false; // 预估时间是否已提醒过
  let breakWarned = false;      // 休息收心预警是否已提醒过（每次休息只提醒一次）
  // 休息会话：休息按钮/快速芯片（kind=break）或计时分类选了「休息」（kind=rest）
  function isBreakSession(a) {
    return !!(a && a.mode === "countdown" && (a.kind === "break" || a.kind === "rest"));
  }
  /* ★ v1.55.0 通话边界会话：一级分类 = "call"（二级 linyuchen=通话 / rule_break=违规）。
   *   ⚠️ 与休息的 isBreakSession 不同：**不管正计时还是倒计时**都算 ——
   *     用户的原话是「正在计时通话边界（含正计时、倒计时）」，两种形态都要给入口。 */
  function isCallSession(a) {
    return !!(a && a.kind === "call");
  }
  /* 通话边界倒计时的三阶段提醒守卫：key = 剩余秒数阈值，命中一次即置位，
   * 开始新计时/停止时清空（沿用 breakWarned 的一次性写法，避免每秒重复响）。
   * 阈值集中在这里，别散进 tick —— 改一处就能改全部，断言也只查这一处。 */
  const CALL_STAGES = [[300, "5 分钟"], [180, "3 分钟"], [60, "1 分钟"]];
  let callStageFired = {};

  // 进入状态模式（带音乐倒计时 → 自动正计时）
  let focusMode = false;       // 是否处于进入状态流程
  let focusCat = "study";      // 后续正计时的分类
  let focusTags = [];          // 后续正计时的标签
  let focusLabel = "学习";     // 后续正计时的名称
  let focusMusicAudio = null;  // 音乐 Audio 对象
  let musicWanted = false;     // 是否期望音乐在放（进入状态 / 计时页手动“放音乐”都置位）
                               // 用于手机自动播放被拦截后"轻触解锁"时判断要不要补播
  /* ★ v1.153.0：手机息屏/切后台会把音频流挂起，此时 paused 可能仍是 false
   *   （"假播放"：按钮显示暂停音乐、进度条卡住、却没声音）。原来的每秒自检只看
   *   audio.paused，假播放时不会补播；用户看到的就是"点了播放却一直没声"。
   *   这里用「进度是否推进」判定真活跃，卡住 N 秒即视为挂起并主动重播。 */
  const MUSIC_STALL_SEC = 4;   // 连续 4 秒进度不动 → 判挂起
  let musicLastTick = 0;       // 上次自检观测到的 currentTime
  let musicStallTicks = 0;     // 连续停滞秒数

  let displayEl, tagEl, startBtn, pauseBtn, stopBtn;
  let setupPanel, runPanel, countdownSetup, countupNote, timeInputEl, numpadEl, modeToggleEl;
  let catChipsEl, tagChipsEl, tagInputEl;
  let replayMusicEl = null, musicBtnTextEl = null;   // 放音乐按钮（正/倒计时运行中显示）

  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

  // 「一键同步」结果 → 人话（不再无条件说"已拉取"，跳过/失败要讲清楚）
  function describeSyncResult(res, costMs) {
    const cost = costMs ? `（${(costMs / 1000).toFixed(1)} 秒）` : "";
    if (!res || !res.ok) {
      return res && res.reason === "offline"
        ? "当前仅本机模式，无云端可同步"
        : "同步失败：网络异常，稍后再试";
    }
    const st = res.status || {};
    const names = { active_timer: "计时状态", time_records: "时间记录", study_sessions: "历史会话", tasks: "任务", events: "事件", goals: "目标" };
    const updated = Object.keys(st).filter(k => st[k] === "updated").map(k => names[k] || k);
    const dirty = Object.keys(st).filter(k => st[k] === "dirty").map(k => names[k] || k);
    const timeouts = Object.keys(st).filter(k => st[k] === "timeout").map(k => names[k] || k);
    const errors = Object.keys(st).filter(k => st[k] === "error").map(k => names[k] || k);
    const parts = [];
    parts.push(updated.length ? `已更新：${updated.join("/")}${cost}` : `云端无新数据（本地已是最新）${cost}`);
    if (dirty.length) parts.push(`跳过：${dirty.join("/")}（本机有未推送的修改，稍等自动对齐）`);
    if (timeouts.length) parts.push(`超时：${timeouts.join("/")}（网络太慢，已放弃本轮，可稍后再点）`);
    if (errors.length) parts.push(`失败：${errors.join("/")}`);
    return parts.join(" · ") + " ✅";
  }

  // 分类元数据
  function catMeta(key) {
    const list = C.TIME_CATEGORIES || [];
    return list.find(c => c.key === key) || { label: key, color: "#999", icon: "layers" };
  }
  function kindLabel(k) { return catMeta(k).label; }
  // 一级分类的默认二级：优先 config 里标了 def: true 的那一项，否则取第一项。
  // 睡眠当年就是"默认第一项"会选到「小憩」，才需要特判；现统一走 def 标记。
  function defaultSubOf(cat) {
    if (!cat || !Array.isArray(cat.subs) || cat.subs.length === 0) return null;
    return cat.subs.find(s => s.def) || cat.subs[0];
  }
  /* ★ v1.132.0：二级可以**不选**（只记一级）。这时 label 必须回落到一级分类名，
   *   否则记录上会留着上一次二级的名字、与真实分类对不上。
   *   正计时 / 倒计时 / 抽屉（补记）三处共用，避免各写一份走偏。 */
  function labelForSub(catKey, subKey) {
    if (subKey) {
      const cat = (C.TIME_CATEGORIES || []).find(c => c.key === catKey);
      const sub = cat && cat.subs ? cat.subs.find(s => s.key === subKey) : null;
      if (sub) return sub.label;
    }
    return catMeta(catKey).label;
  }
  /* 取消二级时给一句可见反馈（项目铁律：任何分支都不静默） */
  function toastSubOff(catKey) {
    if (window.UI && window.UI.showAlert) {
      window.UI.showAlert(`已取消二级标签，只记一级「${catMeta(catKey).label}」`, 1800);
    }
  }
  // 优先用二级分类名，否则用一级分类名（保证名与颜色一致）
  function categoryLabelFor(kind, subKey) {
    if (subKey) {
      const m = getCategoryMeta(subKey);
      if (m) return m.label;
    }
    return kindLabel(kind);
  }

  /* ---------- 倒计时设定（三个独立 input，系统键盘输入）---------- */
  function getHMS() {
    const hEl = document.getElementById("tiH");
    const mEl = document.getElementById("tiM");
    const sEl = document.getElementById("tiS");
    const h = hEl ? (parseInt(hEl.value) || 0) : 0;
    const m = mEl ? (parseInt(mEl.value) || 0) : 0;
    const s = sEl ? (parseInt(sEl.value) || 0) : 0;
    return { h, m, s };
  }
  function setHMS(h, m, s) {
    const c = (v, max) => String(Math.max(0, Math.min(max, v))).padStart(2, "0");
    const hEl = document.getElementById("tiH");
    const mEl = document.getElementById("tiM");
    const sEl = document.getElementById("tiS");
    if (hEl) hEl.value = c(h, 99);
    if (mEl) mEl.value = c(m, 59);
    if (sEl) sEl.value = c(s, 59);
  }
  function totalSeconds() { const { h, m, s } = getHMS(); return h * 3600 + m * 60 + s; }

  // 倒计时记忆：记住上次设定的时/分/秒，下次打开沿用
  const CD_LS_KEY = "kaoyan:countdown_hms";
  function saveCountdownHMS() {
    const { h, m, s } = getHMS();
    try { localStorage.setItem(CD_LS_KEY, JSON.stringify({ h, m, s })); } catch (e) {}
  }
  function loadCountdownHMS() {
    try {
      const raw = localStorage.getItem(CD_LS_KEY);
      if (!raw) return null;
      const v = JSON.parse(raw);
      if (v && typeof v.h === "number" && typeof v.m === "number" && typeof v.s === "number") return v;
    } catch (e) {}
    return null;
  }

  function renderTimeInput() {
    // 现在直接用 input 的 value，不需要额外渲染
    // 保留函数引用避免报错
  }

  // ▲▼ 增减 + 滚轮步进（类似闹钟滑块，支持长按连发）
  function bindStepControls() {
    const fieldIds = { h: "tiH", m: "tiM", s: "tiS" };
    const maxes = { h: 99, m: 59, s: 59 };
    function step(fieldKey, dir) {
      const { h, m, s } = getHMS();
      let v = fieldKey === "h" ? h : fieldKey === "m" ? m : s;
      let nv = v + dir;
      if (nv > maxes[fieldKey]) nv = 0;
      if (nv < 0) nv = maxes[fieldKey];
      if (fieldKey === "h") setHMS(nv, m, s);
      else if (fieldKey === "m") setHMS(h, nv, s);
      else setHMS(h, m, nv);
    }
    // 滚轮（桌面）
    Object.keys(fieldIds).forEach(k => {
      const el = document.getElementById(fieldIds[k]);
      if (!el) return;
      el.addEventListener("wheel", e => {
        e.preventDefault();
        step(k, e.deltaY < 0 ? 1 : -1);
      }, { passive: false });
    });
    // 箭头按钮 + 长按连发
    const wrap = document.getElementById("timeInput");
    if (!wrap) return;
    wrap.addEventListener("click", e => {
      const b = e.target.closest(".ti-arrow");
      if (!b) return;
      step(b.dataset.step, parseInt(b.dataset.dir) || 1);
    });
    let repeatTimer = null;
    const stopRepeat = () => { if (repeatTimer) { clearTimeout(repeatTimer); clearInterval(repeatTimer); repeatTimer = null; } };
    wrap.addEventListener("pointerdown", e => {
      const b = e.target.closest(".ti-arrow");
      if (!b) return;
      const fire = () => step(b.dataset.step, parseInt(b.dataset.dir) || 1);
      repeatTimer = setTimeout(() => {
        repeatTimer = setInterval(fire, 130);
      }, 420);
    });
    wrap.addEventListener("pointerup", stopRepeat);
    wrap.addEventListener("pointercancel", stopRepeat);
    wrap.addEventListener("pointerleave", stopRepeat);
  }

  function bindTimeInputs() {
    const hEl = document.getElementById("tiH");
    const mEl = document.getElementById("tiM");
    const sEl = document.getElementById("tiS");
    const inputs = [hEl, mEl, sEl];
    const maxes = [99, 59, 59];

    inputs.forEach((el, idx) => {
      if (!el) return;
      // 聚焦时全选
      el.addEventListener("focus", () => {
        setTimeout(() => el.select(), 0);
      });
      // 输入校验：只保留数字，限制最大值
      el.addEventListener("input", () => {
        let val = el.value.replace(/[^0-9]/g, "");
        if (val === "") { el.value = ""; return; }
        let num = parseInt(val);
        if (num > maxes[idx]) num = maxes[idx];
        el.value = String(num);
      });
      // 失焦时补零
      el.addEventListener("blur", () => {
        let num = parseInt(el.value) || 0;
        if (num > maxes[idx]) num = maxes[idx];
        el.value = String(num).padStart(2, "0");
      });
      // 按回车跳到下一个或开始
      el.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          const dur = totalSeconds();
          if (dur < 1) {
            if (window.UI && window.UI.showAlert) {
              window.UI.showAlert("请先设置倒计时时长", 2000);
            }
            return;
          }
          startCountdown(countdownCategory, dur, kindLabel(countdownCategory), [...countdownTags], countdownSubCategory);
        } else if (e.key === "ArrowRight" || e.key === "Tab") {
          if (idx < inputs.length - 1 && inputs[idx + 1]) {
            e.preventDefault();
            inputs[idx + 1].focus();
            inputs[idx + 1].select();
          }
        } else if (e.key === "ArrowLeft") {
          if (idx > 0 && inputs[idx - 1]) {
            e.preventDefault();
            inputs[idx - 1].focus();
            inputs[idx - 1].select();
          }
        }
      });
    });
  }

  /* ---------- ★ v1.121.0 选中「通话边界」分类 → 副站引导 ----------
   * 用户 2026-11-11：「在主站计时器选择『通话边界』分类时，跳出通话边界管理系统
   *   副站的快捷超链接，进行引导」。
   * 与 #callBoundaryEntry（v1.55.0，仅**正在计时**通话边界时出现）互补：
   *   这里在**还没开始计时、刚选完分类**就把入口摆到眼前，
   *   避免电话已经响了才手忙脚乱找话术。正计时 / 倒计时两个 picker 各有一条。
   * ⚠️ 显隐只读当前 mode + 选中分类，不改任何计时状态与数据。 */
  /* ★ v1.125.0（用户 2026-11-14）：引导条配色与副站「本次来电结论」的最终结论色联动。
   *   事实源只有一个 —— window.CallJudge.verdictNow()：
   *     · 副站 renderJudge() 把最终结论 d.color 写进 kaoyan:call_verdict_cache（5 分钟 / 跨时段作废）；
   *     · 缓存有效 → 用副站那次真实结论（含人工自检项），颜色字面一致；
   *     · 缓存过期 → quickVerdict() 实时速判色，徽标标「实时速判」，不冒充副站结论；
   *     · 取不到 → 中性蓝兜底 + 可见说明，绝不静默变色，也绝不藏掉入口。
   *   ⚠️ 不在这里重写判定逻辑：判定链只存在于 call.js，两处各写一套必然漂移。 */
  function ccgVerdict() {
    try {
      if (window.CallJudge && typeof window.CallJudge.verdictNow === "function") {
        const v = window.CallJudge.verdictNow();
        if (v && v.color) return v;
      }
    } catch (e) {}
    return null;
  }
  function paintCcgVerdict(el, v) {
    const c = (v && v.color) || "#66ccff";
    /* 深色结论色可直接当文字；只有兜底亮蓝 #66ccff 在白底上对比度不足，换深蓝 ink */
    const ink = c.toLowerCase() === "#66ccff" ? "#0369a1" : c;
    el.style.setProperty("--ccg", c);
    el.style.setProperty("--ccg-bg", c + "1f");
    el.style.setProperty("--ccg-hover", c + "33");
    el.style.setProperty("--ccg-ink", ink);
    el.setAttribute("data-ccg-color", c);
    const badge = el.querySelector("[data-ccg-verdict]");
    if (badge) {
      if (!v || !v.verdict) {
        badge.textContent = "当前结论未取到 · 点开副站看「本次来电结论」";
        badge.setAttribute("data-ccg-src", "fallback");
      } else {
        const from = v.source === "last" ? "副站最近结论" : "实时速判 · 到副站自检";
        badge.textContent = `当前结论 · ${v.verdict}　[${from}]`;
        badge.setAttribute("data-ccg-src", v.source || "quick");
      }
    }
  }
  function refreshCallCatGuide() {
    const guides = document.querySelectorAll(".call-cat-guide");
    if (!guides || !guides.length) return;
    if (!refreshCallCatGuide._icons && window.Icon) {
      guides.forEach(el => window.Icon.inject(el));
      refreshCallCatGuide._icons = true;
    }
    const cur = mode === "countup" ? "countup" : "countdown";
    const key = mode === "countup" ? countupCategory : countdownCategory;
    const isCall = key === "call";
    const v = isCall ? ccgVerdict() : null;
    guides.forEach(el => {
      const show = el.getAttribute("data-guide-for") === cur && isCall;
      el.style.display = show ? "flex" : "none";
      if (show) paintCcgVerdict(el, v);
    });
  }

  /* ---------- 分类 & 标签选择 UI（正计时模式）---------- */
  function renderCategoryPicker() {
    if (!catChipsEl) return;
    const cats = C.TIME_CATEGORIES || [];
    // 一级分类
    catChipsEl.innerHTML = cats.map(c => `
      <button type="button" class="cat-chip ${c.key === countupCategory ? "active" : ""}"
              data-cat="${c.key}" style="--cc:${c.color}">
        <span data-icon="${c.icon}"></span>${c.label}
      </button>
    `).join("");
    if (window.Icon) window.Icon.inject(catChipsEl);
    // 二级分类
    renderSubCatPicker("countup");
    refreshCallCatGuide();   // ★ v1.121.0 选中「通话边界」时给副站入口
  }

  function renderSubCatPicker(mode) {
    const catKey = mode === "countup" ? countupCategory : countdownCategory;
    const subKey = mode === "countup" ? countupSubCategory : countdownSubCategory;
    const wrapId = mode === "countup" ? "countupSubCategory" : "countdownSubCategory";
    const wrap = document.getElementById(wrapId);
    if (!wrap) return;
    const cat = (C.TIME_CATEGORIES || []).find(c => c.key === catKey);
    const subs = cat && cat.subs ? cat.subs : [];
    if (subs.length === 0) {
      wrap.style.display = "none";
      return;
    }
    wrap.style.display = "";
    /* ★ v1.132.0（用户 2026-11-16）：二级只是**可选细化**，不是必填。
     *   默认仍按 config 的 def:true 预先打上（切一级分类时自动选中），但用户可以：
     *     ① 再点一次已选中的二级 → 取消（toggle）；
     *     ② 点末尾的「仅一级」chip → 取消（显式入口，不用猜）。
     *   取消后 sub_category 落空串，记录只带一级分类（label 回落到一级名）。
     *   ⚠️ 别把「仅一级」做成 subs 里的真二级 —— 它是控制项，data-sub="" 是空值。 */
    wrap.innerHTML = subs.map(s => `
      <button type="button" class="sub-cat-chip ${s.key === subKey ? "active" : ""}"
              data-sub="${s.key}" style="--sc:${s.color}">
        ${s.label}
      </button>
    `).join("") + `
      <button type="button" class="sub-cat-chip sub-cat-none ${subKey ? "" : "active"}"
              data-sub="" title="只记一级分类，不记二级">仅一级</button>
    `;
  }

  function renderTagPicker() {
    if (!tagChipsEl) return;
    const common = C.COMMON_TAGS || [];
    // 预置标签（如 用餐/休息/收尾）可能不在常用表里——一并渲染，避免"已选中却看不见"
    const extras = countupTags.filter(t => !common.includes(t));
    tagChipsEl.innerHTML = common.concat(extras).map(t => `
      <button type="button" class="tag-chip ${countupTags.includes(t) ? "active" : ""}" data-tag="${escapeHtml(t)}">
        ${escapeHtml(t)}
      </button>
    `).join("");
  }

  /* ---------- 分类 & 标签选择 UI（倒计时模式）---------- */
  function renderCountdownCategoryPicker() {
    const el = document.getElementById("countdownCategory");
    if (!el) return;
    const cats = C.TIME_CATEGORIES || [];
    el.innerHTML = cats.map(c => `
      <button type="button" class="cat-chip ${c.key === countdownCategory ? "active" : ""}"
              data-cat="${c.key}" style="--cc:${c.color}">
        <span data-icon="${c.icon}"></span>${c.label}
      </button>
    `).join("");
    if (window.Icon) window.Icon.inject(el);
    // 二级分类
    renderSubCatPicker("countdown");
    refreshCallCatGuide();   // ★ v1.121.0 选中「通话边界」时给副站入口
  }
  function renderCountdownTagPicker() {
    const el = document.getElementById("countdownTags");
    if (!el) return;
    const common = C.COMMON_TAGS || [];
    // 与正计时侧同款：非常用标签（预设带入）也要渲染，且 data-tag 统一转义
    const extras = countdownTags.filter(t => !common.includes(t));
    el.innerHTML = common.concat(extras).map(t => `
      <button type="button" class="tag-chip ${countdownTags.includes(t) ? "active" : ""}" data-tag="${escapeHtml(t)}">
        ${escapeHtml(t)}
      </button>
    `).join("");
  }

  /* ---------- 进入状态模式（音乐倒计时 → 自动正计时）---------- */
  // 音乐进度条同步：当前播放位置 / 总时长（可拖动 seek）
  function updateMusicSeek(force) {
    const seek = document.getElementById("musicSeek");
    const cur = document.getElementById("musicCur");
    const durEl = document.getElementById("musicDur");
    if (!seek) return;
    const audio = focusMusicAudio;
    if (!audio || !audio.duration || !isFinite(audio.duration)) {
      if (force) { seek.value = 0; if (cur) cur.textContent = "00:00"; if (durEl) durEl.textContent = "00:00"; }
      return;
    }
    if (!seek.dataset.dragging) {
      seek.max = audio.duration;
      seek.value = audio.currentTime;
    }
    if (cur) cur.textContent = fmtMusic(audio.currentTime);
    if (durEl) durEl.textContent = fmtMusic(audio.duration);
  }
  function fmtMusic(sec) {
    if (!isFinite(sec)) return "00:00";
    const s = Math.max(0, Math.floor(sec));
    return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  }
  function bindMusicSeek() {
    const seek = document.getElementById("musicSeek");
    if (!seek || seek.dataset.bound) return;
    seek.dataset.bound = "1";
    seek.addEventListener("input", () => {
      if (!focusMusicAudio) return;
      // 拖动时不实时跳，避免抖动；松开时才 seek
      seek.dataset.pending = "1";
      const cur = document.getElementById("musicCur");
      if (cur) cur.textContent = fmtMusic(parseFloat(seek.value));
    });
    seek.addEventListener("change", () => {
      if (!focusMusicAudio) return;
      focusMusicAudio.currentTime = parseFloat(seek.value);
      delete seek.dataset.pending;
    });
    seek.addEventListener("pointerdown", () => { seek.dataset.dragging = "1"; });
    seek.addEventListener("pointerup", () => { delete seek.dataset.dragging; });
    seek.addEventListener("pointercancel", () => { delete seek.dataset.dragging; });
  }
  /* ★ v1.149.0：解锁成功后统一把提示文案改回"播放中"并移除临时按钮。
   *   旧实现只把 musicNeedsTouch 置 false，fh-text 永远停在"轻触屏幕"——
   *   用户点了、音乐其实响了，却看到提示没变，以为没成功（多端反馈"音乐放不出来"）。 */
  function markMusicPlaying() {
    musicNeedsTouch = false;
    musicStallTicks = 0;
    musicLastTick = focusMusicAudio ? focusMusicAudio.currentTime : 0;
    const hint = document.getElementById("focusModeHint");
    if (hint) {
      const fhText = hint.querySelector(".fh-text");
      if (fhText) fhText.textContent = "🎵 音乐播放中 · 正在进入自习状态…";
      const tb = hint.querySelector(".fh-unlock-btn");
      if (tb) tb.remove();
    }
  }
  function playFocusMusic() {
    // 受静音/图书馆模式控制
    if (window.UI && (window.UI.isMuted() || window.UI.isLibrary())) {
      return null;
    }
    try {
      if (!focusMusicAudio) {
        focusMusicAudio = new Audio("assets/study_start.mp3");
        focusMusicAudio.loop = false;
        /* 解锁成功后校正提示（真开始播放才改文字，避免仍被拦截时误报"播放中"）。 */
        focusMusicAudio.addEventListener("playing", markMusicPlaying);
        /* ★ v1.153.0：手机息屏/切后台/来电会打断音频流，浏览器各异：
         *   有的触发 pause，有的只发 waiting/stalled 而 paused 仍 false（假播放）。
         *   统一在这里复位停滞计数，让每秒自检能重新观测进度（自愈补播）。
         *   ended 是音乐自然放完（loop=false），不补播，只校正按钮文案。 */
        focusMusicAudio.addEventListener("pause", () => { syncMusicBtnLabel(); });
        focusMusicAudio.addEventListener("waiting", () => { /* 交给停滞自检判定 */ });
        focusMusicAudio.addEventListener("stalled", () => { /* 交给停滞自检判定 */ });
        focusMusicAudio.addEventListener("ended", () => {
          musicWanted = false;
          musicStallTicks = 0;
          syncMusicBtnLabel();
        });
      }
      focusMusicAudio.volume = musicVolume;
      focusMusicAudio.currentTime = 0;
      musicStallTicks = 0;
      musicLastTick = 0;
      musicWanted = true;   // 期望播放（手动放音乐也置位，解锁逻辑据此补播）
      try { focusMusicAudio.load(); } catch (e) {} // 部分手机需要显式 load
      const p = focusMusicAudio.play();
      if (p && p.catch) {
        p.catch(() => {
          /* ★ 手机浏览器常拦截自动播放（NotAllowedError，手势被页面跳转消耗）。
           *   给一个明确的「点此播放」按钮 + 保留轻触兜底，且解锁成功后改文案。 */
          musicNeedsTouch = true;
          const hint = document.getElementById("focusModeHint");
          if (hint) {
            const fhText = hint.querySelector(".fh-text");
            if (fhText) fhText.textContent = "🎵 自动播放被拦截，请点下方按钮播放音乐";
            if (!hint.querySelector(".fh-unlock-btn")) {
              const btn = document.createElement("button");
              btn.type = "button";
              btn.className = "btn sm focus-ready-btn fh-unlock-btn";
              btn.textContent = "▶ 点此播放启动音乐";
              const ready = hint.querySelector("#focusReadyBtn");
              if (ready && ready.parentNode) ready.parentNode.insertBefore(btn, ready);
              else hint.appendChild(btn);
              btn.addEventListener("click", () => {
                const silent = !!(window.UI && (window.UI.isMuted() || window.UI.isLibrary()));
                if (focusMusicAudio && !silent) {
                  focusMusicAudio.play().then(markMusicPlaying).catch(() => {});
                }
              });
            }
          }
          const unlock = () => {
            document.removeEventListener("touchstart", unlock);
            document.removeEventListener("click", unlock);
            /* v1.22.2：补播前先看静音状态——否则"静音下轻触屏幕解锁"会把音乐放出来，
             * 用户看到的就是"按了静音音乐反而响了"。 */
            const silent = !!(window.UI && (window.UI.isMuted() || window.UI.isLibrary()));
            if (focusMusicAudio && musicWanted && !silent) {
              focusMusicAudio.play().then(markMusicPlaying).catch(() => {});
            }
          };
          document.addEventListener("touchstart", unlock, { passive: true });
          document.addEventListener("click", unlock);
        });
      }
      // 显示音乐控制（律动 + 音量）
      const mc = document.getElementById("musicControls");
      if (mc) mc.style.display = "";
      updateMusicSeek(true);
      focusMusicAudio.addEventListener("timeupdate", updateMusicSeek);
      focusMusicAudio.addEventListener("loadedmetadata", () => updateMusicSeek(true));
      // 律动可视化：开关开时启动
      if (beatEnabled) startBeatViz();
      syncMusicBtnLabel();
      return focusMusicAudio;
    } catch (e) {
      console.warn("播放音乐失败:", e);
      return null;
    }
  }

  function stopFocusMusic() {
    musicWanted = false;
    if (focusMusicAudio) {
      focusMusicAudio.pause();
      focusMusicAudio.currentTime = 0;
    }
    stopBeatViz();
    updateMusicSeek();
    const mc = document.getElementById("musicControls");
    if (mc) mc.style.display = "none";
    syncMusicBtnLabel();
  }
  // 暂停时随动暂停音乐（保留当前播放点）
  function pauseFocusMusic() {
    if (focusMusicAudio && !focusMusicAudio.paused) {
      focusMusicAudio.pause();
    }
    stopBeatViz();
    syncMusicBtnLabel();
  }
  // 恢复计时时继续播放（受全局静音/图书馆模式约束，且需律动开关重开）
  function resumeFocusMusic() {
    if (window.UI && (window.UI.isMuted() || window.UI.isLibrary())) return; // 静音则不恢复
    if (focusMusicAudio) {
      focusMusicAudio.volume = musicVolume;
      const p = focusMusicAudio.play();
      if (p && p.catch) p.catch(() => {});
      if (beatEnabled) startBeatViz();
    }
    syncMusicBtnLabel();
  }

  /* 放音乐按钮文案随播放状态变化：播放中→可暂停；否则→可播放/继续 */
  function isMusicPlaying() { return !!(focusMusicAudio && !focusMusicAudio.paused); }
  function syncMusicBtnLabel() {
    if (!musicBtnTextEl) return;
    if (isMusicPlaying()) musicBtnTextEl.textContent = "暂停音乐";
    else if (focusMusicAudio && focusMusicAudio.currentTime > 0 &&
             (!focusMusicAudio.duration || focusMusicAudio.currentTime < focusMusicAudio.duration)) {
      musicBtnTextEl.textContent = "继续音乐";   // 暂停在中途，可接着放
    } else {
      musicBtnTextEl.textContent = "放音乐";
    }
  }

  /* ---------- 音乐律动可视化（Web Audio API 频谱 + CSS fallback） ---------- */
  let beatCtx = null;          // AudioContext
  let beatAnalyser = null;     // AnalyserNode
  let beatSource = null;       // MediaElementAudioSourceNode
  let beatRafId = null;        // requestAnimationFrame ID
  let beatEnabled = false;     // 律动开关（持久化到 localStorage）
  let musicNeedsTouch = false; // 手机自动播放被拦截时置位（提示用户轻触屏幕播放）
  let musicVolume = 0.7;       // 音量 0~1（持久化）

  // 初始化：从 localStorage 恢复开关和音量
  try {
    beatEnabled = localStorage.getItem("kaoyan:beat_on") === "1";
    const savedVol = localStorage.getItem("kaoyan:music_vol");
    if (savedVol) musicVolume = Math.max(0, Math.min(1, parseFloat(savedVol)));
  } catch (e) {}

  function ensureBeatGraph() {
    // 延迟创建 AudioContext（需用户交互后才能 resume）
    if (beatCtx) return;
    try {
      beatCtx = new (window.AudioContext || window.webkitAudioContext)();
      beatAnalyser = beatCtx.createAnalyser();
      beatAnalyser.fftSize = 64;
      beatAnalyser.smoothingTimeConstant = 0.75;
    } catch (e) {
      beatCtx = null; beatAnalyser = null;
    }
  }
  function connectBeatGraph() {
    if (!beatCtx || !focusMusicAudio || beatSource) return;
    try {
      beatSource = beatCtx.createMediaElementSource(focusMusicAudio);
      beatSource.connect(beatAnalyser);
      beatAnalyser.connect(beatCtx.destination);
    } catch (e) {
      // 已连接过或跨域限制，降级到 CSS 脉冲
      beatSource = null;
    }
  }
  function startBeatViz() {
    const viz = document.getElementById("beatViz");
    if (!viz) return;
    viz.style.display = "";
    const bars = viz.querySelectorAll("span");
    if (!bars.length) return;

    // 优先 Web Audio 频谱，降级 CSS 脉冲
    ensureBeatGraph();
    if (beatCtx && beatAnalyser) {
      connectBeatGraph();
      if (beatCtx.state === "suspended") beatCtx.resume().catch(() => {});
      const data = new Uint8Array(beatAnalyser.frequencyBinCount);
      // 平滑后的柱高（让律动更柔和、不"傻跳"）
      const cur = new Array(bars.length).fill(6);
      let last = performance.now();
      function loop(now) {
        const dt = Math.max(1, now - last); last = now;
        beatAnalyser.getByteFrequencyData(data);
        const step = Math.max(1, Math.floor(data.length / bars.length));
        bars.forEach((bar, i) => {
          // 整段频带取平均（比单点更稳）
          let sum = 0, n = 0;
          for (let k = 0; k < step && (i * step + k) < data.length; k++) {
            sum += data[i * step + k]; n++;
          }
          const v = n ? sum / n : 0;
          const target = 4 + (v / 255) * 32;   // 4~36px
          // 指数趋近 + 春季：向上快、回落慢，形成律动听感
          const kUp = Math.min(1, dt * 0.02), kDown = Math.min(1, dt * 0.008);
          const coef = target > cur[i] ? kUp : kDown;
          cur[i] = cur[i] + (target - cur[i]) * coef;
          bar.style.height = cur[i] + "px";
          bar.style.opacity = (0.45 + (cur[i] - 4) / 32 * 0.55).toFixed(2);
          bar.classList.toggle("pop", cur[i] > 26);
        });
        beatRafId = requestAnimationFrame(loop);
      }
      beatRafId = requestAnimationFrame(loop);
    } else {
      // 降级：CSS 脉冲动画
      viz.classList.add("css-pulse");
    }
  }
  function stopBeatViz() {
    if (beatRafId) { cancelAnimationFrame(beatRafId); beatRafId = null; }
    const viz = document.getElementById("beatViz");
    if (viz) {
      viz.style.display = "none";
      viz.classList.remove("css-pulse");
      viz.querySelectorAll("span").forEach(s => s.style.height = "");
    }
  }
  function syncBeatToggleUI() {
    const btn = document.getElementById("beatToggle");
    const viz = document.getElementById("beatViz");
    if (btn) btn.classList.toggle("on", beatEnabled);
    if (btn) btn.textContent = "";
    if (btn) btn.innerHTML = beatEnabled ? '<span data-icon="zap"></span> 律动 ON' : '<span data-icon="zap"></span> 律动';
    if (window.Icon && btn) window.Icon.inject(btn);
    // 律动开关只在音乐播放时才有视觉效果
    if (!beatEnabled) stopBeatViz();
  }

  function startFocusMode(cat, tags, label) {
    focusMode = true;
    focusCat = cat || "study";
    focusTags = tags || [];
    focusLabel = label || catMeta(focusCat).label;
    // 方案2：一键进入状态的倒计时分类 = 学习→进入学习状态（墨绿色）
    // 倒计时不写记录（focusMode 特殊流程），仅影响展示色与标签
    const focusCdTags = focusTags.length ? focusTags : ["进入状态"];
    mode = "countdown";
    syncModeUI();

    // 先加载音乐获取时长，倒计时时长 = 音乐时长
    const audio = playFocusMusic();
    if (audio) {
      if (audio.duration && isFinite(audio.duration)) {
        const dur = Math.ceil(audio.duration);
        startCountdown(cat, dur, "进入学习状态", focusCdTags, "enter_state");
      } else {
        // 音乐还在加载，等 loadedmetadata
        audio.addEventListener("loadedmetadata", () => {
          const dur = Math.ceil(audio.duration);
          startCountdown(cat, dur, "进入学习状态", focusCdTags, "enter_state");
        }, { once: true });
        // 兜底：如果加载失败，用 60 秒
        setTimeout(() => {
          if (!at) startCountdown(cat, 60, "进入学习状态", focusCdTags, "enter_state");
        }, 3000);
      }
    } else {
      // 静音/图书馆模式，音乐不播，用默认 60 秒倒计时，提示无音乐
      startCountdown(cat, 60, "进入学习状态", focusCdTags, "enter_state");
      const hint = document.getElementById("focusModeHint");
      if (hint) {
        const fhText = hint.querySelector(".fh-text");
        if (fhText) {
          const reason = window.UI && window.UI.isLibrary() ? "图书馆模式" : "静音模式";
          fhText.textContent = `进入状态中（${reason}，无音乐）`;
        }
      }
    }

    // 显示进入状态提示
    const hint = document.getElementById("focusModeHint");
    if (hint) hint.style.display = "flex";
    if (replayMusicEl) replayMusicEl.style.display = "none";
  }

  function focusModeReady() {
    // 用户点了"已进入状态"，提前结束进入状态倒计时，直接转正计时
    // 先记录本次「进入学习状态」到时间记录系统（独立二级标签，便于统计次数与耗时）
    recordFocusEntry();
    stopFocusMusic();
    // 停止当前倒计时（不记录到时间记录，因为还没正式开始）
    stop(false);
    focusMode = false;
    // 隐藏提示
    const hint = document.getElementById("focusModeHint");
    if (hint) hint.style.display = "none";
    // 直接开始正计时
    mode = "countup";
    syncModeUI();
    startCountup(focusCat, focusLabel, [...focusTags]);
  }

  function focusCountdownFinished() {
    // 进入状态倒计时自然结束
    // 先记录本次「进入学习状态」到时间记录系统（独立二级标签，便于统计次数与耗时）
    recordFocusEntry();
    stopFocusMusic();
    focusMode = false;
    // 隐藏提示
    const hint = document.getElementById("focusModeHint");
    if (hint) hint.style.display = "none";
    // 放音乐按钮的显隐由 render() 统一决定
    // 自动开始正计时
    mode = "countup";
    syncModeUI();
    startCountup(focusCat, focusLabel, [...focusTags]);
  }

  /* 记录「进入学习状态」到时间记录系统：
   * 一级分类 study（学习）下的独立二级标签 enter_state（进入学习状态）
   * 时长 = 进入状态实际用时（音乐倒计时实际流逝），便于统计次数与耗时 */
  function recordFocusEntry() {
    if (!at || at.mode !== "countdown") return;
    const el = currentElapsed();
    const now = Date.now();
    if (el <= 2) return; // 太短（如瞬间点掉）不记，避免垃圾记录
    const firstStart = at.first_started_at || (now - el * 1000);
    if (at.segments && at.segments.length > 0 && at.segments[at.segments.length - 1].end === null) {
      at.segments[at.segments.length - 1].end = now;
    }
    Store.addTimeRecord({
      id: uid(),
      user_id: C.USER_ID,
      category: "study",
      sub_category: "enter_state",
      label: "进入学习状态",
      tags: [...(at.tags || []), "进入状态"],
      started_at: new Date(firstStart).toISOString(),
      ended_at: new Date(now).toISOString(),
      duration_sec: Math.round(el),
      source: "focus_entry",
      segments: at.segments || null,
      task_id: null,
      note: "",
      created_at: new Date().toISOString()
    });
  }

  /* ---------- 计算当前已用秒数（共用 started_at 时间戳，天然同步）---------- */
  function currentElapsed() {
    if (!at) return 0;
    if (at.status === "running") {
      const base = at.elapsed_sec || 0;
      const started = at.started_at || Date.now();
      return base + (Date.now() - started) / 1000;
    }
    return at.elapsed_sec || 0;
  }

  /* ★ v1.42.7 僵尸会话自愈（2026-10-09 用户报修：主站计时器卡死在倒计时中，
   * 新计时开不起来、也保存不了）
   * --------------------------------------------------------------------------
   * 事故还原：
   *   云端 active_timer 躺着一条 status=running 的 countdown
   *   （label=「晚上自习」、duration_sec=2700、started_at=19:26），
   *   到 20:14 早已超期 253 秒，但**既没被停止、也没被清理**。
   *
   * 为什么以前不容易卡：
   *   v1.24.0 的设计是「铃响只提示、不自动停」，等用户手动停止。
   *   正常情况下你都会点停止 → 会话被清掉。
   *   但只要**忘记点停止**（睡着 / 关页面 / 手机息屏 / 直接去干别的），
   *   这条 running 会话就会**永久留在云端**：
   *     · 页面刷新时它被 restore 回来 → 显示成一个还在走的倒计时
   *     · 想开新计时 → startCountdown 先跑 stopStaleBeforeStart()
   *       → stop() 里 el 巨大 → **把这段超期时长当成正常记录落盘**，
   *         再建新会话；表面看应该能开，但旧会话的 duration/elapsed 状态
   *         与界面残留叠加，表现为「卡在倒计时里、存不进去」
   *     · 关键：stopStaleBeforeStart 的落盘是**静默**的（silent=true），
   *       用户看不到提示，也不知道自己已经存了一段 20多小时的假时长
   *
   * 自愈策略（保守，不擅自改动用户数据）：
   *   只在**明确超期**且**已经过了一个安全宽限期**时才自动收尾，
   *   收尾方式复用既有的 stop()（正常落盘 → 清会话），因此：
   *     · 已完成的专注时长不会丢（按真实已专注时长落盘，不按设定值）
   *     · 不做任何"丢弃记录"的操作
   *   宽限期取 12 小时：足够覆盖"晚上设了计时睡着了"的场景，
   *   又不会碰到你正在进行中的跨夜专注。
   */
  const ZOMBIE_GRACE_MS = 12 * 60 * 60 * 1000;
  /* ★ v1.86.2（用户 2026-10-23 拍板「只信墓碑，不信心跳」）：
   * v1.85.0 曾给正计时加过「心跳断联 ≥2h 就自愈」，已整体撤掉。
   * 撤掉原因：心跳只在轮询里约每 25 秒刷一次，页面被 Chrome 冻结/Doze 后**彻底停写**，
   * 于是「手机开着正计时、扣桌上真学 3 小时」和「忘关的僵尸会话」在心跳上**完全同形**，
   * 按心跳判会把真实学习截成「心跳+10 分钟」≈ 15 分钟 —— 这是丢数据，比虚增更糟。
   * 现在正计时**不自愈**：僵尸会话继续跑，直到用户停止；
   * 而「别处已经停止过」由停止墓碑（store.js 的 last_stop_at）在落盘前拦住（v1.85.1），
   * 这才是跨设备唯一可靠的信号。 */
  function isZombieSession() {
    if (!at || at.status !== "running") return false;
    // 倒计时超期（currentElapsed 已超过设定时长）才算
    if (at.mode !== "countdown" || !at.duration_sec) return false;
    const over = currentElapsed() - at.duration_sec;
    return over >= 0;
  }
  /** 页面加载/云端拉回会话时调用：超期且已过宽限期 → 自动 stop(true,true)=落盘并结束 */
  function healZombieSession() {
    if (!isZombieSession()) return false;
    const over = currentElapsed() - at.duration_sec;
    // 刚超期不久 → 只提示，不自动动（尊重 v1.24.0「铃响不自动停」的设计）
    if (over * 1000 < ZOMBIE_GRACE_MS) return false;
    console.warn("[timer] 检测到僵尸会话（倒计时已超期 " +
      Math.round(over / 60) + " 分钟且超过宽限期），自动停止并落盘：", at.label);
    try {
      stop(true, false, true);   // 落盘真实已专注时长 + 清会话（静默）
      if (window.UI && window.UI.showAlert) {
        window.UI.showAlert("⏹ 检测到上次计时已超期 " +
          Math.round(over / 60) + " 分钟，已自动停止并保存", 4000);
      }
      return true;
    } catch (e) {
      console.error("[timer] 僵尸会话自愈失败：", e);
      return false;
    }
  }

  /* ---------- 写入时间记录系统（主线表）---------- */
  function writeTimeRecord({ category, label, tags, startedAt, endedAt, durationSec, source, segments }) {
    const rec = {
      id: uid(),
      user_id: C.USER_ID,
      category: category || "study",
      sub_category: "",
      label: label || kindLabel(category),
      tags: tags || [],
      started_at: new Date(startedAt).toISOString(),
      ended_at: new Date(endedAt).toISOString(),
      duration_sec: Math.round(durationSec),
      source: source || "timer",
      segments: segments || null,
      note: "",
      created_at: new Date().toISOString()
    };
    Store.addTimeRecord(rec);
  }

  /* ---------- 控制动作（写入 Store → 三端同步）---------- */
  /* extra（可选）：{ note, source }
   *   note   —— 写进落盘记录的备注栏（如"休息副站联动 · 带2 停输入 · 20 分钟"）
   *   source —— 记录来源标记（默认按 mode 推断 timer_countup/timer_countdown；
   *             副站联动传 "rest_site"，与通话站的 "call_boundary" 同款约定） */
  /* ---------- ★ v1.27.6 开新计时前落盘旧会话 ----------
   * 用户预期（2026.10.01）：人工开了下一段计时，上一段就该立即停止——而不是被静默覆盖丢弃。
   * 实现：startCountdown/startCountup 开头若存在 running 会话 → stopSilent（落盘记录、
   * 不弹抽屉、任务回 todo；DAY7 22h 事故即旧会话被覆盖后又在别处被停止产生 22h 僵尸时长）。 */
  function stopStaleBeforeStart() {
    if (at && at.status === "running" && currentElapsed() > 2) {
      stop(true, false, true);   // 静默落盘：记一条，任务回 todo，无抽屉无提示
      if (window.UI) window.UI.showAlert("⏹ 上一段计时已自动停止并保存（开新计时前）", 2600);
    } else if (at) {
      stop(false, false, true);  // 太短不落盘，只清会话
    }
  }

  function startCountdown(kind, durationSec, label, tags, subCategory, extra) {
    extra = extra || {};
    stopStaleBeforeStart();   // ★ v1.27.6：先落盘旧会话（用户预期：开新段=旧段自动停）
    clearOvertime();   // ★ v1.24.0：开始新计时 → 超时件消失
    at = {
      mode: "countdown", kind, label: label || kindLabel(kind),
      tags: tags || [],
      sub_category: subCategory || "",
      note: extra.note || "",
      source: extra.source || "",
      status: "running", started_at: Date.now(),
      duration_sec: durationSec, elapsed_sec: 0, updated_at: Date.now(),
      segments: [{ start: Date.now(), end: null }],
      first_started_at: Date.now(),
      /* ★ v1.87.0：出生时刻 = 这段会话**真正被创建的时刻**（不是开始计时的时刻）。
       *   补计会故意把 first_started_at 往回挪到上一段结束处，若墓碑仍比 first_started_at
       *   就会把补计误判成"已停止的旧会话复活"（2026-10-23 下午连点 4 次全部失败）。
       *   墓碑判定一律以 created_at 为准。 */
      created_at: Date.now()
    };
    Store.setActiveTimer(at);
    finished = false;
    breakWarned = false;
    callStageFired = {};   // ★ v1.55.0 新一段通话倒计时 → 三阶段提醒重新计数
    window.UI.askNotifyOnce();
    render();   // 放音乐按钮的显隐由 render() 统一决定
  }

  /* 休息会话统一入口（v1.20.0）——所有"开始休息"都必须走这里，避免多处逻辑分叉：
   *   1) 分类用 config 里真实存在的 "rest"（此前写 "break"，而 "break" 不在分类表里 →
   *      运行标签条显示英文 "break"，落盘记录的 category 也是它 → 首页/统计里是灰底英文，
   *      等于"默认分类没打上"）
   *   2) 休息副站联动（bandKey 有值）时写入备注 + source="rest_site"，事后能一眼看出
   *      这段休息来自副站、用的是哪一档
   *   3) 时长统一夹在 1–120 分钟 */
  const REST_BAND_TEXT = {
    b1: "带1 换姿势换环境（10 分钟）",
    b2: "带2 停输入（20 分钟）",
    b3: "带3 离场（30 分钟）"
  };
  function startRest(minutes, bandKey, fromSite) {
    const mins = Math.max(1, Math.min(120, Math.round(Number(minutes) || 10)));
    const band = REST_BAND_TEXT[bandKey] || "";
    const extra = fromSite
      ? { note: "休息副站联动" + (band ? " · " + band : " · " + mins + " 分钟"), source: "rest_site" }
      : {};
    startCountdown("rest", mins * 60, "休息", [], "rest_general", extra);   // 二级=「休息」（联动默认项）
  }

  function startCountup(category, label, tags, taskId, subCategory, note) {
    stopStaleBeforeStart();   // ★ v1.27.6：先落盘旧会话（用户预期：开新段=旧段自动停）
    clearOvertime();   // ★ v1.24.0：开始新计时 → 超时件消失
    at = {
      mode: "countup", kind: category, label: label || kindLabel(category),
      tags: tags || [],
      sub_category: subCategory || "",
      status: "running", started_at: Date.now(),
      duration_sec: null, elapsed_sec: 0, updated_at: Date.now(),
      segments: [{ start: Date.now(), end: null }],
      first_started_at: Date.now(),
      created_at: Date.now(),          // ★ v1.87.0 出生时刻（墓碑判定基准，见 startCountdown 注释）
      task_id: taskId || null,
      note: note || ""
    };
    linkedTaskId = taskId || null;
    estimateReminded = false;
    if (taskId && C.TASKS_LINK_TO_TIME_RECORDS !== false) {
      const t = Store.getTasks().find(x => x.id === taskId);
      if (t) Store.updateTask(taskId, { status: "running" });
    }
    Store.setActiveTimer(at);
    finished = false;
    callStageFired = {};   // ★ v1.55.0（正计时也会转成倒计时，守卫一并重置）
    window.UI.askNotifyOnce();
    render();
  }
  function pause() {
    if (!at || at.status !== "running") return;
    const now = Date.now();
    if (at.segments && at.segments.length > 0) {
      at.segments[at.segments.length - 1].end = now;
    }
    at = { ...at, status: "paused", elapsed_sec: currentElapsed(), started_at: null, updated_at: now };
    Store.setActiveTimer(at);
    pauseFocusMusic();   // 音乐随暂停而暂停
    render();
  }

  /* =====================================================================
   * ★ v1.82.0（用户 2026.10.20）「接上上一段」——忘记开计时器的补救
   *
   * 场景（用户原话）：「由于部分时间忘记打开计时器了，可以选择一键接上，
   *   从上一个事件的结束开始计时」。
   *
   * 语义与记录编辑抽屉里的「接上一条的尾巴」完全一致（都是"顶到上一段的结束
   *   时刻"）：抽屉里改的是一条已存在的记录，这里开一段**新的正计时**并把
   *   起点往回挪到上一段的结束时刻，已过去的那段立刻计入本段。
   *
   * 四条硬约束：
   *   ① 只接到**上一段的结束时刻**，不肯更早——多补一分钟都是编数据；
   *   ② 上限 12 小时，超过就拒绝（"接上"不该变成"补一整天"，那该用补记）；
   *   ③ 空档 < 1 分钟也拒绝：上一段刚结束，直接点「开始」就行；
   *   ④ 不猜分类：沿用界面上当前选中的分类/二级/标签，用户自己定。
   * ===================================================================== */
  const BACKFILL_MAX_H = 12;

  /* 上一段的结束时刻：优先用 TodayRecords（**已裁剪**，被更晚记录盖住的尾巴
   * 已经切掉）；今天没有记录才退回"近 12 小时内最近的一条"。
   * ⚠️ getTodayRecords() 会把全部记录裁一遍（810 条 ≈ 23ms），**只能调一次**：
   *   rec-edit 的旧实现把它放进了逐条循环里 → 手机卡死（2026.10.20 事故）。 */
  function prevSegmentTail() {
    const now = Date.now();
    const maxBack = BACKFILL_MAX_H * 3600 * 1000;
    const pick = (list) => {
      let best = null;
      (list || []).forEach(r => {
        if (!r || !r.ended_at) return;
        if (r.source === "call_manual") return;      // 通话补录不进主站（与取数层同口径）
        const e = Date.parse(r.ended_at);
        if (!isFinite(e) || e > now) return;
        if (!best || e > best.eMs) best = { eMs: e, rec: r };
      });
      return best;
    };
    const todayList = (window.TodayRecords && window.TodayRecords.getTodayRecords)
      ? (window.TodayRecords.getTodayRecords() || []) : [];
    const best = pick(todayList) || pick(Store.getTimeRecords());
    if (!best) return null;
    if (now - best.eMs > maxBack) return null;
    return best;
  }

  /** 只读的"能不能接、接上会补多少"——UI 与断言共用，不产生任何副作用 */
  function backfillPlan() {
    /* ⚠️ 同时看内存的 at 与存储里的 active_timer：页面还没 init 完（at 尚未水合）
     *   时也必须拦住——否则会覆盖掉一段正在跑的会话（那是最贵的数据事故）。 */
    if (at || (Store.getActiveTimer && Store.getActiveTimer())) {
      return { ok: false, reason: "active" };
    }
    const t = prevSegmentTail();
    if (!t) return { ok: false, reason: "none" };
    const now = Date.now();
    const gapSec = Math.max(0, Math.round((now - t.eMs) / 1000));
    const name = t.rec.label || t.rec.category || "上一段";
    if (gapSec < 60) return { ok: false, reason: "tooSoon", gapSec, startMs: t.eMs, prevLabel: name };
    return { ok: true, reason: "ok", startMs: t.eMs, gapSec, prevLabel: name, prevEndMs: t.eMs };
  }

  const hhmmOf = (ms) => {
    const d = new Date(ms); const p = (n) => String(n).padStart(2, "0");
    return p(d.getHours()) + ":" + p(d.getMinutes());
  };

  /* 与 startCountup 的唯一差别：起点由调用方给（往回挪），其余逐字段相同 */
  function startCountupAt(startMs, category, label, tags, taskId, subCategory, note) {
    clearOvertime();
    const t0 = Math.max(0, Math.min(Date.now(), Number(startMs) || Date.now()));
    at = {
      mode: "countup", kind: category, label: label || kindLabel(category),
      tags: tags || [],
      sub_category: subCategory || "",
      status: "running", started_at: t0,
      duration_sec: null, elapsed_sec: 0, updated_at: Date.now(),
      segments: [{ start: t0, end: null }],
      first_started_at: t0,
      /* ⚠️ v1.87.0：这里**必须**是 Date.now()，不能是 t0。
       *   t0 是往回挪的补计起点（可能比墓碑还早），若拿它当出生时刻，
       *   墓碑判定会立刻把这段补计当成"旧会话复活"擦掉 —— 这就是补计点了没反应的根因。 */
      created_at: Date.now(),
      task_id: taskId || null,
      note: note || ""
    };
    linkedTaskId = taskId || null;
    estimateReminded = false;
    Store.setActiveTimer(at);
    finished = false;
    callStageFired = {};
    window.UI.askNotifyOnce();
    render();
    return true;
  }

  function backfillStart() {
    const plan = backfillPlan();
    /* ★ v1.87.0：同上，不许静默失败 —— 用户点了「开始补计」必须有反馈。 */
    if (!plan.ok) {
      if (window.UI && window.UI.showAlert) {
        window.UI.showAlert("⏪ 补计没能开始：" +
          (plan.reason === "active" ? "有一段计时还在跑，先停掉它"
            : plan.reason === "tooSoon" ? "上一段刚停不到 1 分钟"
            : "没有可接的上一段"), 3000);
      }
      return false;
    }
    if (mode !== "countup") { mode = "countup"; syncModeUI(); }
    const cat = countupCategory || "study";
    const lab = countupLabel || kindLabel(cat);
    startCountupAt(plan.startMs, cat, lab, [...(countupTags || [])], null, countupSubCategory || "", "");
    window.UI.showAlert(
      "⏪ 已接上「" + plan.prevLabel + "」的尾巴：从 " + hhmmOf(plan.startMs) +
      " 起算，本段已含 " + fmt(plan.gapSec), 5000);
    return true;
  }

  /* 待开始区那条「接上上一段」的显隐/文案（不重算整个页面） */
  function renderBackfillRow() {
    const row = document.getElementById("backfillRow");
    if (!row) return;
    const cf = document.getElementById("backfillConfirm");
    const btn = document.getElementById("btnBackfill");
    const hint = document.getElementById("backfillHint");
    /* ⚠️ v1.87.0：被挡住时**不许整块静默隐藏** —— 用户只会以为功能坏了。
     *   2026-10-23 晚上：一条超期未停的倒计时占着位（v1.24.0 铃响不自动停是刻意设计），
     *   backfillPlan 返回 reason:"active" → 整块 `display:none` →
     *   用户看到的就是"补记入口凭空消失"，没有任何一句话解释。
     *   现在：按钮藏起来，但把「为什么现在不能补、该先做什么」明写出来。 */
    const showBlocked = (text) => {
      row.style.display = "flex";
      if (btn) btn.style.display = "none";
      if (hint) hint.innerHTML = text;
      if (cf) cf.style.display = "none";
    };
    const hideAll = () => {
      row.style.display = "none";
      if (cf) cf.style.display = "none";
      if (btn) btn.style.display = "";        // 恢复默认显隐，下次可用时按钮自己回来
    };
    if (at) {                                    // 有会话在跑 → 说清楚是哪一段、要先停
      showBlocked('⏳ 当前「<b>' + escHtml(at.label || kindLabel(at.kind || "study")) +
        '</b>」还在跑（已 ' + fmt(currentElapsed()) + '）· 补记要先停掉这段');
      return;
    }
    const plan = backfillPlan();
    if (!plan.ok) {
      if (plan.reason === "active") {
        const other = Store.getActiveTimer && Store.getActiveTimer();
        showBlocked('⏳ 有一段计时还没停' +
          (other ? '（' + escHtml(other.label || "未命名") + '）' : "") +
          ' · 补记要先停掉它');
        return;
      }
      hideAll();     // none（今天没得接）/ tooSoon（刚停不到 1 分钟）：本来就没得接，静默即可
      return;
    }
    row.style.display = "flex";
    if (btn) btn.style.display = "";
    if (hint) {
      hint.innerHTML = '上一段 <b>' + escHtml(plan.prevLabel) + '</b> 结束于 <b>' +
        hhmmOf(plan.startMs) + '</b> · 已空 <b>' + fmt(plan.gapSec) + '</b>';
    }
  }

  function escHtml(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, c =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  function openBackfillConfirm() {
    const plan = backfillPlan();
    /* ★ v1.87.0：不再静默 return。正常路径（按钮可见）走不到这里；
     *   能走到 = 按钮显示的那一刻之后情况变了（刚开了计时 / 上一段失效），
     *   这时候必须给一句话，否则用户点了没反应、以为功能坏了。 */
    if (!plan.ok) {
      if (window.UI && window.UI.showAlert) {
        const why = plan.reason === "active" ? "有一段计时还在跑，先停掉它"
          : plan.reason === "tooSoon" ? "上一段刚停不到 1 分钟，不用补"
          : "今天还没有可以接的上一段";
        window.UI.showAlert("⏪ 现在不能补计：" + why, 3000);
      }
      return false;
    }
    const cf = document.getElementById("backfillConfirm");
    const txt = document.getElementById("backfillConfirmText");
    if (!cf || !txt) return false;
    const cm = getCategoryMeta(countupSubCategory || countupCategory) || catMeta(countupCategory);
    txt.innerHTML = '将从 <b>' + hhmmOf(plan.startMs) + '</b> 开始补计（现在已过 <b>' + fmt(plan.gapSec) +
      '</b>）<br><span class="bfc-sub">分类沿用当前选择：' + escHtml(cm.label) +
      ' · 只补到上一段结束为止，不会往回多算</span>';
    cf.style.display = "block";
    return true;
  }

  function closeBackfillConfirm() {
    const cf = document.getElementById("backfillConfirm");
    if (cf) cf.style.display = "none";
  }
  function resume() {
    if (!at || at.status !== "paused") return;
    const now = Date.now();
    if (at.segments) {
      at.segments.push({ start: now, end: null });
    } else {
      at.segments = [{ start: now, end: null }];
    }
    at = { ...at, status: "running", started_at: now, updated_at: now };
    Store.setActiveTimer(at);
    resumeFocusMusic();  // 恢复时继续播放
    render();
  }
  /* ---------- ★ v1.27.0 计时中正↔倒互换（原地转换，会话不断）----------
   * 同一个 active_timer 改 mode/duration_sec：已过时间（elapsed）、分段、
   * task_id、标签全部保留；落盘时按最终形态写 source。经 setActiveTimer
   * 整体推送 → 多端自动跟随（mode/duration 本就在同步链路上）。 */
  function convertRunningTimer(newMode, totalMin) {
    if (!at || at.status !== "running") return;
    const elapsed = Math.round(currentElapsed());
    /* ★ 落盘 source 按最终形态写（计划 A 承诺）；副站/通话等非计时来源不碰 */
    if (!at.source || at.source.startsWith("timer_")) at.source = newMode === "countdown" ? "timer_countdown" : "timer_countup";
    if (newMode === "countdown") {
      const total = Math.max(60, Math.round((Number(totalMin) || 0) * 60));   // 至少 1 分钟
      const remain = Math.max(60, total - elapsed);
      at = { ...at, mode: "countdown", duration_sec: elapsed + remain, updated_at: Date.now() };
      if (window.UI) window.UI.showAlert(`⇄ 已转为倒计时，剩余 ${fmt(remain)}`, 3000);
    } else {
      at = { ...at, mode: "countup", duration_sec: null, updated_at: Date.now() };
      clearOvertime();   // 转正计时后不再有超时概念
      if (window.UI) window.UI.showAlert("⇄ 已转为正计时，继续计时", 3000);
      // 休息会话转正计时：收心预警（依赖倒计时形态）不再触发，提示用户
      if (isBreakSession(at) && window.UI) window.UI.showAlert("⚠️ 休息转正计时后不再有收心预警，注意自行收尾", 4000);
    }
    Store.setActiveTimer(at);
    mode = newMode;
    syncModeUI();
    hideConvertRow();
    render();
  }
  function hideConvertRow() {
    const row = document.getElementById("convertRow");
    if (row) row.style.display = "none";
  }
  /* M5: 归一化 category —— 如果 kind 本身就是某个二级 key（如 "xizong"），
   *   查 TIME_CATEGORIES 找到其父级，用父级 key 作为 category。
   *   如果 kind 是合法一级 key（study/break/rest 等）直接用。 */
  function _normalizeCategory(kind, subCategory) {
    const cats = (window.APP_CONFIG && window.APP_CONFIG.TIME_CATEGORIES) || [];
    // 1) kind 是一级 key → 直接用
    if (cats.some(c => c.key === kind)) return kind;
    // 2) kind 是某个一级下的二级 key → 找父级
    for (const cat of cats) {
      if (cat.subs && cat.subs.some(s => s.key === kind)) return cat.key;
    }
    // 3) fallback：有 sub_category 则以 sub_category 所在父级为准
    if (subCategory) {
      for (const cat of cats) {
        if (cat.subs && cat.subs.some(s => s.key === subCategory)) return cat.key;
      }
    }
    // 4) 最终 fallback
    return kind || "other";
  }
  /* ★ v1.86.2（用户 2026-10-23 拍板）：v1.85.0 的「按心跳截断结束时刻」已撤掉。
   * 撤掉原因见上方 isZombieSession 处的说明：心跳在页面冻结后停写，
   * 「真学了 3 小时」和「忘关的僵尸」在心跳上完全同形，按它截断会丢真实学习时间。
   * 现在结束时刻一律取 now；跨设备的虚增由停止墓碑在**落盘前**拦住（v1.85.1）。 */
  const LONG_RECORD_SEC = 6 * 3600;

  /* ★ v1.87.0：墓碑比对的基准 = **会话出生时刻**（与 store.js 的 birthMsOf 同口径）。
   *   补计会把 first_started_at / started_at 往回挪到上一段的结束时刻，
   *   若仍拿它跟墓碑比，补计会话一出生就被判成"已停止过的旧会话" →
   *   点「接上一段」当场被擦掉（2026-10-23 下午连点 4 次全部失败）。
   *   ⚠️ v1.87.0 之前创建的会话没有 created_at → 自动退回老口径，行为不变。 */
  function birthMsOf(s) {
    return Number(s && (s.created_at || s.first_started_at || s.started_at)) || 0;
  }

  /* ★ v1.136.0：倒计时的「记满时刻」封顶（2026-11-17 修数据事故）
   * ----------------------------------------------------------------
   * 事故：11-07 22:11 设了 5 分钟「休息」倒计时，铃响按 v1.24.0 的设计
   *   **不自动停表**；直到 11-14 00:10 才被停止 → stop() 把 ended_at 写成 now，
   *   而 duration_sec 按 min(el, 设定值) 封顶在 300 秒 →
   *   落出一条「跨度 7 天 2 小时、时长 5 分钟」的僵尸记录（segments 单段跨 7 天）。
   *
   * 它比普通"忘停"更有害：时长看着正常（5 分钟，不触发任何超长告警），
   *   但**区间**横扫中间 7 天 → 任何按区间判重叠的下游（周报并集、gap 分析、
   *   今日活动构成、跨窗口裁剪）都会把这段里每一条记录当成"被它覆盖"，
   *   时间轴整体失真，而界面上完全看不出来。
   *
   * 口径：倒计时物理上只可能记满设定时长，所以"真实结束时刻"是
   *   **累计计时刚好达到 duration_sec 的那一刻**，不是用户哪天想起来点停止。
   *   有暂停时逐段累加定位（segments 每段 [start,end] 是唯一权威来源）；
   *   没有分段时才退回「起点 + 设定时长」，且不允许超过 now。
   *   ⚠️ 正计时不走这里：正计时没有设定值，结束就是 now。
   */
  function countdownFullAtMs(firstStart, durSec, segments, now) {
    const dur = Number(durSec) || 0;
    const nowMs = Number(now) || Date.now();
    if (dur <= 0) return nowMs;
    if (Array.isArray(segments) && segments.length) {
      let acc = 0;
      for (let i = 0; i < segments.length; i++) {
        const a = Number(segments[i] && segments[i].start) || 0;
        const b = Number(segments[i] && segments[i].end) || nowMs;   // 末段还没写 end → 拿 now 当右端
        const len = Math.max(0, (b - a) / 1000);
        if (a > 0 && acc + len >= dur) return a + Math.round((dur - acc) * 1000);
        acc += len;
      }
      return nowMs;   // 分段累计都到不了设定值（真提前停/分段不全）→ 按 now，行为不变
    }
    return Math.min((Number(firstStart) || nowMs) + dur * 1000, nowMs);
  }

  /* ★ v1.136.0：幽灵会话防护（2026-11-17 修）
   * ----------------------------------------------------------------
   * 现象：同一时段躺着 2~4 条并行记录 —— 11-09 22:15「晚上自习」774m /
   *   23:40「学西医综合」692m / 11-10 08:11「休息」181m，三条结束时刻只差 1~3 分钟；
   *   11-14 更狠，00:10 / 08:15 / 10:05 / 10:45 四条「学西医综合」。
   *
   * 成因：active_timer 是**单行表**，物理上不可能并行。真正的分叉在内存：
   *   手机在后台被冻结 → 收不到 STOP 广播、`_remoteStopAt` 停在旧值、本机墓碑也是旧的
   *   → 各端都把「我这段」当成有效会话，各自 stop() 各落一条，起点还各是各的。
   *   墓碑只能拦住「本端知道自己被停过」，拦不住「本端不知道自己是幽灵」。
   *
   * 判据：同一 category 的 timer_ 记录**物理上不可能重叠**（同一时刻只有一个计时器）。
   *   所以「本段 ≥90% 落在某条已有记录里」＝这段就是别人的副本，不是真实的新计时段。
   *   正常的多段学习不重叠、补计是首尾相接、跨天分段有 segments —— 都不会命中。
   * ⚠️ 只比对**最近 3 天**同一 category：既避免误杀，也不被历史脏数据干扰。
   */
  function findCoveringTwin(catKey, startMs, endMs) {
    if (!window.Store || !window.Store.getTimeRecords) return null;
    const span = endMs - startMs;
    if (!(span > 0)) return null;
    let list = [];
    try { list = window.Store.getTimeRecords() || []; } catch (e) { return null; }
    const floor = Date.now() - 3 * 24 * 3600 * 1000;
    for (let i = 0; i < list.length; i++) {
      const r = list[i];
      if (!r || r.category !== catKey) continue;
      /* 只认计时器写的记录：人工补记 / 通话边界 / 复盘补记 一律不参与判重 */
      if (!r.source || String(r.source).indexOf("timer_") !== 0) continue;
      const s = Date.parse(r.started_at), e = Date.parse(r.ended_at || 0);
      if (!s || !e || s < floor) continue;
      const ov = Math.min(e, endMs) - Math.max(s, startMs);
      if (ov >= 120000 && ov / span >= 0.9) return r;   // ≥2 分钟且 ≥90% 被覆盖
    }
    return null;
  }

  function stop(record = true, markDone = false, silent = false) {
    if (!at) return;
    callStageFired = {};   // ★ v1.55.0 结束通话计时 → 三阶段提醒复位
    const el = currentElapsed();
    const now = Date.now();
    /* ★ v1.85.1：这段会话若已被**别处**停止过（墓碑晚于它的 started_at），
     *   就绝不再落记录 —— 否则 dedupeSession 会按 started_at 配对，
     *   把别处已经写好的正确记录改写成 `now − started_at` 的超长版本。
     *   （2026-10-22 事故：电脑 23:43 已写好 1h37m，手机次日 02:19 一停
     *     就把它改写成 4h13m —— v1.85.0 只堵了会话推回，漏了这一步。）
     *   本地自己刚按的停止不会触发：markLocalStop 发生在 setActiveTimer(null)，
     *   也就是本函数写记录**之后**，此刻墓碑只会来自更早的那次停止。 */
    const stoppedElsewhere = !!(window.Store && window.Store.isStoppedLaterThan &&
      window.Store.isStoppedLaterThan(birthMsOf(at)));   // ★ v1.87.0 比出生时刻（补计不再被误杀）
    let recId = null;
    /* ★ v1.136.0：endMs 必须声明在块外 —— lastRecord（块外）也要用它显示抽屉时段。
     *   写成块内 const 会直接 ReferenceError（记录写进去了、会话清理和抽屉全挂）。 */
    let endMs = now;
    if (record && el > 2 && !stoppedElsewhere) {
      const firstStart = at.first_started_at || at.started_at || (now - el * 1000);
      /* ★ v1.136.0：倒计时的结束时刻封顶在「记满那一刻」（见 countdownFullAtMs），
       *   否则超期 N 天后才停表会写出「跨度 N 天 / 时长只有设定值」的僵尸记录。 */
      endMs = at.mode === "countdown"
        ? countdownFullAtMs(firstStart, at.duration_sec, at.segments, now)
        : now;
      if (at.segments && at.segments.length > 0 && at.segments[at.segments.length - 1].end === null) {
        at.segments[at.segments.length - 1].end = endMs;
      }
      // 倒计时提前停止也按真实已专注时长落盘（曾按设定满时长写，导致热力图/CSV虚高）
      const dur = at.mode === "countdown" ? Math.round(Math.min(el, at.duration_sec || el)) : Math.round(el);
      // M5 修复：归一化 category 到一级分类 key（防止二级 key 落进 category）
      const catKey = _normalizeCategory(at.kind, at.sub_category);
      const rec = {
        id: uid(),
        user_id: C.USER_ID,
        category: catKey,
        sub_category: at.sub_category || "",
        label: at.label,
        tags: at.tags || [],
        started_at: new Date(firstStart).toISOString(),
        ended_at: new Date(endMs).toISOString(),
        duration_sec: dur,
        source: at.source || (at.mode === "countup" ? "timer_countup" : "timer_countdown"),
        segments: at.segments || null,
        task_id: at.task_id || null,
        note: at.note || "",
        created_at: new Date().toISOString()
      };
      // ★ v1.29.0 dedupeSession：同一段会话（相同 started_at）已有记录 → 改写它而不是新增
      //   （弱网下 stop 的删除失败回滚复活会话 + 多页签副本，曾把同一段落 3 条、任务累计 9h34m）
      /* ★ v1.136.0：再挡一道「起点不同」的幽灵副本 —— dedupeSession 只认相同 started_at，
       *   而多端各持内存会话时起点各不相同（11-09 三条、11-14 四条就是这种）。
       *   见 findCoveringTwin：同 category 物理上不可能重叠，被 ≥90% 覆盖就是别人的副本。 */
      const twin = findCoveringTwin(catKey, firstStart, endMs);
      if (twin) {
        recId = twin.id;
        console.warn("[timer] 幽灵会话：本段 " + fmt(Math.round((endMs - firstStart) / 1000)) +
          " 已被记录 " + twin.id + "（" + (twin.label || twin.category) + "）覆盖 → 不重复记账");
        if (!silent && window.UI && window.UI.showAlert) {
          window.UI.showAlert("⏹ 这段与已记录的「" + (twin.label || "上一段") +
            "」完全重合，未重复记账", 5000);
        }
        // 任务状态照旧收口（不累加 focus，避免双计）
        if (at.task_id && C.TASKS_LINK_TO_TIME_RECORDS !== false) {
          Store.updateTask(at.task_id, markDone ? { status: "done", done: true } : { status: "todo" });
        }
      } else {
        recId = Store.addTimeRecord(rec, { dedupeSession: true }) || rec.id;
        /* ★ v1.86.2：超长落盘不再静默。阈值从 v1.85.0 的 2 小时提到 6 小时 ——
         * 2 小时对连续学习太吵（你经常一坐 3 小时，天天弹就变成告警疲劳，真异常也被忽略）；
         * 心跳截断已按用户决定移除，结束时刻一律取 now，所以这里只保留「单条超长」这一条判据。
         * 跨设备虚增那条路由停止墓碑在落盘前拦（见上方 stoppedElsewhere）。 */
        if (dur >= LONG_RECORD_SEC && window.UI && window.UI.showAlert) {
          window.UI.showAlert("⏱ 刚记了 " + fmt(dur) + " —— 偏长，建议去今日列表核一下", 6000);
        }
        // 关联任务：累加专注时长
        if (at.task_id && C.TASKS_LINK_TO_TIME_RECORDS !== false) {
          Store.addFocusToTask(at.task_id, dur, recId);
          if (markDone) {
            Store.updateTask(at.task_id, { status: "done", done: true });
          } else {
            Store.updateTask(at.task_id, { status: "todo" });
          }
        }
      }
    }
    // ★ v1.22.14：哪怕这段太短不落记录（el ≤ 2 秒），也要把关联任务从 running 拉回 todo——
    //   否则「点了开始马上停止」后任务永远卡在 status=running（会话已没了、界面却可能
    //   当成"计时中"的残留状态；下一次正常停止才会被纠正）。
    //   注意只在"本轮没有走记录分支"时补：正常落盘时分支里已按 markDone 设好 done/todo，
    //   这里再设一遍会把 done=true 的任务覆盖回 status=todo（前后不一致）。
    if (at.task_id && C.TASKS_LINK_TO_TIME_RECORDS !== false && !(record && el > 2 && !stoppedElsewhere)) {
      Store.updateTask(at.task_id, { status: "todo" });
    }
    if (stoppedElsewhere) {
      console.warn("[timer] 这段会话已在别处停止过（墓碑）→ 不重复落盘，只清会话");
      if (!silent && window.UI && window.UI.showAlert) {
        window.UI.showAlert("⏹ 这段计时已在别处停止过，这里不重复记录", 4000);
      }
    }
    linkedTaskId = null;
    estimateReminded = false;
    breakWarned = false;

    // 会话结束 → 音乐一并停止（否则按钮随面板隐藏，音乐会变成"无处可停"）
    stopFocusMusic();
    // 停止时清理进入状态模式
    if (focusMode) {
      focusMode = false;
      const hint = document.getElementById("focusModeHint");
      if (hint) hint.style.display = "none";
    }

    // 记录刚结束的计时信息（用于结束后弹标签仪表盘）
    const lastRecord = record && el > 2 && !stoppedElsewhere ? {
      id: recId,
      category: at.kind,
      subCategory: at.sub_category || "",
      label: at.label,
      tags: at.tags || [],
      task_id: at.task_id || null,   // ★ v1.29.0 抽屉初始化关联行用
      note: at.note || "",
      duration_sec: Math.round(el),
      started_at: at.first_started_at || at.started_at,
      endedAt: endMs   // ★ v1.136.0：抽屉里显示的时段终点也要用封顶后的时刻
    } : null;

    at = null;
    Store.setActiveTimer(null);
    render();

    // 结束后：弹出标签仪表盘补齐分类/标签/备注/起止时间
    //   ★ 无论是否已有标签都弹（用户要求：试用期保留弹窗；且这是唯一能改起止时间的入口）
    if (lastRecord && !focusMode && !silent) {
      setTimeout(() => {
        openTagDrawer({
          category: lastRecord.subCategory || lastRecord.category,
          subCleared: !lastRecord.subCategory,   // ★ v1.132.0：原本只记一级就别自动补二级
          tags: lastRecord.tags,
          note: lastRecord.note,
          range: { start: lastRecord.started_at, end: lastRecord.endedAt || Date.now() },  // ★ 显示并可编辑对应时段
          recordId: lastRecord.id,  // ★ v1.26.4 传记录 id → 抽屉显示「删除本次记录」
          taskId: lastRecord.task_id,   // ★ v1.29.0 抽屉可改这条记录的任务关联
          onSave: (result) => {
            // 精确更新刚结束对应的时间记录
            if (lastRecord.id) {
              const patch = {
                category: result.category,
                sub_category: result.subCategory,
                label: result.label,
                tags: result.tags,
                note: result.note
              };
              if (result.taskId !== undefined) patch.task_id = result.taskId || null;   // ★ v1.29.0 关联随保存（updateTimeRecord 会新旧任务都重算）
              // 起止时间被改动 → 写入新时间、重算时长；旧 segments 已不匹配必须清掉
              if (result.startedAt && result.endedAt) {
                patch.started_at = new Date(result.startedAt).toISOString();
                patch.ended_at = new Date(result.endedAt).toISOString();
                patch.duration_sec = Math.round((result.endedAt - result.startedAt) / 1000);
                patch.segments = null;
                if (window.Blocks) patch.block = window.Blocks.blockOf(new Date(result.startedAt));
              }
              Store.updateTimeRecord(lastRecord.id, patch);
            }
          }
        });
      }, 200);
    }
  }

  /* ---------- 结束（倒计时归零）---------- */
  function finishCountdown() {
    if (finished) return;
    // 进入状态模式：走特殊流程（不记录时间，直接转正计时）
    if (focusMode) {
      focusCountdownFinished();
      return;
    }
    /* ★ v1.26.5 防多页签重复落盘：墓碑为真 = 本会话已被其他设备/页签结束并写好记录
     * （广播 STOP 先于本页 tick 到达的竞态窗口）——本页直接放弃写入，只清理状态。 */
    if (Store.wasStoppedByRemote && Store.wasStoppedByRemote()) {
      at = null;
      Store.setActiveTimer(null);
      render();
      return;
    }
    finished = true;
    const k = at.kind, lab = at.label;
    const now = Date.now();
    const elNow = Math.round(currentElapsed());
    const firstStart = at.first_started_at || (now - at.duration_sec * 1000);
    /* ★ v1.136.0：页面被冻结 / 后台挂起后回来跑 tick 时，now 可能已是几小时后，
     *   到点时刻要用「记满那一刻」而不是 now（同 stop() 的 countdownFullAtMs）。 */
    const endMs = countdownFullAtMs(firstStart, at.duration_sec, at.segments, now);
    if (at.segments && at.segments.length > 0 && at.segments[at.segments.length - 1].end === null) {
      at.segments[at.segments.length - 1].end = endMs;
    }
    // 倒计时结束默认写入时间记录（学习/休息/自由都写）
    const rec = {
      id: uid(), user_id: C.USER_ID,
      category: k, sub_category: at.sub_category || "", label: lab,
      tags: at.tags || [],
      started_at: new Date(firstStart).toISOString(),
      ended_at: new Date(endMs).toISOString(),
      duration_sec: Math.min(elNow, at.duration_sec || elNow),
      source: at.source || "timer_countdown",
      segments: at.segments || null,
      task_id: at.task_id || null,
      note: at.note || "",
      created_at: new Date().toISOString()
    };
    // ★ v1.29.0 dedupeSession：与 stop() 同守卫——同一段会话只算一次（保留最后版本）
    const cdRecId = Store.addTimeRecord(rec, { dedupeSession: true }) || rec.id;
    if (at.task_id && C.TASKS_LINK_TO_TIME_RECORDS !== false) {
      Store.addFocusToTask(at.task_id, at.duration_sec, cdRecId);
      Store.updateTask(at.task_id, { status: "todo" });
    }
    linkedTaskId = null;
    estimateReminded = false;

    // 记录刚结束的信息（★ v1.29.0 用去重后的真实记录 id，抽屉才能改到那条记录）
    const cdLastRecId = cdRecId;
    const cdTaskId = at.task_id || null;   // ★ v1.29.0（在 at 置空前取好）
    const cdLastTags = at.tags || [];
    const cdLastNote = at.note || "";
    const cdLastCat = at.kind;
    const cdLastSub = at.sub_category || "";
    const cdLastLabel = at.label;

    at = null;
    Store.setActiveTimer(null);
    /* ★ v1.24.0 超时计时器：铃响归零 → 记下时刻（LS 持久化），悬浮 pill 开始显示"已超时多久"，
     * 直到本机/其他设备开始新计时或手动关闭。超时期间不写任何记录。 */
    overtimeSince = now;
    overtimeInfo = { kind: k };
    saveOvertime();
    window.UI.beep(3);
    window.UI.buzz();
    const msg = k === "study" ? "学习结束！该休息一下啦 🎵" : (k === "break" || k === "rest") ? "休息结束，继续冲！💪" : "计时结束 ⏰";
    window.UI.showAlert(msg, 5000);
    window.UI.notify("⏰ 计时结束", msg);
    render();
    /* ★ v1.93.0：通话边界铃响 → 立刻进入挂断过渡（第二轮 3 分钟 + 指南 + 违规宣告），
     *   不等 250ms 后的 tick——那一瞬间正是人最容易继续聊下去的时候。 */
    renderCallHangover();

    // 结束后弹出仪表盘补齐分类/标签/备注/起止时间（与 stop() 一致：有标签也弹）
    {
      setTimeout(() => {
        openTagDrawer({
          category: cdLastSub || cdLastCat,
          subCleared: !cdLastSub,   // ★ v1.132.0：原本只记一级就别自动补二级
          tags: cdLastTags,
          note: cdLastNote,
          range: { start: firstStart, end: endMs },  // ★ 显示并可编辑对应时段
          recordId: cdLastRecId,  // ★ v1.26.4 传记录 id → 抽屉显示「删除本次记录」
          taskId: cdTaskId,       // ★ v1.29.0 抽屉可改这条记录的任务关联
          onSave: (result) => {
            // 精确更新刚结束的这条时间记录
            if (cdLastRecId) {
              const patch = {
                category: result.category,
                sub_category: result.subCategory,
                label: result.label,
                tags: result.tags,
                note: result.note
              };
              if (result.taskId !== undefined) patch.task_id = result.taskId || null;   // ★ v1.29.0 关联随保存（updateTimeRecord 会新旧任务都重算）
              // 起止时间被改动 → 写入新时间、重算时长；旧 segments 已不匹配必须清掉
              if (result.startedAt && result.endedAt) {
                patch.started_at = new Date(result.startedAt).toISOString();
                patch.ended_at = new Date(result.endedAt).toISOString();
                patch.duration_sec = Math.round((result.endedAt - result.startedAt) / 1000);
                patch.segments = null;
                if (window.Blocks) patch.block = window.Blocks.blockOf(new Date(result.startedAt));
              }
              Store.updateTimeRecord(cdLastRecId, patch);
            }
          }
        });
      }, 300);
    }
  }

  function escapeHtml(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  /* ---------- 显示格式化 ---------- */
  function fmt(sec) {
    const s = Math.max(0, Math.floor(sec));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
    if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
    return `${String(m).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
  }

  /* ---------- ★ v1.55.0 通话边界入口（仅通话边界计时中出现，颜色跟判定结论联动）----------
   * 需求原话：「提供一个链接在旁边，能进入通话边界管理系统」+「颜色与『本次来电结论』
   *   的文字颜色联动（不可接时为红色等等）」。
   * 取色来自 call.js 的 window.CallJudge.verdictNow()：
   *   · 通话页刚判过（30 分钟内）→ 用那次的真实结论（含人工自检项）；
   *   · 否则 → quickVerdict() 的钟点口径（硬阻断红 / 延展段琥珀 / 其余琥珀「需自检」）。
   * ⚠️ 拿不到时（脚本没加载/抛错）→ 用分类色 #66ccff 兜底，**绝不因为取色失败就藏掉入口** ——
   *    正在通话时最需要的就是这个入口，藏了等于功能不存在。 */
  let callEntryColorAt = 0;
  function refreshCallEntry(force) {
    const el = document.getElementById("callBoundaryEntry");
    if (!el) return;
    const show = !!(at && isCallSession(at));
    el.style.display = show ? "flex" : "none";
    if (!show) return;
    /* 颜色变化频率低（按时段/按判定），tick 是 250ms 一次 → 30 秒节流，别每拍都算 */
    if (!force && Date.now() - callEntryColorAt < 30000) return;
    callEntryColorAt = Date.now();
    let v = null;
    try { if (window.CallJudge && window.CallJudge.verdictNow) v = window.CallJudge.verdictNow(); } catch (e) {}
    if (!v || !v.color) v = { verdict: "通话边界", color: "#66ccff" };
    el.style.borderColor = v.color;
    el.style.color = v.color;
    el.style.background = v.color + "1f";
    const vt = document.getElementById("callBoundaryVerdict");
    if (vt) vt.textContent = v.verdict ? `（${v.verdict}）` : "";
  }

  /* ---------- 渲染 ---------- */
  let drawerRange = null;   // 停止/结束弹窗对应的时段 {start, end}（毫秒），用于头部显示
  let drawerTimeTouched = false;  // v1.21.2：用户是否手动改过起止时间（没改就不校验、直接沿用原记录）
  function render() {
    if (!displayEl) return;
    const idle = !at;
    setupPanel.style.display = idle ? "" : "none";
    runPanel.style.display = idle ? "none" : "";

    // 休息状态横幅（仅计时器页；首页/时钟气泡不涉及）
    const breakHint = document.getElementById("breakHint");
    if (breakHint) breakHint.style.display = (at && isBreakSession(at)) ? "flex" : "none";
    // ★ v1.55.0 通话边界入口：状态一变就重算显隐与配色（render 调用不频繁，直接强刷）
    refreshCallEntry(true);

    // v2：Store.isSyncing —— 写入操作（开始/暂停/停止/继续）同步中 → 按钮全 disabled
    //   对照 Todoist：写入中防止用户反复点击、产生竞态操作
    const syncing = Store.isSyncing && Store.isSyncing();
    if (idle) {
      renderOvertimePill();   // ★ v1.24.0：idle 时按超时状态显隐悬浮 pill（tick 负责秒数递增）
      countdownSetup.style.display = mode === "countdown" ? "" : "none";
      countupNote.style.display = mode === "countup" ? "" : "none";
      startBtn.textContent = syncing ? "同步中…" : "开始";
      startBtn.disabled = syncing;      // 同步中禁止再开始
      pauseBtn.disabled = true; stopBtn.disabled = true;
      renderTimeInput();
      refreshCallCatGuide();   // ★ v1.121.0 模式切换 / 恢复会话后也要按分类刷新引导
      /* ★ v1.82.0 待开始区「接上上一段」：只在空闲时出现，有会话就藏 */
      try { renderBackfillRow(); } catch (e) { console.warn("[backfill]", e); }
      if (replayMusicEl) replayMusicEl.style.display = "none";   // 未计时 → 无放音乐入口
      return;
    }
    // 运行中 / 暂停
    // 放音乐入口：正计时与倒计时都显示（只放音乐，不改计时状态）；
    // 进入状态流程中音乐已自动播放且有自己的提示条，避免重复 → 隐藏
    if (replayMusicEl) replayMusicEl.style.display = focusMode ? "none" : "block";
    syncMusicBtnLabel();
    const modeTxt = at.mode === "countdown" ? "倒计时" : "正计时·打点";
    const cm = getCategoryMeta(at.sub_category || at.kind) || catMeta(at.kind);
    tagEl.innerHTML = `<span class="tag" style="background:${cm.color}22;color:${cm.color}">${cm.label} · ${modeTxt}</span>`;
    const hasTags = at.tags && at.tags.length > 0;
    displayEl.style.color = hasTags ? cm.color : "";
    displayEl.classList.toggle("break", at.kind === "break" || at.kind === "rest");
    // 按钮文案 + disabled
    if (syncing) {
      startBtn.textContent = "同步中…";
      startBtn.disabled = true;
      pauseBtn.disabled = true;
      stopBtn.disabled = true;
    } else {
      startBtn.textContent = (at.status === "paused") ? "继续" : "开始";
      startBtn.disabled = at.status === "running";
      pauseBtn.disabled = at.status !== "running";
      stopBtn.disabled = false;
      /* ★ v1.27.0 转换按钮：仅运行中显示，文案随形态；暂停中隐藏（转换只针对运行中） */
      const cvBtn = document.getElementById("btnConvert");
      if (cvBtn) {
        cvBtn.style.display = (at.status === "running") ? "" : "none";
        cvBtn.textContent = (at.mode === "countdown") ? "⇄ 转为正计时" : "⇄ 转为倒计时";
      }
      if (at.status !== "running") hideConvertRow();
    }
    displayEl.classList.toggle("running", at.status === "running");
  }

  function tick() {
    /* ★ v1.24.0 超时件驱动：铃响后无活跃计时 → 借 250ms 节拍更新超时秒数；
     * 有活跃计时却仍有超时状态 → 兜底清位。 */
    if (!at && overtimeSince) {
      const ov = document.getElementById("overtimeVal");
      if (ov) ov.textContent = fmt(Math.max(0, Math.round((Date.now() - overtimeSince) / 1000)));
      /* 刷新恢复时序：init 的 render() 先于 loadOvertime() 执行（把 pill 藏了），
       * 此后没人再点亮它 → tick 里兜底确保显示（250ms 内可见）。 */
      const pill = document.getElementById("overtimePill");
      if (pill && pill.style.display === "none") pill.style.display = "";
      /* ★ v1.93.0：铃响后的挂断过渡（通话时为第二轮 3 分钟）跟着同一个节拍走 */
      renderCallHangover();
    } else if (at && overtimeSince) {
      clearOvertime();
    }
    /* ★ v1.93.0：没有活跃计时 → 收尾提示隐藏；但铃响后的挂断过渡要照旧显示
     *   （overtimeSince 仍在，它就该继续倒计时并提示可能违规）。 */
    if (!at) { renderCallHangupHint(0, ""); renderCallHangover(); return; }
    if (at.mode === "countdown") {
      const remaining = (at.duration_sec || 0) - currentElapsed();
      if (remaining <= 0) { finishCountdown(); return; }
      if (displayEl) displayEl.textContent = fmt(remaining);
      /* ★ v1.93.0：剩 <3 分钟就亮出挂断话术入口（只在通话边界分类下） */
      renderCallHangupHint(remaining, at.kind);
      /* 休息收心预警（对照规则部「单次休息不超过 20min」）：休息倒计时剩 2 分钟提醒一次。
       * ⚠️ 必须留在 countdown 分支内：isBreakSession 要求 mode==="countdown"，
       *    此前它被写在 else（正计时）分支里 → 两个条件互斥 → 条件永假，
       *    从 v1.12.0 起从未触发过（v1.19.0 修复）。 */
      if (isBreakSession(at) && at.status === "running" && !breakWarned && remaining <= 120) {
        breakWarned = true;
        window.UI.beep(2);
        window.UI.buzz();
        window.UI.showAlert("🍵 收心预警：休息还剩 2 分钟，准备回到书桌", 6000);
        window.UI.notify("🍵 收心预警", "休息还剩 2 分钟，准备回到书桌");
      }
      /* ★ v1.55.0 通话边界倒计时**三阶段**提醒（用户 2026.10.18 指定）：
       *   结束前 5 / 3 / 1 分钟各提醒一次。写法沿用上面的休息收心预警（一次性守卫），
       *   ⚠️ 只对**通话边界分类**生效 —— 学习/休息倒计时不该被通话的提示打断。
       *   ⚠️ 1 分钟那条顺手带上 ⑬ 的硬线：3 分钟内必须挂断，未挂断即违规。
       *   ★ v1.95.0：⑬ 的触发情形已扩为三种（到点 / 垃圾时间结束 / 可学想学），文案随之去「到点后」前缀。 */
      if (isCallSession(at) && at.status === "running") {
        CALL_STAGES.forEach(([sec, txt]) => {
          if (remaining > sec || callStageFired[sec]) return;
          callStageFired[sec] = true;
          window.UI.beep(sec === 60 ? 3 : 1);
          window.UI.buzz();
          const tip = sec === 60
            ? "📞 通话还剩 1 分钟——3 分钟内必须挂断，未挂断即违规（垃圾时间结束或想学了，同样这 3 分钟）"
            : `📞 通话倒计时还剩 ${txt}，准备收尾`;
          window.UI.showAlert(tip, 6000);
          window.UI.notify("📞 通话倒计时", tip);
        });
      }
    } else {
      const el = currentElapsed();
      if (displayEl) displayEl.textContent = fmt(el);
      /* 预估时间提醒（任务关联时有效）
       * v1.20.0 修复：estimateReminded 只是内存标志，刷新页面就重置 → 同一次计时每刷新一次
       * 就再响一次。现按「任务 + 本次开始时间」在 localStorage 里记一次，跨刷新不重复。 */
      if (at.task_id && !estimateReminded) {
        const remindKey = "kaoyan:est_reminded:" + at.task_id + ":" + (at.first_started_at || at.started_at || 0);
        let alreadyReminded = false;
        try { alreadyReminded = localStorage.getItem(remindKey) === "1"; } catch (e) {}
        if (alreadyReminded) {
          estimateReminded = true;   // 本会话已提醒过（多为刷新页面）
        } else {
          const task = Store.getTasks().find(x => x.id === at.task_id);
          if (task && task.estimated_min && task.remind_on_estimate) {
            const estSec = task.estimated_min * 60;
            if (el >= estSec) {
              estimateReminded = true;
              try { localStorage.setItem(remindKey, "1"); } catch (e) {}
              window.UI.beep(2);
              window.UI.showAlert(`「${task.title}」已达到预估时长 ${task.estimated_min} 分钟`, 6000);
              window.UI.notify("⏱️ 预估时长到了", `「${task.title}」已学习 ${task.estimated_min} 分钟，可继续或结束`);
            }
          }
        }
      }
      // 休息收心预警：已上移到 countdown 分支（v1.19.0 根修"永假条件"）
    }
    /* ★ v1.55.0 通话边界入口随判定变化刷新配色（内部 30 秒节流，不会每 250ms 都算） */
    refreshCallEntry();
  }

  /* ---------- 同步模式 UI ---------- */
  function syncModeUI() {
    /* ★ v1.82.0 加判空：补计/任务页等非计时页入口也会调到这里，modeToggleEl 可能为 null
     *   （原先只有计时页按钮会调，所以一直没暴露）。 */
    if (modeToggleEl) {
      modeToggleEl.querySelectorAll("button").forEach(b =>
        b.classList.toggle("active", b.dataset.mode === mode));
    }
    render();
  }

  /* ---------- 绑定 ---------- */
  function bind() {
    displayEl = document.getElementById("timerDisplay");
    tagEl = document.getElementById("timerTag");
    startBtn = document.getElementById("btnStart");
    pauseBtn = document.getElementById("btnPause");
    stopBtn = document.getElementById("btnStop");
    setupPanel = document.getElementById("setupPanel");
    runPanel = document.getElementById("runPanel");
    countdownSetup = document.getElementById("countdownSetup");
    countupNote = document.getElementById("countupNote");
    timeInputEl = document.getElementById("timeInput");
    numpadEl = document.getElementById("numpad");
    modeToggleEl = document.getElementById("modeToggle");
    catChipsEl = document.getElementById("countupCategory");
    tagChipsEl = document.getElementById("countupTags");
    tagInputEl = document.getElementById("tagInput");
    replayMusicEl = document.getElementById("replayMusicBtn");
    musicBtnTextEl = document.getElementById("musicBtnText");

    // 非计时页（如任务页）：仅保留后台计时循环、activeTimer 订阅与数据接口，跳过 UI 绑定
    if (!displayEl || !setupPanel) {
      at = Store.getActiveTimer();
      healZombieSession();   // ★ v1.42.7：非计时页后台循环同样要自愈
      Store.subscribeActiveTimer((val) => {
        at = val;
        finished = false;
        healZombieSession();   // ★ v1.42.7
        if (at && at.mode) mode = at.mode; // 对齐模式
      });
      // v2：同步状态变化（syncing → !syncing）→ 立即重绘按钮文案/disabled
      if (Store.subscribeSyncStatus) {
        Store.subscribeSyncStatus(() => { try { render(); } catch (e) {} });
      }
      setInterval(tick, 250);
      return;
    }

    // 初始化分类/标签选择器
    renderCategoryPicker();
    renderTagPicker();

    // ★ 计时中修改标签/分类 → 立即回传 Store（三端同步）
    //   之前只更新本地 UI 变量，不推 Store → 其他设备看不到、停止时保存的也是旧标签
    function pushTagUpdateIfRunning() {
      if (!at || at.status !== "running") return;
      if (mode === "countup") {
        at.kind = countupCategory;
        at.sub_category = countupSubCategory;
        at.label = countupLabel;
        at.tags = [...countupTags];
      } else {
        at.kind = countdownCategory;
        at.sub_category = countdownSubCategory;
        at.label = kindLabel(countdownCategory);
        at.tags = [...countdownTags];
      }
      at.updated_at = Date.now();
      Store.setActiveTimer(at);
    }

    // 模式切换
    modeToggleEl.addEventListener("click", e => {
      const b = e.target.closest("button[data-mode]"); if (!b) return;
      mode = b.dataset.mode; syncModeUI();
    });

    // 一级分类选择（正计时）
    catChipsEl.addEventListener("click", e => {
      const b = e.target.closest("button[data-cat]"); if (!b) return;
      countupCategory = b.dataset.cat;
      // 切换一级后，默认选「def: true」的二级（无标记则第一项）
      const cat = (C.TIME_CATEGORIES || []).find(c => c.key === countupCategory);
      const defSub = defaultSubOf(cat);
      if (defSub) {
        countupSubCategory = defSub.key;
        countupLabel = defSub.label;
      } else {
        countupSubCategory = "";
        countupLabel = catMeta(countupCategory).label;
      }
      renderCategoryPicker();
      pushTagUpdateIfRunning();
    });

    // 二级分类选择（正计时）
    const countupSubEl = document.getElementById("countupSubCategory");
    if (countupSubEl) {
      countupSubEl.addEventListener("click", e => {
        const b = e.target.closest("button[data-sub]"); if (!b) return;
        /* ★ v1.132.0：二级可取消 —— 点「仅一级」或再点一次已选中的二级都等于取消，
         *   取消后只记一级（sub_category 落空串、label 回落一级名）。 */
        const picked = b.dataset.sub || "";
        const wasOn = !!countupSubCategory;
        const turningOff = picked === "" || picked === countupSubCategory;
        countupSubCategory = turningOff ? "" : picked;
        countupLabel = labelForSub(countupCategory, countupSubCategory);
        renderSubCatPicker("countup");
        pushTagUpdateIfRunning();
        if (turningOff && wasOn) toastSubOff(countupCategory);
      });
    }

    // 标签选择（正计时）
    tagChipsEl.addEventListener("click", e => {
      const b = e.target.closest("button[data-tag]"); if (!b) return;
      const t = b.dataset.tag;
      if (countupTags.includes(t)) {
        countupTags = countupTags.filter(x => x !== t);
      } else {
        countupTags.push(t);
      }
      renderTagPicker();
      pushTagUpdateIfRunning();
    });

    // 自定义标签输入
    if (tagInputEl) {
      tagInputEl.addEventListener("keydown", e => {
        if (e.key === "Enter") {
          e.preventDefault();
          const val = tagInputEl.value.trim();
          if (val && !countupTags.includes(val)) {
            countupTags.push(val);
            renderTagPicker();
            pushTagUpdateIfRunning();
          }
          tagInputEl.value = "";
        }
      });
    }

    // 一级分类选择（倒计时）
    const cdCatEl = document.getElementById("countdownCategory");
    if (cdCatEl) {
      cdCatEl.addEventListener("click", e => {
        const b = e.target.closest("button[data-cat]"); if (!b) return;
        countdownCategory = b.dataset.cat;
        // 切换一级后，默认选「def: true」的二级（无标记则第一项）
        const cat = (C.TIME_CATEGORIES || []).find(c => c.key === countdownCategory);
        const defSub = defaultSubOf(cat);
        if (defSub) {
          countdownSubCategory = defSub.key;
        } else {
          countdownSubCategory = "";
        }
        renderCountdownCategoryPicker();
        pushTagUpdateIfRunning();
      });
    }

    // 二级分类选择（倒计时）
    const cdSubEl = document.getElementById("countdownSubCategory");
    if (cdSubEl) {
      cdSubEl.addEventListener("click", e => {
        const b = e.target.closest("button[data-sub]"); if (!b) return;
        /* ★ v1.132.0：与正计时同口径 —— 二级可取消、允许只记一级 */
        const picked = b.dataset.sub || "";
        const wasOn = !!countdownSubCategory;
        const turningOff = picked === "" || picked === countdownSubCategory;
        countdownSubCategory = turningOff ? "" : picked;
        renderSubCatPicker("countdown");
        pushTagUpdateIfRunning();
        if (turningOff && wasOn) toastSubOff(countdownCategory);
      });
    }

    // 标签选择（倒计时）
    const cdTagEl = document.getElementById("countdownTags");
    if (cdTagEl) {
      cdTagEl.addEventListener("click", e => {
        const b = e.target.closest("button[data-tag]"); if (!b) return;
        const t = b.dataset.tag;
        if (countdownTags.includes(t)) {
          countdownTags = countdownTags.filter(x => x !== t);
        } else {
          countdownTags.push(t);
        }
        renderCountdownTagPicker();
        pushTagUpdateIfRunning();
      });
    }

    // 倒计时自定义标签输入
    const cdTagInput = document.getElementById("countdownTagInput");
    if (cdTagInput) {
      cdTagInput.addEventListener("keydown", e => {
        if (e.key === "Enter") {
          e.preventDefault();
          const val = cdTagInput.value.trim();
          if (val && !countdownTags.includes(val)) {
            countdownTags.push(val);
            renderCountdownTagPicker();
            pushTagUpdateIfRunning();
          }
          cdTagInput.value = "";
        }
      });
    }

    // 开始 / 暂停 / 停止 / 休息
    startBtn.addEventListener("click", () => {
      if (at && at.status === "paused") { resume(); return; }
      if (mode === "countup") {
        startCountup(countupCategory, countupLabel, [...countupTags], null, countupSubCategory);
        return;
      }
      const dur = totalSeconds();
      if (dur < 1) { window.UI.showAlert("请先设置倒计时时长", 2000); return; }
      saveCountdownHMS();
      startCountdown(countdownCategory, dur, categoryLabelFor(countdownCategory, countdownSubCategory), [...countdownTags], countdownSubCategory);
    });
    pauseBtn.addEventListener("click", pause);
    stopBtn.addEventListener("click", () => { stop(true); });
    /* ★ v1.27.0 转换按钮 + 转换输入行 */
    const cvBtn = document.getElementById("btnConvert");
    if (cvBtn) cvBtn.addEventListener("click", () => {
      if (!at || at.status !== "running") return;
      if (at.mode === "countup") {
        const row = document.getElementById("convertRow");
        if (row) row.style.display = row.style.display === "none" ? "block" : "none";
      } else {
        convertRunningTimer("countup");   // 倒计时 → 正计时：直接转
      }
    });
    const cvGo = document.getElementById("cvGo");
    if (cvGo) cvGo.addEventListener("click", () => {
      const v = Number(document.getElementById("cvMin") ? document.getElementById("cvMin").value : 0);
      if (!v || v < 1) { if (window.UI) window.UI.showAlert("请先输入总分钟数（或点快捷芯片）", 3000); return; }
      convertRunningTimer("countdown", v);
    });
    const cvCancel = document.getElementById("cvCancel");
    if (cvCancel) cvCancel.addEventListener("click", hideConvertRow);
    document.querySelectorAll(".cv-chip").forEach(ch => {
      ch.addEventListener("click", () => convertRunningTimer("countdown", Number(ch.dataset.total)));
    });
    /* v1.21.0：原先的「▶ 开始休息」按钮已换成「进入休息副站」的链接（静态 <a href="rest.html">，见 timer.html）。
     * 常规休息从副站发起：先做 10 秒定位选档，再由副站用 timer.html?rest=NN&band=bX 回来开倒计时，
     * 这样每一段休息都带档位与备注，不会再出现"点了开始休息但不知道按哪一档休"的情况。
     * （快速计时芯片里的「休 10 分 / 休 15 分」仍可直接开一段短休，不受此改动影响。） */

    // 绑定时间输入框（系统键盘）
    bindTimeInputs();
    // 绑定 ▲▼ 增减 + 滚轮
    bindStepControls();

    // 快速计时芯片
    document.querySelectorAll("[data-preset]").forEach(chip => {
      chip.addEventListener("click", () => {
        const [kind, dur] = chip.dataset.preset.split(":");
        if (kind === "up") {
          mode = "countup"; countupCategory = "study"; countupLabel = "学习"; countupTags = [];
          syncModeUI(); renderCategoryPicker(); renderTagPicker();
          startCountup("study", "学习", []);
        } else if (kind === "block") {
          // 大块预设：仅设时长，不自动开始
          mode = "countdown"; syncModeUI();
          const B = window.Blocks;
          const isNow = B.currentKey(new Date()) === dur;
          let sec = B.remainingSeconds(dur, new Date());
          if (sec == null || sec < 1) sec = B.blockDurationSec(dur);
          const hh = Math.floor(sec / 3600), mm = Math.floor((sec % 3600) / 60), ss = sec % 60;
          setHMS(hh, mm, ss);
          renderTimeInput();
          window.UI.showAlert(`已设为${B.NAMES[dur]}${isNow ? "剩余" : "整块"}时长，点「开始」运行`, 2200);
        } else {
          mode = "countdown"; syncModeUI();
          const sec = Math.round(parseFloat(dur) * 60);
          const hh = Math.floor(sec / 3600), mm = Math.floor((sec % 3600) / 60), ss = sec % 60;
          setHMS(hh, mm, ss);
          renderTimeInput();
          // 休息芯片（data-preset="break:NN"）统一走 startRest：分类写 rest，标签显示中文「休息」
          if (kind === "rest" || kind === "break") startRest(sec / 60, null, false);
          else startCountdown(kind, sec, kindLabel(kind));
        }
      });
    });

    // 三端同步：远端改动立即反映
    Store.subscribeActiveTimer((val) => {
      at = val;
      finished = false;
      breakWarned = false;
      healZombieSession();   // ★ v1.42.7：远端拉回僵尸会话时自动收尾
      if (at) {
        clearOvertime();   // ★ v1.24.0：其他设备/标签页开始新计时 → 本页超时件消失
        // 同步模式、分类、标签，保证两端 UI 完全一致
        if (at.mode) mode = at.mode;
        if (at.kind) countupCategory = at.kind;
        if (at.sub_category) countupSubCategory = at.sub_category;
        if (Array.isArray(at.tags)) countupTags = at.tags;
        if (at.label) countupLabel = at.label;
        if (at.duration_sec) {
          const s = at.duration_sec;
          setHMS(Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60);
        }
        syncModeUI();
        renderCategoryPicker();
        renderTagPicker();
      } else {
        // ★ 计时结束/清空后：打标签回到「默认不选」（所有情况下标签不预选）
        countupTags = [];
        countdownTags = [];
        syncModeUI();
        renderCategoryPicker();
        renderTagPicker();
        renderCountdownTagPicker();
      }
      render();
    });
    // v2：同步状态变化 → 立即重绘按钮（同步中文案变「同步中…」，按钮 disabled）
    if (Store.subscribeSyncStatus) {
      Store.subscribeSyncStatus(() => { try { render(); } catch (e) {} });
    }
    at = Store.getActiveTimer();
    healZombieSession();   // ★ v1.42.7：页面加载时若 restore 出僵尸会话 → 自动收尾
    /* ★ v1.22.17：恢复会话时，把分类/标签选择器的状态同步成会话里的值。
     * 之前只有 Store 订阅回调里做了这个同步——它只在 Store 事件时触发；而页面刷新后
     * at 是直接读 localStorage 的、不 emit → 选择器保持默认空值。用户此时一碰分类/
     * 标签选择器，pushTagUpdateIfRunning 就用空的 countupTags/countupLabel 覆盖会话
     * → 预设标签（首页时间表的「收尾」「用餐」「休息」等）和标签条显示凭空消失。 */
    if (at) {
      if (at.mode) mode = at.mode;
      if (at.mode === "countdown") {
        countdownCategory = at.kind || countdownCategory;
        countdownTags = Array.isArray(at.tags) ? [...at.tags] : [];
      } else {
        countupCategory = at.kind || countupCategory;
        countupSubCategory = at.sub_category || countupSubCategory;
        countupLabel = at.label || countupLabel;
        countupTags = Array.isArray(at.tags) ? [...at.tags] : [];
      }
      syncModeUI();
    }
    renderCountdownCategoryPicker();
    renderCountdownTagPicker();
    render();

    // 「已进入状态」按钮
    const focusReadyBtn = document.getElementById("focusReadyBtn");
    if (focusReadyBtn) {
      focusReadyBtn.addEventListener("click", focusModeReady);
    }
    // 再次播放音乐按钮
    // 放音乐按钮：只操作音乐，绝不改动 active_timer（计时照常走）
    //   未播放 → 从头播放；播放中 → 暂停；暂停在中途 → 接着放
    const replayBtn = document.getElementById("btnReplayMusic");
    if (replayBtn) {
      replayBtn.addEventListener("click", () => {
        const alert = (m, ms) => { if (window.UI && window.UI.showAlert) window.UI.showAlert(m, ms || 1800); };
        if (window.UI && (window.UI.isMuted() || window.UI.isLibrary())) {
          alert("当前是" + (window.UI.isLibrary() ? "图书馆" : "静音") + "模式，未播放音乐", 2500);
          return;
        }
        if (isMusicPlaying()) {
          pauseFocusMusic();
          musicManualPause = true;   // 手动暂停：解除静音时不自动续播
          syncMusicBtnLabel();
          alert("🎵 音乐已暂停（计时不受影响）");
          return;
        }
        const mid = focusMusicAudio && focusMusicAudio.currentTime > 0 &&
          (!focusMusicAudio.duration || focusMusicAudio.currentTime < focusMusicAudio.duration);
        if (mid) {
          musicManualPause = false;
          resumeFocusMusic();
          syncMusicBtnLabel();
          alert("🎵 继续播放");
        } else {
          musicManualPause = false;
          const audio = playFocusMusic();
          syncMusicBtnLabel();
          alert(audio ? "🎵 开始播放 · 计时不受影响" : "音乐播放失败（可轻触屏幕重试）");
        }
      });
    }
    // 律动开关
    const beatToggle = document.getElementById("beatToggle");
    if (beatToggle) {
      syncBeatToggleUI();
      beatToggle.addEventListener("click", () => {
        beatEnabled = !beatEnabled;
        try { localStorage.setItem("kaoyan:beat_on", beatEnabled ? "1" : "0"); } catch (e) {}
        syncBeatToggleUI();
        // 如果开关打开且音乐正在播放，立即启动可视化
        if (beatEnabled && focusMusicAudio && !focusMusicAudio.paused) {
          startBeatViz();
        }
        if (window.UI && window.UI.showAlert) {
          window.UI.showAlert(beatEnabled ? "律动已开启" : "律动已关闭", 1200);
        }
      });
    }
    /* 全局静音/图书馆 ↔ 音乐 一致性（v1.22.2 重做）
     * 旧实现：document 上监听点击 → 判断 target.closest("[data-mute]") → 30ms 后同步。
     *   用户报「按下静音键后音乐不自动暂停」—— 这条链任何一环失效都会静默不生效
     *   （点击落在被 Icon.set 换掉的图标上、事件被抽屉遮罩吞掉、30ms 内状态又翻转…），
     *   且完全无法自愈。
     * 现在三条腿：
     *   ① 订阅静音状态变更（UI.subscribeMute）→ 立即同步，不看 DOM、不等延时；
     *   ② 每秒不变式自检 → 只要"处于静音/图书馆但音乐还在响"，立刻暂停（自愈）；
     *   ③ 解锁补播路径也检查静音状态（静音下不再把音乐放出来）。 */
    let musicManualPause = false;   // 用户用「放音乐」按钮手动暂停（解除静音时不自动续播）
    const syncMusicWithMute = () => {
      const silent = !!(window.UI && (window.UI.isMuted() || window.UI.isLibrary()));
      if (!focusMusicAudio) return;
      if (silent) {
        if (!focusMusicAudio.paused) pauseFocusMusic();
        return;
      }
      /* ★ v1.149.0：音乐播放改为各客户端本地独立，不随网络同步的会话状态联动。
       *   旧逻辑用 `at && at.status === "running"`（at 来自 Store.subscribeActiveTimer，
       *   会被其他设备/标签的 Broadcast/Postgres Changes 改写）作续播条件——
       *   结果一台设备解除静音或开始计时，其他端若恰好 musicWanted=true 就跟着响。
       *   现在只认本机意图 musicWanted（本页显式放过音乐）且本机音频 paused，
       *   不再读任何跨端会话字段：一处播放不会带动别端。 */
      /* ★ v1.153.0：假播放自愈——进度连续 MUSIC_STALL_SEC 秒不推进即视为被系统挂起。
       *   只在"期望播放 + 未手动暂停 + 非拦截待解锁 + 当前 paused=false"时判定：
       *   paused=true 走下面的常规补播，paused=false 但卡住才是这次要治的病。 */
      if (musicWanted && !musicManualPause && !musicNeedsTouch &&
          !focusMusicAudio.paused && focusMusicAudio.currentTime > 0 &&
          isFinite(focusMusicAudio.duration)) {
        const t = focusMusicAudio.currentTime;
        if (Math.abs(t - musicLastTick) < 0.2) {
          musicStallTicks += 1;
        } else {
          musicStallTicks = 0;
        }
        musicLastTick = t;
        if (musicStallTicks >= MUSIC_STALL_SEC) {
          musicStallTicks = 0;
          musicLastTick = 0;
          /* 用 pause+play 重新激活音频流（比只调 play() 更能唤醒被挂起的元素）。 */
          try {
            focusMusicAudio.pause();
            const p = focusMusicAudio.play();
            if (p && p.catch) p.catch(() => { musicNeedsTouch = true; });
          } catch (e) { musicNeedsTouch = true; }
        }
      } else {
        musicStallTicks = 0;
        musicLastTick = focusMusicAudio ? focusMusicAudio.currentTime : 0;
      }
      /* paused=true 的常规补播（原有逻辑，v1.149 单机意图口径不变） */
      if (musicWanted && !musicManualPause && focusMusicAudio.paused && !musicNeedsTouch) {
        resumeFocusMusic();
      }
    };
    if (window.UI && window.UI.subscribeMute) window.UI.subscribeMute(syncMusicWithMute);
    setInterval(syncMusicWithMute, 1000);
    document.addEventListener("click", (e) => {
      if (e.target.closest("[data-mute], [data-library]")) setTimeout(syncMusicWithMute, 30);
    });
    // 音量滑块（竖向 + 鼠标滚轮）
    const volSlider = document.getElementById("musicVolume");
    const volVal = document.getElementById("volVal");
    if (volSlider) {
      const applyVol = () => {
        musicVolume = parseInt(volSlider.value, 10) / 100;
        if (focusMusicAudio) focusMusicAudio.volume = musicVolume;
        if (volVal) volVal.textContent = volSlider.value + "%";
        try { localStorage.setItem("kaoyan:music_vol", String(musicVolume)); } catch (e) {}
      };
      volSlider.value = Math.round(musicVolume * 100);
      volSlider.addEventListener("input", applyVol);
      // 鼠标滚轮调节音量（滚轮上=增大，滚轮下=减小，跨 rollup 方向兼容）
      volSlider.addEventListener("wheel", (ev) => {
        ev.preventDefault();
        let step = ev.deltaY < 0 ? 5 : -5;      // 默认：向上滚增大
        volSlider.value = Math.max(0, Math.min(100, parseInt(volSlider.value, 10) + step));
        applyVol();
      }, { passive: false });
    }

    // 音乐进度条绑定（可拖动 seek）
    bindMusicSeek();

    // URL 参数检测：focus=1 自动进入状态模式（一次性参数，处理完即从地址栏清除，避免刷新重复触发）
    const params = new URLSearchParams(location.search);
    if (params.get("focus") === "1") {
      const cat = params.get("cat") || "study";
      const tagsStr = params.get("tags") || "";
      const tags = tagsStr ? tagsStr.split(",").map(t => t.trim()).filter(Boolean) : [];
      const label = params.get("label") || "";
      // 兜底：若已有活动会话（正在计时/暂停中），先静默落盘再进入状态
      // （原逻辑直接 return，表现为点了没反应；用户要求先结束原计时）
      setTimeout(() => {
        if (Store.getActiveTimer()) stop(true, false, true);
        startFocusMode(cat, tags, label);
      }, 300);
      // 清除地址栏的 focus 参数：防止用户在进入态/停止/切换任务后刷新仍被重复触发（重新放音乐+进态）
      try { history.replaceState(null, "", location.pathname); } catch (e) {}
    }

    // URL 参数检测：up=1 一键开始正计时（首页「规则部时间表」卡片用，label=时段名，sub=二级分类）。
    // 与 focus=1 同款守卫：已有会话先静默落盘再启动（不丢原会话）；
    // 处理完清除地址栏参数防刷新重复触发。正计时不自动停止，由用户手动停止。
    if (params.get("up") === "1") {
      const upCat = params.get("cat") || "study";
      const upSub = params.get("sub") || "";
      const upLabel = params.get("label") || "";
      const upTags = (params.get("tags") || "").split(",").map(t => t.trim()).filter(Boolean);
      /* ★ v1.62.0：支持 note 参数 → 写进落盘记录的备注栏。
       *   首个用到的是「起床（实习日）」：分类走 吃饭·正餐，备注默认填起床规则（用户 2026.10.18）。
       *   缺省为空串，与旧行为完全一致（不传就没有备注）。 */
      const upNote = params.get("note") || "";
      // 预设 UI 状态立即对齐（不等 500ms 防抖后的订阅回灌），一键进入即见正确分类/细分/标签
      mode = "countup";
      countupCategory = upCat;
      countupSubCategory = upSub;
      countupLabel = upLabel || kindLabel(upCat);
      countupTags = upTags;
      syncModeUI();
      renderCategoryPicker();
      renderTagPicker();
      setTimeout(() => {
        if (Store.getActiveTimer()) stop(true, false, true);
        startCountup(upCat, upLabel, upTags, null, upSub, upNote);
      }, 300);
      try { history.replaceState(null, "", location.pathname); } catch (e) {}
    }

    /* URL 参数：rest=NN（分钟）—— 休息副站「在主站开 N 分钟倒计时」用。
     * 与 up=1 同款守卫：已有会话先静默落盘再启动（不丢原会话），处理完清地址栏防刷新重复触发。
     * 这是"休息"专用入口，kind 固定 rest（= 倒计时休息，收心预警与"去休息副站"只认它）。
     * band=b1/b2/b3 由休息副站带来（它知道你选的是哪一档）→ 写进记录备注，便于日后回看。 */
    const restMin = parseInt(params.get("rest") || "", 10);
    if (isFinite(restMin) && restMin > 0) {
      const mins = Math.min(120, restMin);
      const band = params.get("band") || "";
      mode = "countdown";
      syncModeUI();
      setTimeout(() => {
        if (Store.getActiveTimer()) stop(true, false, true);
        startRest(mins, band, true);   // fromSite=true → 备注 + source 标记"来自休息副站"
      }, 300);
      try { history.replaceState(null, "", location.pathname); } catch (e) {}
    }

    // 手动云端同步按钮（计时器页顶栏）：立即拉取全部表，多开网页/换设备时用
    const syncNowBtn = document.getElementById("syncNowBtn");
    if (syncNowBtn) {
      syncNowBtn.addEventListener("click", async () => {
        /* v1.21.1：点下去必须**立刻**有反馈。此前只有按钮里 12px 的小字变成"同步中…"，
         * 手机弱网下拉取要好几秒 → 用户以为按钮坏了（"点了没反应"）。 */
        if (syncNowBtn.disabled) {
          if (window.UI) window.UI.showAlert("正在同步中，请稍候…（弱网可能需要几秒）", 2000);
          return;
        }
        syncNowBtn.disabled = true;
        const label = syncNowBtn.querySelector(".sn-txt");
        const old = label ? label.textContent : "";
        if (label) label.textContent = "同步中…";
        if (window.UI) window.UI.showAlert("正在从云端拉取最新数据…", 1500);
        const t0 = Date.now();
        try {
          const res = Store.syncNow ? await Store.syncNow() : { ok: false };
          if (window.UI) window.UI.showAlert(describeSyncResult(res, Date.now() - t0), 3600);
        } catch (err) {
          if (window.UI) window.UI.showAlert("同步失败：网络异常，稍后再试", 2600);
        } finally {
          syncNowBtn.disabled = false;
          if (label) label.textContent = old;
        }
      });
    }

    // 绑定标签仪表盘
    bindTagDrawer();

    /* ★ v1.82.0「接上上一段」（用户 2026.10.20）：忘记开计时器的一键补救。
     *   两段式交互：先点按钮 → 展开确认条（写明补多少、从几点起）→ 再点「开始补计」。
     *   不做"一点就开"——补计会改写本段起点，必须让用户看到自己补的是什么。 */
    const bfBtn = document.getElementById("btnBackfill");
    const bfGo = document.getElementById("btnBackfillGo");
    const bfCancel = document.getElementById("btnBackfillCancel");
    if (bfBtn) bfBtn.addEventListener("click", () => { openBackfillConfirm(); });
    if (bfGo) bfGo.addEventListener("click", () => { closeBackfillConfirm(); backfillStart(); });
    if (bfCancel) bfCancel.addEventListener("click", closeBackfillConfirm);
    renderBackfillRow();
    /* 空档时长按分钟级刷新即可——不能塞进 250ms 的 tick（那里每次都会重算今日记录） */
    setInterval(renderBackfillRow, 30000);

    /* ★ v1.125.0 引导条结论色跟随（只刷显示的引导条，不改计时状态与数据）：
     *   ① 30s 轮询跨时段硬边界（07:00 / 12:00 / 18:30 / 23:40 / 01:00）自动变色；
     *   ② 副站在另一个标签页重判 → storage 事件立刻同步最终结论色；
     *   ③ 手机切回前台 → 立刻重算，避免挂着后台时的旧结论色。 */
    setInterval(() => { try { refreshCallCatGuide(); } catch (e) {} }, 30000);
    window.addEventListener("storage", e => {
      if (!e.key || e.key === "kaoyan:call_verdict_cache") {
        try { refreshCallCatGuide(); } catch (err) {}
      }
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        try { refreshCallCatGuide(); } catch (e) {}
        /* ★ v1.153.0：手机切回前台立刻自检音乐——后台挂起期间进度停滞，
         *   靠每秒循环也能补，但这里主动跑一次，避免用户盯着卡住的进度条等。 */
        try {
          musicStallTicks = 0;
          musicLastTick = focusMusicAudio ? focusMusicAudio.currentTime : 0;
          syncMusicWithMute();
        } catch (e) {}
      }
    });

    // 定时更新抽屉头部时间 + 标签条
    setInterval(() => {
      if (drawerOpen && at) updateDrawerHeader();
      updateTagBar();
    }, 500);

    setInterval(tick, 250);
  }

  /* ================================================================
   *  标签仪表盘（底部抽屉，对标爱时间）
   * ================================================================ */
  let drawerOpen = false;
  let drawerCategory = "";      // 一级分类 key
  let drawerSubCategory = "";   // 二级分类 key
  /* ★ v1.132.0（用户 2026-11-16）：用户**显式取消**二级（只记一级）。
   *   ⚠️ 单靠 drawerSubCategory="" 表达不了"没选"和"选了空"——renderDrawerSubCats
   *      见到空值会自动补 def 默认项，导致取消后又被打回来（保存时凭空多出二级）。
   *      所以必须用这个标记区分；切一级分类时重置。 */
  let drawerSubCleared = false;
  let drawerTags = [];          // 标签数组
  let drawerNote = "";          // 备注
  let drawerAfterSave = null;   // 保存后的回调
  let drawerRecordId = null;    // ★ v1.26.4 抽屉对应的记录 id（有值才显示「删除本次记录」）
  let drawerTaskId = null;      // ★ v1.29.0 抽屉对应的任务关联（保存时写入记录/会话）

  /* 时间戳 → datetime-local 的本地时间字符串（YYYY-MM-DDTHH:MM） */
  function toLocalDT(ms) {
    const d = new Date(ms);
    const p = (n) => String(n).padStart(2, "0");
    // v1.21.2：带上秒 —— 短会话（<1 分钟）否则首尾会显示成同一分钟，看起来"时间没变"且校验会误判
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  }
  /* 读取抽屉里的起止时间：仅"停止后补齐"场景（有 drawerRange）可编辑；
   * 返回 null 表示不可编辑；返回 {error} 表示校验不通过 */
  function readDrawerTimes() {
    if (!drawerRange) return null;
    /* v1.21.2：用户**没动过**起止时间输入框时，直接沿用原记录的时间，不做校验。
     * 事故：短会话（<1 分钟）起止时间在分钟精度下会显示成同一分钟（12:00:10→12:00:40 都显示 12:00），
     *   于是 e <= s 恒成立 → 保存被"结束时间必须晚于开始时间"卡死 → 停止后连标签都补不上。 */
    if (!drawerTimeTouched) return null;
    const sEl = document.getElementById("tdStart");
    const eEl = document.getElementById("tdEnd");
    if (!sEl || !eEl) return null;
    const s = new Date(sEl.value).getTime();
    const e = new Date(eEl.value).getTime();
    if (!isFinite(s) || !isFinite(e)) return { error: "时间格式无效，请重新选择" };
    if (e <= s) {
      // 用户改了时间但结束不晚于开始 → 自动兜底成 1 分钟，不阻断保存（提示在下方显示）
      return { s, e: s + 60000, durSec: 60, autoFixed: true };
    }
    return { s, e, durSec: Math.round((e - s) / 1000) };
  }
  function showDrawerTimeHint(msg) {
    const hint = document.getElementById("tdTimeHint");
    if (!hint) return;
    if (msg) { hint.textContent = msg; hint.style.display = "block"; }
    else hint.style.display = "none";
  }
  /* 输入变化时实时反馈：头部时长标签跟随重算（让用户直接看到改动结果） */
  function updateDrawerTimeHint() {
    const t = readDrawerTimes();
    if (!t) { showDrawerTimeHint(""); return; }
    if (t.error) { showDrawerTimeHint(t.error); return; }
    showDrawerTimeHint("");
    const timeEl = document.getElementById("tdTimeLabel");
    if (timeEl) {
      const h = Math.floor(t.durSec / 3600), m = Math.floor((t.durSec % 3600) / 60), s = t.durSec % 60;
      timeEl.textContent = (h > 0 ? String(h).padStart(2, "0") + ":" : "") + String(m).padStart(2, "0") + ":" + String(s).padStart(2, "0");
    }
  }

  function openTagDrawer(opts) {
    opts = opts || {};
    drawerCategory = opts.category || drawerCategory || "study";
    drawerRange = opts.range || null;   // 停止/结束弹窗显示对应时段（并允许改起止时间）
    drawerTimeTouched = false;          // 每次打开抽屉重置：没动过时间就不做校验（v1.21.2）
    drawerSubCategory = opts.subCategory || "";
    /* ★ v1.132.0：编辑「只记一级」的旧记录时不许自动补默认二级
     *   （调用方用 subCleared 显式声明：这条记录本来就没有二级）。
     *   新增 / 清空重开场景不传 → 仍按 config 的 def 项预选。 */
    drawerSubCleared = !!opts.subCleared;
    // 有传 tags 就用传入的（编辑模式），没传就清空（新增模式）
    drawerTags = opts.tags ? [...opts.tags] : [];
    drawerNote = opts.note || "";
    drawerAfterSave = opts.onSave || null;
    drawerRecordId = opts.recordId || null;   // ★ v1.26.4 有记录 id 才显示删除按钮
    drawerTaskId = (opts.taskId !== undefined) ? opts.taskId : null;   // ★ v1.29.0 关联任务
    const delBtn = document.getElementById("tdDeleteBtn");
    if (delBtn) delBtn.style.display = drawerRecordId ? "block" : "none";

    renderDrawerCategory();
    renderDrawerSubCats();
    renderDrawerTags();
    renderDrawerTask();
    updateDrawerHeader();
    syncDrawerTimeInputs();

    const noteEl = document.getElementById("tdNote");
    const noteWrap = document.getElementById("tdNoteWrap");
    const noteToggle = document.getElementById("tdNoteToggle");
    if (noteEl) noteEl.value = drawerNote;
    const cntEl = document.getElementById("tdNoteCount");
    if (cntEl) cntEl.textContent = drawerNote.length;
    // 备注默认收起，如果有内容就展开
    if (noteWrap && noteToggle) {
      if (drawerNote) {
        noteWrap.style.display = "block";
        noteToggle.textContent = "收起 ▴";
      } else {
        noteWrap.style.display = "none";
        noteToggle.textContent = "展开 ▾";
      }
    }

    document.getElementById("tagDrawerMask").classList.add("show");
    document.getElementById("tagDrawer").classList.add("show");
    drawerOpen = true;
  }

  function closeTagDrawer() {
    document.getElementById("tagDrawerMask").classList.remove("show");
    document.getElementById("tagDrawer").classList.remove("show");
    drawerOpen = false;
    drawerRange = null;
  }

  /* 起止时间输入区：有 range（停止后补齐）才显示并预填；运行中改标签时隐藏 */
  function syncDrawerTimeInputs() {
    const wrap = document.getElementById("tdTimeWrap");
    const sEl = document.getElementById("tdStart");
    const eEl = document.getElementById("tdEnd");
    if (!wrap || !sEl || !eEl) return;
    showDrawerTimeHint("");
    if (!drawerRange) { wrap.style.display = "none"; return; }
    const sMs = new Date(drawerRange.start).getTime();
    const eMs = new Date(drawerRange.end).getTime();
    if (!isFinite(sMs) || !isFinite(eMs)) { wrap.style.display = "none"; return; }
    sEl.value = toLocalDT(sMs);
    eEl.value = toLocalDT(eMs);
    wrap.style.display = "block";
  }

  function updateDrawerHeader() {
    const timeEl = document.getElementById("tdTimeLabel");
    const badgeEl = document.getElementById("tdCatBadge");
    const rangeEl = document.getElementById("tdRange");
    if (drawerRange) {
      // ★ 停止/结束后的补标签弹窗：显示这段对应的起止时间与时长（静态，不跳动）
      //   解决"不知道弹窗对应哪一段时间"的问题
      const sMs = new Date(drawerRange.start).getTime();
      const eMs = new Date(drawerRange.end).getTime();
      const dur = Math.max(0, Math.round((eMs - sMs) / 1000));
      const h = Math.floor(dur / 3600), m = Math.floor((dur % 3600) / 60), s = dur % 60;
      timeEl.textContent = (h > 0 ? String(h).padStart(2, "0") + ":" : "") + String(m).padStart(2, "0") + ":" + String(s).padStart(2, "0");
      if (rangeEl) {
        const sd = new Date(sMs), ed = new Date(eMs);
        const p2 = n => String(n).padStart(2, "0");
        const fmtDT = d => `${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
        rangeEl.textContent = sd.toDateString() === ed.toDateString()
          ? `${p2(sd.getMonth() + 1)}-${p2(sd.getDate())} ${p2(sd.getHours())}:${p2(sd.getMinutes())} ~ ${p2(ed.getHours())}:${p2(ed.getMinutes())}`
          : `${fmtDT(sd)} ~ ${fmtDT(ed)}`;
      }
    } else if (at) {
      const el = currentElapsed();
      const h = Math.floor(el / 3600);
      const m = Math.floor((el % 3600) / 60);
      const s = Math.floor(el % 60);
      timeEl.textContent = (h > 0 ? String(h).padStart(2, "0") + ":" : "") + String(m).padStart(2, "0") + ":" + String(s).padStart(2, "0");
      if (rangeEl) rangeEl.textContent = "";
    } else {
      timeEl.textContent = "00:00";
      if (rangeEl) rangeEl.textContent = "";
    }
    const cat = getCategoryMeta(drawerCategory);
    if (cat) {
      badgeEl.textContent = cat.label;
      badgeEl.style.background = cat.color + "20";
      badgeEl.style.color = cat.color;
    } else {
      badgeEl.textContent = "无分类";
      badgeEl.style.background = "";
      badgeEl.style.color = "";
    }
  }

  function getCategoryMeta(key) {
    const cats = C.TIME_CATEGORIES || [];
    for (const c of cats) {
      if (c.key === key) return c;
      if (c.subs) {
        for (const s of c.subs) {
          if (s.key === key) return { ...s, parent: c.key };
        }
      }
    }
    return null;
  }

  function renderDrawerCategory() {
    const grid = document.getElementById("tdCatGrid");
    if (!grid) return;
    const cats = C.TIME_CATEGORIES || [];
    // 判断当前 drawerCategory 是一级还是二级
    let activeParent = drawerCategory;
    const meta = getCategoryMeta(drawerCategory);
    if (meta && meta.parent) activeParent = meta.parent;

    grid.innerHTML = cats.map(c => {
      const active = c.key === activeParent;
      return `<button type="button" class="td-cat-chip ${active ? "active" : ""}"
              style="--chip-color:${c.color}; --chip-bg:${c.color}18"
              data-cat="${c.key}">
        <span class="chip-dot" style="color:${c.color}"></span>${c.label}
      </button>`;
    }).join("");
  }

  function renderDrawerSubCats() {
    const sec = document.getElementById("tdSubCatSection");
    const box = document.getElementById("tdSubCats");
    if (!sec || !box) return;
    const cat = getCategoryMeta(drawerCategory);
    const parentKey = cat && cat.parent ? cat.parent : drawerCategory;
    const parent = C.TIME_CATEGORIES.find(c => c.key === parentKey);
    const subs = parent && parent.subs ? parent.subs : [];

    if (subs.length === 0) { sec.style.display = "none"; return; }
    sec.style.display = "block";
    // 二级分类默认选择：未明确选二级时，自动落到该一级的默认二级（config 里的 def: true）
    //   ★ v1.132.0：用户显式取消过（drawerSubCleared）就不再补默认 —— 否则「只记一级」保存不了。
    let activeSub = (cat && cat.parent) ? drawerCategory : drawerSubCategory;
    if (!activeSub && parent && !drawerSubCleared) {
      const defSub = defaultSubOf(parent);
      if (defSub) {
        activeSub = defSub.key;
        drawerSubCategory = defSub.key; // 同步，保证保存时带上默认二级分类
      }
    }
    box.innerHTML = subs.map(s => `
      <button type="button" class="td-sub-cat ${s.key === activeSub ? "active" : ""}"
              style="--sub-color:${s.color}; --sub-bg:${s.color}18"
              data-sub="${s.key}">${s.label}</button>
    `).join("") + `
      <button type="button" class="td-sub-cat td-sub-none ${activeSub ? "" : "active"}"
              data-sub="" title="只记一级分类，不记二级">仅一级</button>
    `;
  }

  function renderDrawerTags() {
    const box = document.getElementById("tdTags");
    if (!box) return;
    const common = C.COMMON_TAGS || [];
    // 同 renderTagPicker：非常用表的标签也要显示，否则无法看见/取消
    const extras = drawerTags.filter(t => !common.includes(t));
    box.innerHTML = common.concat(extras).map(t => `
      <button type="button" class="td-tag ${drawerTags.includes(t) ? "active" : ""}" data-tag="${escapeHtml(t)}">${escapeHtml(t)}</button>
    `).join("");
  }

  function saveDrawerTags() {
    // 确定最终分类（一级或二级）
    let finalCat = drawerCategory;
    const cat = getCategoryMeta(drawerCategory);
    if (cat && !cat.parent && drawerSubCategory) {
      finalCat = drawerSubCategory;
    }
    // 如果选了二级分类，用二级的 key 作为 category，一级作为 parent
    let finalParent = null;
    const m = getCategoryMeta(finalCat);
    if (m && m.parent) finalParent = m.parent;

    const label = m ? m.label : (cat ? cat.label : "学习");

    // 起止时间（仅"停止后补齐"场景可编辑）——校验不通过则中止保存并提示
    const times = readDrawerTimes();
    if (times && times.error) { showDrawerTimeHint(times.error); return; }
    if (times && times.autoFixed) showDrawerTimeHint("结束时间早于开始，已自动按「开始后 1 分钟」记录");

    const result = {
      category: finalParent || finalCat,
      subCategory: finalParent ? finalCat : "",
      label: label,
      tags: [...drawerTags],
      note: drawerNote,
      taskId: drawerTaskId   // ★ v1.29.0 关联任务随抽屉保存（null = 解除）
    };
    if (times) { result.startedAt = times.s; result.endedAt = times.e; }

    if (drawerAfterSave) {
      drawerAfterSave(result);
      drawerAfterSave = null;
    }
    closeTagDrawer();
  }

  function updateTagBar() {
    const bar = document.getElementById("tagBar");
    const catEl = document.getElementById("tagBarCat");
    const tagsEl = document.getElementById("tagBarTags");
    if (!bar) return;
    if (!at || focusMode) { bar.style.display = "none"; renderTaskLinkBar(); return; }   // ★ v1.29.9 会话结束也要同步隐藏关联条（否则带着旧任务名挂着）
    bar.style.display = "flex";
    // 分类
    const catKey = at.sub_category || at.kind;
    const meta = getCategoryMeta(catKey);
    const dot = catEl.querySelector(".tbc-dot");
    const text = catEl.querySelector(".tbc-text");
    if (dot) dot.style.background = meta ? meta.color : "#ccc";
    if (text) text.textContent = meta ? meta.label : "未分类";
    // 标签
    const tags = at.tags || [];
    if (tags.length === 0) {
      tagsEl.innerHTML = '<span class="tbt-empty">未打标签</span>';
    } else {
      tagsEl.innerHTML = tags.map(t => `<span class="tbt-tag">${escapeHtml(t)}</span>`).join("");
    }
    if (window.Icon) window.Icon.inject(bar);

    // ★ v1.29.0 任务关联条（同一节拍更新）
    renderTaskLinkBar();
  }

  /* ================================================================
   *  ★ v1.29.0 任务关联（新增/解除 at.task_id）
   *  入口两处：① 计时中/暂停中的「任务关联条」（标签条下方）
   *           ② 停止后的标签抽屉「关联任务」行（随保存写入记录）
   *  背景：任务↔计时此前只有"任务页点开始"一条建立路径，错了没法改——
   *        10-03 晚吃饭 117 分挂在听课任务上就是这类错关联。
   * ================================================================ */
  function taskTitleOf(taskId) {
    if (!taskId) return "";
    const t = Store.getTasks().find(x => x.id === taskId);
    return t ? (t.title || "") : "";
  }

  function renderTaskLinkBar() {
    const bar = document.getElementById("taskLinkBar");
    if (!bar) return;
    const tid = at && at.task_id ? at.task_id : null;
    /* ★ v1.30.4（用户指定）：会话进行中【常显】——已关联=绿色态，未关联/无任务=灰色态
     *   （v1.29.9 的"未关联整条隐藏"作废）；无会话才整条隐藏。
     *   中途要关联：未关联态点条身或「＋ 关联任务」；也可走标签条抽屉的「关联任务」行。 */
    if (!at || focusMode) { bar.style.display = "none"; return; }
    bar.style.display = "flex";
    const title = taskTitleOf(tid);
    const textEl = document.getElementById("taskLinkText");
    const btn = document.getElementById("taskLinkToggle");
    bar.classList.toggle("is-linked", !!tid);
    if (textEl) {
      textEl.textContent = tid ? (title || "已关联任务") : "未关联任务";   // v1.30.5 去掉括号解释（用户指定）
      textEl.title = title || "";
    }
    if (btn) {
      btn.textContent = tid ? "✕ 解除关联" : "＋ 关联任务";
    }
    if (window.Icon) window.Icon.inject(bar);
  }

  /* 关联任务选择弹窗。mode: "session"（改当前会话）| "record"（改抽屉待保存的关联） */
  let taskLinkMode = null;
  /* ★ v1.44.0：弹窗本体抽到 static/js/task-picker.js（自建 DOM，计时页与编辑抽屉共用），
   *   这里只保留「谁在选、选完干什么」的计时页语义。
   *   旧版候选 = 「未完成任务按创建时间倒序取 50 条」一锅平铺——用户 2026-10-12 反馈
   *   「任务过于杂乱」「可选的内容不是很多」；新版按科目分组 + 可搜索 + 可切显示已完成。 */
  function openTaskLinkPicker(mode) {
    taskLinkMode = mode || "session";
    if (!window.TaskPicker) return;      // 模块没加载就静默返回（好过点了没反应）
    window.TaskPicker.open({
      currentId: taskLinkMode === "record" ? drawerTaskId : ((at && at.task_id) || null),
      title: taskLinkMode === "record" ? "选择这条记录关联的任务" : "关联到当前计时会话",
      onPick: applyTaskLink
    });
  }
  function closeTaskLinkPicker() {
    if (window.TaskPicker) window.TaskPicker.close();
    taskLinkMode = null;
  }
  /* 建立/解除关联（session 模式立即生效并同步三端；record 模式只改抽屉，保存时落盘） */
  function applyTaskLink(taskId) {
    if (taskLinkMode === "record") {
      drawerTaskId = taskId || null;
      renderDrawerTask();
      closeTaskLinkPicker();
      if (window.UI && window.UI.showAlert) {
        window.UI.showAlert(taskId ? "已选择关联任务，点「保存」生效" : "已解除，点「保存」生效", 1800);
      }
      return;
    }
    if (!at) return;
    at = { ...at, task_id: taskId || null };
    Store.setActiveTimer(at);
    render();
    updateTagBar();
    renderTaskLinkBar();   // ★ v1.29.9 直接同步关联条（解除→隐藏、关联→显示+任务色）
    closeTaskLinkPicker();
    if (window.UI && window.UI.showAlert) {
      window.UI.showAlert(taskId
        ? `🔗 已关联「${taskTitleOf(taskId)}」`
        : "已解除任务关联", 2200);
    }
  }
  /* 抽屉里的关联任务行 */
  function renderDrawerTask() {
    const nameEl = document.getElementById("tdTaskName");
    const clearBtn = document.getElementById("tdTaskClear");
    if (!nameEl) return;
    const title = taskTitleOf(drawerTaskId);
    nameEl.textContent = drawerTaskId ? (title || "已关联任务") : "未关联";
    nameEl.classList.toggle("is-linked", !!drawerTaskId);
    nameEl.title = title || "";
    if (clearBtn) clearBtn.style.display = drawerTaskId ? "inline-block" : "none";
  }

  function bindTagDrawer() {
    const mask = document.getElementById("tagDrawerMask");
    const closeBtn = document.getElementById("tdCloseBtn");
    const tagBar = document.getElementById("tagBar");
    const tagBarEdit = document.getElementById("tagBarEdit");
    const tagBox = document.getElementById("tdTags");

    // 点击标签条打开仪表盘
    function openFromTagBar() {
      if (!at) return;
      openTagDrawer({
        category: at.sub_category || at.kind,
        subCleared: !at.sub_category,   // ★ v1.132.0：原本只记一级就别自动补二级
        tags: at.tags || [],
        note: at.note || "",
        taskId: at.task_id || null,   // ★ v1.29.0 会话关联随抽屉编辑
        onSave: (result) => {
          at.kind = result.category;
          at.label = result.label;
          at.tags = result.tags;
          at.sub_category = result.subCategory || "";
          at.note = result.note;
          if (result.taskId !== undefined) at.task_id = result.taskId || null;
          Store.setActiveTimer(at);
          render();
          updateTagBar();
          if (window.UI && window.UI.showAlert) {
            window.UI.showAlert("标签已更新", 1500);
          }
        }
      });
    }
    if (tagBar) tagBar.addEventListener("click", openFromTagBar);
    if (tagBarEdit) tagBarEdit.addEventListener("click", (e) => {
      e.stopPropagation();
      openFromTagBar();
    });
    if (mask) mask.addEventListener("click", closeTagDrawer);
    if (closeBtn) closeBtn.addEventListener("click", closeTagDrawer);

    // ★ v1.29.0 任务关联条：已关联点按钮=解除；未关联点按钮/条=打开选择弹窗
    const linkBar = document.getElementById("taskLinkBar");
    const linkToggle = document.getElementById("taskLinkToggle");
    if (linkToggle) linkToggle.addEventListener("click", (e) => {
      e.stopPropagation();
      if (!at) return;
      if (at.task_id) {
        applyTaskLink(null);
      } else {
        openTaskLinkPicker("session");
      }
    });
    if (linkBar) linkBar.addEventListener("click", (e) => {
      if (e.target.closest("#taskLinkToggle")) return;   // 按钮自己处理
      if (!at) return;
      if (!at.task_id) openTaskLinkPicker("session");
      // 已关联时点条身不做事（避免误触解除），解除走右侧按钮
    });

    // ★ v1.44.0 关联任务弹窗的开关与选中已全部交给 TaskPicker（自建 DOM），
    //   这里不再绑定 #taskLinkModal / #taskLinkMask（旧 DOM 已从 timer.html 删除）。

    // ★ v1.29.0 抽屉「关联任务」行：选择 / 解除
    const tdPick = document.getElementById("tdTaskPick");
    const tdClear = document.getElementById("tdTaskClear");
    if (tdPick) tdPick.addEventListener("click", () => openTaskLinkPicker("record"));
    if (tdClear) tdClear.addEventListener("click", () => {
      drawerTaskId = null;
      renderDrawerTask();
      if (window.UI && window.UI.showAlert) window.UI.showAlert("已解除，点「保存」生效", 1600);
    });

    // 分类点击
    const catGrid = document.getElementById("tdCatGrid");
    if (catGrid) {
      catGrid.addEventListener("click", e => {
        const b = e.target.closest("[data-cat]"); if (!b) return;
        drawerCategory = b.dataset.cat;
        drawerSubCategory = "";
        drawerSubCleared = false;   // ★ v1.132.0：换一级分类 = 重新按默认二级预选
        updateDrawerHeader();
        renderDrawerCategory();
        renderDrawerSubCats();
      });
    }

    // 二级分类点击
    const subBox = document.getElementById("tdSubCats");
    if (subBox) {
      subBox.addEventListener("click", e => {
        const b = e.target.closest("[data-sub]"); if (!b) return;
        const picked = b.dataset.sub || "";
        /* ★ v1.132.0：二级可取消 —— 点「仅一级」或再点一次已选中的二级都等于取消。
         *   取消后 drawerCategory 退回一级 key（组合显示用），保存时 subCategory=""。 */
        const curMeta = getCategoryMeta(drawerCategory);
        const parentKey = curMeta && curMeta.parent ? curMeta.parent : drawerCategory;
        const wasOn = !drawerSubCleared && !!(drawerSubCategory || (curMeta && curMeta.parent));
        const turningOff = picked === "" || picked === drawerSubCategory;
        if (turningOff) {
          drawerSubCleared = true;
          drawerSubCategory = "";
          drawerCategory = parentKey;
          if (wasOn) toastSubOff(parentKey);
        } else {
          drawerSubCleared = false;
          drawerSubCategory = picked;
          drawerCategory = picked;
        }
        updateDrawerHeader();
        renderDrawerCategory();
        renderDrawerSubCats();
      });
    }

    // 备注展开/收起
    const noteToggle = document.getElementById("tdNoteToggle");
    const noteWrap = document.getElementById("tdNoteWrap");
    if (noteToggle && noteWrap) {
      noteToggle.addEventListener("click", () => {
        const shown = noteWrap.style.display !== "none";
        noteWrap.style.display = shown ? "none" : "block";
        noteToggle.textContent = shown ? "展开 ▾" : "收起 ▴";
      });
    }

    // 标签点击
    if (tagBox) {
      tagBox.addEventListener("click", e => {
        const b = e.target.closest("[data-tag]"); if (!b) return;
        const t = b.dataset.tag;
        if (drawerTags.includes(t)) {
          drawerTags = drawerTags.filter(x => x !== t);
        } else {
          drawerTags.push(t);
        }
        renderDrawerTags();
      });
    }

    // 备注输入
    const noteEl = document.getElementById("tdNote");
    const cntEl = document.getElementById("tdNoteCount");
    if (noteEl && cntEl) {
      noteEl.addEventListener("input", () => {
        drawerNote = noteEl.value;
        cntEl.textContent = drawerNote.length;
      });
    }

    // 起止时间输入 → 实时校验 + 头部时长跟随重算；并标记"用户动过时间"（v1.21.2）
    ["tdStart", "tdEnd"].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.addEventListener("input", () => {
        drawerTimeTouched = true;
        updateDrawerTimeHint();
      });
    });
    // 「结束＝现在」按钮（v1.21.3）：一键把结束时间填成此刻，省得在手机上手输秒
    const endNowBtn = document.getElementById("tdEndNow");
    if (endNowBtn) endNowBtn.addEventListener("click", () => {
      const eEl = document.getElementById("tdEnd");
      if (!eEl) return;
      eEl.value = toLocalDT(Date.now());
      drawerTimeTouched = true;
      updateDrawerTimeHint();
    });

    // 保存按钮
    const saveBtn = document.getElementById("tdSaveBtn");
    if (saveBtn) saveBtn.addEventListener("click", saveDrawerTags);

    /* ★ v1.26.4 删除本次记录：误操作/误记录直接删掉，不再保存。
     * 确认后 Store.deleteTimeRecord（任务联动自动重算，v1.22.19 机制），关闭抽屉并提示。 */
    const delBtn = document.getElementById("tdDeleteBtn");
    if (delBtn) delBtn.addEventListener("click", () => {
      if (!drawerRecordId) return;
      if (!confirm("确定删除这条时间记录吗？\n删除后不计入统计，关联任务的累计专注会自动扣减。")) return;
      Store.deleteTimeRecord(drawerRecordId);
      drawerRecordId = null;
      closeTagDrawer();
      if (window.UI) {
        window.UI.showAlert("🗑 已删除本次记录", 3000);
        window.UI.notify("🗑 已删除", "本次时间记录已删除，不计入统计");
      }
      render();
    });

    // 继续添加按钮（保存后不关闭，继续下一段）
    const contBtn = document.getElementById("tdContinueBtn");
    if (contBtn) {
      contBtn.addEventListener("click", () => {
        saveDrawerTags();
        // 清空标签和备注，保持分类；新一段不应沿用旧时段（range 清空 → 时间区隐藏）
        drawerTags = [];
        drawerNote = "";
        drawerRange = null;
        setTimeout(() => openTagDrawer({
          category: drawerCategory,
          subCleared: drawerSubCleared,   // ★ v1.132.0：下一段沿用「只记一级」的选择
          tags: [],
          note: ""
        }), 100);
      });
    }

    // 沿用上次倒计时设定（记忆功能，不再每次默认 45min）
    const savedHMS = loadCountdownHMS();
    if (savedHMS) setHMS(savedHMS.h, savedHMS.m, savedHMS.s);

    // ★ v1.24.0 超时计时器：恢复未清的超时状态（刷新后 pill 继续显示）+ × 手动关闭
    loadOvertime();
    renderOvertimePill();
    const otClose = document.getElementById("overtimeClose");
    if (otClose) otClose.addEventListener("click", (e) => { e.stopPropagation(); clearOvertime(); render(); });
  }

  /* ========== 同步调试控制台 ==========
   * 对标 Chrome DevTools 的状态栏：实时显示设备 ID / 云端连接 / Broadcast / SW / 计时器状态
   * 便于排查"反复拉扯""同步不生效"等问题，无需打开 F12 即可看状态
   */
  const _dbg = {
    el: null, detail: null, timerRow: null, hint: null,
    expanded: false,
    log: [],  // 最近 5 条日志（时间线）
  };
  function _dbgInit() {
    _dbg.el = document.getElementById("dbgLog");
    _dbg.detail = document.getElementById("dbgDetail");
    _dbg.timerRow = document.getElementById("dbgTimerRow");
    _dbg.hint = document.getElementById("dbgHint");
    const toggle = document.getElementById("dbgToggle");
    if (toggle) {
      toggle.addEventListener("click", () => {
        _dbg.expanded = !_dbg.expanded;
        if (_dbg.detail) _dbg.detail.style.display = _dbg.expanded ? "flex" : "none";
        if (_dbg.timerRow) _dbg.timerRow.style.display = _dbg.expanded ? "flex" : "none";
        toggle.textContent = _dbg.expanded ? "收起调试" : "展开调试";
        if (_dbg.expanded) _dbgRefresh();
      });
    }
    // 订阅同步状态变化
    if (window.Store && Store.subscribeSyncStatus) {
      Store.subscribeSyncStatus(() => _dbgRefresh());
    }
    if (window.Store && Store.subscribeActiveTimer) {
      Store.subscribeActiveTimer(() => _dbgRefresh());
    }
    _dbgRefresh();
    // 每 3 秒刷新一次（显示 push 时间等）
    setInterval(_dbgRefresh, 3000);
  }
  function _dbgRefresh() {
    const C = window.APP_CONFIG || {};
    const ver = C.APP_VERSION || "?";
    const verEl = document.getElementById("dbgVer");
    if (verEl) verEl.textContent = ver;

    // 设备 ID
    const devEl = document.getElementById("dbgDevice");
    if (devEl) {
      let devId = "-";
      try { devId = localStorage.getItem("kaoyan:device_id") || "-"; } catch(e){}
      devEl.textContent = devId.length > 12 ? devId.slice(0, 12) + "…" : devId;
    }

    // 云端状态
    const cloudEl = document.getElementById("dbgCloud");
    if (cloudEl) {
      const isCloud = Store.isCloud && Store.isCloud();
      /* ★ v1.88.0：区分"没配云端"和"配了但连不上"（配额被限/断网）——
       *   后者才是要用户去补 schema / 等配额重置的那一种。 */
      const st = Store.cloudState ? Store.cloudState() : { offline: false, reason: "" };
      if (!isCloud) {
        cloudEl.textContent = "offline";
        cloudEl.className = "dbg-val warn";
      } else if (st.offline) {
        cloudEl.textContent = "unreachable";
        cloudEl.className = "dbg-val warn";
        cloudEl.title = st.reason || "";
      } else {
        cloudEl.textContent = "connected";
        cloudEl.className = "dbg-val ok";
        cloudEl.title = "";
      }
    }

    // BroadcastChannel
    const bcEl = document.getElementById("dbgBc");
    if (bcEl) {
      const hasBc = typeof BroadcastChannel !== "undefined";
      bcEl.textContent = hasBc ? "active" : "n/a";
      bcEl.className = "dbg-val " + (hasBc ? "ok" : "warn");
    }

    // Service Worker
    const swEl = document.getElementById("dbgSw");
    if (swEl) {
      let swState = "none";
      try {
        if (navigator.serviceWorker) {
          if (navigator.serviceWorker.controller) swState = "active";
          else swState = "waiting";
        }
      } catch(e){}
      swEl.textContent = swState;
      swEl.className = "dbg-val " + (swState === "active" ? "ok" : "warn");
    }

    // 计时器状态
    const timerEl = document.getElementById("dbgTimer");
    if (timerEl) {
      const at = Store.getActiveTimer ? Store.getActiveTimer() : null;
      if (!at) {
        timerEl.textContent = "idle";
        timerEl.className = "dbg-val";
      } else {
        const mode = at.mode || "?";
        const kind = at.kind || "?";
        const status = at.status || "?";
        timerEl.textContent = mode + "/" + kind + "/" + status;
        timerEl.className = "dbg-val " + (status === "running" ? "ok" : status === "paused" ? "warn" : "");
      }
    }

    // Version 号
    const ver2El = document.getElementById("dbgVer2");
    if (ver2El) {
      const at = Store.getActiveTimer ? Store.getActiveTimer() : null;
      ver2El.textContent = at && typeof at.version === "number" ? "v" + at.version : "0";
    }

    // 上次推送时间
    const pushEl = document.getElementById("dbgPush");
    if (pushEl) {
      // 通过时间差显示"多久前推送过"
      const at = Store.getActiveTimer ? Store.getActiveTimer() : null;
      if (at && at.updated_at) {
        const ago = Math.round((Date.now() - at.updated_at) / 1000);
        if (ago < 60) pushEl.textContent = ago + "s ago";
        else pushEl.textContent = Math.round(ago / 60) + "m ago";
      } else {
        pushEl.textContent = "-";
      }
    }

    // 同步锁状态
    const syncing = Store.isSyncing && Store.isSyncing();
    if (_dbg.el) {
      if (syncing) {
        _dbg.el.textContent = "⏳ 同步中…";
        _dbg.el.className = "dbg-log warn";
      } else {
        _dbg.el.textContent = "✓ 就绪";
        _dbg.el.className = "dbg-log ok";
      }
    }

    // 提示信息
    if (_dbg.hint) {
      const at = Store.getActiveTimer ? Store.getActiveTimer() : null;
      if (at && at.status === "running") {
        _dbg.hint.textContent = "计时中 · 其他设备靠 started_at 算 elapsed";
      } else if (!Store.isCloud || !Store.isCloud()) {
        _dbg.hint.textContent = "仅本机模式 · 配置 Supabase 后可跨设备";
      } else {
        _dbg.hint.textContent = "";
      }
    }
  }

  window.Timer = {
    bind,
    getState: () => at,
    pause: () => pause(),   // 供任务页调用（btnPause 在 iframe 里，本页 document 拿不到）
    startTask: (taskId) => {
      const t = Store.getTasks().find(x => x.id === taskId);
      if (!t) return;
      // 科目 → 二级分类映射，保证记录归类正确
      const subjToSub = { xizong: "xizong", english: "english", politics: "politics", other: "study_other" };
      const subCategory = subjToSub[t.subject] || "study_other";
      /* ★ v1.74.0（用户 2026.10.19）：**不再往备注栏写「任务：<标题>」**。
       *   原注释写的是「核心需求：记录具体任务」——那个时代没有任务关联系统，只能靠备注
       *   文本去记"这段时间挂在哪件事上"。现在（v1.44.0 起）已有 **结构化关联**：
       *     ① task_id 传进 startCountup → 落盘到 active_timer.task_id 与 time_records.task_id；
       *     ② label 本身就是任务标题，列表里已经显示；
       *     ③ 首页列表还会用 TaskPicker.titleOf(task_id) 渲染「🔗 关联任务」。
       *   → 备注里再抄一遍标题纯属冗余，而且污染备注字段：会让用户手写备注需要先删掉这段、
       *     也让 home.js 得专门写 noteForDisplay() 去"剥"重复前缀（那段逻辑不能删，
       *     云端历史记录里仍有大量「任务：XXX」，得靠它兜底）。
       *   备注栏现在**彻底交给用户**：从任务启动也是空的，想记什么自己写。 */
      startCountup("study", t.title, t.tags || [], taskId, subCategory, "");
    },
    stopAndMarkDone: () => { stop(true, true); },
    /* ★ v1.134.0（用户 2026-11-17）：「暂停」的新语义 —— 真的停掉这一段。
     *   用户原话：「暂停功能的逻辑应该是：停止计时器计时。按继续后再次开始。
     *   （而不是关联主计时器的暂停功能。）」
     *   → stop(true, false, true)：落一条时间记录、**不标完成**、静默不弹标签抽屉；
     *     之后由调用方（外科卡「继续」）用 startTask() 重新开一段。
     *   ⚠️ 与 pause() 的区别：
     *     · pause()   只把状态置 paused，会话仍挂在 active_timer 上，跨端会继续显示暂停态，
     *                 恢复要走 resume() 追加新分段 —— 用户觉得"鸡肋"的正是这个；
     *     · 本函数     会话彻底结束、时间立刻落盘，回到"未开始但已消耗若干"的干净状态。
     *   返回 true 表示确实停掉了一段会话（没有会话时返回 false，调用方据此给提示）。 */
    stopSegment: () => {
      if (!at) return false;
      stop(true, false, true);
      return true;
    },
    /* v1.41.0：任务页「休息」按钮专用（用户 2026-10-08 要求）。
     *   走**正计时**（countup）而非 startRest() 的倒计时 —— 用户明示「暂时用正计时，
     *   需要时自己手动改成倒计时」。正计时的好处是结束时机由人决定，不强制打断。
     * ⚠️ **不带 taskId**（用户明示「休息不带taskId」）：
     *   休息时长因此**不累计进任务专注进度**，只落到 time_records 的
     *   rest / rest_general（休息）分类下。任务保持 running 状态，
     *   休息结束后可再次按「休息」继续，或按「继续」回到学习。
     * ⚠️ mode=countup 时用户可在计时器页自行切成倒计时，本函数不干预。 */
    startRest: () => {
      startCountup("rest", "休息", [], null, "rest_general", "");
      return true;
    },
    /* 休息是否正在进行（mode=countup 且 kind=rest/break）。
     * 任务页据此把按钮文案在「休息」/「回到学习」之间切换。 */
    isResting: () => !!(at && at.mode === "countup" && (at.kind === "rest" || at.kind === "break")),
    // 静默停止：落盘记录但不弹标签抽屉、不标记任务完成（副站通话接通前的联动用）
    stopSilent: () => stop(true, false, true),
    /* v1.22.1：直接读 active_timer 的 task_id。
     * 旧实现返回内存变量 linkedTaskId——它只在"本次页面会话内点过开始"才有值，
     * 刷新页面后归 null，而会话其实还在跑 → 任务页全部显示"开始/未开始"（本 bug 的根因）。
     * at.task_id 是落盘字段，跨刷新/跨端都对。linkedTaskId 仍保留给 stop() 清引用用。 */
    getLinkedTaskId: () => (at && at.task_id) ? at.task_id : null,
    /* v1.22.6：继续/恢复上一段（任务页「继续」按钮用）。
     * 内部 resume() = 追加新分段 + 状态回 running，因此**跨天继续**天然成立：
     * 09-15 暂停的任务今天点继续，新分段从今天开始，原分段保持不动（统计按分段归属各算各的）。
     * 只对"暂停中"的会话生效，running/无会话时安全忽略。 */
    resume: () => {
      if (at && at.status === "paused") { resume(); render(); return true; }
      return false;
    },
    /* ★ v1.82.0：忘记开计时器 → 从上一段结束时刻起补计。
     *   backfillPlan 只算不动（UI/断言用），backfillStart 才真的开会话。 */
    backfillPlan: () => backfillPlan(),
    backfillStart: () => backfillStart()
  };
  document.addEventListener("DOMContentLoaded", () => {
    bind();
    _dbgInit();
  });
})();
