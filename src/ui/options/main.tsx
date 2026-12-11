import { createRoot } from 'react-dom/client';
import CssBaseline from '@mui/material/CssBaseline';
import { ThemeProvider } from '@mui/material/styles';
import { OptionsApp } from '../OptionsApp';
import { theme } from '../theme';
import '../index.css';

const container = document.getElementById('root');
if (!container) {
  throw new Error('找不到设置页挂载点。');
}

createRoot(container).render(
  <ThemeProvider theme={theme}>
    <CssBaseline />
    <OptionsApp />
  </ThemeProvider>,
);
