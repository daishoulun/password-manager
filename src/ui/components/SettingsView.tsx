import { useRef, useState, type ChangeEvent } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Divider from '@mui/material/Divider';
import FormControlLabel from '@mui/material/FormControlLabel';
import MenuItem from '@mui/material/MenuItem';
import Switch from '@mui/material/Switch';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { KDF } from '@/core/constants';
import type { BackupFile, Settings } from '@/core/types';

interface SettingsViewProps {
  settings: Settings;
  loading: boolean;
  unlocked: boolean;
  error: string | null;
  onUpdate: (patch: Partial<Settings>) => Promise<Settings | null>;
  onChangeMasterPassword: (oldPassword: string, newPassword: string) => Promise<boolean>;
  onExport: () => Promise<BackupFile | null>;
  onImport: (backup: BackupFile, password: string) => Promise<number | null>;
  onNotice: (text: string) => void;
}

/** 设置页：安全、域名匹配、备份、通用配置。 */
export function SettingsView({
  settings,
  loading,
  unlocked,
  error,
  onUpdate,
  onChangeMasterPassword,
  onExport,
  onImport,
  onNotice,
}: SettingsViewProps): JSX.Element {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [oldPassword, setOldPassword] = useState<string>('');
  const [newPassword, setNewPassword] = useState<string>('');
  const [importPassword, setImportPassword] = useState<string>('');
  const [localError, setLocalError] = useState<string | null>(null);

  const handleExport = async (): Promise<void> => {
    setLocalError(null);
    const backup = await onExport();
    if (!backup) {
      return;
    }
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `vault-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    onNotice('加密备份已导出，请妥善保管。');
  };

  const handleImportFile = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) {
      return;
    }
    setLocalError(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as BackupFile;
      const imported = await onImport(parsed, importPassword);
      if (imported !== null) {
        onNotice(`导入成功，共 ${imported} 条凭据。`);
        setImportPassword('');
      }
    } catch {
      setLocalError('备份文件不是合法的 JSON，导入失败。');
    }
  };

  return (
    <Box sx={{ p: 2, maxWidth: 640 }}>
      <Typography variant="h6" gutterBottom>
        设置
      </Typography>
      {!unlocked && (
        <Alert severity="info" sx={{ mb: 2 }}>
          请先在浏览器弹窗中解锁保险箱，再修改主密码或导出备份。
        </Alert>
      )}
      {(error || localError) && (
        <Alert severity="error" sx={{ mb: 2 }}>
          {localError ?? error}
        </Alert>
      )}

      <Typography variant="subtitle2" color="primary" gutterBottom>
        安全
      </Typography>
      <Typography variant="body2" color="text.secondary">
        KDF 参数：{KDF.ALG} · {KDF.ITERATIONS.toLocaleString('zh-CN')} 次迭代 · {KDF.KEY_LENGTH} bit 密钥 · 16 字节随机盐
      </Typography>
      <Box sx={{ display: 'flex', gap: 1, mt: 1, flexWrap: 'wrap' }}>
        <TextField
          label="当前主密码"
          type="password"
          value={oldPassword}
          onChange={(event) => setOldPassword(event.target.value)}
          sx={{ minWidth: 150, flex: 1 }}
        />
        <TextField
          label="新主密码"
          type="password"
          value={newPassword}
          onChange={(event) => setNewPassword(event.target.value)}
          sx={{ minWidth: 150, flex: 1 }}
        />
        <Button
          variant="outlined"
          disabled={loading || !unlocked || !oldPassword || !newPassword}
          onClick={async () => {
            setLocalError(null);
            const changed = await onChangeMasterPassword(oldPassword, newPassword);
            if (changed) {
              setOldPassword('');
              setNewPassword('');
              onNotice('主密码已更新，请使用新密码解锁。');
            }
          }}
        >
          修改主密码
        </Button>
      </Box>

      <Box sx={{ display: 'flex', gap: 2, mt: 2, flexWrap: 'wrap' }}>
        <TextField
          select
          label="自动锁定"
          value={settings.autoLockMinutes}
          onChange={(event) => void onUpdate({ autoLockMinutes: Number(event.target.value) as Settings['autoLockMinutes'] })}
          sx={{ minWidth: 140 }}
        >
          <MenuItem value={1}>1 分钟</MenuItem>
          <MenuItem value={5}>5 分钟</MenuItem>
          <MenuItem value={15}>15 分钟</MenuItem>
          <MenuItem value={30}>30 分钟</MenuItem>
        </TextField>
        <TextField
          label="剪贴板清空（秒）"
          type="number"
          value={settings.clipboardClearSeconds}
          inputProps={{ min: 0, max: 300 }}
          onChange={(event) => void onUpdate({ clipboardClearSeconds: Number(event.target.value) })}
          sx={{ minWidth: 150 }}
        />
      </Box>

      <Divider sx={{ my: 2 }} />
      <Typography variant="subtitle2" color="primary" gutterBottom>
        域名匹配
      </Typography>
      <TextField
        select
        label="匹配规则"
        value={settings.domainMatch}
        onChange={(event) => void onUpdate({ domainMatch: event.target.value as Settings['domainMatch'] })}
        sx={{ minWidth: 200 }}
      >
        <MenuItem value="exact">精确匹配（eTLD+1，推荐）</MenuItem>
        <MenuItem value="subdomain">允许子域匹配</MenuItem>
      </TextField>
      <FormControlLabel
        control={
          <Switch
            checked={settings.autoFillEnabled}
            onChange={(event) => void onUpdate({ autoFillEnabled: event.target.checked })}
          />
        }
        label="开启自动填充（默认关闭，建议仅单候选时使用）"
        sx={{ mt: 1, display: 'block' }}
      />
      <Typography variant="caption" color="text.secondary">
        默认一键点击填充；仅在开启自动填充且候选唯一时自动填入。
      </Typography>

      <Divider sx={{ my: 2 }} />
      <Typography variant="subtitle2" color="primary" gutterBottom>
        数据
      </Typography>
      <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', alignItems: 'center' }}>
        <Button variant="outlined" disabled={!unlocked} onClick={() => void handleExport()}>
          导出加密备份
        </Button>
        <TextField
          label="导入密码"
          type="password"
          value={importPassword}
          onChange={(event) => setImportPassword(event.target.value)}
          sx={{ minWidth: 160 }}
        />
        <input
          ref={fileInputRef}
          type="file"
          accept="application/json,.json"
          hidden
          onChange={(event) => void handleImportFile(event)}
        />
        <Button variant="outlined" onClick={() => fileInputRef.current?.click()}>
          选择备份文件导入
        </Button>
      </Box>
      <Typography variant="caption" color="text.secondary">
        导出文件使用当前主密码重新加密，导入时会校验完整性与格式。
      </Typography>

      <Divider sx={{ my: 2 }} />
      <Typography variant="subtitle2" color="primary" gutterBottom>
        通用
      </Typography>
      <TextField
        select
        label="主题"
        value={settings.theme}
        onChange={(event) => void onUpdate({ theme: event.target.value as Settings['theme'] })}
        sx={{ minWidth: 160 }}
      >
        <MenuItem value="system">跟随系统</MenuItem>
        <MenuItem value="light">浅色</MenuItem>
        <MenuItem value="dark">深色</MenuItem>
      </TextField>
    </Box>
  );
}
