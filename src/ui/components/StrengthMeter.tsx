import Box from '@mui/material/Box';
import LinearProgress from '@mui/material/LinearProgress';
import Typography from '@mui/material/Typography';
import { entropyBits, strength, type PasswordStrength } from '@/core/passwordGenerator';
import { DEFAULT_GENERATOR_OPTIONS } from '@/core/constants';

interface StrengthMeterProps {
  password: string;
  showEntropy?: boolean;
}

const LABELS: Record<PasswordStrength, string> = {
  weak: '弱',
  medium: '中',
  strong: '强',
};

const COLORS: Record<PasswordStrength, string> = {
  weak: '#c62828',
  medium: '#ed6c02',
  strong: '#2e7d32',
};

/** 通用密码强度指示（弱 / 中 / 强）。 */
export function StrengthMeter({ password, showEntropy = false }: StrengthMeterProps): JSX.Element {
  const level: PasswordStrength = strength(password);
  const bits = entropyBits(password, {
    ...DEFAULT_GENERATOR_OPTIONS,
    length: Math.max(password.length, 1),
  });

  return (
    <Box sx={{ mt: 0.5 }}>
      <LinearProgress
        variant="determinate"
        value={level === 'weak' ? 25 : level === 'medium' ? 60 : 100}
        sx={{
          height: 5,
          borderRadius: 3,
          backgroundColor: '#e8edf3',
          '& .MuiLinearProgress-bar': { backgroundColor: COLORS[level] },
        }}
        aria-label="密码强度"
      />
      <Typography variant="caption" sx={{ color: COLORS[level] }}>
        强度：{LABELS[level]}
        {showEntropy ? ` · 约 ${Math.round(bits)} bit` : ''}
      </Typography>
    </Box>
  );
}
