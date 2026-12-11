import { useState, type FormEvent } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import InputAdornment from '@mui/material/InputAdornment';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import Visibility from '@mui/icons-material/Visibility';
import VisibilityOff from '@mui/icons-material/VisibilityOff';
import type { EntryInput, VaultEntry } from '@/core/types';
import { GeneratorPanel } from './GeneratorPanel';
import { StrengthMeter } from './StrengthMeter';

interface EntryEditorProps {
  entry?: VaultEntry | null;
  initialPassword?: string;
  saving: boolean;
  onSave: (input: EntryInput) => void;
  onCancel: () => void;
}

/** 新增 / 编辑凭据表单，含显隐、生成器入口与强度提示。 */
export function EntryEditor({
  entry,
  initialPassword = '',
  saving,
  onSave,
  onCancel,
}: EntryEditorProps): JSX.Element {
  const [siteName, setSiteName] = useState<string>(entry?.siteName ?? '');
  const [domain, setDomain] = useState<string>(entry?.domain ?? '');
  const [username, setUsername] = useState<string>(entry?.username ?? '');
  const [password, setPassword] = useState<string>(entry?.password ?? initialPassword);
  const [notes, setNotes] = useState<string>(entry?.notes ?? '');
  const [visible, setVisible] = useState<boolean>(false);
  const [showGenerator, setShowGenerator] = useState<boolean>(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    setLocalError(null);
    if (!siteName.trim()) {
      setLocalError('请填写站点名称。');
      return;
    }
    if (!domain.trim()) {
      setLocalError('请填写域名。');
      return;
    }
    if (!password) {
      setLocalError('请填写密码或使用生成器。');
      return;
    }
    onSave({ siteName, domain, username, password, notes });
  };

  return (
    <Box component="form" onSubmit={submit} sx={{ p: 2 }}>
      <Typography variant="h6" gutterBottom>
        {entry ? '编辑凭据' : '新增凭据'}
      </Typography>

      {localError && <Typography color="error" variant="body2">{localError}</Typography>}

      <TextField
        label="站点名称"
        value={siteName}
        onChange={(event) => setSiteName(event.target.value)}
        sx={{ mb: 1.5 }}
      />
      <TextField
        label="域名"
        placeholder="example.com"
        value={domain}
        onChange={(event) => setDomain(event.target.value)}
        sx={{ mb: 1.5 }}
      />
      <TextField
        label="用户名"
        value={username}
        onChange={(event) => setUsername(event.target.value)}
        sx={{ mb: 1.5 }}
      />
      <TextField
        label="密码"
        type={visible ? 'text' : 'password'}
        value={password}
        onChange={(event) => setPassword(event.target.value)}
        className="pv-mono"
        InputProps={{
          endAdornment: (
            <InputAdornment position="end">
              <IconButton
                size="small"
                edge="end"
                onClick={() => setVisible((previous) => !previous)}
                aria-label={visible ? '隐藏密码' : '显示密码'}
              >
                {visible ? <VisibilityOff fontSize="small" /> : <Visibility fontSize="small" />}
              </IconButton>
            </InputAdornment>
          ),
        }}
      />
      <StrengthMeter password={password} />

      <Button size="small" onClick={() => setShowGenerator((previous) => !previous)}>
        {showGenerator ? '收起生成器' : '使用密码生成器'}
      </Button>
      {showGenerator && (
        <GeneratorPanel
          embedded
          onUse={(generated) => {
            setPassword(generated);
            setVisible(true);
            setShowGenerator(false);
          }}
        />
      )}

      <TextField
        label="备注"
        value={notes}
        onChange={(event) => setNotes(event.target.value)}
        multiline
        minRows={2}
        maxRows={4}
        sx={{ mt: 1.5, mb: 1.5 }}
      />

      <Box sx={{ display: 'flex', gap: 1 }}>
        <Button type="submit" variant="contained" fullWidth disabled={saving}>
          {saving ? '保存中…' : '保存'}
        </Button>
        <Button variant="outlined" fullWidth onClick={onCancel}>
          取消
        </Button>
      </Box>
    </Box>
  );
}
