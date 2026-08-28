/**
 * SNP Viewer 应用逻辑
 * - 文件读取（input + 拖拽）
 * - Touchstone 解析、错误/警告展示
 * - 摘要显示（端口数、频点数、频率范围、参考电阻、格式）
 * - S 参数曲线 / 混合模式曲线 / 去嵌
 * - 差分对配置表单（不配置的差分对不显示）
 * - 曲线显隐（默认仅第 1 端口，可选全部）
 * - 频点精准定位（输入频点 → 标记线 + 读数）
 * - CSV 导出、PNG 导出
 */
(function () {
  'use strict';

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  // ---------- DOM ----------
  const fileInput = $('#file-input');
  const dropZone = $('#drop-zone');
  const btnExportCsv = $('#btn-export-csv');
  const btnExportPng = $('#btn-export-png');
  const btnToggleLegend = $('#btn-toggle-legend');
  const btnResetZoom = $('#btn-reset-zoom');

  const summaryBody = $('#summary-body');
  const mmConfigCard = $('#mm-config-card');
  const deembedCard = $('#deembed-card');
  const errorCard = $('#error-card');
  const errorBody = $('#error-body');

  const tabs = $$('.tab');
  const toolbar = $('#toolbar');
  const chips = $$('.chip[data-metric]');
  const pairModeSel = $('#pair-mode');
  const pairCountSel = $('#pair-count');
  const pairEditor = $('#pair-editor');
  const btnApplyMm = $('#btn-apply-mm');

  // 曲线显隐
  const btnShowPort1 = $('#btn-show-port1');
  const btnShowAll = $('#btn-show-all');
  const btnHideAll = $('#btn-hide-all');

  // 频点定位
  const freqInput = $('#freq-input');
  const btnFreqGo = $('#btn-freq-go');
  const btnFreqClear = $('#btn-freq-clear');

  // 去嵌
  const deembedTotalInput = $('#deembed-total-input');
  const deembedFixtureInput = $('#deembed-fixture-input');
  const deembedFixture2Input = $('#deembed-fixture2-input');
  const deembedTotalName = $('#deembed-total-name');
  const deembedFixtureName = $('#deembed-fixture-name');
  const deembedFixture2Name = $('#deembed-fixture2-name');
  const deembedMode = $('#deembed-mode');
  const deembedFixture2Row = $('#deembed-fixture2-row');
  const btnApplyDeembed = $('#btn-apply-deembed');

  const chartPanel = $('#chart-panel');
  const canvas = $('#chart-canvas');
  const chartEmpty = $('#chart-empty');
  const readout = $('#readout');
  const statusbar = $('#statusbar');

  // ---------- 状态 ----------
  const state = {
    file: null,          // 主 S 参数数据
    mm: null,            // 混合模式结果
    mmSource: 'file',    // 混合模式数据来源: 'file' | 'deembed'
    deembedded: null,    // 去嵌结果
    deembedTotal: null,  // 去嵌总测文件
    deembedFixture: null,// 去嵌夹具文件
    deembedFixture2: null,// 去嵌远端夹具（非对称）
    tab: 'sparam',       // 'sparam' | 'mixedmode' | 'deembed'
    metric: 'dB',        // 'dB' | 'phase' | 'real' | 'imag'
    pairs: [],           // 当前差分对配置 [[1,2],...]
    pairMode: 'adjacent',// 配对模式: 'adjacent'(相邻) | 'split'(间隔 i 与 i+N/2) | 'manual'(手动)
    visibility: 'port1', // 'port1' | 'all' | 'custom'
    markerFreq: null,    // 当前标记线频率 (Hz)
  };

  let chart = null;
  let legendShown = true;

  // ---------- 初始化 ----------
  function init() {
    chart = new ChartEngine(canvas);
    chart.onHover = (h) => updateReadout(h);
    window.addEventListener('resize', () => chart._resize());

    fileInput.addEventListener('change', (e) => {
      if (e.target.files.length) loadFile(e.target.files[0]);
      e.target.value = '';
    });

    // 拖拽
    let dragDepth = 0;
    document.addEventListener('dragenter', (e) => {
      e.preventDefault();
      dragDepth++;
      dropZone.classList.remove('hidden');
    });
    document.addEventListener('dragleave', () => {
      dragDepth--;
      if (dragDepth <= 0) { dragDepth = 0; dropZone.classList.add('hidden'); }
    });
    document.addEventListener('dragover', (e) => e.preventDefault());
    document.addEventListener('drop', (e) => {
      e.preventDefault();
      dragDepth = 0;
      dropZone.classList.add('hidden');
      if (e.dataTransfer.files.length) loadFile(e.dataTransfer.files[0]);
    });

    tabs.forEach(t => t.addEventListener('click', () => switchTab(t.dataset.tab)));
    chips.forEach(c => c.addEventListener('click', () => {
      state.metric = c.dataset.metric;
      chips.forEach(x => x.classList.toggle('active', x === c));
      renderChart();
    }));

    btnToggleLegend.addEventListener('click', () => {
      legendShown = !legendShown;
      chart.setLegendVisible(legendShown);
      btnToggleLegend.textContent = legendShown ? '隐藏图例' : '显示图例';
      chart.render();
    });
    btnResetZoom.addEventListener('click', () => chart.resetZoom());

    // 曲线显隐
    btnShowPort1.addEventListener('click', () => setVisibility('port1'));
    btnShowAll.addEventListener('click', () => setVisibility('all'));
    btnHideAll.addEventListener('click', () => setVisibility('none'));

    // 频点定位
    btnFreqGo.addEventListener('click', goToFreq);
    btnFreqClear.addEventListener('click', () => {
      freqInput.value = '';
      state.markerFreq = null;
      chart.setMarkers([]);
      chart.render();
    });
    freqInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') goToFreq();
    });

    btnExportCsv.addEventListener('click', exportCSV);
    btnExportPng.addEventListener('click', exportPNG);
    btnApplyMm.addEventListener('click', applyMixedMode);
    pairModeSel.addEventListener('change', () => {
      state.pairMode = pairModeSel.value;
      // 切换到自动模式（相邻/间隔）时按新模式重算映射；切到手动时保留当前映射作为编辑起点。
      // 数量下拉的选项文案也随模式变化（含映射预览），需一并刷新。
      refreshPairCountOptions(currentMmPorts());
      rebuildPairEditor();
    });
    pairCountSel.addEventListener('change', rebuildPairEditor);

    // 去嵌
    deembedTotalInput.addEventListener('change', (e) => {
      if (e.target.files.length) {
        readFileAsData(e.target.files[0], (d) => {
          state.deembedTotal = d;
          deembedTotalName.textContent = e.target.files[0].name;
          updateDeembedBtn();
        });
      }
    });
    deembedFixtureInput.addEventListener('change', (e) => {
      if (e.target.files.length) {
        readFileAsData(e.target.files[0], (d) => {
          state.deembedFixture = d;
          deembedFixtureName.textContent = e.target.files[0].name;
          updateDeembedBtn();
        });
      }
    });
    deembedFixture2Input.addEventListener('change', (e) => {
      if (e.target.files.length) {
        readFileAsData(e.target.files[0], (d) => {
          state.deembedFixture2 = d;
          deembedFixture2Name.textContent = e.target.files[0].name;
          updateDeembedBtn();
        });
      }
    });
    deembedMode.addEventListener('change', () => {
      deembedFixture2Row.hidden = deembedMode.value !== 'asym';
      updateDeembedBtn();
    });
    btnApplyDeembed.addEventListener('click', applyDeembed);
  }

  /** 读取文件并解析为 Touchstone 数据，回调 (data) */
  function readFileAsData(file, cb) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = TouchstoneParser.parse(String(reader.result), file.name);
        cb(data);
      } catch (err) {
        showError('去嵌文件解析失败: ' + err.message);
        statusbar.textContent = '去嵌文件解析失败: ' + err.message;
      }
    };
    reader.readAsText(file);
  }

  function updateDeembedBtn() {
    const sym = deembedMode.value === 'sym';
    const ok = state.deembedTotal && state.deembedFixture && (sym || state.deembedFixture2);
    btnApplyDeembed.disabled = !ok;
  }

  // ---------- 文件加载 ----------
  function loadFile(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = TouchstoneParser.parse(String(reader.result), file.name);
        state.file = data;
        state.mm = null;
        state.mmSource = 'file';
        state.deembedded = null;
        state.tab = 'sparam';
        state.pairs = [];   // 由 showMmConfig → rebuildPairEditor 按当前配对模式生成
        state.markerFreq = null;
        freqInput.value = '';
        chart.setMarkers([]);
        hideError();
        showSummary(data);
        showMmConfig(data);
        showDeembedCard(data);
        activateTab('sparam');
        enableButtons(true);
        statusbar.textContent = `已加载 ${file.name} · ${data.ports} 端口 · ${data.freq.length} 频点 · 参考 ${data.z0} Ω · 格式 ${data.param}/${data.fmt}`;
        renderChart();
      } catch (err) {
        state.file = null; state.mm = null;
        showError(err.message);
        chartEmpty.classList.remove('hidden');
        enableButtons(false);
        toolbar.hidden = true;
        summaryBody.innerHTML = '<p class="summary-empty">解析失败</p>';
        mmConfigCard.hidden = true;
        deembedCard.hidden = true;
        tabs.forEach(t => { if (t.dataset.tab !== 'sparam') t.disabled = true; });
      }
    };
    reader.readAsText(file);
  }

  /**
   * 按配对模式自动生成差分对映射（1-based 端口号）。
   * - adjacent（相邻）：[1,2], [3,4], [5,6] …
   * - split（间隔）：第 i 对 = 端口 i 与端口 i+⌊N/2⌋，如 8 端口 → [1,5], [2,6], [3,7], [4,8]
   *   （偏移固定取端口总数的一半，与多端口 VNA 的分侧约定一致）
   */
  function autoPairs(ports, count, mode) {
    const P = Math.floor(ports / 2);
    const n = Math.max(0, Math.min(count, P));
    const pairs = [];
    if (mode === 'split') {
      const half = Math.floor(ports / 2);
      for (let i = 0; i < n; i++) pairs.push([i + 1, i + 1 + half]);
    } else { // adjacent
      for (let i = 0; i < n; i++) pairs.push([i * 2 + 1, i * 2 + 2]);
    }
    return pairs;
  }

  /** 混合模式当前作用的数据源端口数（去嵌结果优先，其次导入文件） */
  function currentMmPorts() {
    const src = state.deembedded || state.file;
    return src ? src.ports : 0;
  }

  // ---------- 摘要 ----------
  function showSummary(d) {
    const [f0, f1] = d.frequencyRange;
    summaryBody.innerHTML = `
      <div class="summary-grid">
        <div class="summary-item"><div class="k">文件名</div><div class="v" title="${esc(d.name)}">${esc(shortName(d.name))}</div></div>
        <div class="summary-item"><div class="k">端口数</div><div class="v">${d.ports}</div></div>
        <div class="summary-item"><div class="k">频点数</div><div class="v">${d.freq.length}</div></div>
        <div class="summary-item"><div class="k">参考电阻</div><div class="v">${d.z0} Ω</div></div>
        <div class="summary-item full"><div class="k">频率范围</div><div class="v">${fmtFreq(f0)} ~ ${fmtFreq(f1)}</div></div>
        <div class="summary-item"><div class="k">参数类型</div><div class="v">${d.param}</div></div>
        <div class="summary-item"><div class="k">数据格式</div><div class="v">${d.fmt}</div></div>
        <div class="summary-item"><div class="k">频率单位</div><div class="v">${d.unit}</div></div>
      </div>`;
    if (d.warnings && d.warnings.length) {
      summaryBody.innerHTML += `<div class="hint" style="margin-top:8px;color:#ffb648">⚠ ${esc(d.warnings[0])}${d.warnings.length > 1 ? `（等 ${d.warnings.length} 条警告）` : ''}</div>`;
    }
  }

  /** 差分对数量选项文案，随配对模式附带映射预览 */
  function pairCountLabel(n, ports, mode) {
    const preview = (pairs) => pairs.map(p => `${p[0]}-${p[1]}`).join(', ');
    if (mode === 'split') {
      const half = Math.floor(ports / 2);
      const pairs = [[1, 1 + half]];
      if (n > 1) pairs.push([2, 2 + half]);
      return `${n} 对（${preview(pairs)}${n > 2 ? ', …' : ''}）`;
    }
    if (mode === 'manual') return `${n} 对（手动填写端口）`;
    // adjacent
    const pairs = [[1, 2]];
    if (n > 1) pairs.push([3, 4]);
    return `${n} 对（${preview(pairs)}${n > 2 ? ', …' : ''}）`;
  }

  /** 按端口数与当前配对模式刷新“差分对数量”下拉（尽量保留已选数量） */
  function refreshPairCountOptions(ports) {
    const P = Math.floor(ports / 2);
    const prev = parseInt(pairCountSel.value, 10);
    let opts = '';
    for (let n = 1; n <= P; n++) {
      opts += `<option value="${n}">${pairCountLabel(n, ports, state.pairMode)}</option>`;
    }
    pairCountSel.innerHTML = opts;
    const want = isFinite(prev) && prev >= 1 ? Math.min(prev, P) : P;
    if (P >= 1) pairCountSel.value = String(want);
  }

  function showMmConfig(d) {
    mmConfigCard.hidden = false;
    // 差分对数量：可选 1..P，不配置的差分对不显示
    refreshPairCountOptions(d.ports);
    const P = Math.floor(d.ports / 2);
    const want = Math.min(state.pairs.length || P, P);   // 默认选满全部对
    if (P >= 1) pairCountSel.value = String(want);
    rebuildPairEditor();
    $('#tabs [data-tab="mixedmode"]').disabled = d.ports < 2;
  }

  function rebuildPairEditor() {
    const P = parseInt(pairCountSel.value, 10) || 0;
    const manual = state.pairMode === 'manual';

    if (manual) {
      // 手动模式：保留用户已填端口；新增的空对智能挑选尚未占用的最小端口号
      while (state.pairs.length < P) {
        const used = new Set(state.pairs.flat());
        let a = 1; while (used.has(a)) a++;
        let b = a + 1; while (used.has(b)) b++;
        state.pairs.push([a, b]);
      }
      state.pairs.length = Math.max(P, 0);
    } else {
      // 自动模式（相邻/间隔）：映射由模式唯一确定，直接重新生成
      state.pairs = autoPairs(currentMmPorts(), P, state.pairMode);
    }

    pairEditor.innerHTML = '';
    state.pairs.forEach((pair, i) => {
      const row = document.createElement('div');
      row.className = 'pair-row';
      // 自动模式下输入框只读展示生成的映射；手动模式可编辑
      row.innerHTML = `
        <span class="pair-name">差分对 ${i + 1}</span>
        <input type="text" inputmode="numeric" value="${pair[0]}" data-idx="${i}" data-slot="0" ${manual ? '' : 'disabled'}>
        <span class="pair-arrow">↔</span>
        <input type="text" inputmode="numeric" value="${pair[1]}" data-idx="${i}" data-slot="1" ${manual ? '' : 'disabled'}>`;
      pairEditor.appendChild(row);
    });
    if (manual) {
      pairEditor.querySelectorAll('input').forEach(inp => {
        inp.addEventListener('change', () => {
          const i = +inp.dataset.idx, slot = +inp.dataset.slot;
          const v = parseInt(inp.value, 10);
          if (isFinite(v) && v >= 1) state.pairs[i][slot] = v;
          else inp.value = state.pairs[i][slot];
        });
      });
    }
  }

  // ---------- 去嵌 ----------
  function showDeembedCard(d) {
    deembedCard.hidden = false;
    const ports = d.ports;
    if (ports !== 2 && ports !== 4) {
      btnApplyDeembed.disabled = true;
      deembedMode.disabled = true;
      // 提示但不清空已选
      if (!deembedCard.querySelector('.hint')) {
        const h = document.createElement('p');
        h.className = 'hint';
        h.style.color = '#ffb648';
        h.textContent = '去嵌仅支持 2 或 4 端口';
        deembedCard.appendChild(h);
      }
    } else {
      deembedMode.disabled = false;
      updateDeembedBtn();
    }
    $('#tabs [data-tab="deembed"]').disabled = false;
  }

  function applyDeembed() {
    if (!state.deembedTotal || !state.deembedFixture) return;
    try {
      const mode = deembedMode.value;
      state.deembedded = Deembed.compute(state.deembedFixture, state.deembedTotal, {
        mode,
        fixture2: mode === 'asym' ? state.deembedFixture2 : null
      });
      // 用去嵌结果作为展示数据
      state.markerFreq = null;
      chart.setMarkers([]);
      // 根据去嵌结果端口数刷新差分对配置 UI（下拉选项 + 编辑器）。
      // 自动模式（相邻/间隔）由 rebuildPairEditor 按新模式与端口数重算映射；
      // 手动模式保留用户已填映射（若越界会在「应用并计算」时校验报错）。
      refreshPairCountOptions(state.deembedded.ports);
      rebuildPairEditor();
      // 去嵌后不自动计算混合模式：需用户先在左侧配置差分对，再点「应用并计算」
      state.mm = null;
      state.mmSource = 'deembed';   // 下一次「应用并计算」将作用于去嵌结果
      $('#tabs [data-tab="mixedmode"]').disabled = state.deembedded.ports < 2;
      state.tab = 'deembed';
      activateTab('deembed');
      statusbar.textContent = `去嵌完成：${state.deembedded.name}（${mode === 'sym' ? '对称' : '非对称'}）· 夹具 ${state.deembedFixture.name}。请在左侧配置差分对后点「应用并计算」查看 SDD/SDC 等`;
      renderChart();
    } catch (err) {
      statusbar.textContent = '去嵌失败: ' + err.message;
      showError('去嵌失败: ' + err.message);
    }
  }

  // ---------- 混合模式 ----------
  function applyMixedMode() {
    // 数据源：若有去嵌结果则作用于去嵌结果，否则用原始导入文件
    const src = state.deembedded ? state.deembedded : state.file;
    if (!src) return;
    try {
      // 只对已配置的差分对计算
      state.mm = MixedMode.compute(src, state.pairs);
      state.mmSource = src === state.deembedded ? 'deembed' : 'file';
      state.tab = 'mixedmode';
      activateTab('mixedmode');
      statusbar.textContent = `混合模式计算完成${state.mmSource === 'deembed' ? '（去嵌结果）' : ''}：${state.mm.pairCount} 个差分对 (${state.mm.pairs.map(p => `(${p[0]},${p[1]})`).join(' ')})`;
      renderChart();
    } catch (err) {
      statusbar.textContent = '混合模式计算失败: ' + err.message;
      showError('混合模式计算失败: ' + err.message);
    }
  }

  // ---------- Tab ----------
  function switchTab(tab) {
    state.tab = tab;
    activateTab(tab);
    renderChart();
  }

  function activateTab(tab) {
    tabs.forEach(t => {
      const on = t.dataset.tab === tab;
      t.classList.toggle('active', on);
    });
    toolbar.hidden = false;
  }

  // ---------- 曲线显隐 ----------
  function setVisibility(mode) {
    state.visibility = mode;
    [btnShowPort1, btnShowAll, btnHideAll].forEach(b => b.classList.remove('active'));
    const btnMap = { port1: btnShowPort1, all: btnShowAll, none: btnHideAll };
    if (btnMap[mode]) btnMap[mode].classList.add('active');
    if (chart.data) {
      chart.data.series.forEach((s, i) => {
        const isPort1 = /^[SD]{0,2}?1\d$/.test(s.name) || (s.port != null ? s.port === 0 : i < port1Count());
        s.visible = mode === 'all' ? true : (mode === 'none' ? false : isPort1);
      });
      chart.render();
    }
  }

  /** 判断某系列名是否属于端口 1（S 参数 S1j 或混合模式 xx11/xx12 之类） */
  function isPort1Series(name) {
    // S 参数: S11, S12, S13...
    if (/^S\d\d$/.test(name)) return name[1] === '1';
    // 混合模式: SDD11, SDD12, SDC21...
    if (/^S[DC][DC]\d\d$/.test(name)) return name[3] === '1';
    return false;
  }

  function port1Count() {
    // S 参数视图端口 1 的曲线数 = 端口数；混合模式 = 差分对数 × 2
    if (state.tab === 'mixedmode' && state.mm) return state.mm.pairCount * 2;
    return state.file ? state.file.ports : 0;
  }

  // ---------- 图表数据 ----------
  function renderChart() {
    if (!state.file) return;
    // 混合模式 Tab 但尚未计算时：提示用户先配置差分对并点「应用并计算」
    if (state.tab === 'mixedmode' && !state.mm) {
      chartEmpty.classList.remove('hidden');
      chartEmpty.innerHTML = `<div class="empty-box"><div class="empty-icon">🧮</div>
        <p>尚未计算混合模式</p>
        <p class="hint">请在左侧配置差分对（选择数量、填写端口号），然后点击「应用并计算」</p>
        <p class="hint">${state.deembedded ? '当前数据源：去嵌结果' : '当前数据源：导入文件'}</p>
      </div>`;
      return;
    }
    const isMM = state.tab === 'mixedmode' && state.mm;
    const isDE = state.tab === 'deembed' && state.deembedded;
    if (isMM) {
      buildMMSeries();
    } else if (isDE) {
      buildDeembedSeries();
    } else {
      buildSParamSeries();
    }
    // 恢复空态默认内容（可能被混合模式引导提示覆盖过）
    chartEmpty.innerHTML = `<div class="empty-box">
      <div class="empty-icon">📊</div>
      <p>请导入一个 Touchstone SNP 文件</p>
      <p class="hint">例如 .s2p（2 端口）或 .s4p（4 端口）</p>
    </div>`;
    chartEmpty.classList.add('hidden');
    // 标记线
    if (state.markerFreq != null) {
      chart.setMarkers([{ x: state.markerFreq, label: fmtFreq(state.markerFreq) }]);
    }
    chart.render();
  }

  function metricTransform(v, metric) {
    const re = v[0], im = v[1];
    const mag = Math.hypot(re, im);
    switch (metric) {
      case 'dB': return 20 * Math.log10(Math.max(mag, 1e-30));
      case 'phase': return Math.atan2(im, re) * 180 / Math.PI;
      case 'real': return re;
      case 'imag': return im;
      default: return mag;
    }
  }

  function buildSParamSeries() {
    const d = state.file;
    const series = [];
    const n = d.ports;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const y = new Float64Array(d.freq.length);
        for (let f = 0; f < d.freq.length; f++) {
          y[f] = metricTransform([d.s[i][j][f * 2], d.s[i][j][f * 2 + 1]], state.metric);
        }
        series.push({ name: `S${i + 1}${j + 1}`, y, visible: true, port: i });
      }
    }
    chart.setData({ x: d.freq, series });
    chart.setXLog(false);
    chart.setMetricLabel(metricLabel(state.metric));
    applyVisibilityToSeries(series);
  }

  function buildMMSeries() {
    const mm = state.mm;
    const series = [];
    const P = mm.pairCount;
    const keys = ['SDD', 'SDC', 'SCD', 'SCC'];
    const prefix = state.mmSource === 'deembed' ? '去嵌' : '';
    for (const key of keys) {
      for (let i = 0; i < P; i++) {
        for (let j = 0; j < P; j++) {
          const y = new Float64Array(mm.freq.length);
          for (let f = 0; f < mm.freq.length; f++) {
            y[f] = metricTransform([mm.modes[key][i][j][f * 2], mm.modes[key][i][j][f * 2 + 1]], state.metric);
          }
          series.push({ name: `${key}${i + 1}${j + 1}`, y, visible: true, port: i });
        }
      }
    }
    chart.setData({ x: mm.freq, series });
    chart.setXLog(false);
    chart.setMetricLabel((prefix ? prefix + ' ' : '') + metricLabel(state.metric));
    applyVisibilityToSeries(series);
  }

  function buildDeembedSeries() {
    const d = state.deembedded;
    const series = [];
    const n = d.ports;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const y = new Float64Array(d.freq.length);
        for (let f = 0; f < d.freq.length; f++) {
          y[f] = metricTransform([d.s[i][j][f * 2], d.s[i][j][f * 2 + 1]], state.metric);
        }
        series.push({ name: `S${i + 1}${j + 1}`, y, visible: true, port: i });
      }
    }
    chart.setData({ x: d.freq, series });
    chart.setXLog(false);
    chart.setMetricLabel(metricLabel(state.metric));
    applyVisibilityToSeries(series);
  }

  /** 按当前显隐模式设置系列 visible */
  function applyVisibilityToSeries(series) {
    const mode = state.visibility;
    series.forEach((s, i) => {
      if (mode === 'all') s.visible = true;
      else if (mode === 'none') s.visible = false;
      else s.visible = isPort1Series(s.name);
    });
  }

  function metricLabel(m) {
    switch (m) {
      case 'dB': return '幅度 (dB)';
      case 'phase': return '相位 (deg)';
      case 'real': return '实部';
      case 'imag': return '虚部';
      default: return '';
    }
  }

  // ---------- 频点定位 ----------
  function goToFreq() {
    const raw = freqInput.value.trim();
    if (!raw) return;
    const f = parseFreqStr(raw);
    if (f == null) {
      statusbar.textContent = '频点格式无法识别（支持如 5.5 GHz / 5500 MHz / 5.5e9）';
      return;
    }
    if (!chart.data) return;
    const xs = chart.data.x;
    // 最近频点
    let lo = 0, hi = xs.length - 1;
    while (lo < hi - 1) {
      const mid = (lo + hi) >> 1;
      if (xs[mid] <= f) lo = mid;
      else hi = mid;
    }
    const i = Math.abs(xs[lo] - f) <= Math.abs(xs[hi] - f) ? lo : hi;
    const snap = xs[i];
    state.markerFreq = snap;
    chart.setMarkers([{ x: snap, label: fmtFreq(snap) }]);
    // 更新读数
    chart.hover = { x: snap, py: 100, px: chart._xToPx(snap, chart._autoBounds(), chart._plotRect(canvas.width / (window.devicePixelRatio || 1), canvas.height / (window.devicePixelRatio || 1))), index: i };
    updateReadout(chart.hover);
    chart.render();
    freqInput.value = fmtFreq(snap);
    statusbar.textContent = `已定位到 ${fmtFreq(snap)}（第 ${i + 1} 个频点，输入 ${raw} → 最近 ${fmtFreq(snap)}）`;
  }

  /** 解析频点字符串 → Hz，失败返回 null */
  function parseFreqStr(s) {
    const m = s.match(/^\s*([0-9]*\.?[0-9]+(?:[eE][+-]?[0-9]+)?)\s*(Hz|kHz|MHz|GHz|khz|mhz|ghz|K|M|G)?\s*$/);
    if (!m) return null;
    const val = parseFloat(m[1]);
    if (!isFinite(val)) return null;
    const unit = (m[2] || '').toLowerCase();
    const mult = {
      '': 1, hz: 1, khz: 1e3, mhz: 1e6, ghz: 1e9,
      k: 1e3, m: 1e6, g: 1e9
    }[unit];
    if (mult == null) return null;
    return val * mult;
  }

  // ---------- 读数 ----------
  function updateReadout(h) {
    if (!h || !chart.data) {
      readout.hidden = true;
      return;
    }
    readout.hidden = false;
    const rows = [];
    for (const s of chart.data.series) {
      if (!s.visible) continue;
      const val = s.y[h.index];
      if (!isFinite(val)) continue;
      rows.push(`<tr>
        <td class="ro-color"><span class="ro-swatch" style="background:${s.color}"></span></td>
        <td class="ro-name">${esc(s.name)}</td>
        <td class="ro-val">${fmtNum(val, 4)}</td>
      </tr>`);
    }
    readout.innerHTML = `
      <div class="ro-title">f = ${fmtFreq(h.x)}</div>
      <table>${rows.join('')}</table>`;
  }

  // ---------- 导出 ----------
  function exportCSV() {
    if (!chart.data) return;
    const d = chart.data;
    let csv = 'Frequency_Hz,' + d.series.map(s => `"${s.name}"`).join(',') + '\n';
    for (let i = 0; i < d.x.length; i++) {
      csv += d.x[i] + ',' + d.series.map(s => s.y[i]).join(',') + '\n';
    }
    const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${(state.file ? state.file.name : 'data').replace(/\.s\w+$/i, '')}_${state.tab}_${state.metric}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  function exportPNG() {
    const url = chart.exportPNG();
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(state.file ? state.file.name : 'chart').replace(/\.s\w+$/i, '')}_${state.tab}_${state.metric}.png`;
    a.click();
  }

  // ---------- 错误 ----------
  function showError(msg) {
    errorCard.hidden = false;
    errorBody.textContent = msg;
  }
  function hideError() { errorCard.hidden = true; }

  function enableButtons(on) {
    btnExportCsv.disabled = !on;
    btnExportPng.disabled = !on;
    if (on) toolbar.hidden = false;
  }

  // ---------- 工具 ----------
  function esc(s) {
    return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function shortName(name) {
    if (name.length <= 24) return name;
    return name.slice(0, 21) + '…';
  }
  function fmtFreq(Hz) {
    if (Hz >= 1e9) return (Hz / 1e9).toFixed(4) + ' GHz';
    if (Hz >= 1e6) return (Hz / 1e6).toFixed(4) + ' MHz';
    if (Hz >= 1e3) return (Hz / 1e3).toFixed(3) + ' kHz';
    return Hz.toFixed(1) + ' Hz';
  }
  function fmtNum(v, digits) {
    if (!isFinite(v)) return '∞';
    const abs = Math.abs(v);
    if (abs !== 0 && (abs >= 1e6 || abs < 1e-4)) return v.toExponential(3);
    return String(Number(v.toFixed(digits)));
  }

  init();
})();
