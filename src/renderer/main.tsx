import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { installRendererLogging } from './utils/logger';
import { useUiStore, currentBaseEditor } from './store/uiStore';
import { useProjectStore, rememberPendingUi } from './store/projectStore';
import './styles/global.css';
import './styles/v03.css';
import './styles/theme.css';

installRendererLogging();

// The workspace 项目文件 / 原版文件 switch lives in `uiStore` (and is persisted
// globally in localStorage). Mirror user-initiated changes into the open
// project's `uiState` too, so reopening a project restores the side the user
// left it on — the workspace tabs themselves never called `updateUiState`.
useUiStore.subscribe((state, previous) => {
  if (state.modelReturnTarget !== previous.modelReturnTarget && state.modelReturnTarget) {
    const pair = state.modelReturnTarget;
    try { localStorage.setItem('LingHue.model-pair.v1.'+pair.projectPath,JSON.stringify(pair)); } catch { /* optional */ }
  }
  if (state.fileView === previous.fileView && state.activeEditor === previous.activeEditor) return;
  const project = useProjectStore.getState();
  const info = project.info;
  if (!info || project.loading || project.scanning) return;
  const activeEditor = state.activeEditor === 'brush' ? currentBaseEditor() : state.activeEditor;
  if (info.config.uiState?.fileView === state.fileView && info.config.uiState.activeEditor === activeEditor) return;
  project.updateUiState({fileView: state.fileView, activeEditor});
});
window.addEventListener('pagehide', rememberPendingUi);

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
