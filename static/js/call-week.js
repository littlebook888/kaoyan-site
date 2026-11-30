/* =====================================================================
 * call-week.js —— 通话「上周数据 / 上周复盘 / 本周额度」（v1.130.0 起）
 *
 * 用户 2026-11-16 指定：新增「上周数据展示」与「上周复盘」。
 * ★ v1.150.0（用户 2026-12-01）：恢复上周超额向本周抵扣，但**只抵扣时长**：
 *     debtMin = max(0, 上周分钟 − 120)；capMin = max(0, 120 − debtMin)；
 *     通话日上限**恒为 4 天**（次数不抵扣，prevOverDays 只进复盘）。
 *   参照 v1.130.0 旧口径：只回看紧邻上一自然周、不连环结转、下限 0（扣到 0 = 整周不接）。
 *   v1.143.0（2026-11-19）曾整条取消，本版按「时长抵扣 / 次数不抵扣」重新启用。
 *
 * 口径（全部与 call.js / call-verdict.js 现有实现同源，不另造第二套）：
 *   · 周 = **自然周，周一起算**（weeklyRule.weekStart = "mon"）；
 *   · 日期键 = **学习日 key**（凌晨 04:00 换天，Blocks.bizDateStr）；
 *   · 通话记录 = time_records 里 source 为 call_boundary / call_manual，
 *     或 category==="call"（★ v1.137.0 起**不再排除** sub_category="rule_break"：
 *     违规通话同样占用了真实时间，只算时长，不再据此扣下周额度）；
 *   · 「通话日」= 该学习日接通总时长 > 5min（与 CALL_DAY_MIN_THRESHOLD 同值）。
 *
 * ⚠️ 为什么单开一个模块：周统计原先散在 call.js（calcWeeklyCallCount /
 *   calcWeeklyCallMinSec）与 call-verdict.js（weekCap）两处，各算一遍；
 *   再加周复盘如果第三处再算一遍，三处迟早分叉（本项目最易复发的病）。
 *   这里只做**纯函数**：喂 time_records，返回周数据与本周上限，
 *   渲染留给 call.js，判定读同一份结果。
 *
 * ⚠️ v1.150.0 的「时长抵扣」必须三处同改：本模块 caps() + call.js weekCaps/wf-debt
 *   + call-verdict.js weekCapsSafe/周闸文案。绝只改公式不给可见文案（静默扣额度）。
 *   ⚠️ 次数闸 capDays 恒等于配置值 4，**任何分支都不许从 prev.days 推导**。
 * ===================================================================== */
