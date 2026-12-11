import { useEffect, useState } from 'react';
import Alert from '@mui/material/Alert';
import AppBar from '@mui/material/AppBar';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import IconButton from '@mui/material/IconButton';
import Snackbar from '@mui/material/Snackbar';
import Toolbar from '@mui/material/Toolbar';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import LockOutlined from '@mui/icons-material/LockOutlined';
import SettingsOutlined from '@mui/icons-material/SettingsOutlined';
import { BrowserAPI } from '@/core/browser';
import { copyToClipboard } from '@/core/clipboard';
import type { EntryInput, VaultEntry } from '@/core/types';
import { ConfirmDialog } from './components/ConfirmDialog';
import { EntryEditor } from './components/EntryEditor';
import { EntryList } from './components/EntryList';
import { GeneratorPanel } from './components/GeneratorPanel';
import { SettingsView } from './components/SettingsView';
import { UnlockView } from './components/UnlockView';
import { useSettings } from './hooks/useSettings';
import { useVault } from './hooks/useVault';

type View = 'list' | 'editor' | 'generator' | 'settings';

/** Popup 根组件：以顶层 view 状态机切换视图，未解锁强制显示解锁页。 */
export function PopupApp(): JSX.Element {
  const vault = useVault();
  const settingsHook = useSettings();
  const [view, setView] = useState<View>('list');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingEntry, setEditingEntry] = useState<VaultEntry | null>(null);
  const [draftPassword, setDraftPassword] = useState<string>('');
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string>('');

  useEffect(() => {
    if (!vault.checking && !vault.status.unlocked) {
      setView('list');
      setEditingId(null);
      setEditingEntry(null);
    }
  }, [vault.checking, vault.status.unlocked]);

  const openEditor = (id?: string): void => {
    setDraftPassword('');
    if (!id) {
      setEditingId(null);
      setEditingEntry(null);
      setView('editor');
      return;
    }
    void vault.getEntry(id).then((entry) => {
      setEditingId(id);
      setEditingEntry(entry);
      setView('editor');
    });
  };

  const saveEntry = (input: EntryInput): void => {
    const operation = editingId
      ? vault.updateEntry(editingId, input)
      : vault.createEntry(input);
    void Promise.resolve(operation).then((saved) => {
      if (saved) {
        setNotice(editingId ? '凭据已更新。' : '凭据已保存。');
        setEditingId(null);
        setEditingEntry(null);
        setView('list');
      }
    });
  };

  const copyUsername = (username: string): void => {
    void copyToClipboard(username, 0).then((copied) => {
      setNotice(copied ? '用户名已复制。' : '复制失败，请检查浏览器剪贴板权限。');
    });
  };

  const copyPassword = (id: string): void => {
    void vault.getEntry(id).then((entry) => {
      if (!entry) {
        return;
      }
      void copyToClipboard(entry.password, settingsHook.settings.clipboardClearSeconds).then((copied) => {
        setNotice(
          copied
            ? `密码已复制，${settingsHook.settings.clipboardClearSeconds} 秒后自动清空。`
            : '复制失败，请检查浏览器剪贴板权限。',
        );
      });
    });
  };

  if (vault.checking) {
    return (
      <Box sx={{ p: 4, textAlign: 'center' }}>
        <CircularProgress size={28} />
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1.5 }}>
          正在检查保险箱状态…
        </Typography>
      </Box>
    );
  }

  if (!vault.status.unlocked) {
    return (
      <>
        <UnlockView
          mode={vault.status.initialized ? 'unlock' : 'setup'}
          loading={vault.loading}
          error={vault.error}
          onSetup={(password) => void vault.setup(password)}
          onUnlock={(password) => void vault.unlock(password)}
        />
        <Snackbar
          open={Boolean(notice)}
          autoHideDuration={3000}
          onClose={() => setNotice('')}
          message={notice}
        />
      </>
    );
  }

  return (
    <Box sx={{ width: 360 }}>
      <AppBar position="static" color="default" elevation={1}>
        <Toolbar variant="dense" sx={{ gap: 0.5 }}>
          <Typography variant="h6" sx={{ flexGrow: 1 }}>
            本地密码保险箱
          </Typography>
          <Tooltip title="锁定">
            <IconButton
              size="small"
              aria-label="锁定保险箱"
              onClick={() => void vault.lock()}
            >
              <LockOutlined fontSize="small" />
            </IconButton>
          </Tooltip>
          <Tooltip title="设置页">
            <IconButton
              size="small"
              aria-label="打开设置页"
              onClick={() => setView('settings')}
            >
              <SettingsOutlined fontSize="small" />
            </IconButton>
          </Tooltip>
        </Toolbar>
      </AppBar>

      {view === 'list' && (
        <>
          <EntryList
            entries={vault.entries}
            loading={vault.loading}
            clipboardClearSeconds={settingsHook.settings.clipboardClearSeconds}
            onEdit={openEditor}
            onDelete={(id) => setDeleteId(id)}
            onCopyUsername={copyUsername}
            onCopyPassword={copyPassword}
          />
          <Box sx={{ display: 'flex', gap: 1, px: 1.5, pb: 2 }}>
            <Button variant="contained" fullWidth onClick={() => openEditor()}>
              ＋ 新增条目
            </Button>
            <Button variant="outlined" fullWidth onClick={() => setView('generator')}>
              🔑 密码生成器
            </Button>
          </Box>
        </>
      )}

      {view === 'editor' && (
        <EntryEditor
          key={editingId ?? 'new'}
          entry={editingEntry}
          initialPassword={draftPassword}
          saving={vault.loading}
          onSave={saveEntry}
          onCancel={() => setView('list')}
        />
      )}

      {view === 'generator' && (
        <Box>
          <GeneratorPanel
            onUse={(password) => {
              setDraftPassword(password);
              setEditingId(null);
              setEditingEntry(null);
              setView('editor');
            }}
          />
          <Button fullWidth sx={{ mt: 1 }} onClick={() => setView('list')}>
            返回列表
          </Button>
        </Box>
      )}

      {view === 'settings' && (
        <>
          <SettingsView
            settings={settingsHook.settings}
            loading={settingsHook.loading || vault.loading}
            unlocked={vault.status.unlocked}
            error={settingsHook.error || vault.error}
            onUpdate={settingsHook.update}
            onChangeMasterPassword={vault.changeMasterPassword}
            onExport={vault.exportBackup}
            onImport={vault.importBackup}
            onNotice={setNotice}
          />
          <Box sx={{ px: 2, pb: 2 }}>
            <Button
              fullWidth
              variant="outlined"
              onClick={() => window.open(BrowserAPI.getURL('options.html'), '_blank')}
            >
              在独立页面打开设置
            </Button>
            <Button fullWidth sx={{ mt: 1 }} onClick={() => setView('list')}>
              返回列表
            </Button>
          </Box>
        </>
      )}

      <ConfirmDialog
        open={Boolean(deleteId)}
        title="删除凭据"
        message="删除后无法恢复，确定要删除这条凭据吗？"
        confirmText="删除"
        danger
        onCancel={() => setDeleteId(null)}
        onConfirm={() => {
          if (deleteId) {
            void vault.deleteEntry(deleteId).then((deleted) => {
              if (deleted) {
                setNotice('凭据已删除。');
              }
              setDeleteId(null);
            });
          }
        }}
      />

      <Snackbar
        open={Boolean(notice)}
        autoHideDuration={3000}
        onClose={() => setNotice('')}
        message={notice}
      />
      {vault.error && view !== 'list' && (
        <Snackbar
          open
          autoHideDuration={4000}
          onClose={vault.clearError}
          message={<Alert severity="error" sx={{ width: '100%' }}>{vault.error}</Alert>}
        />
      )}
    </Box>
  );
}
