/**
 * TASK-026: persistent daily dual-channel queue, no DOM or direct storage access.
 * The UI serializes state into the existing per-pack localStorage key.
 * FSRS only computes intervals; draw-count tickets exclusively handle short replays.
 * Weak pending = UNKNOWN, or FUZZY with fz >= 2.
 * Queue/limit ideas: Anki (AGPL); balancing idea: FSRS Helper (MIT ecosystem).
 * Independent implementation; no upstream queue source copied.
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
  var QUEUE_CAP = 400;
  var CONFIRMATION_WINDOW = [10, 20];
  var CONFIRMATION_REPLAY_WINDOWS = { soft: [8, 12], force: [3, 8] };
  var FORCE_STREAK_CAP = 10;    // 护栏：连续 force 复现超过 10 张 → 插 1 张加权随机词
  var FSRS_GRADES = { 1: 3, 2: 2, 3: 1 }; // 认识→Good，模糊→Hard，忘了→Again
  var cachedScheduler = null;
  var cachedSchedulerOptions = '';

  function fsrsApi(cfg, legacy) {
    var library = typeof globalThis !== 'undefined' ? globalThis.FSRS : null;
    if (!library || typeof library.fsrs !== 'function') return null;
    var options = Object.assign({}, cfg && cfg.FSRS || {}, legacy ? {enable_short_term:true,learning_steps:['1m','10m'],relearning_steps:['10m']} : {enable_short_term:false,learning_steps:[],relearning_steps:[]});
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
      queue: [],          // [{ w, due, kind, m }]，确认票另带 day、expires
      daily: {},          // 'YYYY-MM-DD' -> { draws, known, fuzzy, unknown, newWords, reviewWords, ms }
      undo: [],           // 撤销栈（不持久化）
      settings: {
        theme: 'light',
        section: 'all',
        mode: 'random',        // random | weak
        showMeaning: true,     // 翻卡后是否直接显示释义
        autoSpeak: false,
        accent: 'uk',
        dailyNewLimit: 125,
        dailyReviewLimit: 200,
        newWordOrder: 'frequency',
        preset: 'sprint',
        goal: 325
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

  /** Persistent quota picker. The existing UI serializes dailyQueue with state.
   * A repeated request after reload returns current until applyMark or explicit avoid.
   * Skips consume a presentation slot; issued records are never reordered.
   * Review overflow is deferred via reviewDeferrals, never by mutating fsrs.due.
   */
  function pickWord(pool, state, cfg, rng, ctx, metas) {
    var c = ctx || {};
    var now = c.now == null ? Date.now() : c.now;
    var day = c.today || todayKey(new Date(now));
    var drawIndex = c.drawIndex == null ? state.drawIndex : c.drawIndex;
    pruneConfirmations(state, day, drawIndex);
    if (!pool || !pool.length) return null;
    var opt = quotaSettings(state, cfg);
    var q = state.dailyQueue;
    if (!q || q.day !== day) {
      var stats = state.daily[day] || emptyDay();
      q = state.dailyQueue = {
        day: day, pending: [], issued: [], counts: {}, graduated: {}, channels: {},
        used: { new: Number(stats.newWords) || 0, review: Number(stats.reviewWords) || 0 }
      };
    }
    var weakMode = state.settings.mode === 'weak';
    var inPool = new Set(pool);
    var sig = JSON.stringify([opt, pool, weakMode]);
    function eligible(w) {
      return inPool.has(w) && !q.graduated[w] && (q.counts[w] || 0) < 3;
    }
    // 兼容签名里没有练习模式的旧队列。
    if (q.current && !c.avoid && (q.signature === sig || q.signature === JSON.stringify([opt, pool]))) {
      return q.current.w;
    }
    q.current = null;
    var tickets = new Map();
    var confirmation;
    var confirmationReplay;
    var replayDeadline = Infinity;
    state.queue.forEach(function (ticket) {
      if (ticket.kind === 'confirmation') {
        if (inPool.has(ticket.w) && !q.graduated[ticket.w] && ticket.w !== c.avoid &&
            ticket.due <= drawIndex &&
            (!confirmation || ticket.expires < confirmation.expires)) {
          confirmation = ticket;
        }
      } else if (eligible(ticket.w)) {
        tickets.set(ticket.w, ticket);
        if (ticket.afterConfirmation && ticket.w !== c.avoid && ticket.due <= drawIndex) {
          var range = CONFIRMATION_REPLAY_WINDOWS[ticket.kind];
          var deadline = ticket.due + range[1] - range[0];
          if (deadline < replayDeadline) {
            confirmationReplay = ticket;
            replayDeadline = deadline;
          }
        }
      }
    });
    var weakPlanExhausted = weakMode && tickets.size > 0 && !q.pending.some(function (item) {
      return eligible(item.w) && item.w !== c.avoid;
    });
    if (q.signature !== sig || weakPlanExhausted) {
      q.signature = sig;
      var n = [], r = [], reviewTickets = [], newTickets = [];
      var deferrals = state.reviewDeferrals || (state.reviewDeferrals = {});
      var deferredToday = q.deferred || {};
      pool.forEach(function (w) {
        if (!eligible(w)) return;
        var rec = state.words[w];
        if (tickets.has(w)) {
          // 兼容当日直接调用 applyMark、尚无每日清单的首见记录。
          var firstSeenToday = rec && rec.s === 1 && todayKey(new Date(rec.t)) === day;
          var channel = q.channels[w] || (firstSeenToday ? 'new' : 'review');
          q.channels[w] = channel;
          (channel === 'new' ? newTickets : reviewTickets).push(w);
        } else if (!rec || rec.m === MARKS.UNSEEN) {
          n.push(w);
        } else if (!(rec.awaitingConfirmation && todayKey(new Date(rec.t)) === day) &&
                   (!deferrals[w] || deferrals[w] <= now || deferredToday[w] === deferrals[w]) &&
                   (weakMode || fsrsDue(rec) <= now || (!rec.fsrs &&
                     (rec.m !== MARKS.KNOWN || rec.awaitingConfirmation)))) {
          r.push(w);
        }
      });
      n.sort(function(a,b){var x=metas&&metas[a]||{},y=metas&&metas[b]||{};return String(x.s||'').localeCompare(String(y.s||''))||(Number(y.f)||0)-(Number(x.f)||0)||a.localeCompare(b);});
      if(opt.newWordOrder==='random') for(var i=n.length-1;i>0;i--){var j=Math.floor(rng()*(i+1)),t=n[i];n[i]=n[j];n[j]=t;}
      function urgency(w){var f=state.words[w].fsrs;return f?(now-new Date(f.last_review||f.due).getTime())/(Math.max(1,Number(f.scheduled_days)||1)*86400000):Infinity;}
      r.sort(function(a,b){return urgency(b)-urgency(a)||fsrsDue(state.words[a])-fsrsDue(state.words[b]);});
      var available = Math.max(0, opt.dailyNewLimit + opt.dailyReviewLimit - q.used.new - q.used.review);
      var reviewLimit = Math.min(available, Math.max(0, opt.dailyReviewLimit - q.used.review));
      var byTicketDue = function (a, b) { return tickets.get(a).due - tickets.get(b).due; };
      reviewTickets = reviewTickets.sort(byTicketDue).slice(0, reviewLimit);
      var take = Math.min(reviewLimit - reviewTickets.length, r.length);
      if (!weakMode) {
        q.deferred = deferredToday;
        r.forEach(function (w, i) {
          if (i < take) {
            delete deferrals[w];
            delete deferredToday[w];
          } else {
            var due = now + (1 + (i - take) % opt.maximum_interval) * 86400000;
            deferrals[w] = deferredToday[w] = due;
          }
        });
      }
      r = r.slice(0, take).concat(reviewTickets);
      var newLimit = available - r.length;
      newTickets = newTickets.sort(byTicketDue).slice(0, newLimit);
      n = n.slice(0, newLimit - newTickets.length).concat(newTickets);
      q.pending = [];
      var total = n.length + r.length, weight = n.length, credit = 0;
      var newIndex = 0, reviewIndex = 0;
      while (newIndex < n.length || reviewIndex < r.length) {
        credit += weight;
        var useNew = newIndex < n.length && (reviewIndex === r.length || credit >= total / 2);
        if (useNew) credit -= total;
        var w = useNew ? n[newIndex++] : r[reviewIndex++];
        var ch = useNew ? 'new' : 'review';
        q.channels[w] = ch;
        q.pending.push({ w: w, channel: ch });
      }
    }
    function earliestTicket(channel, due) {
      var earliest;
      tickets.forEach(function (ticket) {
        if (ticket.w === c.avoid || ticket.due > due ||
            (ticket.afterConfirmation && ticket.due > drawIndex)) return;
        if (q.channels[ticket.w] !== channel) return;
        if (!earliest || ticket.due < earliest.due) earliest = ticket;
      });
      return earliest;
    }
    var index = q.pending.findIndex(function (item) {
      var ticket = tickets.get(item.w);
      return eligible(item.w) && item.w !== c.avoid && (!ticket || ticket.due <= drawIndex);
    });
    var channel = index < 0 ? null : q.pending[index].channel;
    var ticket = channel && earliestTicket(channel, drawIndex);
    if (index < 0 && weakMode) {
      // 专练池较小时，若只剩等待抽次的词，先练最早的一张，让抽次继续推进。
      var nextNew = q.pending.some(function (item) { return item.channel === 'new' && eligible(item.w); })
        && earliestTicket('new', Infinity);
      var nextReview = q.pending.some(function (item) { return item.channel === 'review' && eligible(item.w); })
        && earliestTicket('review', Infinity);
      ticket = nextNew && (!nextReview || nextNew.due <= nextReview.due) ? nextNew : nextReview;
      if (ticket) index = q.pending.findIndex(function (item) { return item.channel === q.channels[ticket.w]; });
      if (index >= 0) channel = q.pending[index].channel;
    }
    var item;
    if (confirmation && confirmation.expires < replayDeadline) {
      item = { w: confirmation.w, channel: 'confirmation' };
      state.queue.splice(state.queue.indexOf(confirmation), 1);
    } else if (confirmationReplay) {
      // 有配额时占用同通道的计划位置。计划用尽时仍兑现改档票。
      var replayChannel = q.channels[confirmationReplay.w] || 'review';
      var slot = q.pending.findIndex(function (entry) { return entry.w === confirmationReplay.w; });
      var remaining = opt.dailyNewLimit + opt.dailyReviewLimit - q.used.new - q.used.review;
      if (slot < 0 && remaining > 0) {
        for (var i = q.pending.length - 1; i >= 0; i--) {
          if (q.pending[i].channel === replayChannel) {
            slot = i;
            break;
          }
        }
      }
      if (slot >= 0) q.pending.splice(slot, 1);
      var chargeReplay = remaining > 0 && (slot >= 0 || remaining > q.pending.length) && (replayChannel === 'review'
        ? q.used.review < opt.dailyReviewLimit
        : slot >= 0 || q.used.new < opt.dailyNewLimit);
      item = { w: confirmationReplay.w, channel: chargeReplay ? replayChannel : 'replay' };
      state.queue.splice(state.queue.indexOf(confirmationReplay), 1);
    } else if (index < 0) {
      // 暂无可出卡时，未来抽次的票原样留队。
      return null;
    } else if (ticket) {
      var reserved = q.pending.findIndex(function (entry) { return entry.w === ticket.w; });
      // 已给票留位时移除该位置，否则复现占用同通道最后一个未出位置。
      if (reserved < 0) {
        for (reserved = q.pending.length - 1; q.pending[reserved].channel !== channel; reserved--) {}
      }
      q.pending.splice(reserved, 1);
      item = { w: ticket.w, channel: channel };
      state.queue = state.queue.filter(function (t) { return t.w !== ticket.w; });
    } else {
      item = q.pending.splice(index, 1)[0];
    }
    if (item.channel !== 'confirmation') q.counts[item.w] = (q.counts[item.w] || 0) + 1;
    if (item.channel === 'new' || item.channel === 'review') q.used[item.channel]++;
    q.issued.push(item);
    q.current = item;
    return item.w;
  }

  function quotaSettings(state,cfg){
    var s=state.settings||(state.settings={});
    // Migration adds quota settings without rewriting legacy goal, records or FSRS cards.
    if(s.dailyNewLimit==null)s.dailyNewLimit=125;
    if(s.dailyReviewLimit==null)s.dailyReviewLimit=200;
    if(!s.preset)s.preset='sprint';if(!s.newWordOrder)s.newWordOrder='frequency';
    return {dailyNewLimit:Math.max(0,Math.floor(Number(s.dailyNewLimit)||0)),dailyReviewLimit:Math.max(0,Math.floor(Number(s.dailyReviewLimit)||0)),newWordOrder:s.newWordOrder,preset:s.preset,request_retention:s.preset==='longTerm'?0.90:0.95,maximum_interval:s.preset==='longTerm'?180:3};
  }
  function setPreset(state,preset,packId,cfg){var p=state.settings.packPresets||(state.settings.packPresets={});p[packId||'cet4']=preset==='longTerm'?'longTerm':'sprint';state.settings.preset=p[packId||'cet4'];return quotaSettings(state,cfg);}

  function pruneConfirmations(state, day, drawIndex) {
    state.queue = state.queue.filter(function (t) {
      return t.kind !== 'confirmation' || (t.day === day && t.expires >= drawIndex);
    });
  }

  function trimQueue(state) {
    if (state.queue.length <= QUEUE_CAP) return;
    state.queue.sort(function (a, b) {
      return (b.kind === 'confirmation' || !!b.afterConfirmation) -
        (a.kind === 'confirmation' || !!a.afterConfirmation) || a.due - b.due;
    });
    state.queue.length = QUEUE_CAP;
  }

  function schedule(state, word, kind, range, mark, rng, drawIndex, afterConfirmation) {
    // 改档票从窗口首抽开始候选，给与确认票争用的抽次留出余量。
    var gap = afterConfirmation ? range[0] : pickRange(rng, range);
    state.queue = state.queue.filter(function (t) { return t.w !== word; });
    var ticket = { w: word, due: drawIndex + gap, kind: kind, m: mark };
    if (afterConfirmation) ticket.afterConfirmation = true;
    state.queue.push(ticket);
    trimQueue(state);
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
    var q = state.dailyQueue && state.dailyQueue.day === dayKey ? state.dailyQueue : null;
    var current = q && q.current;
    var isConfirmation = current && current.w === word && current.channel === 'confirmation';
    var isExtraReplay = current && current.w === word && current.channel === 'replay';
    var awaitsConfirmation = mark === MARKS.KNOWN && !isConfirmation && !(q && q.graduated[word]);

    var prev = {
      s: rec.s, m: rec.m, k: rec.k, kStart: rec.kStart, fsrs: rec.fsrs ? clone(rec.fsrs) : null,
      fz: rec.fz, fb: rec.fb, pool: rec.pool, last: rec.last, t: rec.t,
      awaitingConfirmation: rec.awaitingConfirmation
    };
    var prevMark = rec.m;
    var wasNew = prevMark === MARKS.UNSEEN;

    var entry = {
      prevDailyQueue:state.dailyQueue?clone(state.dailyQueue):null,
      prevDeferrals:clone(state.reviewDeferrals||{}),
      w: word,
      mark: mark,
      prev: prev,
      prevQueue: clone(state.queue),
      prevDrawIndex: drawIndex,
      day: dayKey,
      prevDay: state.daily[dayKey] ? clone(state.daily[dayKey]) : null
    };

    if(state.dailyQueue)state.dailyQueue.current=null;
    var scheduler = fsrsApi({FSRS:quotaSettings(state,cfg)});
    if (scheduler && (mark !== MARKS.KNOWN || isConfirmation)) {
      var library = typeof globalThis !== 'undefined' ? globalThis.FSRS : null;
      var fsrsCard = hydrateFsrsCard(rec.fsrs) || library.createEmptyCard(new Date(c.now || Date.now()));
      var rating = FSRS_GRADES[mark] || 1;
      rec.fsrs = scheduler.repeat(fsrsCard, new Date(c.now || Date.now()))[rating].card;
    }

    rec.s = (rec.s || 0) + 1;
    rec.m = mark;
    rec.last = drawIndex;
    rec.t = c.now || Date.now();
    rec.awaitingConfirmation = awaitsConfirmation;

    if(state.reviewDeferrals)delete state.reviewDeferrals[word];
    var L = W.intervalLadder || {};
    var weak = W.weakPool || {};

    if (mark === MARKS.KNOWN) {
      rec.k = (rec.k || 0) + 1;
      if (rec.k === 1) rec.kStart = drawIndex;
      rec.fz = 0;
      rec.fb = 0;

      rec.pool = false;
      var existing = state.queue.find(function (t) {
        return t.w === word && t.kind === 'confirmation' && t.day === dayKey;
      });
      state.queue = state.queue.filter(function (t) { return t.w !== word; });
      if (awaitsConfirmation) {
        // 从窗口首抽就可参与派发。同一窗口内仍按截止抽次排序。
        state.queue.push(existing || {
          w: word, kind: 'confirmation', m: mark, day: dayKey,
          due: drawIndex + CONFIRMATION_WINDOW[0],
          expires: drawIndex + CONFIRMATION_WINDOW[1]
        });
        trimQueue(state);
      }
      if (q) {
        if (isConfirmation) q.graduated[word] = true;
        q.pending = q.pending.filter(function (t) { return t.w !== word; });
      }
    } else if (mark === MARKS.FUZZY) {
      rec.k = 0;
      rec.fz = (rec.fz || 0) + 1;
      if (rec.fz >= (weak.vagueThreshold || 2)) rec.pool = true;
      schedule(state, word, 'soft', isConfirmation ? CONFIRMATION_REPLAY_WINDOWS.soft : L.vagueStreak || [8, 12], mark, rng, drawIndex, isConfirmation);
    } else { // UNKNOWN
      rec.k = 0;
      rec.fz = 0;
      rec.pool = weak.enterOnForget !== false ? true : rec.pool;
      rec.fb = prevMark === MARKS.UNKNOWN ? (rec.fb || 0) + 1 : 0;
      schedule(state, word, 'force', isConfirmation ? CONFIRMATION_REPLAY_WINDOWS.force : L.forgetFirst || [3, 8], mark, rng, drawIndex, isConfirmation);
    }

    // 今日统计：新词 / 复习分开记，供每日复习上限判断
    var day = state.daily[dayKey] || (state.daily[dayKey] = emptyDay());
    day.draws++;
    if (mark === MARKS.KNOWN) day.known++;
    else if (mark === MARKS.FUZZY) day.fuzzy++;
    else day.unknown++;
    if (!isConfirmation && !isExtraReplay) {
      var channel = q && q.channels[word];
      if (channel ? channel === 'new' : wasNew) day.newWords++;
      else day.reviewWords++;
    }

    state.drawIndex = drawIndex + 1;
    pruneConfirmations(state, dayKey, state.drawIndex);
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
    rec.awaitingConfirmation = e.prev.awaitingConfirmation;
    state.queue = e.prevQueue;
    state.dailyQueue=e.prevDailyQueue?clone(e.prevDailyQueue):null;
    state.reviewDeferrals=clone(e.prevDeferrals||{});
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
      if (r.m===MARKS.UNKNOWN||(r.m===MARKS.FUZZY&&r.fz>=2)) weakPool++;
      if (r.m === MARKS.UNSEEN) continue;
      touched++;
      if (r.m === MARKS.KNOWN) known++;
      else if (r.m === MARKS.FUZZY) fuzzy++;
      else if (r.m === MARKS.UNKNOWN) unknown++;
    }
    var limits=quotaSettings(state);
    goal=limits.dailyNewLimit+limits.dailyReviewLimit;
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
        goal: goal,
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
      var pool = m===MARKS.UNKNOWN || (m===MARKS.FUZZY && fz>=threshold);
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
        awaitingConfirmation: m === MARKS.KNOWN && r.awaitingConfirmation === true,
        fsrs: r.fsrs && typeof r.fsrs === 'object' && r.fsrs.due
          ? r.fsrs
          : null
      };
    }

    // v1/v2 老档无 FSRS 卡片时按历史标记播种。日后重载直接复用卡片，迁移可重复安全执行。
    var scheduler = fsrsApi(cfg,true);
    if (scheduler) {
      for (var word in st.words) {
        if (!Object.prototype.hasOwnProperty.call(st.words, word)) continue;
        var record = st.words[word];
        if (!record.fsrs && !record.awaitingConfirmation) {
          record.fsrs = seedFsrsCard(record.m, record.t || st.updatedAt || base.updatedAt, scheduler);
        }
      }
    }

    st.queue = Array.isArray(raw.queue)
      ? raw.queue.filter(function (t) {
          return t && t.kind !== 'consolidation' && typeof t.w === 'string' && Number.isFinite(Number(t.due)) &&
            (t.kind !== 'confirmation' || (typeof t.day === 'string' && Number.isFinite(t.expires)));
        }).map(function (t) {
          var m = Number(t.m) || 0;
          if (t.kind === 'confirmation') {
            return { w: t.w, kind: t.kind, m: m, day: t.day, due: Number(t.due), expires: t.expires };
          }
          var ticket = {
            w: t.w,
            due: Number(t.due),
            kind: t.kind === 'soft' || t.kind === 'force' ? t.kind : (m === MARKS.UNKNOWN ? 'force' : 'soft'),
            m: m
          };
          if (t.afterConfirmation === true) ticket.afterConfirmation = true;
          return ticket;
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

    st.reviewDeferrals=raw.reviewDeferrals?clone(raw.reviewDeferrals):{};
    st.dailyQueue=raw.dailyQueue?clone(raw.dailyQueue):null;
    if (st.dailyQueue && st.dailyQueue.current && st.dailyQueue.current.channel === 'consolidation') {
      st.dailyQueue.current = null;
    }
    pruneConfirmations(st, todayKey(new Date(now || Date.now())), st.drawIndex);
    st.undo = [];   // 撤销栈不持久化，避免跨会话撤销导致统计错乱
    st.settings = Object.assign({}, base.settings, raw.settings && typeof raw.settings === 'object' ? raw.settings : {});
    quotaSettings(st,cfg);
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
        var inPool = r ? (m===MARKS.UNKNOWN || (m===MARKS.FUZZY && r.fz>=threshold)) : false;
        if (m === MARKS.UNKNOWN) inPool = true;
        else if (m === MARKS.FUZZY && (r.fz || 0) >= threshold) inPool = true;
        if (!inPool) continue;
      }
      pool.push(w);
    }
    return pool;
  }

  return {
    quotaSettings:quotaSettings,
    setPreset:setPreset,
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
