# LingHue v0.5.0.6（内部测试）

本次内部测试修复基岩版材质包转换后“游戏只识别到包、所有贴图失效”的问题，按最新基岩版资源包规范重写图集与翻页动画生成逻辑。

## 修复

- `textures/terrain_texture.json` 的 `texture_data` 键改为合法纹理短名；旧实现的 `blocks/xxx`
  键含 `/`，不符合基岩版 schema，导致地形图集注册失败。
- 物品贴图单独生成 `textures/item_texture.json`（`atlas.items`），不再错误地写进地形图集。
- `textures/flipbook_textures.json` 改为顶层 JSON 数组，`atlas_tile` 与地形图集短名保持一致。
- Java 现代纹理名映射到 Bedrock 仍使用的旧版名（例如 `grass_block_top → grass_top`、
  `oak_planks → planks_oak`、`oak_door → door_wood`），使原版纹理覆盖能够命中正确文件。
- 图集只注册本次实际打包的贴图，增量导出不会指向不存在的 PNG。
- 保留并合并项目内手写的图集 / flipbook 条目；旧的 `{ flipbook_textures: [...] }` 包装
  会自动迁移为规范数组。

## 说明

- 自定义方块仍需要行为包的方块定义（以及 `blocks.json` 引用 terrain 短名）；单独一个资源包
  只能替换纹理，不能新增可用方块。
- Java 方块模型/blockstate 仍无法转换为 Bedrock 模型（既有 D9 限制）。

## 安装 / 使用

- 便携版：`LingHue-0.5.0-test.6-portable-win-x64.exe`，双击即用，无需安装。
- 安装版：`LingHue-0.5.0-test.6-win-x64.exe`。

版本说明：软件内显示 `0.5.0.6`（四段式，第四段 6 = 内部测试）。
