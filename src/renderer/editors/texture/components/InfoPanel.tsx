import { formatBytes } from '../../../utils/image';
import { useProjectStore } from '../../../store/projectStore';
import { useTextureEditorStore } from '../state/editorStore';

const RESAMPLE_SIZES = [16, 32, 64];

export function InfoPanel({ path }: { path: string }): React.ReactElement | null {
  const doc = useTextureEditorStore((s) => s.doc);
  const historyInfo = useTextureEditorStore((s) => s.historyInfo);
  const revision = useTextureEditorStore((s) => s.revision);
  void revision;
  const progress = useProjectStore((s) => s.info?.config.progress[path]?.state ?? 'todo');
  const entry = useProjectStore((s) => s.info?.files.find((file) => file.path === path));
  const state = useTextureEditorStore.getState;

  if (!doc) return null;
  const frameCount = Math.max(1, Math.round(doc.height / doc.frameHeight));

  return (
    <div className="lh-tex-panel">
      <div className="lh-field">
        <span>路径</span>
        <div className="lh-mono lh-tex-path">{doc.path}</div>
      </div>
      <div className="lh-tex-stat-row">
        <span>画布</span>
        <span className="lh-mono">
          {doc.width}×{doc.height}
        </span>
        <span>图层</span>
        <span className="lh-mono">{doc.layers.length}</span>
        <span>帧</span>
        <span className="lh-mono">{doc.animation ? frameCount : '静态'}</span>
      </div>
      <div className="lh-tex-stat-row">
        <span>进度</span>
        <span className="lh-mono">
          {progress === 'todo' ? '未开始' : progress === 'modified' ? '已修改' : '沿用原版'}
        </span>
        <span>文件</span>
        <span className="lh-mono">{entry ? formatBytes(entry.size) : '—'}</span>
      </div>
      <div className="lh-tex-stat-row">
        <span>撤销栈</span>
        <span className="lh-mono">
          {historyInfo.steps} 步 · {formatBytes(historyInfo.bytes)}
        </span>
        <span>状态</span>
        <span className="lh-mono">{doc.dirty ? '未保存' : '已同步'}</span>
      </div>

      <div className="lh-tex-subtitle">尺寸重采样（最近邻）</div>
      <div className="lh-tex-panel-actions">
        {RESAMPLE_SIZES.map((size) => (
          <button
            key={size}
            className={`lh-btn sm ${doc.width === size ? 'active' : ''}`}
            onClick={() => state().resizeCanvas(size)}
            disabled={doc.width === size}
            title={`把画布缩放到 ${size}×${size}（保持帧数比例）`}
          >
            {size}×{size}
          </button>
        ))}
      </div>
      <div className="lh-hint">
        重采样会按比例更新所有图层与动画帧尺寸，可撤销；非 16/32/64 的贴图请用匹配的比例换算。
      </div>

      <div className="lh-tex-subtitle">快捷键</div>
      <div className="lh-tex-keys">
        <span><span className="lh-kbd">B</span> 铅笔</span>
        <span><span className="lh-kbd">E</span> 橡皮</span>
        <span><span className="lh-kbd">G</span> 填充</span>
        <span><span className="lh-kbd">I</span> 取色</span>
        <span><span className="lh-kbd">L</span> 直线</span>
        <span><span className="lh-kbd">R</span> 矩形</span>
        <span><span className="lh-kbd">O</span> 圆形</span>
        <span><span className="lh-kbd">V</span> 移动</span>
        <span><span className="lh-kbd">[</span><span className="lh-kbd">]</span> 笔刷（预设循环 / 自定义 ±1）</span>
        <span><span className="lh-kbd">Alt</span>+点击 取色（图形工具外）</span>
        <span><span className="lh-kbd">Alt</span>=中心对称，<span className="lh-kbd">Shift</span>=正方形/正圆（可组合）</span>
        <span><span className="lh-kbd">Ctrl</span>+<span className="lh-kbd">Z</span> 撤销</span>
        <span><span className="lh-kbd">Ctrl</span>+<span className="lh-kbd">Shift</span>+<span className="lh-kbd">Z</span> 重做</span>
        <span><span className="lh-kbd">空格</span>+拖动 平移</span>
        <span><span className="lh-kbd">滚轮</span> 缩放</span>
        <span><span className="lh-kbd">←</span><span className="lh-kbd">→</span> 队列</span>
        <span><span className="lh-kbd">S</span> 跳过</span>
      </div>
      <div className="lh-hint">
        拖拽右侧并排/叠加/闪烁对照不会写入文件；Ctrl+S 仍由项目全局保存接管，贴图请用「写回项目」。
      </div>
      <div className="lh-hint">
        Ctrl+V 或把贴图拖到画布可粘贴贴图：粘贴/拖入的贴图会新建图层，按左上角对齐，动画贴图只写入当前帧，超出画布的部分会被裁剪。
      </div>
    </div>
  );
}
