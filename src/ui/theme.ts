import { createTheme } from '@mui/material/styles';

export const theme = createTheme({
  palette: {
    primary: { main: '#1565c0' },
    secondary: { main: '#2e7d32' },
    error: { main: '#c62828' },
    background: { default: '#f7f9fc', paper: '#ffffff' },
    text: { primary: '#1b2430', secondary: '#5b6776' },
  },
  shape: { borderRadius: 10 },
  typography: {
    fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Microsoft YaHei', 'PingFang SC', sans-serif",
    fontSize: 13,
    h6: { fontSize: '1.05rem', fontWeight: 700 },
    subtitle2: { fontSize: '0.78rem' },
    body2: { fontSize: '0.8rem' },
    caption: { fontSize: '0.72rem' },
  },
  components: {
    MuiButton: {
      defaultProps: { disableElevation: true },
      styleOverrides: {
        root: { textTransform: 'none', fontWeight: 600 },
      },
    },
    MuiTextField: {
      defaultProps: { size: 'small', fullWidth: true },
    },
    MuiPaper: {
      styleOverrides: {
        root: { backgroundImage: 'none' },
      },
    },
  },
});
