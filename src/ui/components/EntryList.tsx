import { useMemo, useState } from 'react';
import Box from '@mui/material/Box';
import IconButton from '@mui/material/IconButton';
import InputAdornment from '@mui/material/InputAdornment';
import List from '@mui/material/List';
import ListItem from '@mui/material/ListItem';
import ListItemText from '@mui/material/ListItemText';
import MenuItem from '@mui/material/MenuItem';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import ContentCopy from '@mui/icons-material/ContentCopy';
import DeleteOutline from '@mui/icons-material/DeleteOutline';
import EditOutlined from '@mui/icons-material/EditOutlined';
import Search from '@mui/icons-material/Search';
import type { EntrySummary } from '@/core/types';

interface EntryListProps {
  entries: EntrySummary[];
  loading: boolean;
  onEdit: (id: string) => void;
  onDelete: (id: string) => void;
  onCopyUsername: (username: string) => void;
  onCopyPassword: (id: string) => void;
  clipboardClearSeconds?: number;
}

type SortMode = 'siteName' | 'updatedAt';

/** 凭据列表：搜索、排序、复制、编辑、删除；密码默认不展示。 */
export function EntryList({
  entries,
  loading,
  onEdit,
  onDelete,
  onCopyUsername,
  onCopyPassword,
  clipboardClearSeconds = 30,
}: EntryListProps): JSX.Element {
  const [query, setQuery] = useState<string>('');
  const [sortMode, setSortMode] = useState<SortMode>('updatedAt');

  const visibleEntries = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    const filtered = entries.filter((entry) => {
      if (!keyword) {
        return true;
      }
      return [entry.siteName, entry.domain, entry.username]
        .some((field) => field.toLowerCase().includes(keyword));
    });
    return filtered.sort((left, right) => {
      if (sortMode === 'siteName') {
        return left.siteName.localeCompare(right.siteName, 'zh-CN');
      }
      return right.updatedAt.localeCompare(left.updatedAt);
    });
  }, [entries, query, sortMode]);

  return (
    <Box sx={{ p: 1.5 }}>
      <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', mb: 1 }}>
        <TextField
          placeholder="搜索站点 / 域名 / 用户名"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          InputProps={{
            startAdornment: (
              <InputAdornment position="start">
                <Search fontSize="small" />
              </InputAdornment>
            ),
          }}
        />
        <TextField
          select
          value={sortMode}
          onChange={(event) => setSortMode(event.target.value as SortMode)}
          sx={{ width: 92 }}
        >
          <MenuItem value="updatedAt">按时间</MenuItem>
          <MenuItem value="siteName">按站点</MenuItem>
        </TextField>
      </Box>

      {visibleEntries.length === 0 ? (
        <Typography variant="body2" color="text.secondary" align="center" sx={{ py: 4 }}>
          {loading ? '读取中…' : entries.length === 0 ? '还没有保存的凭据，点击「新增条目」开始。' : '没有匹配的凭据。'}
        </Typography>
      ) : (
        <List dense className="pv-scroll-list" disablePadding>
          {visibleEntries.map((entry) => (
            <ListItem
              key={entry.id}
              divider
              secondaryAction={
                <Box>
                  <IconButton
                    size="small"
                    aria-label="复制用户名"
                    onClick={() => onCopyUsername(entry.username)}
                  >
                    <ContentCopy fontSize="small" />
                  </IconButton>
                  <IconButton
                    size="small"
                    aria-label="复制密码"
                    onClick={() => onCopyPassword(entry.id)}
                  >
                    <Typography component="span" fontSize={13}>🔑</Typography>
                  </IconButton>
                  <IconButton size="small" aria-label="编辑" onClick={() => onEdit(entry.id)}>
                    <EditOutlined fontSize="small" />
                  </IconButton>
                  <IconButton size="small" aria-label="删除" onClick={() => onDelete(entry.id)}>
                    <DeleteOutline fontSize="small" />
                  </IconButton>
                </Box>
              }
            >
              <ListItemText
                primary={entry.siteName}
                secondary={`${entry.domain} · ${entry.username}`}
                primaryTypographyProps={{ fontWeight: 600, noWrap: true }}
                secondaryTypographyProps={{ noWrap: true }}
              />
            </ListItem>
          ))}
        </List>
      )}

      <Typography variant="caption" color="text.secondary">
        共 {visibleEntries.length} 条 · 列表不含明文密码，复制后 {clipboardClearSeconds} 秒自动清空剪贴板。
      </Typography>
    </Box>
  );
}