window.CallWeek = (function () {
  "use strict";

  const C = window.CALL_DATA || {};
  const WR = C.weeklyRule || {};
  const BASE_MIN = Number(WR.maxMinPerWeek) || 0;                       // 120
  const BASE_DAYS = (typeof WR.maxPerWeek === "number" && WR.maxPerWeek > 0) ? WR.maxPerWeek : 0;  // 4
  const DAY_MIN = 5;                                                    // 通话日门槛

  const pad2 = n => String(n).padStart(2, "0");

  /* ---------- 日期键工具（全部走「学习日」key，YYYY-MM-DD） ---------- */
  function todayKey() {
    return (window.Blocks && Blocks.bizDateStr) ? Blocks.bizDateStr(Date.now()) : "";
  }
  function keyToUTC(key) {
    const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(key || ""));
    if (!m) return null;
    return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  }
  function utcToKey(d) {
    return d.getUTCFullYear() + "-" + pad2(d.getUTCMonth() + 1) + "-" + pad2(d.getUTCDate());
  }
  /* 该学习日所在自然周的周一（周一=本周第一天；周日回退 6 天） */
  function mondayOf(key) {
    const d = keyToUTC(key);
    if (!d) return "";
    const back = (d.getUTCDay() + 6) % 7;
    d.setUTCDate(d.getUTCDate() - back);
    return utcToKey(d);
  }
  function addDays(key, n) {
    const d = keyToUTC(key);
    if (!d) return "";
    d.setUTCDate(d.getUTCDate() + n);
    return utcToKey(d);
  }
  function weekKeys(monKey) {
    const out = [];
    for (let i = 0; i < 7; i++) out.push(addDays(monKey, i));
    return out;
  }

  /* ---------- 记录筛选（与 call.js isCallRec 逐字同口径） ---------- */
  function isCallRec(r) {
    if (!r) return false;
    if (r.source === "call_boundary" || r.source === "call_manual") return true;
    /* ★ v1.136.1（用户 2026-11-17 拍板）：「违规接听」同样计入通话时长。
   *   ★ v1.150.0：违规通话计入上周分钟 → 参与**时长抵扣**（用户 2026-11-15 已拍板「算」）；
   *   通话日次数不抵扣，不因它少给本周天数。
     *   仍要求 category === "call"：其他分类下挂 rule_break 的记录不算通话。 */
    return r.category === "call";
  }
  function recordKey(r) {
    const ts = r && r.started_at;
    if (ts == null) return "";
    const ms = typeof ts === "number" ? ts : Date.parse(ts);
    if (!isFinite(ms)) return "";
    return (window.Blocks && Blocks.bizDateStr) ? Blocks.bizDateStr(ms) : "";
  }

  /* ---------- 周统计 ---------- */
  /* 返回 { mon, sun, days, sec, min, perDay:{key:min}, maxDayKey, maxDayMin, overDayList } */
  function statsOf(monKey, records) {
    const mon = monKey || "";
    const sun = mon ? addDays(mon, 6) : "";
    const perDay = {};
    (records || []).forEach(r => {
      if (!isCallRec(r)) return;
      const k = recordKey(r);
      if (!k || !mon || k < mon || k > sun) return;
      perDay[k] = (perDay[k] || 0) + (Number(r.duration_sec) || 0);
    });
    const perDayMin = {};
    Object.keys(perDay).forEach(k => { perDayMin[k] = Math.round(perDay[k] / 60); });
    const dayKeys = Object.keys(perDayMin).sort();
    const days = dayKeys.filter(k => perDayMin[k] > DAY_MIN).length;
    const sec = Object.keys(perDay).reduce((a, k) => a + perDay[k], 0);
    let maxDayKey = "", maxDayMin = 0;
    dayKeys.forEach(k => { if (perDayMin[k] > maxDayMin) { maxDayMin = perDayMin[k]; maxDayKey = k; } });
    const perDayCap = Number(WR.maxMinPerDay) || 0;
    const overDayList = perDayCap > 0
      ? dayKeys.filter(k => perDayMin[k] > perDayCap).map(k => ({ key: k, min: perDayMin[k] }))
      : [];
    return {
      mon: mon, sun: sun, days: days, sec: sec, min: Math.round(sec / 60),
      perDay: perDayMin, maxDayKey: maxDayKey, maxDayMin: maxDayMin,
      overDayList: overDayList
    };
  }

  function lastWeekMon(todayK) {
    const mon = mondayOf(todayK || todayKey());
    return mon ? addDays(mon, -7) : "";
  }

  /* ---------- 本周上限（★ v1.150.0：只抵扣时长，次数不抵扣） ---------- */
  /* 只回看紧邻上一自然周，不连环结转；debtMin = 上周超出 120 的部分；
   * capMin = max(0, 120 − debtMin)，扣到 0 = 整周不安排通话（判定层必须判超）。
   * capDays 恒等于配置值，prevOverDays 只进复盘文案，绝不参与次数闸。 */
  function compute(records) {
    const tKey = todayKey();
    const thisMon = mondayOf(tKey);
    const prevMon = lastWeekMon(tKey);
    const prev = statsOf(prevMon, records);
    const cur = statsOf(thisMon, records);

    const debtMin = BASE_MIN > 0 ? Math.max(0, prev.min - BASE_MIN) : 0;
    const capMin = BASE_MIN > 0 ? Math.max(0, BASE_MIN - debtMin) : null;
    const capDays = BASE_DAYS > 0 ? BASE_DAYS : null;   // ★ 次数不抵扣：恒为配置值

    return {
      todayKey: tKey,
      thisMon: thisMon, prevMon: prevMon,
      prev: prev, cur: cur,
      baseMin: BASE_MIN, baseDays: BASE_DAYS,
      debtMin: debtMin, capMin: capMin, capDays: capDays,
      hasDebt: debtMin > 0,
      /* 上周超了多少（prevOverDays 只用于复盘，不进任何判定） */
      prevOverMin: debtMin,
      prevOverDays: BASE_DAYS > 0 ? Math.max(0, prev.days - BASE_DAYS) : 0,
      usedMin: cur.min, usedDays: cur.days,
      leftMin: capMin == null ? null : Math.max(0, capMin - cur.min),
      leftDays: capDays == null ? null : Math.max(0, capDays - cur.days)
    };
  }

  /* 供判定层调用：只要上限（null = 该闸未启用） */
  function caps(records) {
    const d = compute(records);
    return { min: d.capMin, days: d.capDays, debtMin: d.debtMin, baseMin: d.baseMin, baseDays: d.baseDays };
  }

  /* ---------- 上周复盘条目（纯文案数据，渲染在 call.js） ---------- */
  /* tone: "bad" 超时/为负 | "warn" 接近上限 | "ok" 正常 | "mute" 无数据 */
  function review(records) {
    const d = compute(records);
    const lines = [];
    const p = d.prev;

    if (!p.min && !p.days) {
      lines.push({ label: "上周", value: "无通话记录（或未同步）", tone: "mute" });
    } else {
      lines.push({
        label: "上周通话",
        value: p.days + " 天 · " + p.min + " 分钟（上限 " + d.baseDays + " 天 / " + d.baseMin + " 分钟）",
        tone: (d.prevOverMin > 0 || d.prevOverDays > 0) ? "bad" : "ok"
      });
      if (p.maxDayKey) {
        lines.push({ label: "单日最高", value: p.maxDayKey.slice(5) + " · " + p.maxDayMin + " 分钟", tone: p.maxDayMin > (Number(WR.maxMinPerDay) || 0) ? "bad" : "ok" });
      }
      p.overDayList.forEach(function (x) {
        lines.push({ label: "单日超限", value: x.key.slice(5) + " 用了 " + x.min + " 分钟（单日上限 " + WR.maxMinPerDay + "）", tone: "bad" });
      });
      /* ★ v1.150.0：时长超额写明抵扣公式；天数超额只进复盘（不抵扣次数）。 */
      if (d.debtMin > 0) {
        lines.push({
          label: "时长抵扣",
          value: "超 " + d.debtMin + " 分钟 → 本周上限 " + d.baseMin + " − " + d.debtMin + " = " + d.capMin + " 分钟",
          tone: "bad"
        });
      }
      if (d.prevOverDays > 0) {
        lines.push({
          label: "通话日超额",
          value: "多 " + d.prevOverDays + " 个通话日 —— 只进复盘，本周仍是 " + d.baseDays + " 天（次数不抵扣）",
          tone: "bad"
        });
      }
      if (!d.hasDebt) {
        lines.push({ label: "本周额度", value: "无抵扣，仍为 " + d.baseMin + " 分钟 / " + d.baseDays + " 天", tone: "ok" });
      }
    }

    lines.push({
      label: "本周已用",
      value: d.usedDays + " 天 · " + d.usedMin + " 分钟；剩余 " +
        (d.leftMin == null ? "—" : d.leftMin + " 分钟") + " / " +
        (d.leftDays == null ? "—" : d.leftDays + " 天"),
      tone: (d.leftMin != null && d.leftMin <= 10) ? "warn" : "ok"
    });
    /* ★ v1.150.0：扣到 0 必须显式写出来，不能让用户以为额度凭空消失。 */
    if (d.capMin === 0) {
      lines.push({ label: "本周封顶", value: "抵扣后上限为 0 分钟 —— 本周不安排通话（通话日仍 " + d.baseDays + " 天，不抵扣）", tone: "bad" });
    }
    return { data: d, lines: lines };
  }

  return {
    BASE_MIN, BASE_DAYS, DAY_MIN,
    todayKey, mondayOf, addDays, weekKeys, lastWeekMon,
    statsOf, compute, caps, review, isCallRec
  };
})();
