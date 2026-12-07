# 灵织绘梦 · 材质工坊 (LingHue)

一款桌面端 Minecraft 材质包制作工具：内置像素绘制器、快照回滚、原版对照与绘制队列，
一个项目导出 Java 版 + 基岩版双版本兼容包，并支持 Java 方块模型 / blockstate 的 3D 可视化编辑。
启动时自动检查 GitHub 新版本，多版本导出可一次生成多个游戏版本的 ZIP。

> **项目文件夹 = Java 材质包文件夹**：根目录就是 `pack.mcmeta` + `assets/`，放进
> `.minecraft/resourcepacks` 后改完贴图按 `F3+T` 即可热重载 —— 不用导出、不用打包。
> 中文名「灵织绘梦-材质工坊」（简称「绘梦」），英文 **LingHue**；GPL-3.0 开源、不收费。
>
> 代码库：<https://github.com/Qiuzhidabaobao/LingHue> · 更新日志：[CHANGELOG.md](CHANGELOG.md)
> · 交流群：**QQ 1136436393**

## 界面预览

| 贴图编辑器（多图层 / 调色板 / 原版对照） | 方块模型编辑器（表单 + 3D + gizmo） |
|---|---|
| ![贴图编辑器](docs/screenshots/editor.png) | ![模型编辑器](docs/screenshots/model.png) |

| 导入已有材质包 | 热测试（目录联接进 resourcepacks） |
|---|---|
| ![导入](docs/screenshots/import.png) | ![热测试](docs/screenshots/hot.png) |

| 文件树缩略图墙（直接看贴图） | blockstate 直接文本编辑 |
|---|---|
| ![缩略图墙](docs/screenshots/gallery.png) | ![blockstate 文本](docs/screenshots/blockstate.png) |

| 自绘 HSV 取色器 | 版本兼容（supported_formats / overlays） |
|---|---|
| ![取色器](docs/screenshots/picker.png) | ![版本兼容](docs/screenshots/settings-compat.png) |

## 功能（里程碑 M1–M8）

| 里程碑 | 能力 |
|---|---|
| M1 | Electron 骨架、IPC 白名单、**目录式项目（即 Java 材质包）**、`pack.mcmeta` 自动同步、文件树（含空文件夹/新建文件夹）、状态栏、旧版 `.mcproj` 自动迁移 |
| M2 | Canvas 2D 像素绘制器：铅笔/橡皮/填充/取色/直线/矩形/移动、最近邻缩放、撤销重做、多图层、调色板、对称、动画帧编辑、原版并排/叠加/闪烁对照、**3×3 连续贴图视图** |
| M3 | Java + 基岩导出引擎：`pack_format` 查表、1.13 路径改名、lang 格式转换、`terrain_texture.json`、`flipbook_textures.json`、基岩 `manifest.json`、增量/全量、校验报告、**一次批量导出多个版本** |
| M4 | 内容寻址快照（**只保留最新一份，自动回收旧 blob**）、三态文件对比树、单文件恢复/整体回滚、CSV/HTML 差异报告 |
| M5 | **导入现有材质包（文件夹 / zip / jar）**、原版 jar 参考索引（**打开项目后自动从 Mojang 官方源下载**）、依次绘制队列、三态进度看板 |
| M6 | 单张/平铺/动画播放/3D 方块预览（three.js） |
| M7 | 方块模型与 blockstate 编辑：JSON 往返、表单面板、3D 视口、TransformControls 拖拽（1/16 吸附 + 撤销联动）、引用校验 |
| M8 | 版本数据在线热更新（内置表兜底）、图层/调色板/对称等高级编辑、**一键热测试**、**项目级多版本兼容（自动创建 overlay 目录）**、**启动检查 GitHub 更新**、**设置内日志中心**、**自定义主题背景与自动对比文字** |

### 多版本兼容（Minecraft 原生方案）

项目支持 1.20.2+ 的 `pack.mcmeta` 多版本字段：

```jsonc
{
  "pack": { "pack_format": 16, "supported_formats": [16, 1024] },
  "overlays": {
    "entries": [{ "directory": "1.21.2", "formats": [37, 1024] }]
  }
}
```

- 设置 → **版本兼容** 可编辑支持范围与 overlay 目录列表（保留 `pack.mcmeta` 里的其他自定义字段）。
- 版本 overlay 目录（如 `1.21.2/assets/...`）在文件树中带「覆盖」标识；其中的模型 / blockstate /
  贴图可正常识别、编辑。
- 导出 Java 包时保留 `overlays` 与 `supported_formats`；基岩版会丢弃 overlay 并在报告中说明。
- 目标版本切换时只更新 `pack_format`，不会破坏多版本配置。
- 导出弹窗 → **多版本批量**：勾选多个 Java / 基岩版本并选择输出文件夹，一次生成多个独立 ZIP；
  可用「按兼容范围选择」自动勾选 `supported_formats` 覆盖的版本，同名文件会追加序号而不是覆盖。
