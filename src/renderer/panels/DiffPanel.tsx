import type { IDockviewPanelProps } from 'dockview';
import { DiffView } from '../components/diff/DiffView';

export function DiffPanel(props: IDockviewPanelProps<{ snapshotId?: string }>): React.ReactElement {
  return <DiffView snapshotId={props.params?.snapshotId} />;
}
