# LingHue v0.3.0（灵织绘梦 · 材质工坊）

本次更新集中在新 UI 适配、项目级设置、主题背景、JSON 编辑、官方原版资源自动下载与贴图连续预览。
项目文件格式未变，v0.1.0 / v0.2.0 项目可直接打开。

## 项目设置

- 版本兼容、导出默认值、导出前自动快照从全局设置移动到 **项目 → 项目设置**，只对当前项目生效。
- 保存 overlay 版本目录时自动创建 `<目录>/assets/minecraft/{textures,models,blockstates,lang}`。
- 文件树支持空文件夹与 **新建文件夹**（右键 / 工具菜单 / 工具栏）。

## 事务与编辑

- 点击 `blockstate` 的 `.json` 自动进入 **json表单**。
- `pack.mcmeta` 直接在 `json表单` 打开，可编辑 `pack_format`、`supported_formats`、`overlays`、
  `description` 与自定义字段；保存后自动同步项目并补齐 overlay 目录。
- JSON 表单任意对象（含根节点）支持「＋ 新建配置项」：文本 / 数字 / 布尔 / 对象 / 数组 / null。
- 贴图编辑器新增 **3×3 连续贴图视图**：贴图平铺显示，中心方块可绘制，便于检查接缝。

## 主题与背景

- 强调色作用于标题栏、按钮、标签、激活态等全部界面。
- 新增自定义背景色（深海 / 午夜蓝 / 炭黑 / 暖纸 / 米白 / 浅沙 + 取色器）。
- 文字颜色按背景亮度自动切换深色 / 浅色，浅色主题下也可读。
- 外观设置持久化保存。

## 原版资源与更新

- 打开 / 新建 / 导入项目后，后台从 **Mojang 官方下载源** 获取原版客户端 jar 并导入参考索引：
  `piston-meta.mojang.com` 版本清单 → 版本 JSON → `piston-data.mojang.com` 客户端 jar。
- 优先匹配项目目标 Java 版本，找不到时使用官方最新 release；带进度、SHA-1 校验与本地缓存
  （`<userData>/minecraft/vanilla-<版本>.jar`），不阻塞项目打开。
- 项目打开 / 导入时显示旋转扫描加载提示。
- 启动时检查 GitHub Releases；支持立即更新 / 暂不更新 / 跳过版本。
- 设置 → 日志 查看、搜索、筛选、清空运行日志。

## 其他

- 导出弹窗支持 **多版本批量导出**，一次生成多个版本的 ZIP。
- 快照只保留最新一份，旧 blob 自动回收。
- 统一弹窗与面板到 v0.2/v0.3 新 UI，修复工作区标签栏重叠。
- 修复部分浅色主题下文件树、启动页、侧栏文字对比度问题。

## 安装

- Windows 10/11 x64。
- 运行 `LingHue-0.3.0-win-x64.exe` 按向导安装（可选择安装目录，创建桌面快捷方式）。
- 默认安装到用户目录，无需管理员权限；未签名，SmartScreen 提示时选择“仍要运行”。

## 兼容性

- 项目格式（`project.json` / `pack.mcmeta` / `.linghue/`）未改，旧项目可直接打开。
- 新增 `<userData>/update-state.json`、`<userData>/logs/`、`<userData>/minecraft/`。
- 旧项目的多份快照会在下一次创建快照时收敛为最新一份。

## 校验

安装包 SHA-256 见同页 `SHA256SUMS.txt`。

- GPL-3.0 开源、免费：<https://github.com/Qiuzhidabaobao/LingHue>
