import './texture.css';

import { useState } from 'react';
import { useProjectStore } from '../../store/projectStore';
import { useTextureEditorStore } from './state/editorStore';
import { AnimationPanel } from './components/AnimationPanel';
import { ComparePanel } from './components/ComparePanel';
import { InfoPanel } from './components/InfoPanel';
import { LayerPanel } from './components/LayerPanel';
import { PalettePanel } from './components/PalettePanel';

type Tab = 'layers' | 'palette' | 'animation' | 'compare' | 'info';

const TABS: Array<{ id: Tab; label: string }> = [
  { id: 'layers', label: '图层' },
  { id: 'palette', label: '色板' },
  { id: 'animation', label: '动画' },
  { id: 'compare', label: '对照' },
  { id: 'info', label: '信息' },
];

/** §4.3 / §4.5 property sidebar (shares the editor store with the canvas). */
export function TextureSidebar({ path }: { path: string }): React.ReactElement {
  const doc = useTextureEditorStore((s) => s.doc);
  const loadState = useTextureEditorStore((s) => s.loadState);
  const progress = useProjectStore((s) => s.info?.config.progress[path]?.state ?? 'todo');
  const [tab, setTab] = useState<Tab>('layers');

  if (!/\.png$/i.test(path)) {
    return <div className="lh-empty-note">该文件不是贴图，贴图属性仅对 .png 生效。</div>;
  }
  if (!doc || doc.path !== path) {
    return (
      <div className="lh-empty-note">
        {loadState === 'loading' ? '正在读取贴图…' : '贴图尚未载入。请在画布或文件树中选择一张贴图。'}
      </div>
    );
  }

  const frameCount = Math.max(1, Math.round(doc.height / doc.frameHeight));

  return (
    <div className="lh-tex-sidebar">
      <div className="lh-tex-sidebar-summary">
        <span className="lh-mono">
          {doc.width}×{doc.height}
          {doc.animation ? ` · ${frameCount} 帧` : ''}
        </span>
        <span className={`lh-tex-progress ${progress}`}>
          {progress === 'todo' ? '未开始' : progress === 'modified' ? '已修改' : '沿用原版'}
        </span>
        <span className={`lh-tex-dirty-label ${doc.dirty ? 'on' : ''}`}>
          {doc.dirty ? '未保存' : '已同步'}
        </span>
      </div>
      <div className="lh-tabs lh-tex-tabs">
        {TABS.map((item) => (
          <button
            key={item.id}
            className={`lh-tab ${tab === item.id ? 'active' : ''}`}
            onClick={() => setTab(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div className="lh-scroll lh-tex-sidebar-body">
        {tab === 'layers' ? <LayerPanel /> : null}
        {tab === 'palette' ? <PalettePanel /> : null}
        {tab === 'animation' ? <AnimationPanel /> : null}
        {tab === 'compare' ? <ComparePanel /> : null}
        {tab === 'info' ? <InfoPanel path={path} /> : null}
      </div>
    </div>
  );
}
