# 定种多功能搜索器（All-In-One Finder）

**简体中文** | [English](README.en.md)

面向 Minecraft Java 版1.18+的**定种**桌面工具：在同一个窗口里浏览种子地图，并运行多种结构 / 地形搜索，打包形态为 Windows exe文件。

## 功能

### 种子地图

- 输入世界种子与游戏版本，浏览**主世界 / 下界 / 末地**群系地图
- 支持大型生物群系、采样 Y、坐标网格、缩放与平移
- 叠加常见结构与地物图标（可按类型勾选）
- 可选「展示地形」：**只在 1:1**（1 格 = 1 像素）绘制真实地表高度，叠加高程阴影，底图仍是群系颜色；1:4 及更远只显示群系地图。地形、洞穴/峡谷开口与岩浆海是同一个开关，不再有独立的洞穴选项，也没有等高线/边界线叠加
- 洞穴层由 **loots** worldgen 绘制（噪声奶酪洞 + carver 峡谷/隧道 + aquifer）；采样切面为空时下探到空洞底板。岩浆开口以橙色半透明填充，水开口与干开口仍写入 mask 但不单独标注
- 采样 Y 低于 256 时（含负值），高过采样高度的固体按采样高度削平；切面落在空洞内则显示该空洞底板（地图高度与悬停 `Y=` 为显示高度）。削平列保留原群系颜色，采样高度在岩浆面以下时悬停不再标注岩浆
- 地表低于岩浆面（y ≤ -55）的格子统一按岩浆绘制（原版世界底部岩浆海），因此底层洞穴与空洞会显示为橙色；悬停 `Y=` 为最顶层固体方块（找不到固体时为 -64，标“理论值”），`lava=-54` 表示该列是岩浆海
- 坐标跳转、 `/tp` 或 `(x, z)` 文本解析坐标
- 可选绘制刷怪环（24 / 128）辅助规划挂机点
- 会话可导出 / 导入

### 搜索器

| 搜索器               | 用途                                                                                                             |
| -------------------- | ---------------------------------------------------------------------------------------------------------------- |
| **低 Y 女巫小屋**    | 在给定范围内搜索低Y女巫小屋，支持单种子 / 种子列表                                                               |
| **河流**             | 搜索刷怪环（24 < 距离 <= 128）内河流面积最大的点，可选计入溶洞面积                                               |
| **低 Y 溶洞**        | 搜索刷怪环（24 < 距离 <= 128）内低Y存在溶洞的区域，可设置采样Y范围，可手动启用实验性 GPU 粗筛                    |
| **大坑低 Y 溶洞**    | 在部分种子中以远快于正常搜索的速度寻找「大坑」类低Y溶洞，可设置采样Y范围                                         |
| **史莱姆搜索器**     | 搜索刷怪环（24 < 距离 <= 128）内史莱姆生成面积最大的挂机点，可选按 y=-63 群系折算                                |
| **二联海底神殿**     | 搜索二联海底神殿（要求二联神殿100%面积在刷怪环内）                                                               |
| **多联海底神殿**     | 搜索三/四连海底神殿，可选单假人 / 双假人 / 单门三种面积口径，展示对应有效面积                                    |
| **下界要塞十字路口** | 搜索**灵魂沙峡谷**中的二联/三联/四联十字路口（要求周围64格半径内无其他群系）                                     |
| **下界要塞大范围**   | 搜索整体跨度（长/短边、高度）大于要求的要塞，支持边境四角模式                                                    |
| **试炼刷怪笼**       | 搜索密室统计窗口内折算刷怪笼最多的挂机点，窗口支持圆形 / 方形                                                    |
| **紫水晶母岩**       | 搜索玩家随机刻范围内母岩、晶洞数最多的挂机点，支持自动调用GPU进行粗筛                                            |
| **全花种**           | 搜索主世界全花种农场选址，要求窗口范围内包含繁花森林 / 苍白花园 / 沼泽，可选包含桦木、樱花树林，支持查看地狱群系 |

