import { useCallback, useEffect, useState } from 'react';
import { ERROR_MESSAGES, MESSAGE_TYPES, type ErrorCode } from '@/core/constants';
import { MessageError, requestVault } from '@/core/messages';
import type {
  BackupFile,
  EntryInput,
  EntryPatch,
  EntrySummary,
  VaultEntry,
  VaultStatus,
} from '@/core/types';

function toUserMessage(error: unknown): string {
  if (error instanceof MessageError) {
    return ERROR_MESSAGES[error.errorCode as ErrorCode] ?? ERROR_MESSAGES.UNKNOWN_ERROR;
  }
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return ERROR_MESSAGES.UNKNOWN_ERROR;
}

/** 封装全部保险箱消息操作；UI 不直接接触存储或加密实现。 */
export function useVault() {
  const [status, setStatus] = useState<VaultStatus>({ initialized: false, unlocked: false });
  const [entries, setEntries] = useState<EntrySummary[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [checking, setChecking] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(async <T,>(operation: () => Promise<T>): Promise<T | null> => {
    setLoading(true);
    setError(null);
    try {
      return await operation();
    } catch (caught) {
      setError(toUserMessage(caught));
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  const loadEntries = useCallback(async (): Promise<EntrySummary[]> => {
    const result = await run(async () => {
      const response = await requestVault(MESSAGE_TYPES.LIST_ENTRIES);
      return response.entries;
    });
    const next = result ?? [];
    setEntries(next);
    return next;
  }, [run]);

  const refreshStatus = useCallback(async (): Promise<VaultStatus> => {
    const result = await run(async () => {
      const response = await requestVault(MESSAGE_TYPES.VAULT_STATUS);
      return response;
    });
    const next = result ?? { initialized: false, unlocked: false };
    setStatus(next);
    if (next.unlocked) {
      await loadEntries();
    } else {
      setEntries([]);
    }
    setChecking(false);
    return next;
  }, [loadEntries, run]);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  const setup = useCallback(
    async (password: string): Promise<boolean> => {
      const result = await run(async () => {
        await requestVault(MESSAGE_TYPES.SETUP_MASTER_PASSWORD, { password });
        return true;
      });
      if (result) {
        await refreshStatus();
      }
      return Boolean(result);
    },
    [refreshStatus, run],
  );

  const unlock = useCallback(
    async (password: string): Promise<boolean> => {
      const result = await run(async () => {
        await requestVault(MESSAGE_TYPES.UNLOCK, { password });
        return true;
      });
      if (result) {
        await refreshStatus();
      }
      return Boolean(result);
    },
    [refreshStatus, run],
  );

  const lock = useCallback(async (): Promise<boolean> => {
    const result = await run(async () => {
      await requestVault(MESSAGE_TYPES.LOCK);
      return true;
    });
    if (result) {
      setStatus((previous) => ({ initialized: previous.initialized, unlocked: false }));
      setEntries([]);
    }
    return Boolean(result);
  }, [run]);

  const getEntry = useCallback(
    async (id: string): Promise<VaultEntry | null> => {
      return run(async () => {
        const response = await requestVault(MESSAGE_TYPES.GET_ENTRY, { id });
        return response.entry;
      });
    },
    [run],
  );

  const createEntry = useCallback(
    async (input: EntryInput): Promise<VaultEntry | null> => {
      const result = await run(async () => {
        const response = await requestVault(MESSAGE_TYPES.CREATE_ENTRY, { entry: input });
        return response.entry;
      });
      if (result) {
        await loadEntries();
      }
      return result;
    },
    [loadEntries, run],
  );

  const updateEntry = useCallback(
    async (id: string, patch: EntryPatch): Promise<VaultEntry | null> => {
      const result = await run(async () => {
        const response = await requestVault(MESSAGE_TYPES.UPDATE_ENTRY, { id, patch });
        return response.entry;
      });
      if (result) {
        await loadEntries();
      }
      return result;
    },
    [loadEntries, run],
  );

  const deleteEntry = useCallback(
    async (id: string): Promise<boolean> => {
      const result = await run(async () => {
        await requestVault(MESSAGE_TYPES.DELETE_ENTRY, { id });
        return true;
      });
      if (result) {
        await loadEntries();
      }
      return Boolean(result);
    },
    [loadEntries, run],
  );

  const changeMasterPassword = useCallback(
    async (oldPassword: string, newPassword: string): Promise<boolean> => {
      const result = await run(async () => {
        await requestVault(MESSAGE_TYPES.CHANGE_MASTER_PASSWORD, {
          oldPassword,
          newPassword,
        });
        return true;
      });
      return Boolean(result);
    },
    [run],
  );

  const exportBackup = useCallback(async (): Promise<BackupFile | null> => {
    return run(async () => {
      const response = await requestVault(MESSAGE_TYPES.EXPORT_BACKUP);
      return response.backup;
    });
  }, [run]);

  const importBackup = useCallback(
    async (backup: BackupFile, password: string): Promise<number | null> => {
      return run(async () => {
        const response = await requestVault(MESSAGE_TYPES.IMPORT_BACKUP, { backup, password });
        return response.imported;
      });
    },
    [run],
  );

  const clearError = useCallback((): void => setError(null), []);

  return {
    status,
    entries,
    loading,
    checking,
    error,
    clearError,
    refreshStatus,
    loadEntries,
    setup,
    unlock,
    lock,
    getEntry,
    createEntry,
    updateEntry,
    deleteEntry,
    changeMasterPassword,
    exportBackup,
    importBackup,
  };
}

export type UseVaultResult = ReturnType<typeof useVault>;
