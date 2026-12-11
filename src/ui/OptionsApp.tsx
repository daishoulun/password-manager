import Alert from '@mui/material/Alert';
import AppBar from '@mui/material/AppBar';
import Box from '@mui/material/Box';
import Toolbar from '@mui/material/Toolbar';
import Typography from '@mui/material/Typography';
import { SettingsView } from './components/SettingsView';
import { useSettings } from './hooks/useSettings';
import { useVault } from './hooks/useVault';

/** 独立设置页：与 Popup 共用视图组件与消息协议。 */
export function OptionsApp(): JSX.Element {
  const settings = useSettings();
  const vault = useVault();

  return (
    <Box sx={{ minHeight: '100vh', bgcolor: 'background.default' }}>
      <AppBar position="static" color="default" elevation={1}>
        <Toolbar>
          <Typography variant="h6">本地密码保险箱 · 设置</Typography>
        </Toolbar>
      </AppBar>
      <Box sx={{ maxWidth: 720, mx: 'auto', mt: 3, mb: 6 }}>
        {!vault.checking && !vault.status.unlocked && (
          <Alert severity="info" sx={{ mb: 2 }}>
            保险箱当前处于锁定状态。备份导出与修改主密码需要先在弹窗中解锁；其它设置可正常修改。
          </Alert>
        )}
        <SettingsView
          settings={settings.settings}
          loading={settings.loading || vault.loading}
          unlocked={vault.status.unlocked}
          error={settings.error || vault.error}
          onUpdate={settings.update}
          onChangeMasterPassword={vault.changeMasterPassword}
          onExport={vault.exportBackup}
          onImport={vault.importBackup}
          onNotice={() => undefined}
        />
        <Box sx={{ px: 2 }}>
          <Alert severity="warning">
            零知识承诺：数据仅存本机，从不联网。忘记主密码无法恢复，请定期导出加密备份并妥善保管。
          </Alert>
        </Box>
      </Box>
    </Box>
  );
}