支持单种子或种子列表、线程数、搜索范围（默认正方形或世界边界）、进度与暂停/停止；结果统一按各搜索器规则排序并截断前 1000 条后导出。

低 Y 溶洞页可设置采样 Y 范围（默认 -63..-51，跨度上限 48 层）；计分以挂机点 Y=-40 为球心，逐层统计 24~128 球壳内的洞穴/河流格（球壳内全部计入，不再按区块裁剪），再按层数取平均。该页默认河流折算系数 0.70、面积占比 70%。大坑低 Y 溶洞页也有同一组 Y 范围填框，并按相同的球壳规则计算（不计河流面积）。

地图与结构定位底层依赖 [cubiomes](https://github.com/xpple/cubiomes)（`tools/cubiomes`）。

### 战利品图层（`tools/loots`）

地图页新增「展示战利品」开关，位于「展示地形」下面。勾选后，对当前已显示的结构求值目标战利品，并把命中位置标记在地图上；未勾选时不请求、不绘制任何战利品标记。

- **逐坐标型**：远古城市、林地府邸、下界要塞、堡垒遗迹、末地城、要塞、海底遗迹、古迹废墟、废弃矿井、试炼密室（Creator 陶罐）。
  - 有目标内容的箱子/方块画成可点击的圆环，圆环颜色来自纹饰类型；无目标内容的箱子/方块不标记。
  - 点击圆环可打开结构信息卡查看坐标与命中内容。
  - 海底遗迹、古迹废墟等命中位置是**方块**（可疑沙/可疑砂砾），不是箱子；信息卡会显示为「方块」。
  - 幽静（Silence）箱子使用专用图标，不画圆环。
  - 堡垒遗迹的猪灵旗帜图案（`piglin_banner_pattern`）用粉色圆环标出对应箱子；与纹饰同箱时优先显示纹饰颜色。
  - **远古城市/古迹废墟/试炼陶罐不设 12 条上限**：古城列出全部命中箱子；古迹废墟列出全部有模板的方块（不输出没有模板的方块，每行标出该方块对应的模板）；试炼密室的 Creator 陶罐和 flow/guster/scrape 纹样陶罐也全部列出。
  - **唱片**：Pigstep、Otherside、Relic、Bounce、Creator（八音盒）与 5 号碎片统一用唱片色；Bounce/Creator 使用独立图标，出现即覆盖其他类别（幽静除外）。5 号碎片逐箱显示数量，不汇总“9 个可合成”。废弃矿井箱子矿车在已验证样本中逐箱精确，不再显示“（近似）”或虚线圈；少数受区块生成顺序影响的样本见下方「已知限制」。
  - **试炼密室**：标出真正开出 Creator（八音盒）的陶罐，以及 flow/guster/scrape 纹样陶罐；陶片按模板名映射，坐标与 26.3 服务端一致（Creator 陶罐的 loot seed 偏差见「已知限制」）。
  - **陶片**：21 种精确跟踪（古迹废墟 7、试炼纹样陶罐 3、暖海底 3、寒带海底 4、沙漠神殿 4）统一用陶片色；沙漠水井 2 种暂未精确模拟，开战利品+陶片时显示 `?`。古迹/海底/试炼逐方块或陶罐标记；沙漠神殿在结构图标角落显示陶片角标，信息卡列出含陶片可疑沙的坐标（xz）。
- **战利品类别筛选**：勾选「展示战利品」后显示「杂项 / 模板 / 唱片 / 陶片」四个复选框（默认全开），只影响绘制和信息卡，不改变 native 求值。未选中的类别不画圆环/角标、不列信息卡；只选“唱片”时显示 Otherside 地牢不支持提示。
- **已知限制（战利品坐标/内容）**：以下项目已实现，但未达到“逐箱/逐方块与实机一致”，界面不做近似标记，以此处为准：
  - **废弃矿井（Bounce 来源）**：结果依赖区块生成顺序（怪物房、岩浆湖等跨区块写入）。按 oracle 的升序回放时，少数与怪物房重叠的矿井仍可能差 1–2 个箱子，可能漏报或误报 Bounce。
  - **试炼陶罐（Creator 来源）**：陶罐位置/模板精确；47 个 loot seed 中 26 个与 oracle 一致，Creator 八音盒的判定可能受影响。纹样陶片（flow/guster/scrape）只按模板名映射，不受影响。
  - **海底遗迹（暖/寒陶片）**：可疑方块坐标仍不精确（暖海底样本 23 vs oracle 29；寒带 10–13 vs 5–9，大遗迹 87 vs 57）。陶片内容由战利品表精确求值，但位置不保证。
  - **古迹废墟（Relic + 7 陶片）**：8 个实机样本中 6 个坐标一致，2 个差 1 格或位置不同。
  - **版本验证**：世界生成（结构坐标/区块）的 Java oracle 仅能在 26.3 上运行；战利品表（唱片/陶片等）的多版本结果由 `generate_golden.py` 的多版本 golden oracle 覆盖——它直接读取 1.18.2–26.3 各版本 jar，用独立的 Python 实现生成期望值，`loots-goldentest` 对**每个受支持版本**逐 seed 比对（含 6 张唱片与 23 种陶片的位掩码）。
- **仅提示型**：海底神殿、沙漠神殿、丛林神殿、掠夺者前哨站、沉船。
  - 不显示箱子/方块坐标，只在原结构图标角落叠加对应图标。
  - 前哨站有悦灵时右上角叠加悦灵，有哨兵模板时右下角叠加哨兵；两者都有则同时叠加。信息卡显示「包含：悦灵笼 ×N、哨兵盔甲纹饰」，有哪个显示哪个，悦灵笼数量来自精确 jigsaw 放置。
  - 沙漠神殿/丛林神殿/沉船分别叠加沙丘/荒野/海岸模板。
  - 海底神殿有海绵房时，在神殿图标右上角叠加海绵。
  - 模板/悦灵叠加只保留 `allay_loot`、`trim_dune`、`trim_coast`、`trim_sentry`、`trim_wild` 五个源图标；幽静和海绵沿用已有专用图标；底图位置和尺寸不变。
- 主世界、下界、末地的结构勾选项现在同页展示；切换维度只切换地图内容，不切换图标类别。
- 远古城市、林地府邸、堡垒遗迹不再绘制外框。

技术实现：

- 代码位于 `tools/loots` 子模块，主程序通过 `libloots` 链接；结构位置由 `tools/cubiomes` 提供，战利品所需的精确地形、古城布局和末地门房间由 loots 内置 worldgen/stronghold 提供。
- 战利品表、模板、jigsaw 和箱子布局等生成数据头已提交，克隆后无需 Minecraft jar 即可构建。
- 26.3 Java 查询只作为对照 oracle，不进入发行包。
- 要塞末地门房间坐标由 loots 的 `stronghold.h` API 提供，地图不再依赖 geode 的要塞模拟器。要塞图书馆眼眸纹饰在 1.20.1–26.3 使用按版本提取的图书馆战利品表；1.18–26.3 的 portal/eye 框架路径共用。
- `tools/loots/tests/`、`tools/loots/tools/` 是开发数据/测试工具，已由 loots 子模块的 `.gitignore` 排除，不参与主程序打包。

当前精度说明：

- 26.3 的远古城市、林地府邸、末地城、要塞已逐项核对；古城和府邸的布局/箱子坐标在 1.19.2–26.3 已与 26.3 对照。1.19.2 的府邸没有盔甲纹饰模板，不显示模板和箱子。
- 堡垒遗迹、古迹废墟、掠夺者前哨站悦灵笼统一使用 loots 的共享精确 JigsawPlacement，覆盖 **1.20.1–26.3**；前哨站悦灵额外覆盖 **1.19.2**（模板/pool/配置相同，地形 profile -3）。1.20.1+ 这些版本的 jigsaw 数据完全一致，只有地形高度按版本组不同。堡垒遗迹的 piece 展开、箱子 X/Y/Z、lootSeed、宝藏箱子和猪灵旗帜图案与版本无关；测试覆盖 15 个堡垒起点（13 个 treasure 变体）。
- 古迹废墟使用版本化 `WORLD_SURFACE_WG` 高度和 RuleProcessor/CappedProcessor/AppendLoot 链；1.20.1/1.21.10/1.21.11 的真实 jar 对照样本在 1.20.1–26.2 上逐考古方块、表、seed 和纹饰结果一致。前哨站使用同一份数据和版本化高度、`outpost_rot` 存活判定，piece、箱子、seed 和悦灵笼数量与 jar 对照样本一致。
- 下界要塞在正确起始坐标下 cubiomes 的 X/Z piece 图与 26.3 一致；loots 已补上 `moveInsideHeights` 的 Y 修正，并按 Java 的转弯走廊局部坐标重算箱子。`16080,24544` 和 `15360,26640` 的箱子坐标、Y、lootSeed 与 26.3 oracle 一致。1.20+ 共用该 Y/箱子模拟路径；1.16/1.17 不应用 1.18+ 的 Y 整体偏移。已用 1.20.1/1.21.5/1.21.11 源码核对，前哨站与堡垒遗迹的 placement 数据在 1.20.1–26.3 未变化。
- 海底遗迹嗅探兽蛋/可疑沙使用 loots 共享的 1.20.1–26.3 模板、箱子表和处理器数据；暖水可疑沙坐标与 26.3 oracle 一致，1.20+ 使用对应版本地形。地形更新和结构重叠仍可能影响最终世界状态。
- 试炼密室陶罐使用 loots 的独立 layout + post-process RNG 复算；seed 0、结构 `-800,-1008` 的 47 个陶罐坐标/模板/loot seed 与 26.3 服务端完全一致。
- **废弃矿井**：已把 geode 的 1:1 矿井生成器搬进 loots（`src/mineshaft/mineshaft_gen.*`），piece 图/方向/section/真实 `dy` 与 26.3 服务端一致；箱子回放按 26.3 `MineShaftCorridor.postProcess` 逐条复刻方块状态与 RNG（`src/mineshaft/block_view.h`），并实现 structure set 的普通/恶地变体选择与各自的 post-process index。seed 0 的 7 座固定样本（含恶地、真正的 mesa、液体跳过、蜘蛛走廊、铁轨）共 33 个箱子坐标与 loot seed 全部与 26.3 oracle 一致；1.18.2–1.21.10 各版本 jar 的矿井 piece/post-process 代码已逐版本反编译对拍，与 1.21.11 逻辑一致，因此 **1.18.2–26.3 全版本都不再标“近似”**。step 1–3 的 feature（怪物房等）会跨区块写入方块，vanilla 结果因此依赖区块生成顺序；与怪物房重叠的少数矿井仍可能差 1–2 个箱子，详见 `docs/loot-layers-integration-status.md` §6。

模块的构建方式、CLI、目录结构和数据生成说明见 [tools/loots/README.zh-CN.md](tools/loots/README.zh-CN.md)。

## 技术概览

| 层       | 技术                                                            |
| -------- | --------------------------------------------------------------- |
| 桌面壳   | **Tauri 2**（三端；`src-tauri/`）+ 过渡期仍保留的 Win32 + WebView2 宿主 |
| 前端     | Vite + TypeScript（手写 DOM，无 React/Vue）                     |
| 原生引擎 | C/C++ 共享库（cubiomes 地图与全部搜索器），稳定 C ABI + JSON    |
| 进程模型 | 壳 + **`aio-engine` sidecar**（stdin/stdout 长度前缀 JSON）；旧宿主仍可用同 exe `--engine` |
| 打包     | Tauri bundle（Win/macOS/Linux 脚本）+ 旧 NSIS portable（WebView2） |

## 开发与打包

环境要求：Node.js（建议 ≥ 22）。引擎：Windows 用 MSYS2 UCRT64 的 GCC / CMake / Ninja；macOS/Linux 用 Clang 或 GCC + CMake/Ninja。Tauri 壳还需要 Rust 稳定版与各平台 WebView 依赖。旧 WebView2 路径另需 Evergreen 运行时。

`npm install` 会装前端检查工具与 `@tauri-apps/cli`。引擎/宿主/Tauri 的原生编译在有工具链的机器上执行；**可以只合入源码，稍后再在目标 OS 上打包**。

### 三端一键打包（推荐）

在**目标操作系统**上双击或执行根目录脚本（含 submodule、`npm install`、前端、引擎、Tauri 打包 → `release/`）。不支持在一台机器上无交叉环境打出三端包。

| 平台 | 脚本 | 产物（示例） |
|------|------|----------------|
| Windows x64 | [`build-win.bat`](build-win.bat) | `release/All-In-One Finder <ver>-windows-x64.msi` / `.exe` |
| macOS | [`build-macos.sh`](build-macos.sh) | `release/All-In-One Finder <ver>-macos-arm64.dmg`（或 x64） |
| Linux | [`build-linux.sh`](build-linux.sh) | `release/All-In-One Finder <ver>-linux-x64.AppImage` |

```powershell
# Windows
.\build-win.bat

# macOS / Linux
bash build-macos.sh
bash build-linux.sh

# 或 npm 别名（同上）
npm run package:win
npm run package:mac
npm run package:linux
npm run package:tauri   # 按当前 OS 分发
```

可选环境变量：`AIO_SKIP_NPM_INSTALL=1`、`AIO_SKIP_FRONTEND=1`、`AIO_SKIP_ENGINE=1`（跳过已完成的步骤）。

### 分步命令 / 旧 WebView2

```powershell
git submodule update --init
npm install

npm run build          # 前端 → dist/
npm run engine         # Windows：共享库 + aio-engine → native/build-engine/
npm run engine:unix    # macOS/Linux：同上
npm run host           # 旧 WebView2 宿主（过渡期）
npm run package        # 旧 NSIS portable（等同 package:webview2）
.\build-webview2.bat   # 旧路径一键：frontend+engine+host+NSIS
```

开发与回归：

```powershell
npm run dev            # 旧 WebView2：Vite 5173 + 宿主 --dev
npm run dev:tauri      # Tauri dev（需 Rust + 已编好的 aio-engine）
npm run regression     # 约 30 个原生用例，经 aio-engine --serve
npm run verify         # 旧 NSIS 发布门禁
npm run verify:tauri   # Tauri 产物精简门禁（Windows）
```

代码检查与格式化：

```powershell
npm run typecheck       # tsc --noEmit（strict 模式全量类型检查）
npm run lint            # ESLint（类型感知规则：未使用变量、悬空 Promise 等）
npm run lint:fix        # 同上，并自动修复可修复项
npm run check           # typecheck + lint，提交前建议跑这一条
npm run format          # Prettier 写入 src/、scripts/ 与根目录配置
npm run format:check    # Prettier 只校验不写入（CI 用）
npm run regression:compare  # 对比两份回归产物（基线 vs 本次）是否逐字节一致
```

回归产物默认写入 `test-results/`（已在 `.gitignore` 中忽略），不再落在仓库根目录。`scripts/scratch/` 存放临时排查脚本，同样不参与版本控制，可自由复用。

说明：

- 便携版解压到 `%TEMP%` 运行；会话优先保存到 `%LOCALAPPDATA%\All-In-One Finder\session`。若该位置不可写，会自动回退到 `%APPDATA%\All-In-One Finder`、`Documents\All-In-One Finder` 或 `%TEMP%\All-In-One Finder`；WebView2 配置与试炼/紫水晶检查点也放在同一个可写基目录下。可用环境变量 `AIO_SESSION_BASE` 强制指定基目录。旧版放在 exe 旁的 `session/map.json` 会在首次启动时自动迁移。
- `npm run engine` 需要子模块就位；Windows 仍用 MSYS2 UCRT64（浮点口径与 x86_64 AVX2）。`npm run engine:unix` 走同一套 CMake，aarch64 会跳过 AVX2 TU。
- GPU 粗筛是可选的运行时功能：OpenCL 在各平台动态加载（如 `OpenCL.dll` / `libOpenCL.so` / `OpenCL.framework`），编译与打包不需要 NVIDIA 显卡、CUDA 或 OpenCL SDK；没有可用设备时自动回退 CPU。溶洞页的开关首次默认关闭，勾选后会写入会话；引擎的 stderr（含 OpenCL 设备信息）写入会话目录下的 `engine.log`，不再与 JSON 协议通道混用。
- Tauri 与旧 WebView2 宿主并行：前端仍通过 `window.aio` / `__AIO_RPC__` 通信；Tauri 注入 `src-tauri/web/bridge.js`，旧宿主继续用 `native/host/web/bridge.js`。
- 不要对搜索子模块执行 `--recursive`：它们自带的 `cubiomes/` 必须保持未初始化，引擎只编译共享的 `tools/cubiomes`，否则会出现重复或版本不一致的 cubiomes 头文件。
- 河流内核（DrownedCombinedFinder）沿用了历史路径 `tools/river`，内容已从旧的 RiverFinder JNI 换成本引擎；上游仓库里名为 `river-native`，但本仓库的目录名与 `.gitmodules`、`native/CMakeLists.txt` 均使用 `tools/river`。
- 仓库根目录只保留源码与配置：原生构建产物由 CMake/Ninja 统一放在 `native/build*`（已被忽略），前端产物在 `dist/`，打包产物在 `release/`。
- WebView2 需要 2021 年后的 Evergreen 运行时（`ICoreWebView2_3`）；缺失时启动会弹窗提示安装。

## TODO

1. 无史莱姆区块搜索器
2. 地牢搜索器
3. Windows/Linux/Mac三端打包

## 许可

本项目以 **GNU 通用公共许可证第 3 版（GPLv3）** 分发，SPDX 标识：`GPL-3.0-only`。  
Copyright (C) 2026 SunnySlopes

完整条款见仓库根目录的 [LICENSE](LICENSE)，或 <https://www.gnu.org/licenses/gpl-3.0.html>。要点：

- 你可以自由运行、研究、修改和再分发本软件，商业使用亦被允许；
- 再分发（包括修改后的版本）时，必须以 GPLv3 提供完整的对应源代码，保留版权与许可声明，并标明修改；
- 本软件不提供任何担保，详见许可证第 15、16 条。

## 致谢

感谢所有人的贡献，没有你们的贡献，就没有这款搜索器

- 界面作者：SunnySlopes，设计参考自SlimeFinderGUI，作者：Bot_City
- 地图展示：https://github.com/xpple/cubiomes ，作者：Cubitect、xpple
- 低Y女巫小屋：https://github.com/M33Galaxy/LowYSwampHutFinderBase ，作者：M33三角座星系、SunnySlopes
- 河流：https://github.com/SunnySlopes/DrownedCombinedFinder ，作者：打野别说话
  （河流内核衍生自 https://github.com/Melationin/RiverFinder ，作者：若莫）
- 低Y溶洞、大坑低Y溶洞：https://github.com/SunnySlopes/LowYDripstoneCaveFinderBase ，作者：SunnySlopes
- 史莱姆区块：https://github.com/CITYWIDESIGN/SlimeRadar 、
  https://github.com/CITYWIDESIGN/SlimeOptimizer ，作者：Bot_City
- 二联海底神殿：https://github.com/SunnySlopes/doubleMonumentFinderBase ，作者：SunnySlopes
- 多联海底神殿：https://github.com/SunnySlopes/DoubleMonumentForFixedSeed ，作者：浅唱清辞、SunnySlopes
- 地狱堡垒十字路口、地狱堡垒大范围：https://github.com/SunnySlopes/FortressFinderBase ，作者：SunnySlopes
- 试炼刷怪笼：https://github.com/SunnySlopes/trial-spawner-native ，作者：打野别说话
- 紫水晶母岩：https://github.com/SunnySlopes/geode-native ，作者：打野别说话
- 全花农场：https://github.com/SunnySlopes/FlowerFinderBase ，作者：SunnySlopes
- 战利品图层：https://github.com/SunnySlopes/LootsFinder ，作者：SunnySlopes
- 其中低Y溶洞搜索器和繁花搜索器感谢M33三角座星系的指导
