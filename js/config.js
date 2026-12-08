/**
 * CET-4 单词复习站 V2 — 配置文件
 * ---------------------------------------------------------------------------
 * 抽词权重全部集中在 `WEIGHTS` 里，逻辑代码（js/engine.js）只读不写死数值。
 * 本对象数值 = GLM《RESULT-008-GLM-算法审》§5 审定表，逐项对齐，可直接整表替换。
 * ---------------------------------------------------------------------------
 * 载入方式：普通 <script>（不用 ES module，保证 file:// 双击也能跑）。
 */
(function (root, factory) {
  var api = factory();
  if (root) root.CET4Config = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /** 三档标记。数字会存进 localStorage，改数字等于改存档格式，别动。 */
  var MARKS = {
    UNSEEN: 0, // 没刷过
    KNOWN: 1,  // 认识
    FUZZY: 2,  // 模糊
    UNKNOWN: 3 // 忘了
  };

  /** 标记数字 -> 审定表里的中文键 */
  var MARK_KEY = { 0: '新词', 1: '认识', 2: '模糊', 3: '忘了' };

  /**
   * 抽词权重配置（独立对象，可整表替换）
   * 数值来源：GLM《算法审定表》§5，未做任何自行改动。
   *
   * baseFormula      —— 句频打底：base = 1 / (1 + freq/100)，freq 越高越不需要反复练
   * sectionMult      —— 板块附加权重：高频 1.0 / 中频 0.8（单板块模式下统一 1.0）
   * markMult         —— 三档标记倍数（审定核心值）：认识 0.3 / 新词 1.0 / 模糊 2.0 / 忘了 4.0
   * decay            —— 抽次冷却：距上次抽中 1 抽内 ×0，2–5 抽内 ×0.3，6–15 抽内 ×0.6，16+ ×1.0
   * capMult          —— 单词权重上限 = 全库基础权重均值 × 10
   * forceReplay      —— 忘了后的短窗强复现：3–8 抽内必现；再忘 ×1.5；连续 3 次进弱词池
   * intervalLadder   —— 答对后的梯度间隔（抽次）：忘了首复现 3–8、忘了→模糊 10–15、
   *                     模糊连击 8–12、模糊→认识 40–60、认识连击 80–120、答错回落 3
   * weakPool         —— 弱词池入池/出池：忘了立即入池；连续 2 次模糊入池；
   *                     连续 3 次认识且间隔 ≥30 抽出池；池内 <5 词回退普通模式
   * daily            —— 5 天冲刺每日新词/复习上限；dailyReviewOverflowMult 为超限衰减
   * planCoverage     —— 5 天目标覆盖：高频 625 全覆盖 + 中频前 300
   */
  var WEIGHTS = {
    // ---- 基础权重 ----
    baseFormula: '1 / (1 + freq/100)',
    sectionMult: { '高频词': 1.0, '中频词': 0.8 },

    // ---- 三档标记倍数（审定核心值）----
    markMult: {
      '认识': 0.3,
      '新词': 1.0,
      '模糊': 2.0,
      '忘了': 4.0
    },

    // ---- 抽次冷却（decay，按距上次抽中的抽次数）----
    decay: [
      { within: 1, mult: 0.0 },   // 1 抽内绝不连抽
      { within: 5, mult: 0.3 },
      { within: 15, mult: 0.6 },
      { within: Infinity, mult: 1.0 }
    ],

    // ---- 单词权重上限 ----
    capMult: 10,   // 相对全库基础权重均值的倍数，防爆仓

    // ---- 忘了词强制复现 ----
    // TASK-014（GLM 审定）：窗口由 [3,8] 收紧为 [3,5]，区间取值中位数约 4，防短期记忆污染。
    forceReplay: {
      windowMin: 3,     // 最早第 3 抽
      windowMax: 5,     // 最晚第 5 抽（原 8）
      forgetBoost: 1.5, // 强制复现仍忘 → 权重再乘 1.5
      maxStreak: 3      // 连续 3 次强制复现仍忘 → 进弱词专练池
    },

    // ---- 梯度间隔（答对走阶梯 / 答错回起点），单位：抽次 ----
    intervalLadder: {
      forgetFirst: [3, 5],      // 忘了后首次复现（TASK-014 由 [3,8] 收紧）
      forgetToVague: [10, 15],  // 忘了 → 模糊后的复现（审定表 §2 表格）
      vagueStreak: [8, 12],     // 连续模糊
      vagueToKnown: [40, 60],   // 模糊 → 认识后回访
      knownStreak: [80, 120],   // 认识巩固
      resetOnMiss: 3            // 任何一次答错回落到 3 抽档
    },

    // ---- 弱词池 ----
    weakPool: {
      enterOnForget: true,        // 忘了立即入池
      vagueThreshold: 2,          // 连续 2 次模糊才入池
      exitStreak: 3,              // 连续 3 次认识出池
      exitMinInterval: 30,        // 出池统计的抽次间隔下限
      minPoolFallback: 5          // 池内 <5 词回退普通模式
    },

    // ---- 5 天冲刺配比 ----
    daily: [
      { day: 1, newWords: 125, reviewCap: 0,   source: '高频词' },
      { day: 2, newWords: 125, reviewCap: 150, source: '高频词' },
      { day: 3, newWords: 125, reviewCap: 200, source: '高频词' },
      { day: 4, newWords: 150, reviewCap: 250, source: '中频词' },
      { day: 5, newWords: 150, reviewCap: 300, source: '中频词' }
    ],
    dailyReviewOverflowMult: 0.5,  // 复习超当日上限后权重衰减
    newWordsOrder: 'rank_asc',     // 新词按 rank 升序供给
    planCoverage: { high: 625, mid: 300 }  // 5天目标：高频全覆盖+中频前300
  };

  /** 应用配置（非算法参数） */
  var APP = {
    version: '2.0.0',
    storageKey: 'cet4-v2::state::v1',
    /** 5 天冲刺窗口：从首次打开起算 5 × 24h。若已知真实考试时间，填 ISO 字符串覆盖。 */
    sprintDays: 5,
    sprintDeadline: null,  // 例：'2026-12-12T09:00:00+08:00'
    dailyNewLimit: 125,
    dailyReviewLimit: 200,
    newWordOrder: 'frequency',
    preset: 'sprint',
    dailyGoal: 325,        // 今日目标词数（可在 UI 里改，存 localStorage）
    undoDepth: 30,
    dailyKeepDays: 60,
    tts: {
      rate: 0.92,
      pitch: 1,
      defaultAccent: 'uk',   // 'uk' | 'us'
      autoSpeak: false
    },
    sections: [
      { id: 'all', label: '混合', hint: '高频 + 中频' },
      { id: '高频词', label: '高频', hint: 'rank 1–625' },
      { id: '中频词', label: '中频', hint: 'rank 626–1616' }
    ]
  };

  // FSRS 参数集中配置。ts-fsrs 其余默认值（21 权重、短期学习步骤、禁用 fuzz 等）保持上游默认。
  var FSRS = {
    request_retention: 0.95,
    maximum_interval: 3,
    enable_short_term: false,
    learning_steps: [],
    relearning_steps: []
  };

  var MEANING_POS = {
    n: '名', v: '动', vt: '及物动', vi: '不及物动', adj: '形', adv: '副', prep: '介',
    conj: '连', pron: '代', num: '数', art: '冠', aux: '助', int: '叹', abbr: '缩写',
    det: '限定词', modal: '情态动', phr: '短语', aux_v: '助动'
  };

  return {
    MARKS: MARKS,
    MARK_KEY: MARK_KEY,
    WEIGHTS: WEIGHTS,
    APP: APP,
    FSRS: FSRS,
    MEANING_POS: MEANING_POS
  };
});
