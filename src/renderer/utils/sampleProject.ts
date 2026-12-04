import { api, errorMessage } from '../api';
import { useProjectStore } from '../store/projectStore';
import { useUiStore } from '../store/uiStore';

/**
 * Creates the built-in demo pack (texture + model + blockstate + lang + animation)
 * and opens it. Ported from the old welcome screen so the launch page menus and
 * the project menu can share a single implementation.
 */
export async function createSampleProject(): Promise<boolean> {
  const store = useProjectStore.getState();
  const notify = useUiStore.getState().notify;
  const documentsPath = store.appInfo?.documentsPath;

  if (!documentsPath) {
    notify('error', '创建示例项目失败', '应用信息尚未就绪，请稍后再试');
    return false;
  }

  try {
    const base = `${documentsPath.replace(/[\\/]+$/, '')}/LingHue 示例`;
    let created = false;
    for (let index = 1; index <= 30 && !created; index++) {
      const name = index === 1 ? '示例材质包' : `示例材质包-${index}`;
      created = await store.createProject(`${base}/${name}`, name);
    }
    if (!created) return false;

    const png = await makeSampleTexture();
    await api.project.writeFile('assets/minecraft/textures/block/example_block.png', png);
    await api.project.writeFile(
      'assets/minecraft/textures/block/example_block.png.mcmeta',
      new TextEncoder().encode(JSON.stringify({ animation: { frametime: 4, frames: [0, 0] } }, null, 2)),
    );
    await api.project.writeFile(
      'assets/minecraft/lang/zh_cn.json',
      new TextEncoder().encode(JSON.stringify({ 'block.example_block': '示例方块' }, null, 2)),
    );
    await api.project.writeFile(
      'assets/minecraft/models/block/example_block.json',
      new TextEncoder().encode(
        JSON.stringify({ parent: 'block/cube_all', textures: { all: 'block/example_block' } }, null, 2),
      ),
    );
    await api.project.writeFile(
      'assets/minecraft/blockstates/example_block.json',
      new TextEncoder().encode(JSON.stringify({ variants: { '': { model: 'block/example_block' } } }, null, 2)),
    );
    await useProjectStore
      .getState()
      .setProgress('assets/minecraft/textures/block/example_block.png', 'modified');
    await useProjectStore.getState().refresh();
    useProjectStore.getState().setActivePath('assets/minecraft/textures/block/example_block.png');
    notify('success', '示例项目已创建', '用「热测试」一键装进游戏，按 F3+T 直接看效果');
    return true;
  } catch (err) {
    notify('error', '创建示例项目失败', errorMessage(err));
    return false;
  }
}

/** Draws a tiny 16×16 placeholder texture so the sample project is editable. */
async function makeSampleTexture(): Promise<Uint8Array> {
  const canvas = document.createElement('canvas');
  canvas.width = 16;
  canvas.height = 16;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#6cc07d';
  ctx.fillRect(0, 0, 16, 16);
  ctx.fillStyle = '#3f8f6b';
  for (let y = 0; y < 16; y += 4) {
    for (let x = 0; x < 16; x += 4) {
      if ((x + y) % 8 === 0) ctx.fillRect(x, y, 4, 4);
    }
  }
  ctx.fillStyle = '#e2b455';
  ctx.fillRect(6, 6, 4, 4);
  const blob = await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b!), 'image/png'));
  return new Uint8Array(await blob.arrayBuffer());
}
