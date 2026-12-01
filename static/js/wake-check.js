/* =====================================================================
 *  wake-check.js —— 起床确认 → 倒计时 → 下床打卡（v1.147.0）
 *  ---------------------------------------------------------------
 *  用户 2026-11-29 需求：主页「已确认起床」（已确认不再入睡）→ 15min 倒计时 →「已下床」，
 *    · T0=按下「已确认起床」时刻，T1=按下「已下床」时刻，间隔写入 time_records
 *      （category=sleep / sub_category=wake_gap / source=wake_check）；
 *    · ≤ normalMaxMin 正常；> normalMaxMin 提示登记违规（**手动**，不进惩罚期）；
 *    · 间隔 > noNapOverMin 或下床时刻 > offBedDeadline → 取消当日午睡
 *      （时间轴午休段红标 + 顶部提示条，不改时间表数据本身）；
 *    · 全程可逆：两按钮 toggle，撤销走 Store.deleteTimeRecord / deleteEventRow 标准出口。
 *
 *  数据落点（复用 call.js 的 tm- 模板，不新表）：
 *    · events 表 `wake-<学习日>` 行 = 权威源（跨端），note 用可读 key=value 串；
 *    · LS `kaoyan:wake_state` = 快缓存；开页 LS 命中直出，否则回查 events；
 *    · subscribeEvents 回调以云端为准（_writing 抑制自激）。
 *
 *  ⚠️ 三条硬约束（踩过的坑，别删注释）：
 *    1. 违规标记绝不写 `viol-` 前缀：violation.js 只认 viol-，写进去会触发 2 天惩罚期。
 *       本功能的违规只在 wake 行里存 `viol=1`，卡片内展示提醒，手动登记/撤销。
 *    2. 状态按**学习日**一天一行，隔天 bizDateStr 变了自然读不到 → 不结转、不假违规。
 *       忘按下床不会挂着：页面隐藏不弹提醒，回前台只在合理窗口补判一次。
 *    3. 提醒沿用现有 UI.buzz()/UI.beep()（用户明确「暂不做更多提醒机制」）；
 *       10min / 结束各一次性守卫并持久化，多端不重复响。
 *
 * ★ v1.150.0（用户 2026-12-01）：「每日 6 点至 11 点以外折叠显示」。
 *   展开窗口 = [showFrom, showTo) = [06:00, 11:00)，其余时段主卡收成一行
 *   （保留状态徽标，点一下展开补记）。窗口外手动展开只记在本次会话内，
 *   学习日翻篇自动复位；窗口内永远展开，不受手动折叠影响。
 * ⚠️ 折叠只改展示，不改 CFG 阈值、打卡链路、违规口径与午睡联动。
 *
 * ★ v1.151.0（用户 2026-12-01）：已完成打卡可直接改确认起床 / 下床时刻。
 *   done 态新增「修改时间」按钮 → 打开同一份补记表单（预填现有时刻）→ editTimes()
 *   走 upsertGapRecord 更新同一条 wakegap-<学习日> 记录（id 不变），清手动违规与
 *   提醒守卫，午睡/违规提示按新时刻实时重判；禁未来时刻、禁倒挂。
 *   ⚠️ 本版只解决「在起床卡内改」；计时器编辑抽屉改 wakegap 行仍不反向回写（仅出建议）。
 *
 * ★ v1.152.0（用户 2026-12-01 截图反馈）：编辑表单原先渲染在紫色主卡外，视觉割裂。
 *   现移入 .wk-hero 内（wk-body 末尾），CSS 折叠规则改后代匹配；说明文案收紧、按钮居中。
 * ===================================================================== */
