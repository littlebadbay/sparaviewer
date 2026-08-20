/**
 * 去嵌 (De-embedding) 计算
 *
 * 原理（T 参数级联法，网络分析仪标准去嵌流程）：
 *   假设测量系统为：夹具1 (F) · 被测件 (DUT) · 夹具2 (F')
 *   若两个夹具相同（对称去嵌）：F = F'，则
 *       T_total = T_F · T_DUT · T_F
 *       T_DUT   = T_F⁻¹ · T_total · T_F⁻¹
 *   本实现提供两种模式：
 *     - 'sym'（默认）：只导入一个 fixture，假设被测件两侧夹具相同
 *       T_DUT = T_F⁻¹ · T_total · T_F⁻¹
 *     - 'asym'：导入两个不同夹具 F1、F2（可选，默认同一文件）
 *       T_DUT = T_F1⁻¹ · T_total · T_F2⁻¹
 *
 * 支持 2 端口（1×1 分块）与 4 端口（2×2 分块）网络。
 *
 * 输入两个文件必须：端口数相同、频率点相同（或频率一致）。
 */
(function (global) {
  'use strict';

  // ---------- 复数工具 ----------
  function cAdd(a, b) { return [a[0] + b[0], a[1] + b[1]]; }
  function cSub(a, b) { return [a[0] - b[0], a[1] - b[1]]; }
  function cMul(a, b) { return [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]]; }
  function cDiv(a, b) {
    const d = b[0] * b[0] + b[1] * b[1];
    if (d === 0) return [Infinity, Infinity];
    return [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d];
  }
  function cScale(a, s) { return [a[0] * s, a[1] * s]; }
  function cAbs(c) { return Math.hypot(c[0], c[1]); }

  // ---------- 2×2 复数矩阵工具 ----------
  function m2Det(m) {
    return cSub(cMul(m[0][0], m[1][1]), cMul(m[0][1], m[1][0]));
  }
  function m2Inv(m) {
    const det = m2Det(m);
    return [
      [cDiv(m[1][1], det), cDiv(cScale(m[0][1], -1), det)],
      [cDiv(cScale(m[1][0], -1), det), cDiv(m[0][0], det)]
    ];
  }
  function m2Mul(a, b) {
    return [
      [cAdd(cMul(a[0][0], b[0][0]), cMul(a[0][1], b[1][0])), cAdd(cMul(a[0][0], b[0][1]), cMul(a[0][1], b[1][1]))],
      [cAdd(cMul(a[1][0], b[0][0]), cMul(a[1][1], b[1][0])), cAdd(cMul(a[1][0], b[0][1]), cMul(a[1][1], b[1][1]))]
    ];
  }
  function m2Sub(a, b) {
    return [
      [cSub(a[0][0], b[0][0]), cSub(a[0][1], b[0][1])],
      [cSub(a[1][0], b[1][0]), cSub(a[1][1], b[1][1])]
    ];
  }
  function m2Add(a, b) {
    return [
      [cAdd(a[0][0], b[0][0]), cAdd(a[0][1], b[0][1])],
      [cAdd(a[1][0], b[1][0]), cAdd(a[1][1], b[1][1])]
    ];
  }
  function m2Scale(m, s) {
    return [
      [cScale(m[0][0], s), cScale(m[0][1], s)],
      [cScale(m[1][0], s), cScale(m[1][1], s)]
    ];
  }

  // ---------- S → T / T → S（分块公式） ----------
  /**
   * S 参数矩阵（N×N 复数，re/im）→ T 参数（N×N 复数）。
   * 2 端口标准公式：
   *   T = [[1/S21, -S22/S21], [S11/S21, S12 - S11·S22/S21]]
   * 4 端口分块公式（N/2 × N/2 子块）：
   *   A = S11 - S12·S22⁻¹·S21, B = S12·S22⁻¹
   *   C = -S22⁻¹·S21,          D = S22⁻¹
   *   分块 [A B; C D]
   */
  function sToT(s, N) {
    if (N === 2) {
      const s11 = s[0][0], s12 = s[0][1], s21 = s[1][0], s22 = s[1][1];
      const inv21 = cDiv([1, 0], s21);
      return [
        [inv21, cMul(cScale(s22, -1), inv21)],
        [cMul(s11, inv21), cSub(s12, cMul(cMul(s11, s22), inv21))]
      ];
    }
    if (N === 4) {
      // 分块（A=端口1,2 输入侧；B=端口3,4 输出侧）
      // S = [[S_AA, S_AB], [S_BA, S_BB]]，T = [[A,B],[C,D]]
      // 推导：aA = -S_BA⁻¹·S_BB·aB + S_BA⁻¹·bB → C=-S_BA⁻¹·S_BB, D=S_BA⁻¹
      //       bA = (S_AB - S_AA·S_BA⁻¹·S_BB)·aB + S_AA·S_BA⁻¹·bB → A,B
      const mk = (i0, i1, j0, j1) => [[s[i0][j0], s[i0][j1]], [s[i1][j0], s[i1][j1]]];
      const S_AA = mk(0, 1, 0, 1), S_AB = mk(0, 1, 2, 3), S_BA = mk(2, 3, 0, 1), S_BB = mk(2, 3, 2, 3);
      const invBA = m2Inv(S_BA);
      const A = m2Sub(S_AB, m2Mul(S_AA, m2Mul(invBA, S_BB)));
      const B = m2Mul(S_AA, invBA);
      const C = m2Scale(m2Mul(invBA, S_BB), -1);
      const D = invBA;
      return [
        [A[0][0], A[0][1], B[0][0], B[0][1]],
        [A[1][0], A[1][1], B[1][0], B[1][1]],
        [C[0][0], C[0][1], D[0][0], D[0][1]],
        [C[1][0], C[1][1], D[1][0], D[1][1]]
      ];
    }
    throw new Error(`去嵌目前仅支持 2 或 4 端口（当前 ${N} 端口）`);
  }

  /** T 参数（N×N 复数）转回 S 参数 */
  function tToS(t, N) {
    if (N === 2) {
      const T11 = t[0][0], T12 = t[0][1], T21 = t[1][0], T22 = t[1][1];
      const invT11 = cDiv([1, 0], T11);
      return [
        [cMul(T21, invT11), cSub(T22, cMul(cMul(T21, T12), invT11))],
        [invT11, cMul(cScale(T12, -1), invT11)]
      ];
    }
    if (N === 4) {
      // 分块 T = [A B; C D]，反推 S：
      // S_BA = D⁻¹, S_BB = -D⁻¹·B, S_AA = C·D⁻¹... 重新推导：
      // 由 C=-S_BA⁻¹·S_BB → S_BB = -S_BA·C；D=S_BA⁻¹ → S_BA = D⁻¹
      // B=S_AA·S_BA⁻¹ → S_AA = B·S_BA；A=S_AB-S_AA·S_BA⁻¹·S_BB → S_AB = A + B·S_BB
      const A = [[t[0][0], t[0][1]], [t[1][0], t[1][1]]];
      const B = [[t[0][2], t[0][3]], [t[1][2], t[1][3]]];
      const C = [[t[2][0], t[2][1]], [t[3][0], t[3][1]]];
      const D = [[t[2][2], t[2][3]], [t[3][2], t[3][3]]];
      const invD = m2Inv(D);
      // 推导：b2 = D⁻¹·a1 - D⁻¹·C·a2 → S_BA=D⁻¹, S_BB=-D⁻¹·C
      //       b1 = A·a2 + B·b2 = B·D⁻¹·a1 + (A - B·D⁻¹·C)·a2 → S_AA=B·D⁻¹, S_AB=A-B·D⁻¹·C
      const S_BA = invD;
      const S_BB = m2Scale(m2Mul(invD, C), -1);    // -D⁻¹·C
      const S_AA = m2Mul(B, invD);                  // B·D⁻¹
      const S_AB = m2Sub(A, m2Mul(B, m2Mul(invD, C))); // A - B·D⁻¹·C
      return [
        [S_AA[0][0], S_AA[0][1], S_AB[0][0], S_AB[0][1]],
        [S_AA[1][0], S_AA[1][1], S_AB[1][0], S_AB[1][1]],
        [S_BA[0][0], S_BA[0][1], S_BB[0][0], S_BB[0][1]],
        [S_BA[1][0], S_BA[1][1], S_BB[1][0], S_BB[1][1]]
      ];
    }
    throw new Error(`去嵌目前仅支持 2 或 4 端口（当前 ${N} 端口）`);
  }

  // ---------- N×N 复数矩阵工具 ----------
  /** N×N 复数矩阵乘法 */
  function mTMul(a, b, N) {
    const r = [];
    for (let i = 0; i < N; i++) {
      r.push([]);
      for (let j = 0; j < N; j++) {
        let re = 0, im = 0;
        for (let k = 0; k < N; k++) {
          const ak = a[i][k], bk = b[k][j];
          re += ak[0] * bk[0] - ak[1] * bk[1];
          im += ak[0] * bk[1] + ak[1] * bk[0];
        }
        r[i].push([re, im]);
      }
    }
    return r;
  }

  /** N×N 复数矩阵求逆（高斯-约当消元） */
  function mInv(m, N) {
    const aug = [];
    for (let i = 0; i < N; i++) {
      aug.push([]);
      for (let j = 0; j < N; j++) aug[i].push([...m[i][j]]);
      for (let j = 0; j < N; j++) aug[i].push(i === j ? [1, 0] : [0, 0]);
    }
    for (let col = 0; col < N; col++) {
      let piv = col;
      for (let r = col + 1; r < N; r++) {
        if (cAbs(aug[r][col]) > cAbs(aug[piv][col])) piv = r;
      }
      if (cAbs(aug[piv][col]) < 1e-15) {
        throw new Error('频点矩阵奇异，无法求逆（可能是直通网络或数值问题）');
      }
      [aug[col], aug[piv]] = [aug[piv], aug[col]];
      const pv = aug[col][col];
      for (let j = 0; j < 2 * N; j++) aug[col][j] = cDiv(aug[col][j], pv);
      for (let r = 0; r < N; r++) {
        if (r === col) continue;
        const factor = aug[r][col];
        for (let j = 0; j < 2 * N; j++) {
          aug[r][j] = cSub(aug[r][j], cMul(factor, aug[col][j]));
        }
      }
    }
    const inv = [];
    for (let i = 0; i < N; i++) {
      inv.push([]);
      for (let j = 0; j < N; j++) inv[i].push(aug[i][N + j]);
    }
    return inv;
  }

  // ---------- 去嵌主函数 ----------
  /**
   * 去嵌计算。
   * @param {Object} fixture  夹具 S 参数（TouchstoneParser 结果）
   * @param {Object} total    总测量 S 参数（TouchstoneParser 结果）
   * @param {Object} opts     { fixture2?: Object, mode?: 'sym'|'asym' }
   * @returns {{freq, s, ports, z0, name}} 去嵌后的 S 参数（DUT）
   */
  function deembed(fixture, total, opts) {
    opts = opts || {};
    const N = fixture.ports;
    if (total.ports !== N) throw new Error(`端口数不一致：夹具 ${N} 端口，总测 ${total.ports} 端口`);
    if (fixture.freq.length !== total.freq.length) {
      throw new Error(`频点数不一致：夹具 ${fixture.freq.length}，总测 ${total.freq.length}（去嵌要求相同频点）`);
    }
    for (let i = 0; i < fixture.freq.length; i++) {
      if (Math.abs(fixture.freq[i] - total.freq[i]) > 1e-6 * Math.max(Math.abs(fixture.freq[i]), 1)) {
        throw new Error(`频率不匹配：第 ${i + 1} 个频点 夹具 ${fixture.freq[i]} Hz vs 总测 ${total.freq[i]} Hz`);
      }
    }
    const nF = fixture.freq.length;
    const s = [];
    for (let i = 0; i < N; i++) {
      s.push([]);
      for (let j = 0; j < N; j++) s[i].push(new Float64Array(nF * 2));
    }

    const fixture2 = (opts.mode === 'asym' && opts.fixture2) ? opts.fixture2 : fixture;

    for (let f = 0; f < nF; f++) {
      const sF = extractS(fixture, f, N);
      const sF2 = extractS(fixture2, f, N);
      const sT = extractS(total, f, N);
      const tF = sToT(sF, N);
      const tF2 = sToT(sF2, N);
      const tT = sToT(sT, N);
      const invF = mInv(tF, N);
      const invF2 = mInv(tF2, N);
      // T_DUT = T_F1⁻¹ · T_total · T_F2⁻¹
      const tDut = mTMul(mTMul(invF, tT, N), invF2, N);
      const sDut = tToS(tDut, N);
      for (let i = 0; i < N; i++) {
        for (let j = 0; j < N; j++) {
          s[i][j][f * 2] = sDut[i][j][0];
          s[i][j][f * 2 + 1] = sDut[i][j][1];
        }
      }
    }

    return {
      freq: total.freq,
      s,
      ports: N,
      z0: total.z0,
      unit: total.unit,
      param: 'S',
      fmt: 'RI',
      name: `${total.name} 去嵌后 (DUT)`,
      freqs: nF
    };
  }

  /** 提取某频点的 N×N 复数 S 矩阵 */
  function extractS(data, f, N) {
    const m = [];
    for (let i = 0; i < N; i++) {
      m.push([]);
      for (let j = 0; j < N; j++) {
        m[i].push([data.s[i][j][f * 2], data.s[i][j][f * 2 + 1]]);
      }
    }
    return m;
  }

  global.Deembed = { compute: deembed, sToT, tToS };

})(typeof window !== 'undefined' ? window : globalThis);
