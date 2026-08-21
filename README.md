# SNP Viewer

一个纯浏览器端的 **Touchstone (S参数) 文件查看与分析工具**，无需任何后端或安装依赖，直接用浏览器打开即可使用。支持 S 参数曲线绘制、**混合模式（SDD/SDC/SCD/SCC）分析** 以及 **去嵌（De-embedding）**。

![S参数界面](docs/screenshot-sparam.png)

## 功能特性

- **Touchstone 文件解析**：支持 v1.0 / v2.0 格式，`.s1p` ~ `.sNp`，兼容 RI / MA / DB 数据格式，支持拖拽或点击导入。
- **S 参数可视化**：幅度 dB / 相位 / 实部 / 虚部四种视图，基于 Canvas 绘制，支持缩放、重置、图例显隐。
- **混合模式分析**：由单端 S 参数经正交变换得到差分/共模 S 参数（S_mm = T·S·Tᵀ），输出 SDD / SDC / SCD / SCC 四类曲线。
- **差分对灵活配置**：可自定义差分对数量与端口映射，未配置的差分对不显示曲线。
- **去嵌（De-embedding）**：基于 T 参数级联法还原被测件 DUT，支持对称 / 非对称两种夹具模式，适用于 2 端口与 4 端口网络。
- **曲线显隐控制**：默认仅显示端口 1 曲线，可一键切换"仅端口 1 / 全部显示 / 全部隐藏"。
- **频点精准定位**：支持 `5.5 GHz`、`5500 MHz`、`5.5e9` 等格式，定位后绘制红色标记线并更新读数面板。
- **数据导出**：导出 CSV 数据或保存为 PNG 图片。

## 快速开始

由于是纯静态项目，直接用浏览器打开 `index.html` 即可：

```bash
# Linux / macOS
open index.html

# Windows
start index.html
```

也可以借助任意静态文件服务器访问（可选）：

```bash
python -m http.server 8000
# 然后访问 http://localhost:8000
```

首次打开会看到空状态界面。可导入 `samples/` 目录下的样本文件体验各项功能。

## 混合模式

切换差分对配置后点击"应用并计算"。

![混合模式界面](docs/screenshot-mixedmode.png)

- **差分对**：差分 (differential) 与共模 (common) 两种模式，行/列顺序为 `[d1, c1, d2, c2, ...]`。
- **命名约定**：`SDD` = 差分到差分，`SDC` = 差分到共模，`SCD` = 共模到差分，`SCC` = 共模到共模。
- 端口数必须为偶数；每个差分对由两个物理端口组成，可自定义映射。

## 去嵌

在"去嵌"标签页选择总测文件与夹具文件后点击"执行去嵌"。

![去嵌界面](docs/screenshot-deembed.png)

测量模型：`夹具1 (F) · 被测件 (DUT) · 夹具2 (F')`

- **对称去嵌**：两侧夹具相同，`T_DUT = T_F⁻¹ · T_total · T_F⁻¹`
- **非对称去嵌**：两侧夹具不同，`T_DUT = T_F1⁻¹ · T_total · T_F2⁻¹`

要求总测文件与夹具文件的端口数、频率点一致。去嵌结果同样支持混合模式分析。

## samples 样本文件

| 文件 | 说明 |
| --- | --- |
| `dut_2port.s2p` / `dut_4port.s4p` | 被测件 DUT |
| `fixture_2port.s2p` / `fixture_4port.s4p` | 测试夹具 |
| `total_2port.s2p` / `total_4port.s4p` | 夹具+DUT 的总测文件（用于去嵌） |
| `diff_pair_2port.s2p` / `diff_pair_4port.s4p` | 耦合差分对（含近端/远端串扰） |

## 项目结构

```
.
├── index.html          # 主页面
├── css/style.css       # 样式
├── js/
│   ├── parser.js       # Touchstone 文件解析
│   ├── chart.js        # Canvas 图表引擎（绘制/缩放/标记线）
│   ├── mixedmode.js    # 混合模式 (SDD/SDC/SCD/SCC) 计算
│   ├── deembed.js      # 去嵌算法（T 参数级联法）
│   └── app.js          # 应用逻辑与界面交互
├── samples/            # 演示用的 Touchstone 样本
└── docs/               # 文档截图
```

## 技术说明

- **去嵌原理**：采用网络分析仪标准的 T 参数级联法。S↔T 分块变换处理 2 端口（1×1 分块）与 4 端口（2×2 分块）网络。
- **混合模式**：由单端矩阵左乘/右乘正交变换矩阵 `T` 得到，`S_mm = T · S · Tᵀ`，可用部分差分对（T 矩阵 M×N，M=2P）。
- 全部逻辑在浏览器本地运行，文件不上传，数据安全。