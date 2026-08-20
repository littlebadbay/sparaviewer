/**
 * 混合模式 (Mixed-Mode) S 参数计算
 *
 * 理论：混合模式 S 参数由单端 S 参数经正交变换得到：
 *     S_mm = T · S · Tᵀ
 * 其中 T 为 (2P)×(2P) 正交矩阵，P = 差分对数量。每对对应两行：
 *    差分 (differential) 模式： (1, -1)/√2
 *    共模 (common) 模式：      (1,  1)/√2
 * 行/列顺序：[d1, c1, d2, c2, ...]（对 1 差分、对 1 共模、对 2 差分、对 2 共模……）
 *
 * 命名约定：SDD = 差分到差分，SDC = 差分到共模，SCD = 共模到差分，SCC = 共模到共模。
 * Sxy[i][j] 表示"响应模式 x 的第 i 对"与"激励模式 y 的第 j 对"。
 *
 * 端口数必须是偶数；每个差分对由两个物理端口组成（可配置映射）。
 */
(function (global) {
  'use strict';

  /**
   * 计算混合模式矩阵。
   * @param {Object} data       TouchstoneParser.parse() 的结果
   * @param {Array<Array<number>>} pairs  差分对配置，如 [[1,2],[3,4]]（1-based 端口号）
   * @returns {Object}
   *   {
   *     freq:  Float64Array (Hz),
   *     modes: { SDD: Array<P><P> of Array<F>, SDC: ..., SCD: ..., SCC: ... },  // P=对数, 复数 re/im 交错
   *     pairCount: Number,
   *     pairs:  Array<Array<number>>,
   *     modeIndex: Array<{mode:'d'|'c', pair:Number}>  // 每个混合模式行对应的 (模式, 对)
   *   }
   */
  function mixedMode(data, pairs) {
    const N = data.ports;
    if (N % 2 !== 0) {
      throw new Error(`混合模式要求偶数端口（当前 ${N} 端口）`);
    }
    if (!Array.isArray(pairs) || pairs.length === 0) {
      throw new Error('未配置差分对');
    }
    // 校验：所有端口号合法且不重复
    const seen = new Set();
    for (const pair of pairs) {
      if (!Array.isArray(pair) || pair.length !== 2) {
        throw new Error(`差分对 ${JSON.stringify(pair)} 必须恰好包含 2 个端口`);
      }
      const [a, b] = pair;
      for (const p of [a, b]) {
        if (!Number.isInteger(p) || p < 1 || p > N) {
          throw new Error(`端口号 ${p} 超出范围（1..${N}）`);
        }
        if (seen.has(p)) throw new Error(`端口 ${p} 被多个差分对重复使用`);
        seen.add(p);
      }
    }
    if (seen.size !== N) {
      // 允许部分差分对配置（需求：不配置的端口不参与混合模式，视为端接匹配负载）
      // 只对已配置端口做变换，T 矩阵为 M×N（M=2P ≤ N）
    }

    const P = pairs.length;          // 差分对数
    const nF = data.freq.length;
    const M = 2 * P;                 // 混合模式维度

    // 构建变换矩阵 T（M × N，实数；但实际计算用复数重排）
    // 行索引 m = 0..M-1：m = 2*k → 第 k 对的差分模式;  m = 2*k+1 → 第 k 对的共模模式
    // 未配置的端口不参与变换（行对应位置为 0）
    const T = [];
    for (let m = 0; m < M; m++) {
      const row = new Float64Array(N);
      const k = m >> 1;
      const [pa, pb] = pairs[k];
      const signA = (m & 1) === 0 ? 1 : 1;   // 差分行: (+1, −1)/√2
      const signB = (m & 1) === 0 ? -1 : 1;  // 共模行:   (+1, +1)/√2
      row[pa - 1] = signA / Math.SQRT2;
      row[pb - 1] = signB / Math.SQRT2;
      T.push(row);
    }
    // T 行数 M < N 时，S_mm = T·S·Tᵀ 仍成立（T 为 M×N）
    // S_mm[m][n] = Σ_i Σ_j T[m][i]·S[i][j]·T[n][j]，i,j 遍历全部 N 端口
    // 未配置端口在 T 中全 0，自动被忽略 ✓
    const modes = { SDD: alloc(P, P, nF), SDC: alloc(P, P, nF), SCD: alloc(P, P, nF), SCC: alloc(P, P, nF) };

    for (let f = 0; f < nF; f++) {
      for (let m = 0; m < M; m++) {
        const mk = m >> 1, mm = m & 1; // 行：第 mk 对，mm=0 差分 / mm=1 共模
        for (let n = 0; n < M; n++) {
          const nk = n >> 1, nm = n & 1;
          let re = 0, im = 0;
          for (let i = 0; i < N; i++) {
            const tmi = T[m][i];
            if (tmi === 0) continue;
            for (let j = 0; j < N; j++) {
              const tnj = T[n][j];
              if (tnj === 0) continue;
              const o = f * 2;
              re += tmi * tnj * data.s[i][j][o];
              im += tmi * tnj * data.s[i][j][o + 1];
            }
          }
          // 行模式(差分/共模) 在前，列模式在后 → SDD/SDC/SCD/SCC
          // 行 mm=0 → D, mm=1 → C；列 nm=0 → D, nm=1 → C
          const rMode = mm === 0 ? 'D' : 'C';
          const cMode = nm === 0 ? 'D' : 'C';
          const key = 'S' + rMode + cMode; // SDD, SDC, SCD, SCC
          modes[key][mk][nk][f * 2] = re;
          modes[key][mk][nk][f * 2 + 1] = im;
        }
      }
    }

    // modeIndex：m → {mode, pair}，用于曲线命名
    const modeIndex = [];
    for (let m = 0; m < M; m++) {
      modeIndex.push({ mode: (m & 1) === 0 ? 'd' : 'c', pair: (m >> 1) + 1 });
    }

    return {
      freq: data.freq,
      modes,
      pairCount: P,
      pairs,
      modeIndex,
      s: data.s, // 保留原始
      ports: N,
      z0: data.z0
    };
  }

  function alloc(P, Q, nF) {
    const a = [];
    for (let i = 0; i < P; i++) {
      a.push([]);
      for (let j = 0; j < Q; j++) a[i].push(new Float64Array(nF * 2));
    }
    return a;
  }

  global.MixedMode = { compute: mixedMode };

})(typeof window !== 'undefined' ? window : globalThis);
