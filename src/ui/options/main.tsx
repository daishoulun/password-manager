import CssBaseline from '@mui/material/CssBaseline';
import { ThemeProvider } from '@mui/material/styles';
import { installGlobalErrorFallback, mountApp } from '../bootstrap';
import { OptionsApp } from '../OptionsApp';
import { theme } from '../theme';
import '../index.css';

installGlobalErrorFallback('设置页');

mountApp(
  'root',
  '设置页',
  <ThemeProvider theme={theme}>
    <CssBaseline />
    <OptionsApp />
  </ThemeProvider>,
);
