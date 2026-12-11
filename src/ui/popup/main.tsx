import { createRoot } from 'react-dom/client';
import CssBaseline from '@mui/material/CssBaseline';
import { ThemeProvider } from '@mui/material/styles';
import { BrowserAPI } from '@/core/browser';
import { KEEP_ALIVE_PORT } from '@/core/constants';
import { PopupApp } from '../PopupApp';
import { theme } from '../theme';
import '../index.css';

// popup 打开期间保持长连接，避免 MV3 Service Worker 过早被回收；关闭时自动断开。
BrowserAPI.connect(KEEP_ALIVE_PORT);

const container = document.getElementById('root');
if (!container) {
  throw new Error('找不到 popup 挂载点。');
}

createRoot(container).render(
  <ThemeProvider theme={theme}>
    <CssBaseline />
    <PopupApp />
  </ThemeProvider>,
);