- 版本兼容设置已移动到 **项目 → 项目设置**（只影响当前项目）；保存 overlay 时会自动创建
  `<目录>/assets/minecraft/{textures,models,blockstates,lang}`，空文件夹会显示在文件树中。
- 文件树支持右键 / 工具栏 **新建文件夹**。

### 绘制队列与变更报告

- 绘制队列保存在项目 `.linghue/project.json`，每个项目只保留一份。
- 默认以原版参考包的 `textures` 为对比来源，也可切换到原版其他文件夹或子目录。
- 项目中已经存在的贴图会显示为「已完成」，只把缺失项留给绘制。
- 队列看板可直接点选贴图开始绘制；贴图、模型、blockstate 编辑器都支持上一项/下一项，
  翻页前会自动保存当前编辑内容。
- 文件树最顶部显示绘制进度百分比行，可随时关闭并在绘制队列面板重新打开。
- 导出时可勾选 **同时导出变更说明 TXT**，在导出目录生成
  `项目名称-版本号-更新时间.txt`，按新增/修改分别列出贴图、模型、blockstate 和其他文件。

### 主题与外观

- 外观支持自定义 **强调色** 与 **背景色**（深色 / 浅色预设或取色器）。
- 文字颜色按背景亮度自动选择深色/浅色，保证浅色背景下也清晰可读。
- 选择会持久化到 `localStorage`，下次启动自动应用。

### 快速编辑

- 点击 blockstate 的 `.json` 会自动切到 **json表单**；任意对象（含根节点）都可「＋ 新建配置项」。
- **pack.mcmeta** 同样在 `json表单` 中打开，可直接编辑 `pack_format`、`supported_formats`、
  `overlays`、`description` 与自定义字段；保存后自动同步项目状态和 overlay 目录。
- 贴图工具栏的 **连续贴图** 按钮提供 3×3 平铺预览，只有中间方块可绘制，便于检查接缝。
- 贴图区右键可 **导入贴图… / 新建贴图…**；导入后自动打开贴图编辑器。
- 模型编辑器支持点击 3D 面直接选中对应面；面属性表按六面编辑，提供镜像 UV、删除面、
  自动 UV、清除 UV 与旋转 UV。
- 打开 / 新建 / 导入项目时显示扫描加载动画；后台从 **Mojang 官方下载源** 获取与目标 Java 版本
  匹配的原版客户端 jar（优先项目目标版本，找不到用官方最新 release），缓存后导入原版参考资源，
  不阻塞项目打开；失败只写日志。

### 快照与更新

- **快照只保留最新一份**：作为增量导出与文件对比的滚动基准，创建/更新时替换旧快照并回收旧内容块，
  项目内 `.linghue/snapshots/` 不会无限增长。
- **启动检查更新**：启动后自动读取 GitHub Releases（失败静默写日志）；发现新版本可立即更新
  （下载 → SHA-256 校验 → 启动安装程序）、暂不更新或跳过该版本。设置 → 更新 可手动检查与恢复。
- **设置 → 日志**：主进程 / 渲染进程的警告、错误与关键操作按天写入用户数据目录的 `logs/`，
  可在应用内搜索、筛选、复制、打开文件夹与清空。

## 项目结构

```
我的材质包/                 ← 项目 = Java 材质包（可直接放进 resourcepacks）
├── pack.mcmeta             ← 真正的资源包元数据；可含 supported_formats / overlays
├── pack.png
├── assets/                 ← 基础版本资源
│   └── minecraft/{textures,models,blockstates,lang}/…
├── 1.21.2/                 ← 可选：版本 overlay（结构同上，游戏按版本自动选择）
│   └── assets/minecraft/…
└── .linghue/               ← LingHue 内部数据（游戏会忽略）
    ├── project.json
    ├── snapshots/
    └── reference/
```

- **打开 = 导入**：直接打开一个材质包文件夹即可就地成为项目（只新增 `.linghue/`，不动你的文件），
  适合已经放在 `resourcepacks` 里的包；zip / 原版 jar 会解包到指定位置，jar 只提取
  `textures/lang/models/blockstates`。
- **热测试**：工具栏「🔥 热测试」把项目目录联接（Windows junction，无需管理员）或复制到
  `.minecraft/resourcepacks`；之后游戏中按 `F3+T` 重载即可看到修改，**无需导出**。
- **旧版兼容**：`.mcproj` 单文件项目打开时会自动解包为同目录下的材质包文件夹（原文件保留）。
- **界面**：文件树可切换「列表 / 缩略图」，贴图直接预览；blockstate 默认以 JSON 文本编辑；
  调色板内置自绘 HSV 取色器；设置中可切换软件色调并查看「关于」（版本号 / 代码库 / 更新日志 / 交流群）。
- **版本号**：由作者确认发布时更新，规则与发布步骤见 [docs/版本管理.md](docs/版本管理.md)
  和 [docs/开发指南.md](docs/开发指南.md)，改动记录见 [CHANGELOG.md](CHANGELOG.md)。
  软件版本采用四段式 `x.x.x.x`，最后一段为内部测试号；当前为 `0.6.0.1`（内部测试）。

