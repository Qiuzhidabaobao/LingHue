import type { IDockviewPanelProps } from 'dockview';
import { ModelEditor } from '../editors/model/ModelEditor';

export function ModelPanel(_props: IDockviewPanelProps): React.ReactElement {
  return <ModelEditor />;
}
