import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import Paper from '@mui/material/Paper';
import Slider from '@mui/material/Slider';
import Typography from '@mui/material/Typography';
import { DEFAULT_GENERATOR_OPTIONS } from '@/core/constants';
import { entropyBits, generate } from '@/core/passwordGenerator';
import type { GeneratorOptions } from '@/core/types';
import { StrengthMeter } from './StrengthMeter';

interface GeneratorPanelProps {
  onUse: (password: string) => void;
  embedded?: boolean;
}

/** 强密码生成器：长度 8–64、四类字符、实时熵值。 */
export function GeneratorPanel({ onUse, embedded = false }: GeneratorPanelProps): JSX.Element {
  const [options, setOptions] = useState<GeneratorOptions>({ ...DEFAULT_GENERATOR_OPTIONS });
  const [password, setPassword] = useState<string>('');

  const regenerate = (nextOptions: GeneratorOptions = options): void => {
    try {
      setPassword(generate(nextOptions));
    } catch {
      setPassword('');
    }
  };

  useEffect(() => {
    regenerate(options);
    // 仅在挂载时生成一次；后续变更由事件处理函数显式重新生成。
  }, []);

  const updateOptions = (patch: Partial<GeneratorOptions>): void => {
    const next = { ...options, ...patch };
    if (!next.uppercase && !next.lowercase && !next.digits && !next.symbols) {
      return;
    }
    setOptions(next);
    regenerate(next);
  };

  const content = (
    <Box sx={{ p: embedded ? 1.5 : 2 }}>
      <Typography variant="subtitle1" fontWeight={700} gutterBottom>
        强密码生成器
      </Typography>

      <Typography variant="body2" color="text.secondary">
        长度：{options.length} 位
      </Typography>
      <Slider
        value={options.length}
        min={8}
        max={64}
        step={1}
        marks={[{ value: 16, label: '16' }, { value: 32, label: '32' }, { value: 64, label: '64' }]}
        valueLabelDisplay="auto"
        onChange={(_event, value) => updateOptions({ length: Array.isArray(value) ? value[0] : value })}
      />

      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0 }}>
        <FormControlLabel
          control={
            <Checkbox
              size="small"
              checked={options.uppercase}
              onChange={(event) => updateOptions({ uppercase: event.target.checked })}
            />
          }
          label="大写"
        />
        <FormControlLabel
          control={
            <Checkbox
              size="small"
              checked={options.lowercase}
              onChange={(event) => updateOptions({ lowercase: event.target.checked })}
            />
          }
          label="小写"
        />
        <FormControlLabel
          control={
            <Checkbox
              size="small"
              checked={options.digits}
              onChange={(event) => updateOptions({ digits: event.target.checked })}
            />
          }
          label="数字"
        />
        <FormControlLabel
          control={
            <Checkbox
              size="small"
              checked={options.symbols}
              onChange={(event) => updateOptions({ symbols: event.target.checked })}
            />
          }
          label="符号"
        />
      </Box>

      <Paper
        variant="outlined"
        className="pv-mono"
        sx={{ p: 1.2, mt: 1, wordBreak: 'break-all', fontSize: 15, letterSpacing: 0.5 }}
      >
        {password || '点击重新生成'}
      </Paper>
      <StrengthMeter password={password} showEntropy />
      <Typography variant="caption" color="text.secondary">
        理论熵值：约 {Math.round(entropyBits(password, options))} bit
      </Typography>

      <Box sx={{ display: 'flex', gap: 1, mt: 1.5 }}>
        <Button variant="outlined" fullWidth onClick={() => regenerate()}>
          重新生成
        </Button>
        <Button
          variant="contained"
          fullWidth
          disabled={!password}
          onClick={() => onUse(password)}
        >
          使用此密码
        </Button>
      </Box>
    </Box>
  );

  return embedded ? <>{content}</> : <Paper variant="outlined">{content}</Paper>;
}