## 开发

```bash
npm install
npm run dev          # Vite + Electron 热重载
npm run typecheck    # 主进程 + 渲染进程类型检查
npm test             # vitest 单元测试
npm run build        # 构建 dist/main、dist/preload、dist/renderer
npm run smoke        # 启动构建产物并截图到 artifacts/smoke.png
npm run smoke -- --demo --multi   # 建示例项目并截多面板图 + 真实导出
npm run dist:win     # electron-builder 打包 Windows 安装器
npm run release:win  # 类型检查 + 测试 + 构建 + 安装包
npm run github:dry   # 预览将要提交到 GitHub 的文件变化（无需 token）
npm run github:push  # 发布到 GitHub（需要 token，见 docs/版本管理.md）
```

> Windows 环境注意：若 shell 里存在 `ELECTRON_RUN_AS_NODE=1`，`npm run dev` / `npm run smoke`
> 会自动清除后再启动 Electron，避免把 Electron 当 Node 运行。`npm run smoke` 使用独立的
> `artifacts/.smoke-profile` 用户目录，因此即使本机已安装并运行 LingHue，也可以同时跑冒烟测试。

## 架构

```
src/
├── main/          Electron 主进程：窗口、IPC 白名单、项目目录、快照、导入、导出、热测试、版本数据、日志、更新
│   ├── services/  projectStore / snapshotService / referenceService / packImporter / hotInstall /
│   │              exportEngine / versionService / homeService / logService / updateService / minecraftService
│   └── utils/     fsx（路径安全、原子写）/ hash（blake3）/ zip（fflate）/ thumbnail
├── preload/       contextBridge 白名单 API（window.api）
├── shared/        双端共享类型、版本表、路径映射、动画 mcmeta、模型格式、主题调色板
└── renderer/      React 界面：启动页、工作区（贴图 / 模型 / JSON / 文本 / 预览 / 对比 / 队列）、弹窗与设置
```

- **进程边界**：文件读写、ZIP、哈希、导出打包、网络（更新检查/下载、版本数据）都在主进程完成；
  渲染进程只通过 `window.api` 的 IPC 白名单访问，`contextIsolation` 开启，渲染进程不直接碰 fs。
- **网络**：更新检查与下载使用 Electron `net.fetch`（遵循系统代理与证书），安装包落地后校验 SHA-256；
  版本数据在线源不可用时静默回退内置表。
- **写入策略**：每次编辑直接落盘（所以热测试能立刻生效），单个文件用临时文件 + rename 原子写；
  需要“后悔药”时用快照（内容寻址、只保留最新、自动 GC）。
- **快照与对比**：最新快照基准 + 三态差异 + 单文件/整体回滚；导出前可自动快照。
- **日志**：主进程统一写入按天滚动的文本日志，渲染进程 warn/error 与未捕获异常经 IPC 汇总到同一处。

## 测试

```bash
npm test
```

重点模块（项目目录/原子写、导出打包、快照存储、导入与热测试、路径映射）附单元测试。
完整验收记录见 [docs/验收清单.md](docs/验收清单.md)。

## 已知取舍

- 项目直接在工作目录内修改（实时生效），大项目的快照首次保存会占用较多磁盘；快照只保留最新一份，
  旧内容块会在下次更新快照时自动回收。
- 基岩版导出支持贴图、语言与翻页动画；默认读取本机官方基岩客户端自带的
  `data/resource_packs/vanilla`（Microsoft Store 安装目录或用户资源包目录），本机没有时从 Mojang 官方
  `Mojang/bedrock-samples` GitHub 模板读取键/路径索引，按原版真实路径与图集键转码
  （例如 `granite → stone_granite`、`water_still → atlas_tile: still_water`）。
  可在「设置 → 常规 → 原版资源来源」选择自动/仅本机/仅在线；官方 Bedrock Dedicated Server 压缩包只带
  chemistry、不含 vanilla 贴图，因此不作为索引来源。索引只包含键与路径的 JSON，不缓存或分发任何原版 PNG；
  网络不可用时回退本地缓存与内置命名表，离线且无完整索引时只对已知原版贴图跳过图集键
  （避免覆盖原版多路径变体），自定义新贴图仍会生成键。声音/实体映射仍为二期（D7），Java 模型/blockstate 仍丢弃（D9）。
- 首版模型编辑只支持方块模型，物品模型后置。
- 版本数据在线源不可用时静默使用内置表（R2）。
- 首版安装包略超 100MB（Electron 45 基线），详见验收清单的 R6 复盘。

## 许可证

GPL-3.0，见 [LICENSE](LICENSE)。

## 交流

QQ 交流群：**1136436393**。软件内「设置 → 关于 → 加入交流群」会在检测到 QQ 运行时直接打开发起加群页面；
未检测到 QQ 时会复制群号，打开 QQ 搜索添加即可。
