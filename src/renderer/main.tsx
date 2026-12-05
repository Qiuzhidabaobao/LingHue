import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { installRendererLogging } from './utils/logger';
import { useUiStore } from './store/uiStore';
import { useProjectStore } from './store/projectStore';
import './styles/global.css';
import './styles/v03.css';
import './styles/theme.css';
import 'dockview-react/dist/styles/dockview.css';

installRendererLogging();

// The workspace 项目文件 / 原版文件 switch lives in `uiStore` (and is persisted
// globally in localStorage). Mirror user-initiated changes into the open
// project's `uiState` too, so reopening a project restores the side the user
// left it on — the workspace tabs themselves never called `updateUiState`.
useUiStore.subscribe((state, previous) => {
  if (state.fileView === previous.fileView) return;
  const project = useProjectStore.getState();
  const info = project.info;
  if (!info) return;
  if ((info.config.uiState?.fileView ?? 'project') === state.fileView) return;
  project.updateUiState({ fileView: state.fileView });
});

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
