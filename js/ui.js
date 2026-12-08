/**
 * CET-4 单词冲刺 V2 — 界面 / 交互层
 * ---------------------------------------------------------------------------
 * 职责：渲染卡片、翻卡动画、三档标记、快捷键、TTS、localStorage 存档、
 *      今日进度 / 掌握率 / 5 天倒计时、板块与模式切换、释义显隐。
 * 算法与权重全部在 js/engine.js + js/config.js，本文件不写死任何权重。
 */
(function () {
  'use strict';

  var CFG = window.CET4Config;
  var ENG = window.CET4Engine;
  var DATA = window.CET4_DATA;

  if (!CFG || !ENG || !DATA || !Array.isArray(DATA.words)) {
    document.body.innerHTML = '<p style="padding:32px;font-family:sans-serif">数据加载失败：请确认 data/words-data.js、js/config.js、js/engine.js 与 index.html 在同一目录结构下。</p>';
    return;
  }

  var APP = CFG.APP;
  var W = CFG.WEIGHTS;
  var MARKS = ENG.MARKS;

  /* ------------------------------------------------------------------ 词典 */

  var words = DATA.words;
  var allWords = words.map(function (w) { return w.word; });
  var byWord = Object.create(null);
  var metas = Object.create(null);
  var sectionCounts = Object.create(null);
  var baseSum = 0;

  words.forEach(function (w) {
    byWord[w.word] = w;
    metas[w.word] = { s: w.section, f: w.freq };
    sectionCounts[w.section] = (sectionCounts[w.section] || 0) + 1;
    baseSum += 1 / (1 + w.freq / 100);
  });
  var baseMean = baseSum / words.length;

  function sectionOf(w) { return byWord[w] ? byWord[w].section : ''; }

  /* ------------------------------------------------------------------ 元素 */

  var $ = function (id) { return document.getElementById(id); };
  var el = {
    countdownValue: $('countdownValue'),
    countdownDay: $('countdownDay'),
    btnTheme: $('btnTheme'),
    themeIcon: $('themeIcon'),
    btnHelp: $('btnHelp'),
    helpDlg: $('helpDlg'),
    todayHint: $('todayHint'),
    ring: $('ring'),
    ringArc: $('ringArc'),
    ringNum: $('ringNum'),
    segKnown: $('segKnown'),
    segFuzzy: $('segFuzzy'),
    segUnknown: $('segUnknown'),
    cKnown: $('cKnown'),
    cFuzzy: $('cFuzzy'),
    cUnknown: $('cUnknown'),
    mastery: $('mastery'),
    coverage: $('coverage'),
    weakCount: $('weakCount'),
    todayTime: $('todayTime'),
    segSection: $('segSection'),
    segMode: $('segMode'),
    segGoal: $('segGoal'),
    // ── TASK-029：双配额设置 + 今日进度构成 ──
    quotaNewInput: $('quotaNewInput'),
    quotaNewDec: $('quotaNewDec'),
    quotaNewInc: $('quotaNewInc'),
    quotaReviewInput: $('quotaReviewInput'),
    quotaReviewDec: $('quotaReviewDec'),
    quotaReviewInc: $('quotaReviewInc'),
    segPreset: $('segPreset'),
    segNewOrder: $('segNewOrder'),
    quotaNewNum: $('quotaNewNum'),
    quotaNewFill: $('quotaNewFill'),
    quotaReviewNum: $('quotaReviewNum'),
    quotaReviewFill: $('quotaReviewFill'),
    quotaTotal: $('quotaTotal'),
    optAutoSpeak: $('optAutoSpeak'),
    optShowMeaning: $('optShowMeaning'),
    poolSize: $('poolSize'),
    chips: $('chips'),
    chipPos: $('chipPos'),
    chipRank: $('chipRank'),
    chipSection: $('chipSection'),
    chipFreq: $('chipFreq'),
    chipSeen: $('chipSeen'),
    cardWrap: $('cardWrap'),
    flip: $('flip'),
    faceFront: $('faceFront'),
    faceBack: $('faceBack'),
    word: $('word'),
    ipaRow: $('ipaRow'),
    ipaUk: $('ipaUk'),
    ipaUs: $('ipaUs'),
    speakTop: $('speakTop'),
    backWord: $('backWord'),
    backIpa: $('backIpa'),
    meanings: $('meanings'),
    revealBtn: $('revealBtn'),
    backMeta: $('backMeta'),
    actions: document.querySelector('.actions'),
    empty: $('empty'),
    emptyTitle: $('emptyTitle'),
    emptyText: $('emptyText'),
    emptyAction: $('emptyAction'),
    btnBack: $('btnBack'),
    btnBackSpell: $('btnBackSpell'),
    dlgKey: $('dlgKey'),
    btnReset: $('btnReset'),
    toast: $('toast'),
    dataStamp: $('dataStamp'),
    brandSub: $('brandSub'),
    // ── 二期（TASK-010）──
    app: document.querySelector('.app'),
    btnStats: $('btnStats'),
    btnExport: $('btnExport'),
    statsDlg: $('statsDlg'),
    statsBody: $('statsBody'),
    exportDlg: $('exportDlg'),
    expLead: $('expLead'),
    expPreview: $('expPreview'),
    segPractice: $('segPractice'),
    // ── TASK-017（仅手机端）：统计 / 设置收进顶部按键，面板变全屏抽屉 ──
    panel: $('panel'),
    btnSettings: $('btnSettings'),
    btnSheetClose: $('btnSheetClose'),
    btnMoreStats: $('btnMoreStats'),
    sheetTitle: $('sheetTitle'),
    spell: $('spell'),
    spellPos: $('spellPos'),
    spellRank: $('spellRank'),
    spellSection: $('spellSection'),
    spellProgress: $('spellProgress'),
    spellMeaning: $('spellMeaning'),
    spellIpa: $('spellIpa'),
    spellBoxes: $('spellBoxes'),
    spellInput: $('spellInput'),
    spellMsg: $('spellMsg'),
    spellSubmit: $('spellSubmit')
  };

  /* ------------------------------------------------------------------ 状态 */

  /**
   * 存档结构版本号。
   * 一期（engine.createState 的 v=1）没有 ext 扩展字段；本单把结构升到 2。
   * 注意：storageKey 仍是 'cet4-v2::state::v1'——换键等于丢主人进度，绝不能换。
   */
  var SCHEMA = 2;
  var LEECH_MIN = 3;           // 累计判错 ≥3 记为顽固词（工单口径）
  var needsPersist = false;    // 本次载入是否发生了迁移/首次建档（决定启动后要不要立刻落盘）

  /**
   * 词库包分键（§五）：进度按词库包 id 分开存，为六级 / 考研 / 雅思预留。
   * 默认包 cet4 **必须**沿用一期键 'cet4-v2::state::v1'——换键等于丢主人进度；
   * 其它包用 'cet4-v2::state::v1::pack:<id>'。本单只落 cet4 一包，不做切换 UI。
   */
  var PACK_ID = String((APP && APP.packId) || 'cet4');

  /**
   * TASK-029：双配额的界面口径（经理裁定，续单 §一.2）。
   * 只约束界面输入与钳制；设置键名一律是 RESULT-026-Codex.md 终版清单里的
   * settings.dailyNewLimit / settings.dailyReviewLimit，接口走 ENG.quotaSettings(state,cfg)。
   */
  var QUOTA = {
    new: { key: 'dailyNewLimit', min: 0, max: 300, step: 5 },
    review: { key: 'dailyReviewLimit', min: 0, max: 500, step: 10 }
  };
  var PRESETS = ['sprint', 'longTerm'];          // settings.preset 取值
  var NEW_ORDERS = ['frequency', 'random'];      // settings.newWordOrder 取值

  /** 把任意输入夹到 [min,max] 并按步长取整（界面层钳制，不改 engine） */
  function snapQuota(kind, value) {
    var q = QUOTA[kind];
    var n = Number(value);
    if (!isFinite(n)) n = q.min;
    n = Math.round(n / q.step) * q.step;
    return Math.max(q.min, Math.min(q.max, n));
  }
  function packKey(packId) {
    var id = String(packId || PACK_ID);
    return id === 'cet4' ? APP.storageKey : APP.storageKey + '::pack:' + id;
  }
  var storageKey = packKey(PACK_ID);
  var backupKey = storageKey + '_bak';   // 坏档保护：原串先备份到这里
  var corruptGuard = false;              // 本次载入触发了坏档保护 → 启动后禁止首次落盘覆盖
  var corruptReason = '';

  var state;
  var current = null;
  var flipped = false;
  var meaningConcealed = false;
  var locked = false;
  var lastAction = Date.now();
  var saveTimer = null;
  var toastTimer = null;
  var enterTimer = null;
  var flipTimer = null;
  var suppressSave = false;   // 清空进度后要防止卸载钩子把旧状态写回去
  var voices = [];
  var storageWarned = false;
  var currentPoolCache = [];
  var bufferedMark = null;    // 锁定期单槽输入缓冲（只记最后一次按键）
  var poolCache = null;       // 词池 UI 层缓存
  var poolCacheKey = '';
  var poolEpoch = 0;          // 标记/撤销/设置变更时 +1，用于失效弱词池缓存
  var extUndo = [];           // 二期扩展字段的撤销栈（与 state.undo 同步，不持久化）
  var spellWord = null;       // 拼写模式当前词
  var spellNearUsed = false;  // 本词是否已用过一次「接近了」提示
  var spellBusy = false;      // 判定后的过渡期内锁提交，避免同一词被记两次
  var spellNavToken = 0;      // 拼写换词令牌：返回上一词后作废排队中的自动换词定时器

  /* ------------------------------------------------------------------ 动效时长 */

  /**
   * 卡片循环时长统一从 CSS 变量读（--card-leave / --card-enter / --card-flip），
   * JS 定时器与 CSS 过渡同源，改令牌时不用改两处。
   */
  function msVar(name, fallback) {
    try {
      var v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
      if (!v) return fallback;
      var n = parseFloat(v);
      if (!isFinite(n)) return fallback;
      return /ms$/.test(v) ? n : n * 1000;
    } catch (e) {
      return fallback;
    }
  }

  var MOTION = {
    leave: msVar('--card-leave', 80),
    enter: msVar('--card-enter', 120),
    flip: msVar('--card-flip', 360)
  };

  var reduceMotion = false;
  try {
    var mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    reduceMotion = !!(mq && mq.matches);
    if (mq && mq.addEventListener) {
      mq.addEventListener('change', function (ev) { reduceMotion = !!ev.matches; });
    }
  } catch (e) { /* ignore */ }

  /* ------------------------------------------------------------------ 存档迁移 */

  function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }

  /**
   * 只保留 { 键: 正整数 } 形式的计数字典，脏数据一律丢弃（宁缺勿错）。
   * keyOk：死键过滤器（§五 检查项 3）——不在词库里的词键一律不搬。
   */
  function cleanCountMap(src, keyOk) {
    var out = {};
    if (!isObj(src)) return out;
    for (var k in src) {
      if (!Object.prototype.hasOwnProperty.call(src, k)) continue;
      if (keyOk && !keyOk(k)) continue;
      var n = Number(src[k]);
      if (isFinite(n) && n > 0) out[k] = Math.floor(n);
    }
    return out;
  }

  /** 词键死键过滤：键必须是当前词库里的词 */
  function isWordKey(k) { return typeof k === 'string' && !!byWord[k]; }
  /** 日键过滤：dailyWeak 以 'YYYY-MM-DD' 为键，死键 = 不合日期格式的键 */
  function isDayKey(k) { return /^\d{4}-\d{2}-\d{2}$/.test(String(k)); }

  /** 待放行标记集（拼写模式）：词键死键过滤，值只认真值 */
  function cleanPending(src) {
    var out = {};
    if (!isObj(src)) return out;
    for (var k in src) {
      if (!Object.prototype.hasOwnProperty.call(src, k)) continue;
      if (src[k] && isWordKey(k)) out[k] = true;
    }
    return out;
  }

  function keyCount(o) { return isObj(o) ? Object.keys(o).length : 0; }

  /**
   * 进度存储版本化迁移（UI 层，不动 engine）。
   *
   * engine.normalizeState 会按一期字段重建 state，**不保留** v / ext 这类它不认识的字段，
   * 所以每次载入都要从 raw 里把二期字段搬回来。迁移只做「补齐 + 过滤死键」，
   * 绝不删除或改写 words / queue / daily / settings —— 一期进度原样保留。
   *
   * v1（一期）：无 ext。leech / spellErr 无法从一期数据反推（那时没记），
   *             只能从 0 开始累计；这一点在统计面板上写明，不假装有历史。
   * v2（本期）：ext = { pack, ui, leech, spellErr, spellOk, combo, maxCombo,
   *                    dailyWeak, spellPending, migratedFrom, migratedAt }
   *
   * 已删除的字段：ext.spell（上一版 UI 平行拼写队列的 group/pos/size/wrong/marked）——
   * 拼写已按 §一 红线回退为引擎单队列，这组字段不再被任何代码读取，属死字段，
   * 迁移时丢弃并触发一次落盘清理。
   */
  function migrateState(raw) {
    var from = isObj(raw) ? (Number(raw.v) || 1) : 1;
    var src = isObj(raw) && isObj(raw.ext) ? raw.ext : {};
    // 只有「一期存档 / 首次建档 / ext 缺失」才需要启动后立刻落盘；
    // 已经是 v2 的存档不重复写（也避免多开标签页时用旧内存态覆盖新进度）。
    needsPersist = from < SCHEMA || !isObj(raw) || !isObj(raw.ext);

    var leech = cleanCountMap(src.leech, isWordKey);
    var spellErr = cleanCountMap(src.spellErr, isWordKey);
    var spellOk = cleanCountMap(src.spellOk, isWordKey);
    var dailyWeak = cleanCountMap(src.dailyWeak, isDayKey);
    var spellPending = cleanPending(src.spellPending);

    // 死键被过滤 / 死字段被丢弃 → 内存态与磁盘上的串不再一致，需要落盘一次把清理固化
    if (keyCount(src.leech) !== keyCount(leech) ||
        keyCount(src.spellErr) !== keyCount(spellErr) ||
        keyCount(src.spellOk) !== keyCount(spellOk) ||
        keyCount(src.dailyWeak) !== keyCount(dailyWeak) ||
        keyCount(src.spellPending) !== keyCount(spellPending) ||
        isObj(src.spell)) {
      needsPersist = true;
    }

    state.v = SCHEMA;
    state.ext = {
      pack: PACK_ID,                            // 存档自述所属词库包（载入时做异包校验）
      ui: { practice: isObj(src.ui) && src.ui.practice === 'spell' ? 'spell' : 'card' },
      leech: leech,                             // 累计判错次数（卡「忘了」+ 拼写判错）
      spellErr: spellErr,                       // 累计拼写判错次数
      spellOk: spellOk,                         // 累计拼写一次拼对次数
      combo: Math.max(0, Math.floor(Number(src.combo) || 0)),
      maxCombo: Math.max(0, Math.floor(Number(src.maxCombo) || 0)),
      dailyWeak: dailyWeak,                     // 每日弱词池快照（自二期起记；键为日期）
      spellPending: spellPending,               // 拼写「待放行」标记集（不是队列）
      migratedFrom: Number.isFinite(Number(src.migratedFrom)) ? Number(src.migratedFrom) : from,
      migratedAt: src.migratedAt || Date.now()
    };
  }

  /** 有效存档可以还没有任何已学词，但核心状态容器必须齐全。 */
  function hasSnapshotStructure(raw) {
    return isObj(raw) && isObj(raw.words) && Array.isArray(raw.queue) &&
      isObj(raw.daily) && isObj(raw.settings);
  }

  function loadState() {
    var txt = null, raw = null, parseFailed = false;
    try {
      txt = window.localStorage.getItem(storageKey);
    } catch (e) {
      txt = null;
    }
    if (txt) {
      try { raw = JSON.parse(txt); } catch (e) { raw = null; parseFailed = true; }
    }

    // ── 坏档保护（§五 检查项 1，最高优先）──
    // 解析失败 / 不是对象 / 属于别的词库包 / 缺少核心状态结构
    // → 原串先备份到 storageKey + "_bak"，本次启动**禁止**落盘覆盖，按新档启动。
    var nonEmpty = !!txt && txt.length > 0;
    var useRaw = raw;
    var reason = '';
    if (nonEmpty && parseFailed) { useRaw = null; reason = '存档解析失败'; }
    else if (nonEmpty && !isObj(raw)) { useRaw = null; reason = '存档结构不是对象'; }
    else if (nonEmpty && isObj(raw.ext) && raw.ext.pack && String(raw.ext.pack) !== PACK_ID) {
      useRaw = null; reason = '存档属于其它词库包（' + raw.ext.pack + '）';
    } else if (nonEmpty && !hasSnapshotStructure(raw)) {
      useRaw = null; reason = '存档缺少关键结构';
    }

    state = ENG.normalizeState(useRaw, Date.now(), CFG);

    if (reason) {
      corruptGuard = true;
      corruptReason = reason;
      try { window.localStorage.setItem(backupKey, txt); } catch (e) { /* 备份失败也不覆盖原档 */ }
      state = ENG.normalizeState(null, Date.now(), CFG);
    }

    migrateState(useRaw);
    if (corruptGuard) needsPersist = false;   // 坏档保护期间不做启动落盘

    // 设置兜底
    var s = state.settings;
    if (s.theme !== 'light' && s.theme !== 'dark') s.theme = 'light';
    var validSection = APP.sections.some(function (x) { return x.id === s.section; });
    if (!validSection) s.section = 'all';
    if (s.mode !== 'weak' && s.mode !== 'random') s.mode = 'random';
    // TASK-029：settings.goal 保留过渡（经理裁定不删），但不再被三档按钮钳成 60/120/200；
    // 界面改配额时会把 goal 同步成两配额之和，旧存档里的 60/120/200 原样保留。
    s.goal = Number.isFinite(Number(s.goal)) && Number(s.goal) >= 0 ? Math.floor(Number(s.goal)) : APP.dailyGoal;
    s.showMeaning = s.showMeaning !== false;
    s.autoSpeak = s.autoSpeak === true;
    // TASK-029：双配额键由 engine 补默认值（quotaSettings），界面只做范围钳制与取值白名单
    var limits = ENG.quotaSettings(state, CFG);
    s.dailyNewLimit = snapQuota('new', limits.dailyNewLimit);
    s.dailyReviewLimit = snapQuota('review', limits.dailyReviewLimit);
    if (NEW_ORDERS.indexOf(s.newWordOrder) < 0) s.newWordOrder = 'frequency';
    if (PRESETS.indexOf(s.preset) < 0) s.preset = 'sprint';
  }

  function saveNow() {
    if (!state || suppressSave) return;
    try {
      var out = Object.assign({}, state);
      out.undo = [];
      out.updatedAt = Date.now();
      window.localStorage.setItem(storageKey, JSON.stringify(out));
    } catch (e) {
      if (!storageWarned) {
        storageWarned = true;
        toast('本机浏览器存储不可用/已满，进度可能无法保存');
      }
    }
  }

  function save() {
    if (suppressSave) return;
    if (saveTimer) window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(saveNow, 180);
  }

  /* ------------------------------------------------------------------ 工具 */

  function toast(msg) {
    if (!el.toast) return;
    el.toast.textContent = msg;
    el.toast.classList.add('is-show');
    if (toastTimer) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () {
      el.toast.classList.remove('is-show');
    }, 2400);
  }

  function todayKey() { return ENG.todayKey(); }

  /**
   * 当前词池（UI 层缓存）。
   * 口径完全沿用 ENG.buildPool，这里只做「同样的入参不重复算」：
   *   - 随机模式：池只取决于板块，标记不影响 → 缓存到板块变更为止；
   *   - 弱词模式：池随每次标记变化 → 用 poolEpoch 在标记/撤销/设置变更时失效。
   * 不改 buildPool 的任何逻辑与数值。
   */
  function currentPool() {
    var s = state.settings;
    var key = s.section + '\u0001' + s.mode + (s.mode === 'weak' ? '\u0001' + poolEpoch : '');
    if (poolCache && key === poolCacheKey) return poolCache;
    poolCache = ENG.buildPool(allWords, sectionOf, state, state.settings, CFG);
    poolCacheKey = key;
    return poolCache;
  }

  function invalidatePool() {
    poolEpoch++;
    poolCache = null;
    poolCacheKey = '';
  }

  function buildCtx(extra) {
    var d = state.daily[todayKey()];
    // TASK-029：原按 D1–D5 阶梯表（ENG.dailyPlan）判「复习超上限」，随 dailyPlan 展示一并退役；
    // 现在只用设置里的每日复习量（settings.dailyReviewLimit，经 ENG.quotaSettings 读取）。
    var limits = ENG.quotaSettings(state, CFG);
    var reviewOver = !!(d && d.reviewWords > limits.dailyReviewLimit);
    return Object.assign({
      drawIndex: state.drawIndex,
      baseMean: baseMean,
      today: todayKey(),
      now: Date.now(),
      reviewOver: reviewOver
    }, extra || {});
  }

  function pad2(n) { return n < 10 ? '0' + n : '' + n; }

  function formatRemain(ms) {
    if (ms <= 0) return '已结束';
    var d = Math.floor(ms / 86400000);
    var h = Math.floor((ms % 86400000) / 3600000);
    var m = Math.floor((ms % 3600000) / 60000);
    if (d > 0) return d + ' 天 ' + h + ' 时';
    if (h > 0) return h + ' 时 ' + m + ' 分';
    return m + ' 分';
  }

  function formatMinutes(ms) {
    var min = Math.round((ms || 0) / 60000);
    if (min <= 0 && ms > 0) return '<1 分钟';
    if (min >= 60) {
      var h = Math.floor(min / 60), m = min % 60;
      return h + ' 时 ' + m + ' 分';
    }
    return min + ' 分钟';
  }

  function firstPos(meaning) {
    var m = String(meaning || '').match(/^\s*([a-zA-Z_]+)\./);
    return m ? m[1].toLowerCase() : '';
  }

  function posLabel(pos) {
    if (!pos) return '释';
    return CFG.MEANING_POS[pos] || pos;
  }

  function sectionShort(sec) {
    return String(sec || '').replace('词', '') || '—';
  }

  /* ------------------------------------------------------------------ 渲染 */

  function renderStats() {
    var s = ENG.computeStats(state, words.length, todayKey(), state.settings.goal);
    var goal = state.settings.goal;
    var ratio = Math.max(0, Math.min(1, s.today.ratio));

    // 进度环：SVG circle + pathLength=100，dashoffset = 100 - 进度百分比（可过渡）
    var pct = ratio * 100;
    if (el.ring) {
      el.ring.style.setProperty('--p', pct.toFixed(2));
      el.ring.classList.toggle('is-empty', pct < 0.5);
    }
    if (el.ringArc) el.ringArc.style.strokeDashoffset = (100 - pct).toFixed(2);
    if (el.ringNum) el.ringNum.textContent = s.today.draws;
    if (el.todayHint) el.todayHint.textContent = s.today.draws + ' / ' + goal + ' 词';
    if (el.cKnown) el.cKnown.textContent = s.today.known;
    if (el.cFuzzy) el.cFuzzy.textContent = s.today.fuzzy;
    if (el.cUnknown) el.cUnknown.textContent = s.today.unknown;

    var totalMarks = s.today.known + s.today.fuzzy + s.today.unknown;
    function grow(node, n) {
      if (!node) return;
      node.style.flexGrow = String(totalMarks > 0 ? Math.max(0.001, n) : 1);
    }
    grow(el.segKnown, s.today.known);
    grow(el.segFuzzy, s.today.fuzzy);
    grow(el.segUnknown, s.today.unknown);

    if (el.mastery) el.mastery.textContent = s.touched ? Math.round(s.mastery * 100) + '%' : '--';
    if (el.coverage) el.coverage.textContent = s.touched + ' / ' + s.total;
    if (el.weakCount) el.weakCount.textContent = s.weakPool;
    if (el.todayTime) el.todayTime.textContent = formatMinutes(s.today.ms);

    // TASK-029：今日进度构成「新词 x/配额 · 复习 y/配额」+ 总进度（两配额之和）。
    // 分通道计数取 engine 的 today.newWords / today.reviewWords（界面不另数）；
    // 总进度取 engine 的 today.goal / today.ratio；配额取 ENG.quotaSettings（设置值本身）。
    renderQuotaProgress(s);

    currentPoolCache = currentPool();
    if (el.poolSize) el.poolSize.textContent = currentPoolCache.length;
    // 二期：记一份「今日弱词池规模」快照，供统计里的弱词数量变化用（自二期起记）
    if (state.ext) {
      var k = todayKey();
      if (state.ext.dailyWeak[k] !== s.weakPool) state.ext.dailyWeak[k] = s.weakPool;
    }
    return s;
  }

  /**
   * TASK-029：双配额进度块。数字全部来自设置值与 engine 统计，界面不写死任何数字。
   * 进度条宽度 = 已出 ÷ 配额（配额为 0 时条留空，不做除零）。
   */
  function renderQuotaProgress(s) {
    if (!el.quotaNewNum && !el.quotaReviewNum) return;
    var limits = ENG.quotaSettings(state, CFG);
    var newDone = s.today.newWords || 0;
    var reviewDone = s.today.reviewWords || 0;
    if (el.quotaNewNum) el.quotaNewNum.textContent = newDone + ' / ' + limits.dailyNewLimit;
    if (el.quotaReviewNum) el.quotaReviewNum.textContent = reviewDone + ' / ' + limits.dailyReviewLimit;
    if (el.quotaNewFill) {
      el.quotaNewFill.style.width = (limits.dailyNewLimit > 0
        ? Math.min(1, newDone / limits.dailyNewLimit) * 100 : 0).toFixed(2) + '%';
    }
    if (el.quotaReviewFill) {
      el.quotaReviewFill.style.width = (limits.dailyReviewLimit > 0
        ? Math.min(1, reviewDone / limits.dailyReviewLimit) * 100 : 0).toFixed(2) + '%';
    }
    if (el.quotaTotal) {
      el.quotaTotal.textContent = '总进度 ' + s.today.draws + ' / ' + s.today.goal + ' 词';
    }
  }

  function renderCountdown() {
    var info = ENG.sprintInfo(state, CFG);
    if (el.countdownValue) {
      el.countdownValue.textContent = info.expired ? '已结束' : formatRemain(info.remainMs);
      el.countdownValue.style.color = info.expired ? 'var(--unknown)' : '';
    }
    if (el.countdownDay) el.countdownDay.textContent = '第 ' + info.dayIndex + '/' + info.days + ' 天';
  }

  function renderChips(word) {
    var meta = byWord[word];
    if (!meta) return;
    var rec = ENG.recOf(state, word, false);
    var pos = firstPos(meta.meaning);
    if (el.chipPos) el.chipPos.textContent = pos ? posLabel(pos) : '释义';
    if (el.chipRank) el.chipRank.textContent = '#' + meta.rank;
    if (el.chipSection) el.chipSection.textContent = sectionShort(meta.section);
    if (el.chipFreq) el.chipFreq.textContent = '句频 ' + meta.freq;
    if (el.chipSeen) {
      var label = CFG.MARK_KEY[rec.m] || '新词';
      var times = rec.s > 0 ? ' ×' + rec.s : '';
      el.chipSeen.textContent = label + times;
      el.chipSeen.classList.toggle('chip--ghost', rec.m === MARKS.UNSEEN);
    }
  }

  function parseMeaning(meaning) {
    var groups = [];
    String(meaning || '').split('|').forEach(function (raw) {
      var chunk = raw.trim();
      if (!chunk) return;
      var m = chunk.match(/^([a-zA-Z_]+)\.\s*(.*)$/);
      var pos = m ? m[1].toLowerCase() : '';
      var body = m ? m[2] : chunk;
      var senses = body.split(/[；;]/).map(function (x) { return x.trim(); }).filter(Boolean);
      if (!senses.length) senses = [body.trim() || chunk];
      groups.push({ pos: pos, senses: senses });
    });
    if (!groups.length) groups.push({ pos: '', senses: [String(meaning || '—')] });
    return groups;
  }

  function renderMeanings(meaning) {
    if (!el.meanings) return;
    var groups = parseMeaning(meaning);
    el.meanings.textContent = '';
    groups.forEach(function (g) {
      var group = document.createElement('div');
      group.className = 'posgroup';

      var badge = document.createElement('span');
      badge.className = 'pos';
      badge.textContent = posLabel(g.pos);
      group.appendChild(badge);

      var ul = document.createElement('ul');
      ul.className = 'senses';
      g.senses.forEach(function (text) {
        var li = document.createElement('li');
        li.className = 'sense';
        li.textContent = text;
        ul.appendChild(li);
      });
      group.appendChild(ul);
      el.meanings.appendChild(group);
    });
  }

  function setConcealed(concealed) {
    meaningConcealed = !!concealed;
    if (el.meanings) el.meanings.classList.toggle('is-concealed', meaningConcealed);
    if (el.revealBtn) el.revealBtn.hidden = !meaningConcealed;
  }

  function resetFlip() {
    flipped = false;
    if (!el.flip) return;
    // 换卡：直接瞬时回到正面，不让上一张遗留的 180° 过渡回正动画叠在新卡入场上
    el.flip.classList.add('is-snapping');
    el.flip.classList.remove('is-flipped');
    window.requestAnimationFrame(function () {
      if (el.flip) el.flip.classList.remove('is-snapping');
    });
    setConcealed(false);
  }

  /** 卡片入场：WAAPI 播放 transform/opacity，不做强制同步重排；预模糊层靠 class 淡出 */
  function playEnter() {
    if (!el.cardWrap) return;
    el.cardWrap.classList.remove('is-leaving');
    el.cardWrap.classList.remove('is-entering');
    el.cardWrap.classList.remove('is-flipping');
    el.cardWrap.classList.add('is-entering');
    if (el.flip && typeof el.flip.animate === 'function' && !reduceMotion) {
      el.flip.animate(
        [
          { opacity: 0, transform: 'translateY(8px) scale(0.994)' },
          { opacity: 1, transform: 'translateY(0) scale(1)' }
        ],
        { duration: MOTION.enter, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'both' }
      );
    }
    if (enterTimer) window.clearTimeout(enterTimer);
    enterTimer = window.setTimeout(function () {
      if (el.cardWrap) el.cardWrap.classList.remove('is-entering');
    }, MOTION.enter + 40);
  }

  function renderCard(w) {
    var meta = byWord[w];
    if (!meta) return;

    if (el.word) el.word.textContent = meta.word;
    if (el.ipaUk) el.ipaUk.textContent = meta.uk || '—';
    if (el.ipaUs) el.ipaUs.textContent = meta.us || '—';
    var ukBtn = el.ipaRow && el.ipaRow.querySelector('[data-accent="uk"]');
    var usBtn = el.ipaRow && el.ipaRow.querySelector('[data-accent="us"]');
    if (ukBtn) ukBtn.disabled = !meta.uk;
    if (usBtn) usBtn.disabled = !meta.us;

    if (el.backWord) el.backWord.textContent = meta.word;
    if (el.backIpa) el.backIpa.textContent = meta.uk || meta.us || '';
    renderMeanings(meta.meaning);
    if (el.backMeta) {
      el.backMeta.textContent = 'rank #' + meta.rank + ' · ' + meta.section + ' · 真题句频 ' + meta.freq +
        ' · 已遇 ' + (ENG.recOf(state, w, false).s || 0) + ' 次';
    }

    renderChips(w);
    resetFlip();
    playEnter();
  }

  function showEmpty(isWeak) {
    if (el.cardWrap) el.cardWrap.hidden = true;
    if (el.actions) el.actions.hidden = true;
    if (el.chips) el.chips.hidden = true;
    if (el.empty) el.empty.hidden = false;
    // TASK-029：两配额都为 0 时给配额口径的空态（文案不写死任何数字）
    var limits = ENG.quotaSettings(state, CFG);
    var noQuota = limits.dailyNewLimit + limits.dailyReviewLimit === 0;
    if (el.emptyTitle) {
      el.emptyTitle.textContent = noQuota ? '今日配额为 0' : (isWeak ? '弱词池不足' : '这个板块没有可抽的词');
    }
    if (el.emptyText) {
      el.emptyText.textContent = noQuota
        ? '每日新词量与每日复习量都是 0，今天不出词；在「每日配额」里调高即可继续。'
        : (isWeak
          ? '弱词池里不到 5 个词（忘了立即入池；模糊要连续 2 次才入池）。先切回随机模式刷几轮，弱词会自动积累。'
          : '该板块当前没有可用词，请切换板块。');
    }
    if (el.emptyAction) {
      el.emptyAction.textContent = isWeak ? '切回随机模式' : '切到混合板块';
      el.emptyAction.hidden = noQuota;   // 配额为 0 时切板块 / 切模式都无济于事，不给无效按钮
    }
  }

  function hideEmpty() {
    if (el.cardWrap) el.cardWrap.hidden = false;
    if (el.actions) el.actions.hidden = false;
    if (el.chips) el.chips.hidden = false;
    if (el.empty) el.empty.hidden = true;
    if (el.emptyAction) el.emptyAction.hidden = false;   // TASK-029：空态按钮的隐藏只在空态期间生效
  }

  /* ------------------------------------------------------------------ 出词 */

  function poolForPlay() {
    var pool = currentPool();
    if (state.settings.mode === 'weak' && pool.length < (W.weakPool.minPoolFallback || 5)) {
      state.settings.mode = 'random';
      updateActiveButtons();
      save();
      toast('弱词池不足 ' + (W.weakPool.minPoolFallback || 5) + ' 词，已自动回退随机模式');
      pool = currentPool();
    }
    return pool;
  }

  function presentNext() {
    var pool = poolForPlay();
    var word = ENG.pickWord(pool, state, CFG, Math.random, buildCtx({ avoid: current }), metas);

    if (!word) {
      locked = false;
      bufferedMark = null;
      showEmpty(state.settings.mode === 'weak');
      renderStats();
      return;
    }

    hideEmpty();
    current = word;
    renderCard(word);
    renderStats();
    locked = false;

    // 锁定期内按下的标记键：解锁后对「已经呈现的新卡」执行一次（单槽，只保留最后一次）
    if (bufferedMark != null) {
      var m = bufferedMark;
      bufferedMark = null;
      window.setTimeout(function () { doMark(m); }, 0);
    }
  }

  function advance(delay) {
    if (el.cardWrap) {
      el.cardWrap.classList.remove('is-flipping');
      el.cardWrap.classList.add('is-leaving');
    }
    window.setTimeout(function () {
      presentNext();
    }, delay == null ? MOTION.leave : delay);
  }

  /* ------------------------------------------------------------------ 操作 */

  /**
   * 记账：一次「判对 / 判错」在二期扩展字段上的副作用。
   * 连对 = 连续判「认识」或拼写一次拼对；「模糊 / 忘了 / 拼写判错」都断连。
   * leech = 累计判错次数（只统计「忘了」与拼写判错），≥LEECH_MIN 记为顽固词。
   */
  function extSnapshot(word) {
    var e = state.ext;
    return {
      w: word,
      leech: e.leech[word] || 0,
      spellErr: e.spellErr[word] || 0,
      spellOk: e.spellOk[word] || 0,
      combo: e.combo,
      maxCombo: e.maxCombo
    };
  }

  function extRestore(snap) {
    if (!snap) return;
    var e = state.ext;
    function set(map, v) { if (v > 0) map[snap.w] = v; else delete map[snap.w]; }
    set(e.leech, snap.leech);
    set(e.spellErr, snap.spellErr);
    set(e.spellOk, snap.spellOk);
    e.combo = snap.combo;
    e.maxCombo = snap.maxCombo;
  }

  /** isSpell=true 表示这次判错/判对来自拼写模式 */
  function extAfterMark(word, mark, isSpell) {
    var e = state.ext;
    if (mark === MARKS.KNOWN) {
      e.combo += 1;
      if (e.combo > e.maxCombo) e.maxCombo = e.combo;
      if (isSpell) e.spellOk[word] = (e.spellOk[word] || 0) + 1;
    } else {
      e.combo = 0;
      if (mark === MARKS.UNKNOWN) {
        e.leech[word] = (e.leech[word] || 0) + 1;
        if (isSpell) e.spellErr[word] = (e.spellErr[word] || 0) + 1;
      }
    }
  }

  /** 记一次标记：engine 口径照旧，扩展字段在这里同步（UI 层，不改 engine） */
  function markWord(word, mark, isSpell) {
    var dayKey = todayKey();
    var day = state.daily[dayKey];
    var now = Date.now();
    var delta = Math.min(180000, Math.max(0, now - lastAction));
    if (!day) day = state.daily[dayKey] = ENG.emptyDay();
    day.ms = (day.ms || 0) + delta;
    lastAction = now;

    extUndo.push(extSnapshot(word));
    if (extUndo.length > (APP.undoDepth || 30)) extUndo.shift();

    ENG.applyMark(state, word, mark, CFG, Math.random, buildCtx());
    invalidatePool();
    extAfterMark(word, mark, !!isSpell);
  }

  function doMark(mark) {
    if (!current) return;
    if (locked) { bufferedMark = mark; return; }   // 单槽缓冲：不静默吞键
    locked = true;
    markWord(current, mark, false);
    // 统计只渲染一次：presentNext 里统一渲染，避免同一张卡把统计/词池算两遍
    save();
    advance(MOTION.leave);
  }

  function skip() {
    if (locked || !current) return;
    locked = true;
    advance(MOTION.leave);
  }

  /**
   * 返回上一词（独立按钮，与认识 / 模糊 / 忘了同规格；快捷键 ← / Z）。
   * 口径 = 撤销上一次标记并把那个词重新摆回台上：
   *   engine.undoLast 回滚词记录 / 队列 / 抽词计数 / 今日统计，ext 扩展字段同步回滚，
   *   然后重新呈现该词（刷卡模式渲染卡片，拼写模式重新出题）。
   * 不抽新词、不改抽词权重，只是把上一次标记整体撤回。
   */
  function goBack() {
    if (locked) return;
    bufferedMark = null;
    var e = ENG.undoLast(state);
    if (!e) {
      extUndo = [];
      toast('没有上一词可返回');
      return;
    }
    extRestore(extUndo.pop());
    invalidatePool();
    spellNavToken++;                         // 作废排队中的自动换词
    if (isSpell()) {
      spellWord = e.w;
      hideEmpty();
      renderSpell();
    } else {
      current = e.w;
      hideEmpty();
      renderCard(e.w);
    }
    renderStats();
    save();
    toast('已返回「' + e.w + '」，上一次标记已撤回');
  }

  function flipCard(force) {
    if (!current) return;
    var next = force == null ? !flipped : !!force;
    if (next === flipped) return;
    flipped = next;
    if (el.flip) el.flip.classList.toggle('is-flipped', flipped);

    // 动态模糊：翻卡期间让预模糊层做一次 opacity 脉冲（峰值在旋转最快的 45% 处）
    if (el.cardWrap && !reduceMotion) {
      el.cardWrap.classList.remove('is-flipping');
      el.cardWrap.classList.add('is-flipping');
      if (flipTimer) window.clearTimeout(flipTimer);
      flipTimer = window.setTimeout(function () {
        if (el.cardWrap) el.cardWrap.classList.remove('is-flipping');
      }, MOTION.flip + 40);
    }

    if (flipped) {
      if (!state.settings.showMeaning) setConcealed(true);
      else setConcealed(false);
      if (state.settings.autoSpeak) speakWord(current, state.settings.accent);
    } else {
      setConcealed(false);
    }
  }

  function toggleMeaning() {
    if (!flipped) {
      toast('先按空格翻卡，再按 V 显隐释义');
      return;
    }
    setConcealed(!meaningConcealed);
  }

  /* ------------------------------------------------------------------ TTS */

  function loadVoices() {
    try {
      voices = window.speechSynthesis ? (window.speechSynthesis.getVoices() || []) : [];
    } catch (e) {
      voices = [];
    }
  }

  function speakWord(word, accent) {
    if (!word) return;
    if (!('speechSynthesis' in window) || typeof window.SpeechSynthesisUtterance !== 'function') {
      toast('当前浏览器不支持语音朗读');
      return;
    }
    var lang = accent === 'us' ? 'en-US' : 'en-GB';
    try {
      var u = new window.SpeechSynthesisUtterance(word);
      u.lang = lang;
      u.rate = APP.tts.rate;
      u.pitch = APP.tts.pitch;
      if (!voices.length) loadVoices();
      var voice = voices.filter(function (v) { return v.lang === lang; })[0] ||
        voices.filter(function (v) { return String(v.lang).replace('_', '-').indexOf(accent === 'us' ? 'en-US' : 'en-GB') === 0; })[0] ||
        voices.filter(function (v) { return /^en/i.test(v.lang); })[0];
      if (voice) u.voice = voice;
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(u);
    } catch (e) {
      toast('朗读失败（浏览器未提供英文语音）');
    }
  }

  /* ------------------------------------------------------------------ 设置 */

  function applyTheme() {
    var theme = state.settings.theme === 'dark' ? 'dark' : 'light';
    document.documentElement.dataset.theme = theme;
    if (el.themeIcon) el.themeIcon.dataset.icon = theme === 'dark' ? 'moon' : 'sun';
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'dark' ? '#000000' : '#f5f5f7');
    if (el.btnTheme) el.btnTheme.title = theme === 'dark' ? '切换浅色（D）' : '切换深色（D）';
  }

  function toggleTheme() {
    state.settings.theme = state.settings.theme === 'light' ? 'dark' : 'light';
    applyTheme();
    save();
  }

  function updateActiveButtons() {
    if (el.segSection) {
      Array.prototype.forEach.call(el.segSection.querySelectorAll('[data-section]'), function (b) {
        b.classList.toggle('is-active', b.dataset.section === state.settings.section);
      });
    }
    if (el.segMode) {
      Array.prototype.forEach.call(el.segMode.querySelectorAll('[data-mode]'), function (b) {
        b.classList.toggle('is-active', b.dataset.mode === state.settings.mode);
      });
    }
    if (el.segGoal) {
      Array.prototype.forEach.call(el.segGoal.querySelectorAll('[data-goal]'), function (b) {
        b.classList.toggle('is-active', Number(b.dataset.goal) === state.settings.goal);
      });
    }
    // TASK-029：预设 / 新词顺序 / 两个配额输入框与设置值同步
    var limits = ENG.quotaSettings(state, CFG);
    if (el.segPreset) {
      Array.prototype.forEach.call(el.segPreset.querySelectorAll('[data-preset]'), function (b) {
        b.classList.toggle('is-active', b.dataset.preset === limits.preset);
      });
    }
    if (el.segNewOrder) {
      Array.prototype.forEach.call(el.segNewOrder.querySelectorAll('[data-order]'), function (b) {
        b.classList.toggle('is-active', b.dataset.order === limits.newWordOrder);
      });
    }
    // 正在输入时不覆盖用户敲的内容（change 事件里再落值）
    if (el.quotaNewInput && document.activeElement !== el.quotaNewInput) {
      el.quotaNewInput.value = String(limits.dailyNewLimit);
    }
    if (el.quotaReviewInput && document.activeElement !== el.quotaReviewInput) {
      el.quotaReviewInput.value = String(limits.dailyReviewLimit);
    }
    if (el.optAutoSpeak) el.optAutoSpeak.checked = !!state.settings.autoSpeak;
    if (el.optShowMeaning) el.optShowMeaning.checked = !!state.settings.showMeaning;
  }

  function setSection(section) {
    if (locked) return;
    state.settings.section = section;
    updateActiveButtons();
    save();
    current = null;
    if (isSpell()) { spellWord = null; presentSpell(); } else presentNext();
  }

  function setMode(mode) {
    if (locked) return;
    if (mode === 'weak') {
      var pool = currentPool();
      if (pool.length < (W.weakPool.minPoolFallback || 5)) {
        toast('弱词池只有 ' + pool.length + ' 词（不足 ' + (W.weakPool.minPoolFallback || 5) + '），先随机刷几轮');
        return;
      }
    }
    state.settings.mode = mode;
    updateActiveButtons();
    save();
    current = null;
    if (isSpell()) { spellWord = null; presentSpell(); } else presentNext();
  }

  function setGoal(goal) {
    state.settings.goal = goal;
    updateActiveButtons();
    renderStats();
    save();
  }

  /* ---- TASK-029：双配额 / 预设 / 新词顺序 ---- */

  /** 过渡键 settings.goal 跟随两配额之和（经理裁定：保留过渡、不删） */
  function syncGoalWithQuotas() {
    var limits = ENG.quotaSettings(state, CFG);
    state.settings.goal = limits.dailyNewLimit + limits.dailyReviewLimit;
  }

  /**
   * 改配额：写 settings.dailyNewLimit / dailyReviewLimit（RESULT-026 终版键名）。
   * 只落设置值；当天未出部分的重排由 engine 在下一次出词时按签名变化完成，界面不碰队列。
   */
  function setQuota(kind, value) {
    var q = QUOTA[kind];
    if (!q) return;
    var v = snapQuota(kind, value);
    if (state.settings[q.key] !== v) {
      state.settings[q.key] = v;
      syncGoalWithQuotas();
      renderStats();
      save();
      // 两配额都归零时当前卡已无配额可出，立即切到空态；
      // 其余情况保持当前卡不动，下一次出词时 engine 按新签名只重排未出部分。
      var lim = ENG.quotaSettings(state, CFG);
      if (lim.dailyNewLimit + lim.dailyReviewLimit === 0) {
        current = null;
        if (isSpell()) { spellWord = null; presentSpell(); } else presentNext();
      }
    }
    updateActiveButtons();   // 输入框回显（步进到边界时也把显示夹回来）
  }

  /** 切预设：走 engine 的 setPreset(state,preset,packId,cfg)，按词包存 settings.packPresets */
  function setPreset(preset) {
    if (PRESETS.indexOf(preset) < 0) return;
    ENG.setPreset(state, preset, PACK_ID, CFG);
    updateActiveButtons();
    renderStats();
    save();
  }

  /** 新词顺序：settings.newWordOrder = frequency | random */
  function setNewOrder(order) {
    if (NEW_ORDERS.indexOf(order) < 0) return;
    state.settings.newWordOrder = order;
    updateActiveButtons();
    renderStats();
    save();
  }

  /* ------------------------------------------------------------------ 拼写模式（二期） */

  function isSpell() { return !!(state && state.ext && state.ext.ui.practice === 'spell'); }

  /** 编辑距离（Levenshtein），只用于「差 1 个字母」的宽容判定 */
  function editDistance(a, b) {
    var m = a.length, n = b.length;
    if (m === 0) return n;
    if (n === 0) return m;
    var prev = [], cur = [], i, j;
    for (j = 0; j <= n; j++) prev[j] = j;
    for (i = 1; i <= m; i++) {
      cur[0] = i;
      for (j = 1; j <= n; j++) {
        cur[j] = Math.min(
          prev[j] + 1,
          cur[j - 1] + 1,
          prev[j - 1] + (a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1)
        );
      }
      prev = cur.slice();
    }
    return prev[n];
  }

  /**
   * 待放行标记集（**不是队列**）。
   * 拼错的词由 engine 的 force 票（3–5 抽内必现）负责「何时再出现」，
   * UI 只负责「它必须被拼写、直到拼对才放行」。调度 100% 在引擎单队列里，
   * 不再自建 UI 平行队列（整合单 §一 红线）。
   */
  function pendingCount() {
    var p = state.ext.spellPending, n = 0;
    for (var k in p) if (Object.prototype.hasOwnProperty.call(p, k)) n++;
    return n;
  }

  function setSpellMsg(text, cls) {
    if (!el.spellMsg) return;
    el.spellMsg.textContent = text || '';
    el.spellMsg.className = 'spell__msg' + (cls ? ' ' + cls : '');
  }

  /** 面板上的「待放行 N 词」计数（判定后立刻刷新，不等下一次出词） */
  function renderSpellProgress() {
    if (!el.spellProgress) return;
    var pend = pendingCount();
    el.spellProgress.textContent = pend ? '待放行 ' + pend + ' 词' : '无待放行';
  }

  function renderSpellBoxes(value) {
    if (!el.spellBoxes) return;
    var target = spellWord || '';
    el.spellBoxes.textContent = '';
    for (var i = 0; i < target.length; i++) {
      var b = document.createElement('span');
      b.className = 'spell__box';
      var ch = value.charAt(i);
      b.textContent = ch ? ch : '';
      if (ch) b.classList.add(ch.toLowerCase() === target.charAt(i).toLowerCase() ? 'is-ok' : 'is-bad');
      if (i === value.length) b.classList.add('is-cursor');
      el.spellBoxes.appendChild(b);
    }
  }

  function renderSpell() {
    var meta = byWord[spellWord];
    if (!meta) return;
    if (el.spellPos) el.spellPos.textContent = posLabel(firstPos(meta.meaning)) || '释义';
    if (el.spellRank) el.spellRank.textContent = '#' + meta.rank;
    if (el.spellSection) el.spellSection.textContent = sectionShort(meta.section);
    renderSpellProgress();
    // 只给中文释义，不给英文（否则等于抄答案）
    if (el.spellMeaning) {
      el.spellMeaning.textContent = '';
      parseMeaning(meta.meaning).forEach(function (g) {
        var line = document.createElement('div');
        var badge = document.createElement('span');
        badge.className = 'pos';
        badge.textContent = posLabel(g.pos);
        line.appendChild(badge);
        line.appendChild(document.createTextNode(g.senses.join('；')));
        el.spellMeaning.appendChild(line);
      });
    }
    if (el.spellIpa) el.spellIpa.textContent = meta.uk || meta.us || '';
    if (el.spellInput) {
      el.spellInput.value = '';
      el.spellInput.disabled = false;
      el.spellInput.maxLength = Math.max(1, spellWord.length + 4);
    }
    spellNearUsed = false;
    spellBusy = false;
    setSpellMsg('', '');
    renderSpellBoxes('');
    if (el.spellInput) {
      try { el.spellInput.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
    }
  }

  /** 拼写出词：与刷卡 / 弱词专练走同一个 ENG.pickWord，同一条引擎队列 */
  function presentSpell() {
    var pool = poolForPlay();
    var word = ENG.pickWord(pool, state, CFG, Math.random, buildCtx({ avoid: spellWord }), metas);
    if (!word) {
      spellWord = null;
      showEmpty(state.settings.mode === 'weak');
      renderStats();
      return;
    }
    hideEmpty();
    spellWord = word;
    renderSpell();
    renderStats();
  }

  /** 判定后进入下一个词（仍由引擎队列决定出谁） */
  function nextSpell() {
    presentSpell();
    save();
  }

  /** 提交判定：对了放行；差 1 个字母先提示「接近了」，第二次才判错；否则直接判错 */
  function submitSpell() {
    if (!spellWord || !el.spellInput || spellBusy) return;
    var typed = String(el.spellInput.value || '').trim();
    if (!typed) {
      setSpellMsg('先输入再提交', 'is-near');
      return;
    }
    var target = spellWord;
    var ok = typed.toLowerCase() === target.toLowerCase();
    if (ok) {
      // 拼对即放行：清掉待放行标记，并按 GLM 审定口径记「认识」。
      // engine 侧「标认识」只退 force 票、不清 soft 票（§一），所以这里记一次是对的。
      var wasPending = !!state.ext.spellPending[target];
      spellBusy = true;
      delete state.ext.spellPending[target];
      markWord(target, MARKS.KNOWN, true);
      setSpellMsg(wasPending ? '拼对了 ✓ 已放行' : '拼对了 ✓', 'is-ok');
      renderSpellProgress();
      renderStats();
      save();
      var okToken = ++spellNavToken;
      window.setTimeout(function () { if (okToken === spellNavToken) nextSpell(); }, 420);
      return;
    }

    var dist = editDistance(typed.toLowerCase(), target.toLowerCase());
    if (dist === 1 && !spellNearUsed) {
      spellNearUsed = true;
      setSpellMsg('接近了 —— 只差 1 个字母，再试一次（再错就判错）', 'is-near');
      el.spellInput.select();
      renderSpellBoxes(typed);
      return;
    }

    // 判错：按 GLM 审定口径记「忘了」（进弱词池 + 引擎排 force 票 3–5 抽内必现），不自创数值。
    // 同时置「待放行」标记：该词再次被引擎抽中时必须继续拼写，直到拼对才放行。
    spellBusy = true;
    markWord(target, MARKS.UNKNOWN, true);
    state.ext.spellPending[target] = true;
    setSpellMsg('错了，正确拼写是 ' + target + ' —— 它会再出现，拼对才放行', 'is-bad');
    renderSpellProgress();
    if (el.spellInput) el.spellInput.disabled = true;
    renderSpellBoxes(typed);
    renderStats();
    save();
    var badToken = ++spellNavToken;
    window.setTimeout(function () { if (badToken === spellNavToken) nextSpell(); }, 1400);
  }

  /** 切换练习方式：card（刷卡）/ spell（拼写） */
  function applyPractice(p) {
    var mode = p === 'spell' ? 'spell' : 'card';
    state.ext.ui.practice = mode;
    if (el.app) el.app.dataset.practice = mode;
    if (el.segPractice) {
      Array.prototype.forEach.call(el.segPractice.querySelectorAll('[data-practice]'), function (b) {
        b.classList.toggle('is-active', b.dataset.practice === mode);
      });
    }
    if (el.spell) el.spell.hidden = mode !== 'spell';
    if (mode === 'spell') {
      hideEmpty();
      presentSpell();
    } else {
      spellWord = null;
      presentNext();
    }
    save();
  }

  /* ------------------------------------------------------------------ 统计（二期） */

  function dayKeyOffset(offset) {
    var d = new Date();
    d.setDate(d.getDate() + offset);
    return ENG.todayKey(d);
  }

  /** 热力图档位：按「当日完成量 / 每日目标」分 5 档（0 档 = 无记录） */
  function heatLevel(draws, goal) {
    if (!draws || draws <= 0) return 0;
    var r = draws / (goal || 120);
    if (r >= 1) return 4;
    if (r >= 0.5) return 3;
    if (r >= 0.25) return 2;
    return 1;
  }

  function sectionStats() {
    var out = {};
    words.forEach(function (w) {
      var sec = w.section;
      var o = out[sec] || (out[sec] = { total: 0, touched: 0, known: 0 });
      o.total++;
      var r = state.words[w.word];
      if (!r || r.m === MARKS.UNSEEN) return;
      o.touched++;
      if (r.m === MARKS.KNOWN) o.known++;
    });
    return out;
  }

  function leechTop(limit) {
    var e = state.ext.leech;
    var arr = [];
    for (var w in e) {
      if (!Object.prototype.hasOwnProperty.call(e, w)) continue;
      if (!byWord[w] || e[w] < LEECH_MIN) continue;
      arr.push({ word: w, n: e[w] });
    }
    arr.sort(function (a, b) { return b.n - a.n || (a.word < b.word ? -1 : 1); });
    return arr.slice(0, limit);
  }

  function el2(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function renderStatsDlg() {
    if (!el.statsBody) return;
    var body = el.statsBody;
    body.textContent = '';
    var goal = state.settings.goal;
    var e = state.ext;

    // 打卡天数：有完成量的自然日；连续打卡 = 一直数到昨天/今天
    var days = Object.keys(state.daily).filter(function (k) {
      return state.daily[k] && state.daily[k].draws > 0;
    });
    var streak = 0;
    for (var i = 0; i < 3650; i++) {
      var k = dayKeyOffset(-i);
      var d = state.daily[k];
      if (d && d.draws > 0) streak++;
      else if (i === 0) continue;      // 今天还没刷不算断
      else break;
    }
    var nowStats = ENG.computeStats(state, words.length, todayKey(), goal);
    var weakNow = nowStats.weakPool;

    var grid = el2('div', 'st__grid');
    [
      ['打卡天数', String(days.length), '有完成量的自然日'],
      ['连续打卡', String(streak), '天'],
      ['最高连对', String(e.maxCombo), '当前 ' + e.combo],
      ['弱词池', String(weakNow), '顽固词 ' + leechTop(999).length]
    ].forEach(function (it) {
      var c = el2('div', 'st__card');
      c.appendChild(el2('div', 'st__label', it[0]));
      c.appendChild(el2('div', 'st__value', it[1]));
      c.appendChild(el2('div', 'st__sub', it[2]));
      grid.appendChild(c);
    });
    body.appendChild(grid);

    // 今日构成：新词 / 复习词**直接读 engine 的 day.newWords / reviewWords**，
    // 界面不自己另数（§一 复现计数口径）。
    var b0 = el2('div', 'st__block');
    b0.appendChild(el2('h3', 'st__title', '今日构成'));
    b0.appendChild(el2('p', 'st__hint', '新词 / 复习词由引擎按「本次标记前是否新词」判定，界面不另行计数'));
    var row0 = el2('div', 'st__row');
    row0.appendChild(el2('span', null, '今日'));
    var track0 = el2('div', 'st__track');
    var fill0 = el2('div', 'st__fill');
    var todayTotal = Math.max(1, nowStats.today.newWords + nowStats.today.reviewWords);
    fill0.style.transform = 'scaleX(' + (nowStats.today.newWords / todayTotal).toFixed(4) + ')';
    track0.appendChild(fill0);
    row0.appendChild(track0);
    row0.appendChild(el2('b', null, '新词 ' + nowStats.today.newWords + ' · 复习 ' + nowStats.today.reviewWords));
    b0.appendChild(row0);
    body.appendChild(b0);

    // 近 5 天每日完成量
    var b1 = el2('div', 'st__block');
    b1.appendChild(el2('h3', 'st__title', '近 5 天每日完成量'));
    var bars = el2('div', 'st__bars');
    var maxDraws = 1;
    var five = [];
    for (var j = 4; j >= 0; j--) {
      var kk = dayKeyOffset(-j);
      var dd = state.daily[kk];
      var n = dd ? dd.draws : 0;
      five.push({ key: kk, n: n });
      if (n > maxDraws) maxDraws = n;
    }
    five.forEach(function (it) {
      var bar = el2('div', 'st__bar' + (it.n === 0 ? ' is-zero' : ''));
      var fill = document.createElement('i');
      fill.style.height = Math.max(2, Math.round(it.n / maxDraws * 72)) + 'px';
      bar.appendChild(fill);
      bar.appendChild(el2('b', null, String(it.n)));
      bar.appendChild(el2('span', null, it.key.slice(5)));
      bars.appendChild(bar);
    });
    b1.appendChild(bars);
    body.appendChild(b1);

    // 14 天热力图
    var b2 = el2('div', 'st__block');
    b2.appendChild(el2('h3', 'st__title', '近 14 天活动热力图'));
    b2.appendChild(el2('p', 'st__hint',
      '档位按「当日完成量 ÷ 每日目标 ' + goal + '」：0=无记录，1=有但不足 25%，2=25–50%，3=50–100%，4=≥100%'));
    var heat = el2('div', 'st__heat');
    for (var h = 13; h >= 0; h--) {
      var hk = dayKeyOffset(-h);
      var hd = state.daily[hk];
      var draws = hd ? hd.draws : 0;
      var cell = el2('div', 'st__cell');
      cell.dataset.level = String(heatLevel(draws, goal));
      cell.dataset.day = hk;
      cell.dataset.draws = String(draws);
      cell.title = hk + ' · ' + draws + ' 词';
      heat.appendChild(cell);
    }
    b2.appendChild(heat);
    var lg = el2('div', 'st__legend');
    lg.appendChild(el2('span', null, '少'));
    for (var lv = 0; lv <= 4; lv++) {
      var li = document.createElement('i');
      li.dataset.level = String(lv);
      lg.appendChild(li);
    }
    lg.appendChild(el2('span', null, '多'));
    b2.appendChild(lg);
    body.appendChild(b2);

    // 分板块掌握率
    var b3 = el2('div', 'st__block');
    b3.appendChild(el2('h3', 'st__title', '分板块掌握率'));
    b3.appendChild(el2('p', 'st__hint', '掌握率 = 该板块「认识」词数 ÷ 已学词数（与全站掌握率同口径）'));
    var ss = sectionStats();
    ['高频词', '中频词'].forEach(function (sec) {
      var o = ss[sec] || { total: 0, touched: 0, known: 0 };
      var rate = o.touched ? o.known / o.touched : 0;
      var row = el2('div', 'st__row');
      row.appendChild(el2('span', null, sec + '（' + o.total + '）'));
      var track = el2('div', 'st__track');
      var fill = el2('div', 'st__fill');
      fill.style.transform = 'scaleX(' + rate.toFixed(4) + ')';
      track.appendChild(fill);
      row.appendChild(track);
      row.appendChild(el2('b', null, (o.touched ? Math.round(rate * 100) + '%' : '--') +
        ' · ' + o.known + '/' + o.touched));
      b3.appendChild(row);
    });
    body.appendChild(b3);

    // 弱词数量变化
    var b4 = el2('div', 'st__block');
    b4.appendChild(el2('h3', 'st__title', '弱词数量变化（近 5 天）'));
    b4.appendChild(el2('p', 'st__hint', '快照自二期起记录；一期及更早的日期没有记录，显示「—」'));
    for (var q = 4; q >= 0; q--) {
      var qk = dayKeyOffset(-q);
      var has = Object.prototype.hasOwnProperty.call(e.dailyWeak, qk);
      var val = has ? e.dailyWeak[qk] : null;
      var row2 = el2('div', 'st__row');
      row2.appendChild(el2('span', null, qk.slice(5)));
      var track2 = el2('div', 'st__track');
      var fill2 = el2('div', 'st__fill');
      var maxWeak = Math.max(1, weakNow);
      fill2.style.transform = 'scaleX(' + (has ? Math.min(1, val / maxWeak).toFixed(4) : 0) + ')';
      track2.appendChild(fill2);
      row2.appendChild(track2);
      row2.appendChild(el2('b', null, has ? String(val) : '—'));
      b4.appendChild(row2);
    }
    body.appendChild(b4);

    // 顽固词榜
    var b5 = el2('div', 'st__block');
    b5.appendChild(el2('h3', 'st__title', '顽固词榜 Top 10（累计判错 ≥' + LEECH_MIN + '）'));
    var top = leechTop(10);
    if (!top.length) {
      b5.appendChild(el2('p', 'st__empty', '还没有顽固词。累计判错满 ' + LEECH_MIN + ' 次的词会出现在这里。'));
    } else {
      var ul = el2('ul', 'st__leech');
      top.forEach(function (it, idx) {
        var li = document.createElement('li');
        li.appendChild(el2('span', 'st__no', String(idx + 1)));
        li.appendChild(el2('span', 'st__w', it.word));
        li.appendChild(el2('span', 'st__m', '判错 ' + it.n + ' 次'));
        ul.appendChild(li);
      });
      b5.appendChild(ul);
    }
    body.appendChild(b5);
  }

  /* ------------------------------------------------------------------ 弱词导出（二期） */

  /** 与站内「弱词专练」同一口径：ENG.buildPool(mode='weak') + 当前板块 */
  function weakExportList() {
    var settings = Object.assign({}, state.settings, { mode: 'weak' });
    var pool = ENG.buildPool(allWords, sectionOf, state, settings, CFG);
    var leech = state.ext.leech;
    var rows = pool.map(function (w) {
      var meta = byWord[w];
      var rec = ENG.recOf(state, w, false);
      var n = leech[w] || 0;
      return {
        word: w,
        ipa: meta.uk || meta.us || '',
        meaning: String(meta.meaning || '').replace(/\|/g, ' / '),
        mark: CFG.MARK_KEY[rec.m] || '新词',
        leech: n,
        isLeech: n >= LEECH_MIN,
        rank: meta.rank,
        section: meta.section
      };
    });
    // 顽固词置顶（组内按判错次数降序，再按 rank）
    rows.sort(function (a, b) {
      if (a.isLeech !== b.isLeech) return a.isLeech ? -1 : 1;
      if (a.isLeech && b.leech !== a.leech) return b.leech - a.leech;
      return a.rank - b.rank;
    });
    return rows;
  }

  function flat(s) { return String(s == null ? '' : s).replace(/[\t\r\n]+/g, ' ').trim(); }

  function buildExport(fmt) {
    var rows = weakExportList();
    var leechRows = rows.filter(function (r) { return r.isLeech; });
    var otherRows = rows.filter(function (r) { return !r.isLeech; });
    var lines = [];

    if (fmt === 'tsv') {
      // Anki 惯例：# 开头行被忽略；#separator / #columns / #tags column 为 2.1.54+ 文件头
      lines.push('#separator:Tab');
      lines.push('#columns:单词\t音标\t释义\t标记\t标签');
      lines.push('#tags column:5');
      rows.forEach(function (r) {
        var tags = 'cet4 ' + (r.isLeech ? 'leech ' : '') + (r.section === '高频词' ? 'high' : 'mid');
        lines.push([flat(r.word), flat(r.ipa), flat(r.meaning), flat(r.mark), tags].join('\t'));
      });
    } else if (fmt === 'csv') {
      lines.push('单词,音标,释义,标记,顽固词,累计判错,板块,rank');
      rows.forEach(function (r) {
        lines.push([r.word, r.ipa, r.meaning, r.mark, r.isLeech ? '是' : '否', r.leech, r.section, r.rank]
          .map(function (c) {
            var v = flat(c).replace(/"/g, '""');
            return /[",]/.test(v) ? '"' + v + '"' : v;
          }).join(','));
      });
    } else {
      lines.push('CET-4 弱词导出 ' + todayKey() + ' · 共 ' + rows.length + ' 词（顽固词 ' + leechRows.length + '）');
      lines.push('');
      lines.push('== 顽固词（累计判错 ≥' + LEECH_MIN + '）==');
      if (!leechRows.length) lines.push('（无）');
      leechRows.forEach(function (r) {
        lines.push(r.word + '\t' + r.ipa + '\t' + r.meaning + '\t' + r.mark + '\t判错 ' + r.leech + ' 次');
      });
      lines.push('');
      lines.push('== 其他弱词 ==');
      if (!otherRows.length) lines.push('（无）');
      otherRows.forEach(function (r) {
        lines.push(r.word + '\t' + r.ipa + '\t' + r.meaning + '\t' + r.mark);
      });
    }
    return { text: lines.join('\n') + '\n', count: rows.length, leech: leechRows.length };
  }

  function download(filename, text, mime) {
    var blob = new Blob([text], { type: mime + ';charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
  }

  function doExport(fmt) {
    var out = buildExport(fmt);
    if (!out.count) {
      toast('当前没有弱词可导出');
      return;
    }
    var ext = fmt === 'tsv' ? 'tsv' : fmt;
    var name = 'cet4-weak-' + todayKey() + '.' + ext;
    var mime = fmt === 'csv' ? 'text/csv' : 'text/plain';
    // CSV 加 BOM，Excel 打开中文不乱码；TSV 不加（Anki 要求纯 UTF-8）
    var text = fmt === 'csv' ? '\ufeff' + out.text : out.text;
    download(name, text, mime);
    toast('已导出 ' + out.count + ' 词（顽固词 ' + out.leech + '）→ ' + name);
  }

  /* ---------------------------------------------------------------- 手机端收纳（TASK-017） */

  /**
   * 手机端断点：与 css/app.css 的 @media (max-width: 720px) 同源。
   * 只在手机端把面板变成「点顶部按键才展开」的抽屉；电脑端面板、倒计时徽章一律原样不动。
   */
  var SHEET_QUERY = '(max-width: 720px)';
  function isPhone() {
    try { return window.matchMedia(SHEET_QUERY).matches; } catch (e) { return false; }
  }

  function sheetMode() { return (el.app && el.app.dataset.sheet) || ''; }

  function closeSheet() {
    if (el.app && el.app.dataset.sheet) delete el.app.dataset.sheet;
    syncDock();
  }

  /** mode: 'stats'（统计键）/ 'settings'（设置键） */
  function openSheet(mode) {
    if (!el.app || !el.panel || !isPhone()) return false;
    el.app.dataset.sheet = mode;
    if (el.sheetTitle) el.sheetTitle.textContent = mode === 'settings' ? '设置' : '统计';
    // 展开前刷新一次：统计数字与设置选中态都按当下存档渲染
    updateActiveButtons();
    renderStats();
    el.panel.scrollTop = 0;
    syncDock();
    return true;
  }

  /* ---------------------------------------------------------------- 顶部快捷栏激活态（TASK-020） */

  /**
   * 胶囊坞按键的激活态同步：统计 / 设置抽屉展开，或统计 / 导出 / 说明弹层打开时，
   * 对应键加 .is-active（CSS 负责高亮）并同步 aria-pressed。
   * 只同步状态，不改任何既有行为；电脑端与手机端同一套逻辑。
   */
  function setDockActive(btn, on) {
    if (!btn) return;
    btn.classList.toggle('is-active', !!on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  }

  function syncDock() {
    if (!el.app) return;
    var mode = sheetMode();
    setDockActive(el.btnStats, mode === 'stats' || !!(el.statsDlg && el.statsDlg.open));
    setDockActive(el.btnSettings, mode === 'settings');
    setDockActive(el.btnExport, !!(el.exportDlg && el.exportDlg.open));
    setDockActive(el.btnHelp, !!(el.helpDlg && el.helpDlg.open));
  }

  /** 统计键：手机端展开统计抽屉；电脑端维持二期统计弹层（行为不变） */
  function onStatsKey() {
    if (openSheet('stats')) return;
    renderStatsDlg();
    if (el.statsDlg && !el.statsDlg.open) el.statsDlg.showModal();
    syncDock();
  }

  function openExportDlg() {
    if (!el.exportDlg) return;
    var rows = weakExportList();
    var leechN = rows.filter(function (r) { return r.isLeech; }).length;
    if (el.expLead) {
      el.expLead.textContent = '当前板块「' + (state.settings.section === 'all' ? '混合' : state.settings.section) +
        '」· 弱词 ' + rows.length + ' 个（其中顽固词 ' + leechN + ' 个）· 与站内「弱词专练」同一口径';
    }
    if (el.expPreview) el.expPreview.value = buildExport('txt').text.split('\n').slice(0, 8).join('\n');
    if (!el.exportDlg.open) el.exportDlg.showModal();
    syncDock();
  }

  /* ------------------------------------------------------------------ 绑定 */

  function bindEvents() {
    // 主题 / 帮助
    if (el.btnTheme) el.btnTheme.addEventListener('click', toggleTheme);
    if (el.btnHelp) {
      el.btnHelp.addEventListener('click', function () {
        if (el.helpDlg && !el.helpDlg.open) el.helpDlg.showModal();
        syncDock();
      });
    }
    // TASK-020：三个弹层关闭时把胶囊坞按键的激活态撤掉（<dialog> 自带 close 事件）
    [el.statsDlg, el.exportDlg, el.helpDlg].forEach(function (dlg) {
      if (dlg) dlg.addEventListener('close', syncDock);
    });

    // 卡片点击翻面
    if (el.faceFront) {
      el.faceFront.addEventListener('click', function (e) {
        if (e.target.closest('button')) return;
        if (!flipped) flipCard(true);
      });
    }
    if (el.faceBack) {
      el.faceBack.addEventListener('click', function (e) {
        if (e.target.closest('button')) return;
        if (meaningConcealed) { setConcealed(false); return; }
        flipCard(false);
      });
    }
    if (el.revealBtn) {
      el.revealBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        setConcealed(false);
      });
    }

    // 朗读
    if (el.speakTop) {
      el.speakTop.addEventListener('click', function (e) {
        e.stopPropagation();
        speakWord(current, 'uk');
      });
    }
    if (el.ipaRow) {
      el.ipaRow.addEventListener('click', function (e) {
        var btn = e.target.closest('[data-accent]');
        if (!btn) return;
        e.stopPropagation();
        speakWord(current, btn.dataset.accent);
      });
    }

    // 三档标记
    Array.prototype.forEach.call(document.querySelectorAll('[data-mark]'), function (btn) {
      btn.addEventListener('click', function () {
        doMark(Number(btn.dataset.mark));
      });
    });

    // 撤销 / 空池动作
    if (el.btnBack) el.btnBack.addEventListener('click', goBack);
    if (el.btnBackSpell) el.btnBackSpell.addEventListener('click', goBack);
    if (el.emptyAction) {
      el.emptyAction.addEventListener('click', function () {
        if (state.settings.mode === 'weak') setMode('random');
        else setSection('all');
      });
    }

    // ── 二期：练习方式 / 拼写 / 统计 / 导出 ──
    if (el.segPractice) {
      el.segPractice.addEventListener('click', function (e) {
        var btn = e.target.closest('[data-practice]');
        if (btn) applyPractice(btn.dataset.practice);
      });
    }
    if (el.spellInput) {
      el.spellInput.addEventListener('input', function () {
        renderSpellBoxes(el.spellInput.value);
      });
      el.spellInput.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          submitSpell();
        }
      });
    }
    if (el.spellSubmit) el.spellSubmit.addEventListener('click', submitSpell);

    if (el.btnStats) el.btnStats.addEventListener('click', onStatsKey);
    if (el.btnSettings) {
      el.btnSettings.addEventListener('click', function () { openSheet('settings'); });
    }
    if (el.btnSheetClose) el.btnSheetClose.addEventListener('click', closeSheet);
    if (el.btnMoreStats) {
      el.btnMoreStats.addEventListener('click', function () {
        // 手机端「更多统计」：收起抽屉后打开二期细化统计弹层（保住原有功能入口）
        closeSheet();
        renderStatsDlg();
        if (el.statsDlg && !el.statsDlg.open) el.statsDlg.showModal();
        syncDock();
      });
    }
    if (el.btnExport) el.btnExport.addEventListener('click', openExportDlg);
    if (el.exportDlg) {
      el.exportDlg.addEventListener('click', function (e) {
        var btn = e.target.closest('[data-fmt]');
        if (btn) doExport(btn.dataset.fmt);
      });
    }

    // 板块 / 模式 / 目标
    if (el.segSection) {
      el.segSection.addEventListener('click', function (e) {
        var btn = e.target.closest('[data-section]');
        if (btn) setSection(btn.dataset.section);
      });
    }
    if (el.segMode) {
      el.segMode.addEventListener('click', function (e) {
        var btn = e.target.closest('[data-mode]');
        if (btn) setMode(btn.dataset.mode);
      });
    }
    if (el.segGoal) {
      el.segGoal.addEventListener('click', function (e) {
        var btn = e.target.closest('[data-goal]');
        if (btn) setGoal(Number(btn.dataset.goal));
      });
    }

    // TASK-029：双配额步进器 / 输入框、预设分段、新词顺序分段
    if (el.quotaNewDec) {
      el.quotaNewDec.addEventListener('click', function () {
        setQuota('new', state.settings.dailyNewLimit - QUOTA.new.step);
      });
    }
    if (el.quotaNewInc) {
      el.quotaNewInc.addEventListener('click', function () {
        setQuota('new', state.settings.dailyNewLimit + QUOTA.new.step);
      });
    }
    if (el.quotaReviewDec) {
      el.quotaReviewDec.addEventListener('click', function () {
        setQuota('review', state.settings.dailyReviewLimit - QUOTA.review.step);
      });
    }
    if (el.quotaReviewInc) {
      el.quotaReviewInc.addEventListener('click', function () {
        setQuota('review', state.settings.dailyReviewLimit + QUOTA.review.step);
      });
    }
    if (el.quotaNewInput) {
      el.quotaNewInput.addEventListener('change', function () {
        setQuota('new', el.quotaNewInput.value);
      });
    }
    if (el.quotaReviewInput) {
      el.quotaReviewInput.addEventListener('change', function () {
        setQuota('review', el.quotaReviewInput.value);
      });
    }
    if (el.segPreset) {
      el.segPreset.addEventListener('click', function (e) {
        var btn = e.target.closest('[data-preset]');
        if (btn) setPreset(btn.dataset.preset);
      });
    }
    if (el.segNewOrder) {
      el.segNewOrder.addEventListener('click', function (e) {
        var btn = e.target.closest('[data-order]');
        if (btn) setNewOrder(btn.dataset.order);
      });
    }

    // 开关
    if (el.optAutoSpeak) {
      el.optAutoSpeak.addEventListener('change', function () {
        state.settings.autoSpeak = el.optAutoSpeak.checked;
        save();
      });
    }
    if (el.optShowMeaning) {
      el.optShowMeaning.addEventListener('change', function () {
        state.settings.showMeaning = el.optShowMeaning.checked;
        if (flipped) setConcealed(!state.settings.showMeaning);
        save();
      });
    }

    // 清空进度（两次确认）
    if (el.btnReset) {
      el.btnReset.addEventListener('click', function () {
        if (!window.confirm('清空全部学习进度？标记、今日统计、设置都会删除，且无法恢复。')) return;
        if (!window.confirm('再确认一次：真的要清空 1616 词的进度吗？')) return;
        suppressSave = true;
        if (saveTimer) window.clearTimeout(saveTimer);
        try {
          window.localStorage.removeItem(storageKey);
          window.localStorage.removeItem(backupKey);
        } catch (e) { /* ignore */ }
        window.location.reload();
      });
    }

    // 键盘快捷键
    document.addEventListener('keydown', function (e) {
      var tag = (e.target && e.target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      // TASK-017：手机端抽屉展开时不吃背词快捷键（等同弹层），Esc 收起
      if (sheetMode()) {
        if (e.key === 'Escape') { e.preventDefault(); closeSheet(); }
        return;
      }
      if (el.helpDlg && el.helpDlg.open) return;
      if (el.statsDlg && el.statsDlg.open) return;
      if (el.exportDlg && el.exportDlg.open) return;

      var key = e.key;
      // 拼写模式：字母/数字/方向键都归输入框，只有与拼写无关的全局键保留
      if (isSpell() && !/^[tepdh?]$/i.test(key)) return;
      if (key === ' ' || e.code === 'Space') {
        e.preventDefault();
        if (isSpell()) return;      // 拼写模式下空格是输入字符，不翻卡
        flipCard();
        return;
      }
      if (key === '1' || key === '2' || key === '3') {
        e.preventDefault();
        doMark(Number(key));
        return;
      }
      if (key === 'ArrowRight' || key === 'n' || key === 'N') {
        e.preventDefault();
        skip();
        return;
      }
      if (key === 'ArrowLeft' || key === 'z' || key === 'Z') {
        e.preventDefault();
        goBack();
        return;
      }
      if (key === 's' || key === 'S') {
        e.preventDefault();
        speakWord(current, 'uk');
        return;
      }
      if (key === 'u' || key === 'U') {
        e.preventDefault();
        speakWord(current, 'uk');
        return;
      }
      if (key === 'm' || key === 'M') {
        e.preventDefault();
        speakWord(current, 'us');
        return;
      }
      if (key === 'v' || key === 'V') {
        e.preventDefault();
        toggleMeaning();
        return;
      }
      if (key === 'w' || key === 'W') {
        e.preventDefault();
        setMode(state.settings.mode === 'weak' ? 'random' : 'weak');
        return;
      }
      if (key === 'd' || key === 'D') {
        e.preventDefault();
        toggleTheme();
        return;
      }
      if (key === 't' || key === 'T') {
        e.preventDefault();
        onStatsKey();
        return;
      }
      if (key === 'e' || key === 'E') {
        e.preventDefault();
        openExportDlg();
        return;
      }
      if (key === 'p' || key === 'P') {
        e.preventDefault();
        applyPractice(isSpell() ? 'card' : 'spell');
        return;
      }
      if (key === '?' || key === 'h' || key === 'H') {
        e.preventDefault();
        if (el.helpDlg && !el.helpDlg.open) el.helpDlg.showModal();
        return;
      }
      if (key === 'Escape') {
        if (flipped) flipCard(false);
        return;
      }
    });

    window.addEventListener('beforeunload', saveNow);
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) saveNow();
    });
    window.addEventListener('pagehide', saveNow);

    // TASK-017：视口离开手机断点（转回电脑端）时收起抽屉，避免残留全屏遮罩
    try {
      var phoneMq = window.matchMedia(SHEET_QUERY);
      var onPhoneChange = function (ev) { if (!ev.matches) closeSheet(); };
      if (phoneMq.addEventListener) phoneMq.addEventListener('change', onPhoneChange);
      else if (phoneMq.addListener) phoneMq.addListener(onPhoneChange);
    } catch (e) { /* ignore */ }
  }

  /* ------------------------------------------------------------------ 启动 */

  function boot() {
    loadState();
    applyTheme();
    updateActiveButtons();

    if (el.dlgKey) el.dlgKey.textContent = storageKey;
    if (corruptGuard) {
      toast('存档异常（' + corruptReason + '）：原串已备份到 ' + backupKey + '，本次未覆盖原档');
    }

    if (el.brandSub) {
      el.brandSub.textContent = words.length + ' 词 · 高频 ' + (sectionCounts['高频词'] || 0) +
        ' / 中频 ' + (sectionCounts['中频词'] || 0);
    }
    if (el.dataStamp) {
      var stamp = DATA.meta && DATA.meta.generatedAt ? String(DATA.meta.generatedAt).slice(0, 10) : '—';
      el.dataStamp.textContent = '词库 ' + stamp + ' · 音标 ' + (DATA.meta && DATA.meta.ipaCoverage || '—') + '/' + words.length;
    }

    if ('speechSynthesis' in window) {
      loadVoices();
      try { window.speechSynthesis.onvoiceschanged = loadVoices; } catch (e) { /* ignore */ }
    }

    bindEvents();
    renderCountdown();
    renderStats();
    // 二期：按存档里的练习方式启动（刷卡 / 拼写）
    if (isSpell()) {
      if (el.app) el.app.dataset.practice = 'spell';
      if (el.spell) el.spell.hidden = false;
      if (el.segPractice) {
        Array.prototype.forEach.call(el.segPractice.querySelectorAll('[data-practice]'), function (b) {
          b.classList.toggle('is-active', b.dataset.practice === 'spell');
        });
      }
      presentSpell();
    } else {
      presentNext();
    }

    window.setInterval(function () {
      renderCountdown();
      renderStats();
    }, 30000);

    // 迁移/首次建档后立刻落盘一次：让「已升到 v2」在 localStorage 里马上可核对。
    // 已是 v2 的存档不重复写（避免多标签页互相覆盖）。
    if (needsPersist) saveNow();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
