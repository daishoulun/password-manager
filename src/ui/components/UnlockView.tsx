import { useState, type FormEvent } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import InputAdornment from '@mui/material/InputAdornment';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import Visibility from '@mui/icons-material/Visibility';
import VisibilityOff from '@mui/icons-material/VisibilityOff';
import { MIN_MASTER_PASSWORD_LENGTH } from '@/core/constants';
import { StrengthMeter } from './StrengthMeter';

interface UnlockViewProps {
  mode: 'setup' | 'unlock';
  loading: boolean;
  error: string | null;
  onSetup: (password: string) => void;
  onUnlock: (password: string) => void;
}

/** 首次设置主密码 / 解锁视图；包含零知识警示。 */
export function UnlockView({
  mode,
  loading,
  error,
  onSetup,
  onUnlock,
}: UnlockViewProps): JSX.Element {
  const [password, setPassword] = useState<string>('');
  const [confirmation, setConfirmation] = useState<string>('');
  const [visible, setVisible] = useState<boolean>(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    setLocalError(null);
    if (password.length < MIN_MASTER_PASSWORD_LENGTH) {
      setLocalError(`主密码至少需要 ${MIN_MASTER_PASSWORD_LENGTH} 个字符。`);
      return;
    }
    if (mode === 'setup') {
      if (password !== confirmation) {
        setLocalError('两次输入的主密码不一致。');
        return;
      }
      onSetup(password);
    } else {
      onUnlock(password);
    }
  };

  const isSetup = mode === 'setup';

  return (
    <Box component="form" onSubmit={submit} sx={{ p: 2.5 }}>
      <Typography variant="h6" align="center" gutterBottom>
        🔐 本地密码保险箱
      </Typography>
      <Typography variant="body2" color="text.secondary" align="center" sx={{ mb: 2.5 }}>
        {isSetup ? '首次使用，请设置主密码' : '请输入主密码以解锁'}
      </Typography>

      {(error || localError) && (
        <Alert severity="error" sx={{ mb: 1.5 }}>
          {localError ?? error}
        </Alert>
      )}

      <TextField
        label="主密码"
        type={visible ? 'text' : 'password'}
        value={password}
        onChange={(event) => setPassword(event.target.value)}
        autoComplete={isSetup ? 'new-password' : 'current-password'}
        inputProps={{ 'aria-label': '主密码' }}
        InputProps={{
          endAdornment: (
            <InputAdornment position="end">
              <IconButton
                size="small"
                onClick={() => setVisible((previous) => !previous)}
                edge="end"
                aria-label={visible ? '隐藏主密码' : '显示主密码'}
              >
                {visible ? <VisibilityOff fontSize="small" /> : <Visibility fontSize="small" />}
              </IconButton>
            </InputAdornment>
          ),
        }}
      />
      {isSetup && <StrengthMeter password={password} />}

      {isSetup && (
        <TextField
          label="确认主密码"
          type={visible ? 'text' : 'password'}
          value={confirmation}
          onChange={(event) => setConfirmation(event.target.value)}
          autoComplete="new-password"
          sx={{ mt: 1.5 }}
        />
      )}

      <Button
        type="submit"
        variant="contained"
        fullWidth
        disabled={loading}
        sx={{ mt: 2.5, py: 1 }}
      >
        {loading ? '处理中…' : isSetup ? '创建保险箱' : '解锁'}
      </Button>

      <Alert severity="warning" sx={{ mt: 2, fontSize: 12 }}>
        零知识承诺：所有数据仅加密保存在本机，不联网、不上传。主密码遗忘后无法恢复，请务必牢记。
      </Alert>
    </Box>
  );
}
