import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { installRendererLogging } from './utils/logger';
import './styles/global.css';
import './styles/v03.css';
import './styles/theme.css';
import 'dockview-react/dist/styles/dockview.css';

installRendererLogging();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