(function () {
  "use strict";
  const C = window.APP_CONFIG || {};
  const CFG = Object.assign({
    enabled: true, countdownMin: 15, vibrateAtMin: 10, normalMaxMin: 15,
    noNapOverMin: 25, offBedDeadline: "10:00", showFrom: "06:00", showTo: "11:00",
    autoViolation: false
  }, C.WAKE_CHECK || {});

  const LS_KEY = "kaoyan:wake_state";
  const EV_PREFIX = "wake-";
  const EV_TITLE = "wake-check";
  const GAP_ID_PREFIX = "wakegap-";
  const GAP_SOURCE = "wake_check";
  let _writing = false;
  let _tick = null;
  /* ★ v1.150.0：窗口外手动展开态（仅本次会话；学习日翻篇复位） */
  let _foldManualOpen = false;

  /* ---------- 基础工具 ---------- */
  function cfgOn() { return CFG.enabled !== false; }
  /* 展开窗口 [showFrom, showTo)：跨午夜也不该命中（起床卡只管早上），故直接数值比较 */
  function inShowWindow() {
    const m = nowMin();
    return m >= toMin(CFG.showFrom) && m < toMin(CFG.showTo);
  }
  function bizKey(d) {
    if (window.Blocks && typeof window.Blocks.bizDateStr === "function")
      return window.Blocks.bizDateStr(d || new Date());
    const x = d || new Date();
    return x.getFullYear() + "-" + String(x.getMonth() + 1).padStart(2, "0") + "-" + String(x.getDate()).padStart(2, "0");
  }
  function toMin(t) { const p = String(t || "").split(":").map(Number); return (p[0] || 0) * 60 + (p[1] || 0); }
  function nowMin() {
    if (window.Blocks && typeof window.Blocks.secOfDay === "function")
      return Math.floor(window.Blocks.secOfDay(new Date()) / 60);
    const d = new Date(); return d.getHours() * 60 + d.getMinutes();
  }
  function minOfTs(ts) { return toMin(new Date(ts).toTimeString().slice(0, 5)); }
  function rowId(k) { return EV_PREFIX + (k || bizKey()); }
  function gapRecId(k) { return GAP_ID_PREFIX + (k || bizKey()); }
  function dur(sec) {
    if (window.UI && typeof window.UI.fmtDur === "function") return window.UI.fmtDur(sec);
    const s = Math.max(0, Math.round(sec || 0));
    return s < 60 ? s + "秒" : Math.floor(s / 60) + "分";
  }
  function hm(ts) { return new Date(ts).toTimeString().slice(0, 5); }
  function alert(msg, ms) { try { if (window.UI) window.UI.showAlert(msg, ms || 3200); } catch (e) {} }

  /* ---------- 状态编解码（可读串，人直接在云端看也认得） ----------
   * t0 / t1 = epoch ms；viol = 手动违规标记；noNap = 取消午睡（自动 + 手动恢复）；
   * napRestored = 手动恢复午睡；buzz/rang = 提醒一次性守卫；backfill = 补记标记。 */
  function empty(k) {
    return { date: k || bizKey(), t0: 0, t1: 0, viol: 0, noNap: 0,
      napRestored: 0, buzz: 0, rang: 0, backfill: 0 };
  }
  function encode(s) {
    return ["t0=" + (s.t0 || 0), "t1=" + (s.t1 || 0), "viol=" + (s.viol ? 1 : 0),
      "noNap=" + (s.noNap ? 1 : 0), "napRestored=" + (s.napRestored ? 1 : 0),
      "buzz=" + (s.buzz ? 1 : 0), "rang=" + (s.rang ? 1 : 0),
      "backfill=" + (s.backfill ? 1 : 0)].join(",");
  }
  function decode(k, note) {
    const s = empty(k);
    String(note || "").split(",").forEach(function (kv) {
      const p = kv.split("="); if (p.length !== 2) return;
      const v = p[1];
      if (p[0] === "t0" || p[0] === "t1") s[p[0]] = Number(v) || 0;
      else s[p[0]] = v === "1" ? 1 : 0;
    });
    return s;
  }
  function sane(s) {
    const k = bizKey();
    if (!s || s.date !== k) return empty(k);
    s.t0 = Number(s.t0) || 0; s.t1 = Number(s.t1) || 0;
    if (s.t0 && s.t0 > Date.now() + 60000) s.t0 = 0;      // 未来时刻 = 脏数据，忽略
    if (s.t1 && s.t1 < s.t0) s.t1 = 0;                     // 倒挂 = 脏数据，忽略
    return s;
  }
  function readLS() {
    try {
      const o = JSON.parse(localStorage.getItem(LS_KEY) || "null");
      return o && o.date === bizKey() ? sane(o) : null;
    } catch (e) { return null; }
  }
  function writeLS(s) { try { localStorage.setItem(LS_KEY, JSON.stringify(s)); } catch (e) {} }
  function fromEvents() {
    if (!window.Store || typeof window.Store.getEvents !== "function") return null;
    const k = bizKey();
    const row = (window.Store.getEvents() || []).filter(function (e) { return e && e.id === rowId(k); })[0];
    return row ? decode(k, row.note) : null;
  }
  function state() {
    const local = readLS();
    if (local) return local;
    const remote = fromEvents();
    const s = remote || empty();
    writeLS(s);
    return s;
  }
  function writeEvents(s) {
    if (!window.Store || typeof window.Store.setEvents !== "function" || typeof window.Store.getEvents !== "function") return;
    const id = rowId(s.date), note = encode(s);
    const arr = (window.Store.getEvents() || []).filter(function (e) { return e && e.id; });
    const i = arr.findIndex(function (e) { return e.id === id; });
    const row = { id: id, user_id: C.USER_ID || "", date: s.date, title: EV_TITLE, note: note };
    if (i >= 0) { if (String(arr[i].note || "") === note) return; arr[i] = row; }
    else arr.push(row);
    _writing = true;
    try { window.Store.setEvents(arr); } finally { setTimeout(function () { _writing = false; }, 0); }
  }
  function commit(s, msg) {
    const next = sane(s);
    writeLS(next); writeEvents(next); render();
    if (msg) alert(msg);
    return next;
  }
  function applyRemote() {
    if (_writing) return;
    const remote = fromEvents();
    if (!remote) return;
    const cur = state();
    if (encode(cur) === encode(remote)) return;
    writeLS(remote); render();
  }

  /* ---------- 间隔判定（单一出口，护栏可读） ---------- */
  function gapSec(s) { return s && s.t0 && s.t1 ? Math.max(0, Math.round((s.t1 - s.t0) / 1000)) : 0; }
  function verdict(s) {
    if (!s.t0) return { phase: "idle" };
    const gap = gapSec(s);
    if (!s.t1) return { phase: "waiting", gap: gap };
    const gapMin = gap / 60;
    const overTime = minOfTs(s.t1) > toMin(CFG.offBedDeadline);
    return {
      phase: "done", gap: gap, gapMin: gapMin,
      normal: gapMin <= CFG.normalMaxMin,
      needViol: !CFG.autoViolation && gapMin > CFG.normalMaxMin,
      noNapByGap: gapMin > CFG.noNapOverMin,
      noNapByTime: overTime,
      noNap: !!s.noNap || gapMin > CFG.noNapOverMin || overTime
    };
  }
  function noNapActive() {
    if (!cfgOn()) return false;
    const v = verdict(state());
    return !!(v.noNap && !state().napRestored);
  }

  /* ---------- 时间记录写入 / 撤销 ---------- */
  function upsertGapRecord(s) {
    if (!window.Store || typeof window.Store.addTimeRecord !== "function") return;
    if (!s.t0 || !s.t1) return;
    const id = gapRecId(s.date);
    const exist = (window.Store.getTimeRecords ? window.Store.getTimeRecords() : []).filter(function (r) { return r && r.id === id; })[0];
    if (exist) { window.Store.updateTimeRecord(id, {
      started_at: new Date(s.t0).toISOString(), ended_at: new Date(s.t1).toISOString(),
      duration_sec: gapSec(s)
    }); return; }
    window.Store.addTimeRecord({
      id: id, user_id: C.USER_ID || "", category: "sleep", sub_category: "wake_gap",
      started_at: new Date(s.t0).toISOString(), ended_at: new Date(s.t1).toISOString(),
      duration_sec: gapSec(s), label: "起床间隔", source: GAP_SOURCE,
      note: s.backfill ? "起床间隔（补记）" : "", tags: []
    });
  }
  function removeGapRecord(k) {
    if (!window.Store || typeof window.Store.deleteTimeRecord !== "function") return;
    const id = gapRecId(k);
    const exist = (window.Store.getTimeRecords ? window.Store.getTimeRecords() : []).filter(function (r) { return r && r.id === id; })[0];
    if (exist) window.Store.deleteTimeRecord(id);
  }

  /* ---------- 提醒（沿用现有 UI.buzz / UI.beep，一次性守卫持久化） ---------- */
  function fireBuzz(s) {
    if (s.buzz || !s.t0 || s.t1) return s;
    if (document.visibilityState === "visible") { try { if (window.UI) window.UI.buzz(); } catch (e) {} }
    s.buzz = 1; return s;
  }
  function fireRing(s) {
    if (s.rang || !s.t0 || s.t1) return s;
    if (document.visibilityState === "visible") {
      try { if (window.UI) { window.UI.beep(3); window.UI.buzz(); } } catch (e) {}
    }
    s.rang = 1; return s;
  }
  function checkReminders(force) {
    const s = state();
    if (!s.t0 || s.t1) return;
    const elapsedMin = (Date.now() - s.t0) / 60000;
    let next = s, changed = false;
    const inWindow = elapsedMin >= CFG.vibrateAtMin - 0.2 && elapsedMin <= CFG.countdownMin + 3;
    if (!s.buzz && elapsedMin >= CFG.vibrateAtMin && (force || inWindow)) { next = fireBuzz(next); changed = true; }
    if (!s.rang && elapsedMin >= CFG.countdownMin && (force || inWindow)) { next = fireRing(next); changed = true; }
    if (changed) { writeLS(next); writeEvents(next); render(); }
  }

  /* ---------- 按钮动作 ---------- */
  function confirmWake(ts, backfill) {
    const s = state();
    if (s.t0) { // toggle：撤销整日打卡 —— 删行不写空壳，否则云端留一条 note 全 0 的脏行
      removeGapRecord(s.date);
      if (window.Store && typeof window.Store.deleteEventRow === "function")
        window.Store.deleteEventRow(rowId(s.date));
      try { localStorage.removeItem(LS_KEY); } catch (e) {}
      alert("已撤销今日起床打卡 ✅");
      render();
      return empty(s.date);
    }
    const t = Number(ts) || Date.now();
    const next = Object.assign(empty(s.date), { t0: Math.min(t, Date.now()), backfill: backfill ? 1 : 0 });
    alert(backfill ? "已补记「确认起床」，倒计时按补记时刻起算" : "已确认起床，15 分钟倒计时开始 ⏱");
    return commit(next);
  }
  function offBed(ts, backfill) {
    const s = state();
    if (!s.t0) { alert("请先按「已确认起床」"); return s; }
    if (s.t1) { // toggle：撤销下床，回到等待态
      removeGapRecord(s.date);
      const next = Object.assign({}, s, { t1: 0, viol: 0, noNap: 0, napRestored: 0 });
      alert("已撤销「已下床」，可重新打卡");
      return commit(next);
    }
    const t = Number(ts) || Date.now();
    const next = Object.assign({}, s, { t1: Math.max(s.t0, Math.min(t, Date.now())), backfill: backfill || s.backfill });
    upsertGapRecord(next);
    const v = verdict(next);
    let msg = "已下床，起床间隔 " + dur(v.gap);
    if (v.normal) msg += " · 正常 ✅";
    else msg += " · 超过 " + CFG.normalMaxMin + " 分钟，建议登记违规（仅提醒）";
    if (v.noNap) msg += " · 当日午睡已取消";
    alert(msg, 4600);
    return commit(next);
  }
  /* ★ v1.151.0：直接改已打卡的起止时刻。
   *   走 upsertGapRecord（同一 id → Store.updateTimeRecord 更新起止/时长），不新建不删行；
   *   旧时刻产生的手动违规与提醒守卫一并清零，午睡由 verdict() 按新时刻实时重判。 */
  function editTimes(t0, t1) {
    const s = state();
    if (!s.t0 || !s.t1) { alert("今日尚未完成打卡，请使用「补记」"); return s; }
    const a = Number(t0), b = Number(t1);
    if (!a || !b || b <= a) { alert("修改失败：「已下床」须晚于「确认起床」"); return s; }
    if (a > Date.now() + 60000 || b > Date.now() + 60000) { alert("修改失败：不能填未来时刻"); return s; }
    const next = Object.assign({}, s, { t0: a, t1: b, viol: 0, buzz: 0, rang: 0, backfill: 1 });
    upsertGapRecord(next);
    commit(next, "已修改打卡时间 " + hm(a) + " → " + hm(b) + " · 起床间隔记录同步更新");
    return next;
  }
  function toggleViol() {
    const s = state(); if (!s.t1) return s;
    const next = Object.assign({}, s, { viol: s.viol ? 0 : 1 });
    /* v1.149.0：口径统一为「手动登记」——按钮/提醒/状态都明确是用户主动登记，
     * 系统只做展示，不自动判罚、不进惩罚期。 */
    alert(next.viol ? "已手动登记违规（仅本卡展示，不触发惩罚期）" : "已撤销手动登记的违规");
    return commit(next);
  }
  function toggleNap() {
    const s = state();
    const next = Object.assign({}, s, { napRestored: s.napRestored ? 0 : 1 });
    alert(next.napRestored ? "已手动恢复今日午睡（红标撤销）" : "已恢复「取消午睡」标记");
    return commit(next);
  }

  /* ---------- 渲染 ----------
   * ★ v1.149.0：整体换成与「现在该做什么」主卡同款视觉（wk-hero 套壳）。
   *   保留所有 data-wk / wk-ok / wk-warn / 不进惩罚期 锚点，护栏不断。 */
  function heroHead(phase, badgeText) {
    return '<div class="wk-hero-top">' +
      '<span class="wk-hero-ico" data-icon="sunrise"></span>' +
      '<div class="wk-hero-name">起床打卡<span class="wk-hero-badge">' + badgeText + '</span></div>' +
      '<div class="wk-hero-range">已确认不再入睡 → ' + CFG.countdownMin + 'min 内下床</div>' +
      '</div>';
  }
  /* 起床倒计时期手动进主计时器放启动音乐（复用主页「一键进入自习状态」focus=1 入口）*/
  const MUSIC_URL = 'timer.html?focus=1&cat=study&tags=' + encodeURIComponent('高效,专注');
  function musicEntry() {
    return '<a class="btn ghost wk-music-entry" href="' + MUSIC_URL + '">' +
      '<span class="hico" data-icon="music"></span>进入主计时器 · 播放自习室启动音乐 →</a>';
  }
  /* ★ v1.150.0 折叠条：窗口外显示，窗口内由 CSS 隐藏；状态徽标不因折叠丢失。 */
  function foldToggleHtml(s) {
    const v = verdict(s);
    const open = inShowWindow() || _foldManualOpen;
    let badge = "待确认";
    if (s.t0 && !s.t1) badge = "倒计时中";
    else if (s.t1) badge = noNapActive() ? "午睡取消" : (v.normal ? "已完成" : "间隔超限");
    return '<button type="button" class="wk-fold-toggle" data-wk="fold" aria-expanded="' + (open ? "true" : "false") + '">' +
      '<span class="wk-fold-emoji">🌅</span><span class="wk-fold-name">起床打卡</span>' +
      '<span class="wk-fold-badge">' + badge + '</span>' +
      '<span class="wk-fold-meta">点此' + (open ? "收起" : "展开") + ' · ' + CFG.showFrom + '–' + CFG.showTo + ' 外默认折叠</span>' +
      '<span class="wk-fold-arrow">' + (open ? "▴" : "▾") + '</span></button>';
  }
  function cardHtml(s) { return foldToggleHtml(s) + cardBody(s); }
  function cardBody(s) {
    const v = verdict(s);

    if (!s.t0) {
      return '<div class="wk-hero">' + heroHead('idle', '待确认') + '<div class="wk-body">' +
        '<div class="wk-hint">按下的同时开始倒计时。第 ' + CFG.vibrateAtMin + ' 分钟短提醒，' + CFG.countdownMin + ' 分钟结束提醒（沿用现有提醒，不做新机制）。</div>' +
        '<button type="button" class="btn wk-btn wk-btn-confirm" data-wk="confirm">已确认起床</button>' +
        backfillForm(s) + '</div></div>';
    }
    if (!s.t1) {
      const elapsed = Math.max(0, Date.now() - s.t0);
      const left = Math.max(0, CFG.countdownMin * 60000 - elapsed);
      const pct = Math.min(100, Math.round(elapsed / (CFG.countdownMin * 60000) * 100));
      return '<div class="wk-hero wk-hero-running">' + heroHead('running', '倒计时中') + '<div class="wk-body">' +
        '<div class="wk-running"><span class="wk-run-label">距倒计时结束</span><b id="wkLeft">' + fmtClock(left) + '</b>' +
        '<span class="wk-run-sub">已确认 ' + hm(s.t0) + '</span></div>' +
        '<div class="wk-prog"><i style="width:' + pct + '%"></i></div>' +
        '<div class="wk-hint">已过 ' + dur(Math.floor(elapsed / 1000)) + ' · ' +
          (elapsed >= CFG.countdownMin * 60000 ? '倒计时已结束，请尽快下床并打卡' : '目标 ' + CFG.countdownMin + ' 分钟内下床') + '</div>' +
        musicEntry() +
        '<button type="button" class="btn wk-btn wk-btn-bed" data-wk="bed">已下床</button>' +
        '<button type="button" class="btn ghost wk-btn-undo" data-wk="undo">撤销今日打卡</button>' +
        '</div></div>';
    }
    const nap = noNapActive();
    const violTip = v.normal
      ? '<div class="wk-ok">✅ 间隔 ' + dur(v.gap) + ' · 正常（≤ ' + CFG.normalMaxMin + ' 分钟）</div>'
      : '<div class="wk-warn">⚠️ 间隔 ' + dur(v.gap) + ' · 超过 ' + CFG.normalMaxMin + ' 分钟' +
        (v.needViol
          ? ' · ' + (s.viol ? '<b>已手动登记违规</b>（仅展示，不进惩罚期）' : '<b>建议进行手动登记违规</b>（仅提醒）')
          : '') + '</div>';
    const napTip = nap
      ? '<div class="wk-nap-off">🚫 今日午睡已取消（' +
          (v.noNapByGap ? '间隔超 ' + CFG.noNapOverMin + ' 分钟' : '') +
          (v.noNapByGap && v.noNapByTime ? ' / ' : '') +
          (v.noNapByTime ? '下床超过 ' + CFG.offBedDeadline : '') + '）' +
          '<button type="button" class="wk-mini" data-wk="nap">恢复午睡</button></div>'
      : '<div class="wk-nap-on">🌤 今日午睡正常</div>';
    return '<div class="wk-hero">' + heroHead('done', nap ? '午睡取消' : '已完成') + '<div class="wk-body">' +
      '<div class="wk-done"><span>已确认 ' + hm(s.t0) + '</span><span class="wk-arrow">→</span><span>已下床 ' + hm(s.t1) + '</span><b class="wk-gap">' + dur(v.gap) + '</b></div>' +
      violTip + napTip +
      '<div class="wk-btn-row">' +
        (v.needViol ? '<button type="button" class="btn ghost wk-btn-undo" data-wk="viol">' + (s.viol ? '已手动登记违规 · 点此撤销' : '进行手动登记违规') + '</button>' : '') +
        /* ★ v1.151.0：直接改时刻，不必撤销重记 */
        '<button type="button" class="btn ghost wk-btn-undo" data-wk="edit">修改时间</button>' +
        '<button type="button" class="btn ghost wk-btn-undo" data-wk="bed">撤销下床</button>' +
        '<button type="button" class="btn ghost wk-btn-undo" data-wk="undo">撤销今日打卡</button>' +
      '</div>' + backfillForm(s) + '</div></div>';
  }
  /* ★ v1.151.0：同一份表单双用——未打卡=补记；已完成=改时间（预填现有时刻）。 */
  function backfillForm(s) {
    const editing = !!(s && s.t0 && s.t1);
    const v0 = editing ? hm(s.t0) : CFG.showFrom;
    const v1 = editing ? hm(s.t1) : CFG.showFrom;
    const hint = editing
      ? "同步更新「起床间隔」记录并按新时刻重判午睡；原手动违规标记清零。"
      : "补记按所填时刻落间隔记录；不自动记违规。也可只补「确认起床」再按「已下床」。";
    return '<details class="wk-backfill" id="wkEditBox"><summary>' + (editing ? "修改已打卡的起止时间" : "忘了及时打卡？点此补记") + '</summary>' +
      '<div class="wk-bf-row"><label>确认起床 <input type="time" id="wkBfT0" value="' + v0 + '" /></label>' +
      '<label>已下床 <input type="time" id="wkBfT1" value="' + v1 + '" /></label></div>' +
      '<div class="wk-hint">' + hint + '</div>' +
      '<button type="button" class="btn ghost wk-bf-save" data-wk="backfill">' + (editing ? "保存修改" : "保存补记") + '</button></details>';
  }
  function fmtClock(ms) {
    const total = Math.ceil(ms / 1000), m = Math.floor(total / 60), s = total % 60;
    return String(m).padStart(2, "0") + ":" + String(s).padStart(2, "0");
  }
  function render() {
    if (!cfgOn()) return;
    const card = document.getElementById("wakeCard");
    if (card) {
      const s = state();
      card.innerHTML = cardHtml(s);
      if (window.Icon) window.Icon.inject(card);
      /* ★ v1.150.0：窗口外默认折叠；手动展开只在本学习日内有效 */
      card.classList.toggle("wk-collapsed", !inShowWindow() && !_foldManualOpen);
    }
    renderBanner();
    decorateTimeline();
  }
  function renderBanner() {
    const bar = document.getElementById("wakeBanner");
    if (!bar) return;
    if (!cfgOn()) { bar.style.display = "none"; return; }
    const s = state(), inWindow = inShowWindow();
    let text = "";
    if (s.t0 && !s.t1) text = "起床倒计时进行中 · 已确认 " + hm(s.t0) + " · 别忘了按「已下床」";
    else if (!s.t0 && !inWindow) text = "今日未打卡 · 点此补记起床";
    else if (s.t1 && noNapActive()) text = "⚠️ 今日午睡已取消（起床间隔超限 / 下床超时）";
    if (text) { bar.textContent = text; bar.style.display = "block"; }
    else bar.style.display = "none";
  }
  /* 时间轴午休段红标：不改 schedule-data.js 的数据，只给对应 DOM 加标记。
   * home-schedule.js 在 renderFull 末尾调用本函数；renderFull 只在时段切换时重渲，
   * 所以红标不会每秒被冲掉（v1.145 的坑）。
   * ★ v1.148.0：补 hero 主卡。只标列表行会漏掉顶部大卡——用户截图里
   *   「底部行有今日已取消、主卡却还在引导一键睡觉」就是这个缺口。 */
  function decorateTimeline() {
    const box = document.getElementById("homeSchedule");
    if (!box) return;
    const off = noNapActive();
    /* ① 列表行（v1.147.0 原有逻辑，不动） */
    box.querySelectorAll(".sch-row").forEach(function (row) {
      const t = row.querySelector(".sch-row-time");
      if (!t || !/13:00\s*~\s*14:30/.test(t.textContent || "")) return;
      row.classList.toggle("wk-nap-cancelled", off);
      let badge = row.querySelector(".wk-nap-badge");
      if (off && !badge) {
        badge = document.createElement("span");
        badge.className = "wk-nap-badge";
        badge.textContent = "今日已取消";
        const name = row.querySelector(".sch-row-name") || row;
        name.appendChild(badge);
      } else if (!off && badge) badge.remove();
    });
    /* ② hero 主卡（v1.148.0）：先幂等还原，再按 off + 午休段重打标。
     *    只动 DOM；不改 SCHEDULE_DATA/SLOTS，不碰 home-schedule.js 的任何局部变量。 */
    if (typeof box.querySelector !== "function") return;   // 兼容旧沙箱桩
    const hero = box.querySelector(".sch-hero");
    if (!hero) return;
    hero.classList.remove("wk-hero-nap-cancelled");
    const oldBadge = hero.querySelector(".wk-nap-badge");
    if (oldBadge) oldBadge.remove();
    const oldTip = hero.querySelector(".wk-hero-nap-tip");
    if (oldTip) oldTip.remove();
    const btn = hero.querySelector(".sch-actions .sch-btn");
    if (btn && btn.dataset && btn.dataset.wkOrigHref != null) {
      if (btn.dataset.wkOrigHref) btn.setAttribute("href", btn.dataset.wkOrigHref);
      else btn.removeAttribute("href");
      btn.textContent = btn.dataset.wkOrigText || "";
      btn.classList.remove("wk-nap-disabled");
      delete btn.dataset.wkOrigHref; delete btn.dataset.wkOrigText;
    }
    if (!off) return;
    // 只在当前 hero 确为午休段时打标：其他时段的主卡不该出现午睡提示
    const range = hero.querySelector(".sch-hero-range");
    if (!range || !/13:00\s*~\s*14:30/.test(range.textContent || "")) return;
    hero.classList.add("wk-hero-nap-cancelled");
    const name = hero.querySelector(".sch-hero-name");
    if (name && document.createElement) {
      const badge = document.createElement("span");
      badge.className = "wk-nap-badge";
      badge.textContent = "今日已取消";
      name.appendChild(badge);
    }
    if (document.createElement) {
      const tip = document.createElement("div");
      tip.className = "wk-hero-nap-tip";
      tip.innerHTML = "🚫 今日午睡已取消（起床间隔超限 / 下床超时）——按规则部强制禁午睡，" +
        "下方「一键睡觉」入口已停用；如需恢复请到「起床打卡」卡点恢复午睡。";
      const status = hero.querySelector(".sch-status");
      if (status && status.parentNode) status.parentNode.insertBefore(tip, status);
      else hero.appendChild(tip);
    }
    if (btn && btn.dataset) {
      btn.dataset.wkOrigHref = btn.getAttribute("href") || "";
      btn.dataset.wkOrigText = btn.textContent || "";
      btn.removeAttribute("href");
      btn.classList.add("wk-nap-disabled");
      btn.textContent = "🚫 午睡已取消 · 不可一键开始";
    }
  }

  /* ---------- 事件委托（挂在 document 上一次，卡片重渲不失效） ---------- */
  function onClick(e) {
    /* ★ v1.150.0 顶部提示条 = 一键展开折叠卡并直接打开补记区 */
    if (e.target.closest && e.target.closest("#wakeBanner")) {
      const c = document.getElementById("wakeCard");
      if (c && c.classList.contains("wk-collapsed")) {
        _foldManualOpen = true;
        render();
        const bf = c.querySelector(".wk-backfill");
        if (bf) bf.open = true;
      }
      return;
    }
    const b = e.target.closest && e.target.closest("[data-wk]");
    if (!b || !cfgOn()) return;
    const act = b.getAttribute("data-wk");
    if (act === "fold") { _foldManualOpen = !_foldManualOpen; render(); }
    else if (act === "confirm") confirmWake();
    else if (act === "bed") offBed();
    else if (act === "undo") confirmWake();
    else if (act === "viol") toggleViol();
    else if (act === "nap") toggleNap();
    /* ★ v1.151.0：按钮直接展开编辑表单（done 态才有） */
    else if (act === "edit") {
      const box = document.getElementById("wkEditBox");
      if (box) {
        box.open = true;
        if (box.scrollIntoView) box.scrollIntoView({ block: "nearest" });
      }
    }
    else if (act === "backfill") {
      const t0 = document.getElementById("wkBfT0"), t1 = document.getElementById("wkBfT1");
      if (!t0 || !t1) return;
      const s = state();
      const today = s.date || bizKey();
      const ms0 = new Date(today + "T" + t0.value + ":00+08:00").getTime();
      const ms1 = new Date(today + "T" + t1.value + ":00+08:00").getTime();
      if (!ms0 || !ms1 || ms1 <= ms0) { alert("时刻无效，请确认「已下床」晚于「确认起床」"); return; }
      /* ★ v1.151.0：已完成态 = 改时间；未打卡/等待态 = 原补记链路 */
      if (s.t0 && s.t1) { editTimes(ms0, ms1); return; }
      if (s.t0) offBed(ms1, true);
      else { confirmWake(ms0, true); offBed(ms1, true); }
    }
  }

  /* ---------- 启动 ---------- */
  function init() {
    if (!cfgOn()) {
      const card = document.getElementById("wakeCard"), bar = document.getElementById("wakeBanner");
      if (card) card.style.display = "none";
      if (bar) bar.style.display = "none";
      return;
    }
    render();
    if (window.Store && window.Store.subscribeEvents) window.Store.subscribeEvents(applyRemote);
    document.addEventListener("click", onClick);
    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "visible") { render(); checkReminders(true); }
    });
    _tick = setInterval(function () {
      const s = state();
      if (s.t0 && !s.t1) {
        const left = document.getElementById("wkLeft");
        if (left) left.textContent = fmtClock(Math.max(0, CFG.countdownMin * 60000 - (Date.now() - s.t0)));
        checkReminders(false);
      }
      if (bizKey() !== s.date) { _foldManualOpen = false; render(); }   // 学习日翻篇 → 折叠态复位 + 清掉旧卡
    }, 1000);
  }

  window.WAKE_CHECK = {
    get: function () { return state(); },
    verdict: function () { return verdict(state()); },
    noNapActive: noNapActive,
    inShowWindow: inShowWindow,          /* ★ v1.150.0 折叠窗口唯一出口（护栏用） */
    decorateTimeline: decorateTimeline,
    confirmWake: confirmWake,
    offBed: offBed,
    editTimes: editTimes,                  /* ★ v1.151.0 直接改已打卡时刻（护栏用） */
    toggleViol: toggleViol,
    toggleNap: toggleNap,
    rowId: function () { return rowId(bizKey()); },
    gapRecId: function () { return gapRecId(bizKey()); },
    config: function () { return Object.assign({}, CFG); },
    /* 测试注入（护栏用）：重置状态 + 清 LS/events 行 + 删间隔记录。 */
    _reset: function () {
      const s = state();
      removeGapRecord(s.date);
      if (window.Store && typeof window.Store.deleteEventRow === "function") window.Store.deleteEventRow(rowId(s.date));
      try { localStorage.removeItem(LS_KEY); } catch (e) {}
      render();
    }
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
