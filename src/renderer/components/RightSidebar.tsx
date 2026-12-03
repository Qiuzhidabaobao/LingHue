import { useProjectStore } from '../store/projectStore';
import { TextureSidebar } from '../editors/texture/TextureSidebar';
import { ModelSidebar } from '../editors/model/ModelSidebar';
import { ReferenceSection } from './ReferenceSection';

export function RightSidebar(): React.ReactElement {
  const activePath = useProjectStore((s) => s.activePath);

  const isTexture = /\.png$/i.test(activePath ?? '');
  const isModel = /\/models\/.+\.json$/i.test(activePath ?? '');
  const isBlockstate = /\/blockstates\/.+\.json$/i.test(activePath ?? '');

  return (
    <div className="lh-sidebar right">
      <div className="lh-sidebar-header">
        <span style={{ fontSize: 11, letterSpacing: 0.6, textTransform: 'uppercase', color: 'var(--text-faint)' }}>
          {isTexture ? '贴图属性' : isModel || isBlockstate ? '模型属性' : '属性'}
        </span>
      </div>
      <div className="lh-sidebar-body" style={{ display: 'flex', flexDirection: 'column' }}>
        {isTexture ? (
          <TextureSidebar path={activePath!} />
        ) : isModel || isBlockstate ? (
          <ModelSidebar path={activePath!} />
        ) : (
          <div className="lh-empty-note">
            从左侧文件树选择一张贴图或一个模型，属性会显示在这里。
          </div>
        )}
        <ReferenceSection />
      </div>
    </div>
  );
}
