import { useEffect, useState } from 'react';
import { api } from '../api';
import { useProjectStore } from '../store/projectStore';
import { useUiStore } from '../store/uiStore';

export function WelcomeScreen(): React.ReactElement {
  const createProject = useProjectStore((s) => s.createProject);
  const openProject = useProjectStore((s) => s.openProject);
  const versions = useProjectStore((s) => s.versions);
  const appInfo = useProjectStore((s) => s.appInfo);
  const setDialog = useUiStore((s) => s.setDialog);
  const notify = useUiStore((s) => s.notify);
  const [appVersion, setAppVersion] = useState('0.1.0');

  useEffect(() => {
    void api.app.info().then((info) => setAppVersion(info.appVersion));
  }, []);

  const handleOpen = async (): Promise<void> => {
    try {
      const dir = await api.dialog.openProject();
      if (dir) await openProject(dir);
    } catch (err) {
      notify('error', '打开项目失败', err instanceof Error ? err.message : String(err));
    }
  };

  const handleSample = async (): Promise<void> => {
    try {
      const base = `${(appInfo?.documentsPath ?? '').replace(/[\\/]+$/, '')}/LingHue 示例`;
      let created = false;
      for (let index = 1; index <= 30 && !created; index++) {
        const name = index === 1 ? '示例材质包' : `示例材质包-${index}`;
        created = await createProject(`${base}/${name}`, name);
      }
      if (!created) return;

      // Seed a small playable pack: texture + model + blockstate + lang + animation.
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
      await useProjectStore.getState().setProgress('assets/minecraft/textures/block/example_block.png', 'modified');
      await useProjectStore.getState().refresh();
      useProjectStore.getState().setActivePath('assets/minecraft/textures/block/example_block.png');
      notify('success', '示例项目已创建', '用「热测试」一键装进游戏，按 F3+T 直接看效果');
    } catch (err) {
      notify('error', '创建示例项目失败', err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="lh-welcome">
      <div className="lh-welcome-inner">
        <div className="lh-welcome-title">
          <div className="lh-welcome-mark" />
          <div>
            <h1>
              灵织绘梦 · 材质工坊
              <small>LINGHUE — WEAVE YOUR DREAM PACK</small>
            </h1>
          </div>
        </div>

        <p style={{ color: 'var(--text-dim)', lineHeight: 1.7, margin: 0, maxWidth: 640 }}>
          项目文件夹本身就是 Java 材质包（<code>pack.mcmeta</code> + <code>assets/</code>）。
          导入你现有的材质包继续做，或新建一个包；用「热测试」链接进游戏资源包目录，
          改完贴图回游戏按 <span className="lh-kbd">F3+T</span> 即可看到效果 —— 不用导出打包。
        </p>

        <div className="lh-welcome-actions">
          <button
            className="lh-btn primary"
            style={{ height: 34, padding: '0 18px' }}
            onClick={() => setDialog('newProject', true)}
          >
            新建项目
          </button>
          <button className="lh-btn ghost" style={{ height: 34, padding: '0 18px' }} onClick={() => void handleOpen()}>
            打开文件夹
          </button>
          <button
            className="lh-btn ghost"
            style={{ height: 34, padding: '0 18px' }}
            onClick={() => setDialog('importPack', true)}
          >
            导入材质包
          </button>
          <button className="lh-btn ghost" style={{ height: 34, padding: '0 18px' }} onClick={() => void handleSample()}>
            创建示例项目
          </button>
        </div>

        <div className="lh-welcome-cards">
          <div className="lh-welcome-card">
            <h3>目录即材质包</h3>
            <p>工程根目录就是 pack 根目录，<code>pack.mcmeta</code> 随目标版本自动同步；文件写入即刻落盘。</p>
          </div>
          <div className="lh-welcome-card">
            <h3>导入现有包</h3>
            <p>文件夹就地打开，或解包 zip / 从原版 jar 提取资源；原样保留你已有的文件结构。</p>
          </div>
          <div className="lh-welcome-card">
            <h3>热测试</h3>
            <p>一键目录联接进 resourcepacks，改贴图后游戏里 F3+T 重载即可，无需导出。</p>
          </div>
        </div>

        <div className="lh-hint">
          LingHue {appVersion} · GPL-3.0 开源 · 已载入 {versions?.java.length ?? 0} 个 Java 版本、
          {versions?.bedrock.length ?? 0} 个基岩版本
        </div>
      </div>
    </div>
  );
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
