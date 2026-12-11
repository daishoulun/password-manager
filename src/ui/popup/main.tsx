import CssBaseline from '@mui/material/CssBaseline';
import { ThemeProvider } from '@mui/material/styles';
import { installGlobalErrorFallback, mountApp } from '../bootstrap';
import { useKeepAlive } from '../hooks/useKeepAlive';
import { PopupApp } from '../PopupApp';
import { theme } from '../theme';
import '../index.css';

installGlobalErrorFallback('popup');

/** 保活连接放在 React effect 中：渲染先于连接，连接失败也不会阻断界面。 */
function PopupRoot(): JSX.Element {
  useKeepAlive();
  return (
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <PopupApp />
    </ThemeProvider>
  );
}

mountApp('root', 'popup', <PopupRoot />);
