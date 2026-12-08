/**
 * CET-4 单词复习站 V2 — 抽词 / 复习节奏引擎（纯函数，无 DOM、无存储）
 * ---------------------------------------------------------------------------
 * 算法口径 = GLM《RESULT-008-GLM-算法审》§1–§5，权重数值全部读 CET4Config.WEIGHTS：
 *
 *   weight = base(freq) × markMult × sectionMult × decay × 忘了连击加成
 *   base   = 1 / (1 + freq/100)
 *   decay  = 距上次抽中 1 抽内 ×0 → 2–5 ×0.3 → 6–15 ×0.6 → 16+ ×1.0
 *   cap    = 全库 base 均值 × 10
 *
 * 两套复习机制同时启用：
 *   forceReplay   —— 标「忘了」后 3–5 抽内强制复现（硬保证，走 due 队列）
 *   intervalLadder—— 答对后的梯度间隔（软预约：忘了→模糊 10–15、模糊连击 8–12、
 *                    模糊→认识 40–60、认识连击 80–120）
 *
 * 本文件零 DOM、零存储、随机源可注入，Node 可直接 require 跑自测。
 */
(function (root, factory) {
  // 页面维持 file:// 离线加载：在解析器执行期间同步插入本地 UMD，确保 ui.js 启动前可用。
  if (root && root.document && root.document.readyState === 'loading' && root.document.currentScript && root.document.write) {
    var vendorUrl = new URL('./vendor/ts-fsrs/index.umd.js', root.document.currentScript.src).href;
    root.document.write('<script src="' + vendorUrl + '"></scr' + 'ipt>');
  }
  var api = factory();
  if (root && !root.CET4Engine) root.CET4Engine = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var MARKS = { UNSEEN: 0, KNOWN: 1, FUZZY: 2, UNKNOWN: 3 };
  var MARK_KEY = { 0: '新词', 1: '认识', 2: '模糊', 3: '忘了' };
  var QUEUE_CAP = 400;          // 队列上限（防存档膨胀；保留 due 最近的票）
  // TASK-014：模糊来源的软预约改为到期确定性必现（见 pickWord 第 2 步）；
  // 认识来源的巩固票仍按概率抽，避免队列垄断出词。0.6 为原值。
  var SOFT_QUEUE_PROB = 0.6;
  var FORCE_STREAK_CAP = 10;    // 护栏：连续 force 复现超过 10 张 → 插 1 张加权随机词
  var FSRS_GRADES = { 1: 1, 2: 2, 3: 3 };
  var cachedScheduler = null;
  var cachedSchedulerOptions = '';

  function fsrsApi(cfg) {
    var library = typeof globalThis !== 'undefined' ? globalThis.FSRS : null;
    if (!library || typeof library.fsrs !== 'function') return null;
    var options = cfg && cfg.FSRS ? cfg.FSRS : {};
    var key = JSON.stringify(options);
    if (!cachedScheduler || key !== cachedSchedulerOptions) {
      cachedScheduler = library.fsrs(options);
      cachedSchedulerOptions = key;
    }
    return cachedScheduler;
  }

  function hydrateFsrsCard(card) {
    if (!card) return null;
    var result = Object.assign({}, card);
    result.due = new Date(card.due);
    if (card.last_review) result.last_review = new Date(card.last_review);
    return result;
  }

  function seedFsrsCard(mark, now, scheduler) {
    var library = typeof globalThis !== 'undefined' ? globalThis.FSRS : null;
    var card = scheduler && library && library.createEmptyCard ? library.createEmptyCard(new Date(now)) : null;
    if (!card || mark === MARKS.UNSEEN) return card;
    var grade = mark === MARKS.KNOWN ? 3 : mark === MARKS.FUZZY ? 2 : 1;
    var result = scheduler.repeat(card, new Date(now));
    var seeded = result[grade].card;
    if (mark === MARKS.KNOWN) {
      // 旧存档没有历史评分序列。用三次 Good 播种成熟卡，时间相隔一天，保留掌握标记并拉开间隔。
      for (var i = 0; i < 2; i++) {
        var reviewAt = new Date(now);
        var step = scheduler.repeat(seeded, reviewAt);
        seeded = step[3].card;
      }
      seeded.due = new Date(now + 2 * 86400000);
      seeded.scheduled_days = 2;
    } else {
      // 旧模糊 / 忘了没有评分历史可回放，用近期 learning/relearning 状态承接短期票。
      seeded.due = new Date(now + 10 * 60000);
      seeded.scheduled_days = 0;
    }
    return seeded;
  }

  function fsrsDue(rec) {
    return rec && rec.fsrs && rec.fsrs.due ? new Date(rec.fsrs.due).getTime() : Infinity;
  }

  function retrievalOf(scheduler, card, now) {
    try { return scheduler.retrievability(card, new Date(now)); }
    catch (e) { return 1; }
  }

  /* ------------------------------------------------------------------ 随机 */

  /** mulberry32：定种伪随机，测试可复现 */
  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function hashString(str) {
    var h = 2166136261 >>> 0;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h >>> 0;
  }

  function pickRange(rng, range) {
    var lo = Number(range && range[0]);
    var hi = Number(range && range[1]);
    if (!isFinite(lo)) lo = 3;
    if (!isFinite(hi)) hi = lo;
    if (hi < lo) { var t = lo; lo = hi; hi = t; }
    return lo + Math.floor(rng() * (hi - lo + 1));
  }

  /* ------------------------------------------------------------------ 状态 */

  function todayKey(d) {
    var x = d || new Date();
    var m = x.getMonth() + 1, day = x.getDate();
    return x.getFullYear() + '-' + (m < 10 ? '0' + m : m) + '-' + (day < 10 ? '0' + day : day);
  }

  function emptyDay() {
    return { draws: 0, known: 0, fuzzy: 0, unknown: 0, newWords: 0, reviewWords: 0, ms: 0 };
  }

  function createState(now) {
    var t = now || Date.now();
    return {
      v: 1,
      createdAt: t,
      updatedAt: t,
      drawIndex: 0,       // 每标记一张卡 +1；decay / 复现间隔都以它为单位
      forceStreak: 0,     // 连续命中 force 票的次数（护栏用，>FORCE_STREAK_CAP 时插一张随机词）
      words: {},          // word -> { s, m, k, kStart, fz, fb, pool, last, t }
      queue: [],          // [{ w, due, kind:'force'|'soft', m }]
      daily: {},          // 'YYYY-MM-DD' -> { draws, known, fuzzy, unknown, newWords, reviewWords, ms }
      undo: [],           // 撤销栈（不持久化）
      settings: {
        theme: 'light',
        section: 'all',
        mode: 'random',        // random | weak
        showMeaning: true,     // 翻卡后是否直接显示释义
        autoSpeak: false,
        accent: 'uk',
        goal: 120
      }
    };
  }

  function recOf(state, word, create) {
    var r = state.words[word];
    if (!r && create !== false) {
      r = state.words[word] = {
        s: 0, m: MARKS.UNSEEN, k: 0, kStart: -1, fz: 0, fb: 0, pool: false, last: -1, t: 0, fsrs: null
      };
    }
    return r || {
      s: 0, m: MARKS.UNSEEN, k: 0, kStart: -1, fz: 0, fb: 0, pool: false, last: -1, t: 0, fsrs: null
    };
  }

  function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  /* ------------------------------------------------------------------ 权重 */

  function baseOf(meta) {
    var freq = meta && isFinite(meta.f) && meta.f > 0 ? meta.f : 16;
    return 1 / (1 + freq / 100);
  }

  function decayOf(gap, table) {
    if (!(gap >= 0)) return 1;
    for (var i = 0; i < table.length; i++) {
      if (gap <= table[i].within) return table[i].mult;
    }
    return 1;
  }

  /**
   * 单个词的权重。所有系数来自 cfg.WEIGHTS，零硬编码权重。
   * @param {object} state
   * @param {string} word
   * @param {object} meta  { s: section, f: freq }
   * @param {object} cfg   CET4Config
   * @param {object} ctx   { drawIndex, baseMean, reviewOver }
   */
  function weightOf(state, word, meta, cfg, ctx) {
    var W = cfg.WEIGHTS;
    var rec = recOf(state, word, false);
    var m = rec.m | 0;
    var c = ctx || {};

    var base = baseOf(meta);
    var mult = (W.markMult && W.markMult[MARK_KEY[m]]) || 1;

    // 抽次冷却：距上次标记（≈上次抽中）越近，权重越低；1 抽内直接 0
    var gap = rec.last >= 0 ? (c.drawIndex - rec.last) : 9999;
    mult *= decayOf(gap, W.decay || []);

    // 板块：混合模式下高频 1.0 / 中频 0.8
    if (meta && meta.s && W.sectionMult && W.sectionMult[meta.s] != null) {
      mult *= W.sectionMult[meta.s];
    }

    // 忘了连击：强制复现仍忘 → ×1.5 叠乘（受 cap 限制）
    if (m === MARKS.UNKNOWN && rec.fb > 0 && W.forceReplay) {
      mult *= Math.pow(W.forceReplay.forgetBoost, Math.min(rec.fb, W.forceReplay.maxStreak));
    }

    // 当日复习量超过上限 → 复习词权重衰减，避免复习挤占新词
    if (c.reviewOver && m !== MARKS.UNSEEN && W.dailyReviewOverflowMult != null) {
      mult *= W.dailyReviewOverflowMult;
    }

    var w = base * mult;
    var cap = (W.capMult || 10) * (c.baseMean || 1);
    return Math.max(0, Math.min(w, cap));
  }

  /** 全部候选词的权重表（测试与调参可视用） */
  function weightTable(pool, state, metas, cfg, ctx) {
    return pool.map(function (word) {
      return { word: word, weight: weightOf(state, word, metas && metas[word], cfg, ctx) };
    });
  }

  /* ------------------------------------------------------------------ 抽词 */

  function dueTickets(state, drawIndex, poolSet, kind) {
    var out = [];
    for (var i = 0; i < state.queue.length; i++) {
      var t = state.queue[i];
      if (t.kind === kind && t.due <= drawIndex && poolSet[t.w]) out.push(t);
    }
    out.sort(function (a, b) { return a.due - b.due; });
    return out;
  }

  function pickAmong(tickets, rng, spread) {
    var k = Math.min(tickets.length, Math.max(1, spread || 1));
    return tickets[Math.floor(rng() * k)];
  }

  /** 抽中后把票从队列移除：跳过该词时不再死循环弹同一张强制票 */
  function takeTicket(state, t) {
    var i = state.queue.indexOf(t);
    if (i >= 0) state.queue.splice(i, 1);
  }

  /**
   * 抽下一个词（加权随机 + 到期队列）。
   * @param {string[]} pool      可用词池（已按板块/模式过滤）
   * @param {object}   state
   * @param {object}   cfg
   * @param {function} rng       [0,1) 随机源
   * @param {object}   ctx       { drawIndex, baseMean, reviewOver, avoid }
   * @param {object}   metas     word -> { s, f }
   * @returns {string|null}
   */
  function pickWord(pool, state, cfg, rng, ctx, metas) {
    if (!pool || !pool.length) return null;
    var c = ctx || {};
    var drawIndex = c.drawIndex == null ? state.drawIndex : c.drawIndex;

    var poolSet = Object.create(null);
    for (var i = 0; i < pool.length; i++) poolSet[pool[i]] = 1;
    var scheduler = fsrsApi(cfg);

    // 1) 「忘了」强制复现：窗口内必现（硬保证，优先于一切）
    var force = dueTickets(state, drawIndex, poolSet, 'force');
    if (force.length) {
      // 护栏（TASK-014）：连续 force 复现超过 10 张 → 本抽强制插 1 张加权随机词，
      // force 票**不消耗**（下一抽回到 force 队列），避免连续复现把节奏锁死。
      if ((state.forceStreak || 0) > FORCE_STREAK_CAP) {
        state.forceStreak = 0;
      } else {
        var ft = pickAmong(force, rng, 3);
        takeTicket(state, ft);
        state.forceStreak = (state.forceStreak || 0) + 1;
        return ft.w;
      }
    }

    // 2) 梯度间隔软预约（TASK-014）
    //    模糊来源的 soft 票（8–12 抽窗口）到期**确定性必现**——治 SOFT_QUEUE_PROB=0.6
    //    导致「到期也可能不出现」的根因；
    //    认识来源的巩固票（vagueToKnown / knownStreak）仍按概率抽，
    //    否则队列会垄断出词，3000 抽只碰得到 47 个词（实测），覆盖崩盘。
    var soft = dueTickets(state, drawIndex, poolSet, 'soft');
    if (soft.length) {
      var fuzzyDue = soft.filter(function (t) { return t.m === MARKS.FUZZY; });
      if (fuzzyDue.length) {
        var fz = pickAmong(fuzzyDue, rng, 3);
        takeTicket(state, fz);
        state.forceStreak = 0;
        return fz.w;
      }
      if (rng() < SOFT_QUEUE_PROB) {
        var st = pickAmong(soft, rng, 3);
        takeTicket(state, st);
        state.forceStreak = 0;
        return st.w;
      }
    }

    // FSRS 长期到期复习优先于新词。retrievability 越低且逾期越久的卡越靠前。
    var now = c.now == null ? Date.now() : c.now;
    var dueReviews = pool.filter(function (word) {
      var rec = state.words[word];
      return rec && rec.fsrs && rec.m !== MARKS.UNSEEN && fsrsDue(rec) <= now && word !== c.avoid;
    });
    if (dueReviews.length) {
      dueReviews.sort(function (a, b) {
        var dueDifference = fsrsDue(state.words[a]) - fsrsDue(state.words[b]);
        if (dueDifference !== 0) return dueDifference;
        var cardA = hydrateFsrsCard(state.words[a].fsrs);
        var cardB = hydrateFsrsCard(state.words[b].fsrs);
        return retrievalOf(scheduler, cardA, now) - retrievalOf(scheduler, cardB, now);
      });
      return dueReviews[0];
    }

    // 复习到期卡之后优先覆盖新词，直到达到用户当日目标。
    var today = c.today || todayKey(c.now == null ? undefined : new Date(c.now));
    var day = state.daily[today] || emptyDay();
    var goal = Number(state.settings && state.settings.goal) || Number(cfg.APP && cfg.APP.dailyGoal) || 120;
    if (day.draws < goal) {
      var unseen = pool.filter(function (word) {
        var rec = state.words[word];
        return (!rec || rec.m === MARKS.UNSEEN) && word !== c.avoid;
      });
      if (unseen.length) {
        var unseenWeights = unseen.map(function (word) {
          return weightOf(state, word, metas && metas[word], cfg, c);
        });
        var unseenTotal = unseenWeights.reduce(function (sum, weight) { return sum + weight; }, 0);
        if (unseenTotal > 0) {
          var unseenRoll = rng() * unseenTotal;
          for (var u = 0; u < unseen.length; u++) {
            unseenRoll -= unseenWeights[u];
            if (unseenRoll <= 0) return unseen[u];
          }
        }
        return unseen[Math.floor(rng() * unseen.length)];
      }
    }

    // 3) 加权随机（每次重算；跳过当前词避免原地重抽）
    state.forceStreak = 0;
    var candidates = pool;
    if (c.avoid && pool.length > 1) {
      candidates = pool.filter(function (w) { return w !== c.avoid; });
      if (!candidates.length) candidates = pool;
    }

    var weights = new Array(candidates.length), sum = 0;
    for (var j = 0; j < candidates.length; j++) {
      var wv = weightOf(state, candidates[j], metas && metas[candidates[j]], cfg, c);
      weights[j] = wv;
      sum += wv;
    }
    if (sum <= 0) return candidates[Math.floor(rng() * candidates.length)];

    var r = rng() * sum;
    for (var k = 0; k < candidates.length; k++) {
      r -= weights[k];
      if (r <= 0) return candidates[k];
    }
    return candidates[candidates.length - 1];
  }

  /* ------------------------------------------------------------------ 标记 */

  function schedule(state, word, kind, range, mark, rng, cfg) {
    var gap = pickRange(rng, range);
    state.queue = state.queue.filter(function (t) { return t.w !== word; });
    state.queue.push({ w: word, due: state.drawIndex + gap, kind: kind, m: mark });
    if (state.queue.length > QUEUE_CAP) {
      state.queue.sort(function (a, b) { return a.due - b.due; });
      state.queue = state.queue.slice(0, QUEUE_CAP);
    }
    void cfg;
  }

  /* ---- TASK-014：标「认识」只退出短期队列，不清引擎 soft 票 ---- */

  /** 只删该词的 force 票（短期强制复现），soft 票一律保留 */
  function dropForceTickets(state, word) {
    state.queue = state.queue.filter(function (t) {
      return !(t.w === word && t.kind === 'force');
    });
  }

  function softTicketOf(state, word) {
    for (var i = 0; i < state.queue.length; i++) {
      if (state.queue[i].w === word && state.queue[i].kind === 'soft') return state.queue[i];
    }
    return null;
  }

  /** 追加一张 soft 票（不删任何已有票），并做队列上限裁剪 */
  function pushSoftTicket(state, word, range, mark, rng) {
    var gap = pickRange(rng, range);
    state.queue.push({ w: word, due: state.drawIndex + gap, kind: 'soft', m: mark });
    if (state.queue.length > QUEUE_CAP) {
      state.queue.sort(function (a, b) { return a.due - b.due; });
      state.queue = state.queue.slice(0, QUEUE_CAP);
    }
  }

  /**
   * 标记一个词并推进抽词计数。原地修改 state，返回撤销记录。
   * @param {number} mark  MARKS.KNOWN / FUZZY / UNKNOWN
   */
  function applyMark(state, word, mark, cfg, rng, ctx) {
    var W = cfg.WEIGHTS;
    var c = ctx || {};
    var rec = recOf(state, word, true);
    var dayKey = c.today || todayKey(c.now ? new Date(c.now) : undefined);
    var drawIndex = c.drawIndex == null ? state.drawIndex : c.drawIndex;

    var prev = {
      s: rec.s, m: rec.m, k: rec.k, kStart: rec.kStart, fsrs: rec.fsrs ? clone(rec.fsrs) : null,
      fz: rec.fz, fb: rec.fb, pool: rec.pool, last: rec.last, t: rec.t
    };
    var prevMark = rec.m;
    var wasNew = prevMark === MARKS.UNSEEN;

    var entry = {
      w: word,
      mark: mark,
      prev: prev,
      prevQueue: clone(state.queue),
      prevDrawIndex: drawIndex,
      day: dayKey,
      prevDay: state.daily[dayKey] ? clone(state.daily[dayKey]) : null
    };

    var scheduler = fsrsApi(cfg);
    if (scheduler) {
      var library = typeof globalThis !== 'undefined' ? globalThis.FSRS : null;
      var fsrsCard = hydrateFsrsCard(rec.fsrs) || library.createEmptyCard(new Date(c.now || Date.now()));
      var rating = FSRS_GRADES[mark] || 1;
      rec.fsrs = scheduler.repeat(fsrsCard, new Date(c.now || Date.now()))[rating].card;
    }

    rec.s = (rec.s || 0) + 1;
    rec.m = mark;
    rec.last = drawIndex;
    rec.t = c.now || Date.now();

    var L = W.intervalLadder || {};
    var weak = W.weakPool || {};

    if (mark === MARKS.KNOWN) {
      rec.k = (rec.k || 0) + 1;
      if (rec.k === 1) rec.kStart = drawIndex;
      rec.fz = 0;
      rec.fb = 0;

      var spaced = drawIndex - (rec.kStart >= 0 ? rec.kStart : drawIndex);
      var exiting = rec.pool && rec.k >= (weak.exitStreak || 3) && spaced >= (weak.exitMinInterval || 30);
      if (exiting) {
        // 连续 3 次认识且间隔够长 → 出池，并保留一次确认性回访
        rec.pool = false;
      }

      // TASK-014：标认识只退出短期队列（删 force 票），**不清引擎 soft 票**
      dropForceTickets(state, word);
      var range = (!exiting && prevMark === MARKS.KNOWN)
        ? (L.knownStreak || [80, 120])
        : (L.vagueToKnown || [40, 60]);
      var existing = softTicketOf(state, word);
      if (!existing) {
        // 没有 soft 票 → 按阶梯补一张（保证 vagueToKnown 确认性回访 / knownStreak 巩固）
        pushSoftTicket(state, word, range, mark, rng);
      } else if (exiting) {
        // 出池时把这张已有 soft 票的到期日改写为确认回访窗口：
        // 票不删、不新增（避免同一个词出现两张票导致 10 抽内弹两次），
        // 但必须落在 vagueToKnown 窗口里，否则「出池后确认性回访」会丢。
        existing.due = drawIndex + pickRange(rng, L.vagueToKnown || [40, 60]);
        existing.m = mark;
      }
      // 非出池且已有 soft 票：原样保留（这就是「不清 soft 票」）
    } else if (mark === MARKS.FUZZY) {
      rec.k = 0;
      rec.fz = (rec.fz || 0) + 1;
      if (rec.fz >= (weak.vagueThreshold || 2)) rec.pool = true;
      if (prevMark === MARKS.UNKNOWN) {
        schedule(state, word, 'soft', L.forgetToVague || [10, 15], mark, rng, cfg);
      } else {
        schedule(state, word, 'soft', L.vagueStreak || [8, 12], mark, rng, cfg);
      }
    } else { // UNKNOWN
      rec.k = 0;
      rec.fz = 0;
      rec.pool = weak.enterOnForget !== false ? true : rec.pool;
      rec.fb = prevMark === MARKS.UNKNOWN ? (rec.fb || 0) + 1 : 0;
      schedule(state, word, 'force', L.forgetFirst || [3, 8], mark, rng, cfg);
    }

    // 今日统计：新词 / 复习分开记，供每日复习上限判断
    var day = state.daily[dayKey] || (state.daily[dayKey] = emptyDay());
    day.draws++;
    if (mark === MARKS.KNOWN) day.known++;
    else if (mark === MARKS.FUZZY) day.fuzzy++;
    else day.unknown++;
    if (wasNew) day.newWords++;
    else day.reviewWords++;

    state.drawIndex = drawIndex + 1;
    state.updatedAt = c.now || Date.now();

    state.undo.push(entry);
    var depth = (cfg.APP && cfg.APP.undoDepth) || 30;
    if (state.undo.length > depth) state.undo.splice(0, state.undo.length - depth);
    return entry;
  }

  /** 撤销上一次标记（词记录、队列、抽词计数、今日统计全部回滚） */
  function undoLast(state) {
    var e = state.undo.pop();
    if (!e) return null;
    var rec = recOf(state, e.w, true);
    rec.s = e.prev.s;
    rec.m = e.prev.m;
    rec.k = e.prev.k;
    rec.kStart = e.prev.kStart;
    rec.fz = e.prev.fz;
    rec.fb = e.prev.fb;
    rec.pool = e.prev.pool;
    rec.last = e.prev.last;
    rec.t = e.prev.t;
    rec.fsrs = e.prev.fsrs ? clone(e.prev.fsrs) : null;
    state.queue = e.prevQueue;
    state.drawIndex = e.prevDrawIndex;
    if (e.prevDay) state.daily[e.day] = e.prevDay;
    else delete state.daily[e.day];
    return e;
  }

  /* ------------------------------------------------------------------ 统计 */

  function computeStats(state, total, todayKeyStr, goal) {
    var words = state.words;
    var touched = 0, known = 0, fuzzy = 0, unknown = 0, weakPool = 0;
    for (var k in words) {
      if (!Object.prototype.hasOwnProperty.call(words, k)) continue;
      var r = words[k];
      if (r.pool) weakPool++;
      if (r.m === MARKS.UNSEEN) continue;
      touched++;
      if (r.m === MARKS.KNOWN) known++;
      else if (r.m === MARKS.FUZZY) fuzzy++;
      else if (r.m === MARKS.UNKNOWN) unknown++;
    }
    var day = state.daily[todayKeyStr] || emptyDay();
    return {
      total: total,
      touched: touched,
      known: known,
      fuzzy: fuzzy,
      unknown: unknown,
      unseen: total - touched,
      weak: fuzzy + unknown,
      weakPool: weakPool,
      mastery: touched ? known / touched : 0,
      coverage: total ? touched / total : 0,
      today: {
        draws: day.draws,
        known: day.known,
        fuzzy: day.fuzzy,
        unknown: day.unknown,
        newWords: day.newWords || 0,
        reviewWords: day.reviewWords || 0,
        ms: day.ms || 0,
        goal: goal || 120,
        ratio: goal ? Math.min(1, day.draws / goal) : 0
      }
    };
  }

  /** 5 天冲刺窗口信息 */
  function sprintInfo(state, cfg, now) {
    var t = now || Date.now();
    var days = (cfg.APP && cfg.APP.sprintDays) || 5;
    var endAt;
    if (cfg.APP && cfg.APP.sprintDeadline) endAt = new Date(cfg.APP.sprintDeadline).getTime();
    else endAt = (state.createdAt || t) + days * 86400000;
    var startAt = endAt - days * 86400000;
    var remain = endAt - t;
    return {
      startAt: startAt,
      endAt: endAt,
      remainMs: remain,
      expired: remain <= 0,
      dayIndex: Math.min(days, Math.max(1, Math.floor((t - startAt) / 86400000) + 1)),
      days: days,
      elapsedRatio: Math.min(1, Math.max(0, (t - startAt) / (days * 86400000))),
      remainRatio: Math.min(1, Math.max(0, remain / (days * 86400000)))
    };
  }

  /** 当日应执行的冲刺配比（GLM §3 / §5 daily） */
  function dailyPlan(state, cfg, now) {
    var info = sprintInfo(state, cfg, now);
    var list = (cfg.WEIGHTS && cfg.WEIGHTS.daily) || [];
    var plan = list[Math.min(info.dayIndex, list.length) - 1] || null;
    return { info: info, plan: plan };
  }

  /** 存档裁剪：只保留最近 days 天的今日统计 */
  function prune(state, keepDays, todayKeyStr) {
    var keys = Object.keys(state.daily);
    if (keys.length <= keepDays) return 0;
    keys.sort();
    var drop = keys.slice(0, keys.length - keepDays);
    drop.forEach(function (k) { delete state.daily[k]; });
    void todayKeyStr;
    return drop.length;
  }

  /** 迁移 / 修复：老版本或残缺存档补字段 */
  function normalizeState(raw, now, cfg) {
    var base = createState(now);
    if (!raw || typeof raw !== 'object') return base;
    var st = base;
    var threshold = (cfg && cfg.WEIGHTS && cfg.WEIGHTS.weakPool && cfg.WEIGHTS.weakPool.vagueThreshold) || 2;

    st.createdAt = Number(raw.createdAt) || base.createdAt;
    st.updatedAt = Number(raw.updatedAt) || base.updatedAt;
    st.drawIndex = Math.max(0, Number(raw.drawIndex) || 0);
    st.forceStreak = Math.max(0, Math.floor(Number(raw.forceStreak) || 0));
    st.words = raw.words && typeof raw.words === 'object' ? raw.words : {};

    for (var k in st.words) {
      if (!Object.prototype.hasOwnProperty.call(st.words, k)) continue;
      var r = st.words[k] || {};
      var m = [0, 1, 2, 3].indexOf(Number(r.m)) >= 0 ? Number(r.m) : 0;
      var fz = Math.max(0, Number(r.fz) || 0);
      var pool = !!r.pool;
      if (m === MARKS.UNKNOWN) pool = true;
      else if (m === MARKS.FUZZY && fz >= threshold) pool = true;
      else if (m !== MARKS.FUZZY && m !== MARKS.UNKNOWN) pool = false;
      st.words[k] = {
        s: Math.max(0, Number(r.s) || 0),
        m: m,
        k: Math.max(0, Number(r.k) || 0),
        kStart: Number.isFinite(Number(r.kStart)) ? Number(r.kStart) : -1,
        fz: fz,
        fb: Math.max(0, Number(r.fb) || 0),
        pool: pool,
        last: Number.isFinite(Number(r.last)) ? Number(r.last) : -1,
        t: Number(r.t) || 0,
        fsrs: r.fsrs && typeof r.fsrs === 'object' && r.fsrs.due
          ? r.fsrs
          : null
      };
    }

    // v1/v2 老档无 FSRS 卡片时按历史标记播种。日后重载直接复用卡片，迁移可重复安全执行。
    var scheduler = fsrsApi(cfg);
    if (scheduler) {
      for (var word in st.words) {
        if (!Object.prototype.hasOwnProperty.call(st.words, word)) continue;
        var record = st.words[word];
        if (!record.fsrs) record.fsrs = seedFsrsCard(record.m, record.t || st.updatedAt || base.updatedAt, scheduler);
      }
    }

    st.queue = Array.isArray(raw.queue)
      ? raw.queue.filter(function (t) {
          return t && typeof t.w === 'string' && Number.isFinite(Number(t.due));
        }).map(function (t) {
          var m = Number(t.m) || 0;
          return {
            w: t.w,
            due: Number(t.due),
            kind: t.kind === 'soft' || t.kind === 'force' ? t.kind : (m === MARKS.UNKNOWN ? 'force' : 'soft'),
            m: m
          };
        })
      : [];

    st.daily = raw.daily && typeof raw.daily === 'object' ? raw.daily : {};
    for (var d in st.daily) {
      if (!Object.prototype.hasOwnProperty.call(st.daily, d)) continue;
      var day = st.daily[d] || {};
      st.daily[d] = {
        draws: Number(day.draws) || 0,
        known: Number(day.known) || 0,
        fuzzy: Number(day.fuzzy) || 0,
        unknown: Number(day.unknown) || 0,
        newWords: Number(day.newWords) || 0,
        reviewWords: Number(day.reviewWords) || 0,
        ms: Number(day.ms) || 0
      };
    }

    st.undo = [];   // 撤销栈不持久化，避免跨会话撤销导致统计错乱
    st.settings = Object.assign({}, base.settings, raw.settings && typeof raw.settings === 'object' ? raw.settings : {});
    return st;
  }

  /**
   * 板块 / 模式过滤后的词池。
   * @param {string[]} allWords
   * @param {function} sectionOf  word -> section
   * @param {object}   state
   * @param {object}   settings { section, mode }
   */
  function buildPool(allWords, sectionOf, state, settings, cfg) {
    var sec = settings.section || 'all';
    var mode = settings.mode || 'random';
    var threshold = (cfg && cfg.WEIGHTS && cfg.WEIGHTS.weakPool && cfg.WEIGHTS.weakPool.vagueThreshold) || 2;
    var pool = [];
    for (var i = 0; i < allWords.length; i++) {
      var w = allWords[i];
      if (sec !== 'all' && sectionOf(w) !== sec) continue;
      if (mode === 'weak') {
        var r = state.words[w];
        var m = r ? r.m : 0;
        var inPool = r ? r.pool : false;
        if (m === MARKS.UNKNOWN) inPool = true;
        else if (m === MARKS.FUZZY && (r.fz || 0) >= threshold) inPool = true;
        if (!inPool) continue;
      }
      pool.push(w);
    }
    return pool;
  }

  return {
    MARKS: MARKS,
    MARK_KEY: MARK_KEY,
    mulberry32: mulberry32,
    hashString: hashString,
    todayKey: todayKey,
    emptyDay: emptyDay,
    createState: createState,
    normalizeState: normalizeState,
    recOf: recOf,
    baseOf: baseOf,
    weightOf: weightOf,
    weightTable: weightTable,
    pickWord: pickWord,
    applyMark: applyMark,
    undoLast: undoLast,
    computeStats: computeStats,
    sprintInfo: sprintInfo,
    dailyPlan: dailyPlan,
    prune: prune,
    buildPool: buildPool
  };
});
