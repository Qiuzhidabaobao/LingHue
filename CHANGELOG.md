# 更新日志 / Changelog

本项目遵循 [语义化版本](https://semver.org/lang/zh-CN/)：`主版本.次版本.修订号`。

- **主版本**：破坏性变更（项目结构、导出规则不兼容）。
- **次版本**：向后兼容的新功能。
- **修订号**：向后兼容的问题修复。

> 版本号只在作者确认发布时更新：修改 `package.json` 的 `version` 并在这里写下该版本的条目。
> 关于页面、安装包文件名、窗口标题都会自动读取该版本号。

## [Unreleased]

### 新增

- **项目结构改为“目录即材质包”**：项目根目录就是 Java 资源包根目录（`pack.mcmeta` + `assets/`），
  编辑即时落盘，可直接放进 `resourcepacks` 热测试；内部数据（配置/快照/原版索引）收进 `.linghue/`。
- **导入现有材质包**：文件夹就地打开（不动原文件）、资源包 zip 完整解包、原版 jar 仅提取
  `textures/lang/models/blockstates`；旧版 `.mcproj` 自动解包迁移为目录项目。
- **热测试**：自动检测 `.minecraft/resourcepacks`，一键创建目录联接（Windows junction，无需管理员）
  或复制副本；游戏内 `F3+T` 即可看到修改。
- **Minecraft 原生多版本兼容方案**：支持 `pack.mcmeta` 的 `supported_formats` 与 `overlays.entries`
  （版本 overlay 目录，如 `1.21.2/assets/…`）；设置 → 版本兼容 可编辑范围与 overlay 列表，
  导出时保留 overlay 与未知字段（Java），基岩导出会丢弃 overlay 并在报告中说明。
- **文件树缩略图墙**：左侧项目文件可切换「列表 / 缩略图」，贴图直接以图片预览；支持 overlay 目录标识。
- **blockstate 文本编辑**：blockstate 文件默认直接显示 JSON 文本，可切换「变体表格」。
- **自绘取色器**：调色板不再依赖系统颜色对话框，提供饱和度/明度方块、色相条、十六进制输入与预设色。
- **软件色调**：设置 → 外观 可切换强调色（默认保持原翡翠绿）并持久化。
- **关于页面**：设置 → 关于 显示当前版本、运行环境、代码库 / 更新日志 / 问题反馈链接。
- 软件版本号管理：`CHANGELOG.md` + `docs/版本管理.md` 记录版本策略与发布步骤。
- **GitHub 自动化发布**：代码库 <https://github.com/Qiuzhidabaobao/LingHue> 已建立并通过 SSH 密钥
  推送源码；`v0.1.0` Release 已发布（Windows 安装包 108.1MB + SHA256 校验），
  `docs/版本管理.md` 记录发布流程，`scripts/github-release.mjs` 负责上传安装包。

### 变更

- 工具栏新增「导入」「🔥 热测试」；欢迎页提供新建 / 打开文件夹 / 导入材质包 / 示例项目。
- 目标 Java 版本切换时自动同步项目 `pack.mcmeta` 的 `pack_format`（保留 `supported_formats`、
  overlays 与自定义字段）。
- 保存语义：文件已实时写入，保存按钮只同步配置与 `pack.mcmeta`。

### 修复

- 欢迎页按钮被 dockview watermark 层遮挡点击的问题（并加入冒烟回归断言）。
- 嵌套 overlay 目录下的模型 / blockstate / 贴图无法识别的问题。
- 修复导入带有多版本 overlay 的资源包时，blockstate 显示“不支持的文件”的问题。

## [0.1.0] — 2026-12-03

首个可运行版本：M1–M8（Electron 骨架、像素贴图编辑器、双版本导出、快照对比、原版导入与绘制队列、
预览、3D 方块模型编辑、版本数据热更新）。
