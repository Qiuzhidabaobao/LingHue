# LingHue v0.1.0（灵织绘梦 · 材质工坊）

首个可运行版本，覆盖 M1–M8 全部里程碑。

## 主要功能

- **项目即材质包**：项目根目录就是 Java 资源包（`pack.mcmeta` + `assets/`），可直接放进
  `.minecraft/resourcepacks`，改完按 `F3+T` 热重载；内部数据放在 `.linghue/`（游戏忽略）。
- **导入现有材质包**：文件夹就地打开、资源包 zip 完整解包、原版 jar 仅提取
  `textures/lang/models/blockstates`；旧版 `.mcproj` 自动迁移。
- **一键热测试**：目录联接（Windows junction，无需管理员）或复制到 `resourcepacks`。
- **像素贴图编辑器**：铅笔 / 橡皮 / 填充 / 取色 / 直线 / 矩形 / 移动、多图层、调色板与自绘
  HSV 取色器、对称、动画帧编辑、原版并排 / 叠加 / 闪烁对照。
- **文件树缩略图墙**：列表 / 缩略图切换，贴图直接预览；blockstate 默认以 JSON 文本编辑。
- **双版本导出**：Java（1.8 → 26.3 pack_format 查表、1.13 路径改名、lang 格式转换）与基岩
  （manifest / terrain_texture / flipbook）；增量 / 全量、导出前校验报告。
- **多版本兼容**：支持 `pack.mcmeta` 的 `supported_formats` 与 `overlays.entries`
  （版本覆盖目录），设置内可编辑，导出保留。
- **快照与对比**：内容寻址快照、三态差异树、单文件恢复 / 整体回滚、CSV / HTML 报告。
- **原版导入与绘制队列**：参考包索引、依次绘制、三态进度看板、从原版复制贴图。
- **预览**：单张 / 平铺 / 动画播放 / 3D 方块（three.js）。
- **方块模型编辑**：JSON 往返、表单、3D 视口、TransformControls 拖拽（1/16 吸附 + 撤销联动）、
  blockstate 变体表格、引用校验。
- **设置**：软件色调（默认翡翠绿）、版本兼容、关于页（版本 / 代码库 / 更新日志）。
- **版本数据热更新**：misode/mcmeta 在线源，失败回退内置表（1.8 → 26.3）。

## 安装

- Windows 10/11 x64；
- 运行 `LingHue-0.1.0-win-x64.exe`，按向导安装；
- 默认安装到用户目录，可选择安装路径。

## 说明

- GPL-3.0 开源、免费；源代码：<https://github.com/Qiuzhidabaobao/LingHue>
- 首次使用前建议在「设置 → 关于」确认版本，并用「🔥 热测试」把工程链接进资源包目录。
- 完整改动记录见仓库 `CHANGELOG.md`；验收情况见 `docs/验收清单.md`。

## 校验

安装包 SHA-256 见同页 `SHA256SUMS.txt`。
