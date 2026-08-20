/**
 * Touchstone (.sNp) 文件解析器
 * 支持 v1.0 / v2.0 语法：注释(!)、[Keyword] 指令、# 选项行、DB/MA/RI 数据格式。
 *
 * 输出：
 * {
 *   freq:    Float64Array,            频率点（Hz）
 *   s:       Array[N][N] of Array[F], S 复数矩阵 [i][j] 索引 0-based，值 = {re, im}
 *   ports:   Number,                  端口数
 *   z0:      Number,                  参考电阻（欧姆）
 *   unit:    'Hz'|'kHz'|'MHz'|'GHz',  原始单位
 *   param:   'S'|'Y'|'Z'|'H'|'G',     参数类型
 *   fmt:     'DB'|'MA'|'RI',          数据格式
 *   freqs:   Number,                  声明的频点数（可能为 null）
 *   name:    String,                  文件名
 *   warnings:String[]                 非致命警告
 * }
 *
 * 解析失败抛错：throw new Error('...')（含行号信息）
 */
(function (global) {
  'use strict';

  const FREQ_UNITS = { hz: 1, khz: 1e3, mhz: 1e6, ghz: 1e9 };
  const PARAM_TYPES = { s: 'S', y: 'Y', z: 'Z', h: 'H', g: 'G' };
  const FORMATS = { db: 'DB', ma: 'MA', ri: 'RI' };
  const TDO = ['12', '21']; // Two-Port Data Order 合法值

  class ParseError extends Error {
    constructor(msg, line) {
      super(line != null ? `第 ${line} 行: ${msg}` : msg);
      this.name = 'ParseError';
    }
  }

  function stripComments(raw) {
    // 去掉 ! 开头到行尾的注释
    return raw.split('\n').map(l => {
      const idx = l.indexOf('!');
      return idx >= 0 ? l.slice(0, idx) : l;
    });
  }

  function tokenize(lines) {
    const tokens = [];
    lines.forEach((l, i) => {
      const trimmed = l.trim();
      if (!trimmed) return;
      let parts;
      if (trimmed.startsWith('[')) {
        // v2.0 指令行：[Keyword] value 整体作为关键字，值部分再分词
        const m = trimmed.match(/^(\[[^\]]*\])\s*(.*)$/);
        const rest = m ? m[2].trim().split(/\s+/).filter(Boolean) : [];
        parts = [m ? m[1] : trimmed].concat(rest);
      } else {
        parts = trimmed.split(/\s+/).filter(Boolean);
      }
      tokens.push({ parts, line: i + 1 });
    });
    return tokens;
  }

  function parseNumber(tok, what) {
    const v = Number(tok.parts[0]);
    if (!isFinite(v)) throw new ParseError(`无法解析数字 "${tok.parts[0]}"（应为${what}）`, tok.line);
    return v;
  }

  /**
   * 主入口
   * @param {string} text 文件文本
   * @param {string} name 文件名（用于错误信息）
   */
  function parseTouchstone(text, name) {
    if (typeof text !== 'string' || !text.trim()) {
      throw new ParseError('文件为空');
    }
    const warnings = [];

    // 1. 预处理：去注释、分词
    const cleaned = stripComments(text);
    const tokens = tokenize(cleaned);

    // 2. 头部
    let opts = null;            // 选项行（# ...）
    let version = null;
    let declaredPorts = null;
    let declaredFreqs = null;
    let tdo = '12';
    let reference = 50;
    let dataStart = 0;          // 数据块起始 token 下标

    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i];
      const kw = t.parts[0].toLowerCase();

      if (kw === '#') {
        if (opts) throw new ParseError('重复的选项行 "# ..."', t.line);
        opts = parseOptionLine(t);
        dataStart = i + 1;
        break; // 选项行之后就是数据块
      } else if (t.parts[0].startsWith('[')) {
        // v2.0 指令行
        const key = kw.replace(/^\[|\]$/g, '').trim();
        const val = t.parts.slice(1).join(' ');
        switch (key) {
          case 'version':
            version = val.trim();
            break;
          case 'number of ports':
            declaredPorts = parseInt(val, 10);
            if (!(declaredPorts >= 1)) throw new ParseError(`无效端口数 "${val}"`, t.line);
            break;
          case 'two-port data order':
            if (!TDO.includes(val.trim())) {
              warnings.push(`第 ${t.line} 行: 未知 Two-Port Data Order "${val}"，按 "12" 处理`);
            } else tdo = val.trim();
            break;
          case 'number of frequencies':
            declaredFreqs = parseInt(val, 10);
            if (!(declaredFreqs >= 1)) throw new ParseError(`无效频点数 "${val}"`, t.line);
            break;
          case 'reference':
            reference = parseFloat(val);
            if (!isFinite(reference) || reference <= 0) {
              warnings.push(`第 ${t.line} 行: 无效参考电阻 "${val}"，按 50 处理`);
              reference = 50;
            }
            break;
          case 'end':
          case 'begin':
          case 'data':
            // 忽略
            break;
          default:
            warnings.push(`第 ${t.line} 行: 忽略未知指令 "[${key}]"`);
        }
      } else {
        // 普通行（可能是选项行前的数据，或注释已去除后的残留）
        // 若还没遇到 # 且不是空，通常这类 v1 文件省略 # 行，直接是数据 —— 但按规范必须要有 #
        throw new ParseError('缺少选项行 "# ..."（文件头必须包含频率单位/参数类型/格式/阻抗）', t.line);
      }
    }

    if (!opts) throw new ParseError('未找到选项行 "# ..."（例如：# GHz S DB R 50）');

    // 2.5 推导端口数
    const inferred = inferPorts(tokens, declaredPorts, dataStart, declaredFreqs);
    opts.ports = inferred.N;
    if (declaredPorts != null && declaredPorts !== opts.ports) {
      throw new ParseError(
        `端口数不一致：选项行/数据块推导为 ${opts.ports} 端口，但 [Number Of Ports] 声明 ${declaredPorts}`
      );
    }

    // 3. 数据块
    const nFreq = declaredFreqs != null ? declaredFreqs : inferred.nFreq;
    if (nFreq <= 0) throw new ParseError('数据块为空，未找到任何频率数据');

    const n2 = opts.ports * opts.ports;
    const freq = new Float64Array(nFreq);
    const s = [];
    for (let i = 0; i < opts.ports; i++) {
      s.push([]);
      for (let j = 0; j < opts.ports; j++) s[i].push(new Float64Array(nFreq * 2)); // re,im 交错
    }

    let idx = 0; // 数据 token 计数器（用于错误信息）
    let fi = 0;  // 当前频率下标
    let numBuf = []; // 当前频率收集到的数值

    function flushFreq(errLine) {
      if (fi >= nFreq) return;
      if (numBuf.length !== n2 * 2 + 1) {
        throw new ParseError(
          `频率点 #${fi + 1} 的数值数量不正确：需要 ${n2 * 2 + 1} 个实数（频率 + ${opts.ports}×${opts.ports} 复数），实际得到 ${numBuf.length} 个`,
          errLine
        );
      }
      freq[fi] = numBuf[0];
      // 频率必须递增
      if (fi > 0 && freq[fi] <= freq[fi - 1]) {
        warnings.push(`频率点 #${fi + 1} (${freq[fi]} Hz) 未严格递增，可能影响曲线显示`);
      }
      const f = numBuf;
      let k = 1;
      for (let i = 0; i < opts.ports; i++) {
        for (let j = 0; j < opts.ports; j++) {
          s[i][j][fi * 2] = f[k];
          s[i][j][fi * 2 + 1] = f[k + 1];
          k += 2;
        }
      }
      fi++;
      numBuf = [];
    }

    for (let i = dataStart; i < tokens.length && fi < nFreq; i++) {
      const t = tokens[i];
      for (const p of t.parts) {
        const v = Number(p);
        if (!isFinite(v)) throw new ParseError(`无法解析数值 "${p}"`, t.line);
        numBuf.push(v);
        if (numBuf.length === n2 * 2 + 1) flushFreq(t.line);
        idx++;
      }
    }
    // 结尾可能残留未 flush 的数据
    if (numBuf.length > 0) flushFreq(tokens[tokens.length - 1]?.line);

    if (fi < nFreq) {
      throw new ParseError(
        `数据不完整：声明/应有 ${nFreq} 个频点，实际只解析到 ${fi} 个`,
        tokens[tokens.length - 1]?.line
      );
    }

    // 4. 数值换算
    const unitMult = FREQ_UNITS[opts.unit];
    for (let i = 0; i < nFreq; i++) freq[i] *= unitMult;

    if (opts.fmt === 'DB' || opts.fmt === 'MA') {
      const isDB = opts.fmt === 'DB';
      for (let fi2 = 0; fi2 < nFreq; fi2++) {
        for (let i = 0; i < opts.ports; i++) {
          for (let j = 0; j < opts.ports; j++) {
            const o = fi2 * 2;
            let mag = s[i][j][o];
            let ang = s[i][j][o + 1]; // 角度，度
            if (isDB) mag = Math.pow(10, mag / 20);
            const rad = ang * Math.PI / 180;
            s[i][j][o] = mag * Math.cos(rad);
            s[i][j][o + 1] = mag * Math.sin(rad);
          }
        }
      }
    }

    return {
      freq,
      s,
      ports: opts.ports,
      z0: opts.resistance != null ? opts.resistance : reference,
      unit: opts.unit.toUpperCase(),
      param: opts.param,
      fmt: opts.fmt,
      freqs: declaredFreqs,
      name: name || 'unnamed.snp',
      warnings,
      get frequencyRange() {
        return [freq[0], freq[nFreq - 1]];
      }
    };
  }

  /** 解析 "# f unit type format R n" 选项行 */
  function parseOptionLine(t) {
    const parts = t.parts.slice(1); // 去掉 '#'
    if (parts.length < 4) {
      throw new ParseError(`选项行格式不完整 "# ${parts.join(' ')}"，应为 "# <unit> <type> <format> R <n>"`, t.line);
    }
    const unit = parts[0].toLowerCase();
    const param = parts[1].toLowerCase();
    const fmt = parts[2].toLowerCase();
    let resistance = null;
    if (parts.length >= 5 && parts[3].toLowerCase() === 'r') {
      resistance = Number(parts[4]);
      if (!isFinite(resistance) || resistance <= 0) {
        throw new ParseError(`无效参考电阻 "${parts[4]}"`, t.line);
      }
    } else if (parts.length >= 4) {
      // 有些文件写 "# GHz S RI 50"（省略 R 关键字）——宽容处理
      const v = Number(parts[3]);
      if (isFinite(v) && v > 0) resistance = v;
    }

    if (!FREQ_UNITS[unit]) throw new ParseError(`未知频率单位 "${parts[0]}"（应为 Hz/kHz/MHz/GHz）`, t.line);
    if (!PARAM_TYPES[param]) throw new ParseError(`未知参数类型 "${parts[1]}"（应为 S/Y/Z/H/G）`, t.line);
    if (!FORMATS[fmt]) throw new ParseError(`未知数据格式 "${parts[2]}"（应为 DB/MA/RI）`, t.line);

    return {
      unit,
      param: PARAM_TYPES[param],
      fmt: FORMATS[fmt],
      resistance,
      ports: null // 由数据块推导
    };
  }

  /**
   * 从数据块推导端口数。
   * Touchstone 数据中每个频率占 N² 个复数 = 1 + 2N² 个实数（第 1 个是频率）。
   * 优先使用 [Number Of Ports] 声明；否则用启发式：
   * 尝试 N=1..32，使 total = nFreq * (1+2N²) 整除，且 nFreq 与声明频点数（若有）一致，
   * 且数据行数接近 nFreq（典型文件一行一个频点）。多解时取最大 N。
   */
  function inferPorts(tokens, declaredPorts, dataStart, declaredFreqs) {
    if (declaredPorts) {
      // 有声明端口数时，直接用它；频点数由数据总量推导
      let total = 0;
      for (let i = dataStart; i < tokens.length; i++) total += tokens[i].parts.length;
      const per = 1 + 2 * declaredPorts * declaredPorts;
      if (total % per !== 0) {
        throw new ParseError(
          `数据总量 (${total} 个实数) 与 ${declaredPorts} 端口不匹配：应为频点数×(1+${2 * declaredPorts * declaredPorts})`
        );
      }
      return { N: declaredPorts, nFreq: total / per };
    }
    let total = 0;
    for (let i = dataStart; i < tokens.length; i++) total += tokens[i].parts.length;
    const nLines = tokens.length - dataStart;
    const candidates = [];
    for (let N = 1; N <= 32; N++) {
      const per = 1 + 2 * N * N;
      if (total % per !== 0) continue;
      const nFreq = total / per;
      if (declaredFreqs != null && nFreq !== declaredFreqs) continue;
      // 数据行数应不小于频点数（一个频点至少占一行），且不过分超出
      if (nLines < nFreq) continue;
      if (nLines > nFreq * 2 + 4) continue;
      candidates.push({ N, nFreq, closeness: Math.abs(nLines - nFreq) });
    }
    if (candidates.length) {
      // 最接近“一行一频点”的候选；并列时取端口数大的
      candidates.sort((a, b) => a.closeness - b.closeness || b.N - a.N);
      const best = candidates[0];
      return { N: best.N, nFreq: best.nFreq };
    }
    // 回退：可能数据折行严重，取最大可整除的 N
    const fallback = [];
    for (let N = 1; N <= 32; N++) {
      const per = 1 + 2 * N * N;
      if (total % per === 0) fallback.push({ N, nFreq: total / per });
    }
    if (fallback.length) {
      fallback.sort((a, b) => b.N - a.N);
      const best = fallback[0];
      if (declaredFreqs != null && best.nFreq !== declaredFreqs) {
        throw new ParseError(
          '无法从数据块推导端口数：请确认文件包含 [Number Of Ports] 指令，或数据块完整'
        );
      }
      return best;
    }
    // 无法整除：数据很可能不完整/格式错误
    throw new ParseError(
      `无法从数据块推导端口数（数据块共 ${total} 个实数）：请确认数据每频点包含 频率 + 端口数²×2 个实数，或文件包含 [Number Of Ports] 指令`
    );
  }

  global.TouchstoneParser = { parse: parseTouchstone, ParseError };

})(typeof window !== 'undefined' ? window : globalThis);
