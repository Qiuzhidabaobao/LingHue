import type { IDockviewPanelProps } from 'dockview';
import { TextureEditor } from '../editors/texture/TextureEditor';

export function TexturePanel(_props: IDockviewPanelProps): React.ReactElement {
  return <TextureEditor />;
}
