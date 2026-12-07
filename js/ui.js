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
    dailyPlan: $('dailyPlan'),
    segSection: $('segSection'),
    segMode: $('segMode'),
    segGoal: $('segGoal'),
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
    btnUndo: $('btnUndo'),
    btnReset: $('btnReset'),
    toast: $('toast'),
    dataStamp: $('dataStamp'),
    brandSub: $('brandSub')
  };

  /* ------------------------------------------------------------------ 状态 */

  var state;
  var current = null;
  var flipped = false;
  var meaningConcealed = false;
  var locked = false;
  var lastAction = Date.now();
  var saveTimer = null;
  var toastTimer = null;
  var suppressSave = false;   // 清空进度后要防止卸载钩子把旧状态写回去
  var voices = [];
  var storageWarned = false;
  var currentPoolCache = [];

  function loadState() {
    var raw = null;
    try {
      var txt = window.localStorage.getItem(APP.storageKey);
      if (txt) raw = JSON.parse(txt);
    } catch (e) {
      raw = null;
    }
    state = ENG.normalizeState(raw, Date.now(), CFG);

    // 设置兜底
    var s = state.settings;
    if (s.theme !== 'light' && s.theme !== 'dark') s.theme = 'light';
    var validSection = APP.sections.some(function (x) { return x.id === s.section; });
    if (!validSection) s.section = 'all';
    if (s.mode !== 'weak' && s.mode !== 'random') s.mode = 'random';
    s.goal = [60, 120, 200].indexOf(Number(s.goal)) >= 0 ? Number(s.goal) : APP.dailyGoal;
    s.showMeaning = s.showMeaning !== false;
    s.autoSpeak = s.autoSpeak === true;
  }

  function saveNow() {
    if (!state || suppressSave) return;
    try {
      var out = Object.assign({}, state);
      out.undo = [];
      out.updatedAt = Date.now();
      window.localStorage.setItem(APP.storageKey, JSON.stringify(out));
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

  function currentPool() {
    return ENG.buildPool(allWords, sectionOf, state, state.settings, CFG);
  }

  function buildCtx(extra) {
    var d = state.daily[todayKey()];
    var dp = ENG.dailyPlan(state, CFG);
    var reviewOver = !!(dp.plan && d && d.reviewWords > dp.plan.reviewCap);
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

    if (el.ring) el.ring.style.setProperty('--p', (ratio * 100).toFixed(2));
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

    currentPoolCache = currentPool();
    if (el.poolSize) el.poolSize.textContent = currentPoolCache.length;

    var dp = ENG.dailyPlan(state, CFG);
    if (el.dailyPlan) {
      el.dailyPlan.textContent = dp.plan
        ? 'D' + dp.info.dayIndex + ' · 新词 ' + dp.plan.newWords + ' · 复习 ≤' + dp.plan.reviewCap
        : '—';
    }
    return s;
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
    if (el.flip) el.flip.classList.remove('is-flipped');
    setConcealed(false);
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

    if (el.cardWrap) {
      el.cardWrap.classList.remove('is-leaving');
      el.cardWrap.classList.remove('is-entering');
      void el.cardWrap.offsetWidth;
      el.cardWrap.classList.add('is-entering');
      window.setTimeout(function () { if (el.cardWrap) el.cardWrap.classList.remove('is-entering'); }, 340);
    }
  }

  function showEmpty(isWeak) {
    if (el.cardWrap) el.cardWrap.hidden = true;
    if (el.actions) el.actions.hidden = true;
    if (el.chips) el.chips.hidden = true;
    if (el.empty) el.empty.hidden = false;
    if (el.emptyTitle) el.emptyTitle.textContent = isWeak ? '弱词池不足' : '这个板块没有可抽的词';
    if (el.emptyText) {
      el.emptyText.textContent = isWeak
        ? '弱词池里不到 5 个词（忘了立即入池；模糊要连续 2 次才入池）。先切回随机模式刷几轮，弱词会自动积累。'
        : '该板块当前没有可用词，请切换板块。';
    }
    if (el.emptyAction) el.emptyAction.textContent = isWeak ? '切回随机模式' : '切到混合板块';
  }

  function hideEmpty() {
    if (el.cardWrap) el.cardWrap.hidden = false;
    if (el.actions) el.actions.hidden = false;
    if (el.chips) el.chips.hidden = false;
    if (el.empty) el.empty.hidden = true;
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
      showEmpty(state.settings.mode === 'weak');
      renderStats();
      return;
    }

    hideEmpty();
    current = word;
    renderCard(word);
    renderStats();
    locked = false;
  }

  function advance(delay) {
    if (el.cardWrap) el.cardWrap.classList.add('is-leaving');
    window.setTimeout(function () {
      presentNext();
    }, delay == null ? 150 : delay);
  }

  /* ------------------------------------------------------------------ 操作 */

  function doMark(mark) {
    if (locked || !current) return;
    locked = true;

    var dayKey = todayKey();
    var day = state.daily[dayKey];
    var now = Date.now();
    var delta = Math.min(180000, Math.max(0, now - lastAction));
    if (!day) {
      day = state.daily[dayKey] = ENG.emptyDay();
    }
    day.ms = (day.ms || 0) + delta;
    lastAction = now;

    ENG.applyMark(state, current, mark, CFG, Math.random, buildCtx());
    renderStats();
    save();
    advance(155);
  }

  function skip() {
    if (locked || !current) return;
    locked = true;
    advance(120);
  }

  function undo() {
    if (locked) return;
    var e = ENG.undoLast(state);
    if (!e) {
      toast('没有可撤销的标记');
      return;
    }
    current = e.w;
    hideEmpty();
    renderCard(e.w);
    renderStats();
    save();
    toast('已撤销「' + e.w + '」的上一次标记');
  }

  function flipCard(force) {
    if (!current) return;
    var next = force == null ? !flipped : !!force;
    if (next === flipped) return;
    flipped = next;
    if (el.flip) el.flip.classList.toggle('is-flipped', flipped);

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
    if (el.themeIcon) el.themeIcon.textContent = theme === 'dark' ? '☾' : '☀';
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
    if (el.optAutoSpeak) el.optAutoSpeak.checked = !!state.settings.autoSpeak;
    if (el.optShowMeaning) el.optShowMeaning.checked = !!state.settings.showMeaning;
  }

  function setSection(section) {
    if (locked) return;
    state.settings.section = section;
    updateActiveButtons();
    save();
    current = null;
    presentNext();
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
    presentNext();
  }

  function setGoal(goal) {
    state.settings.goal = goal;
    updateActiveButtons();
    renderStats();
    save();
  }

  /* ------------------------------------------------------------------ 绑定 */

  function bindEvents() {
    // 主题 / 帮助
    if (el.btnTheme) el.btnTheme.addEventListener('click', toggleTheme);
    if (el.btnHelp) {
      el.btnHelp.addEventListener('click', function () {
        if (el.helpDlg && !el.helpDlg.open) el.helpDlg.showModal();
      });
    }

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
    if (el.btnUndo) el.btnUndo.addEventListener('click', undo);
    if (el.emptyAction) {
      el.emptyAction.addEventListener('click', function () {
        if (state.settings.mode === 'weak') setMode('random');
        else setSection('all');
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
        try { window.localStorage.removeItem(APP.storageKey); } catch (e) { /* ignore */ }
        window.location.reload();
      });
    }

    // 键盘快捷键
    document.addEventListener('keydown', function (e) {
      var tag = (e.target && e.target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (el.helpDlg && el.helpDlg.open) return;

      var key = e.key;
      if (key === ' ' || e.code === 'Space') {
        e.preventDefault();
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
        undo();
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
  }

  /* ------------------------------------------------------------------ 启动 */

  function boot() {
    loadState();
    applyTheme();
    updateActiveButtons();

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
    presentNext();

    window.setInterval(function () {
      renderCountdown();
      renderStats();
    }, 30000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
