import { useCallback, useEffect, useState } from 'react';
import { ERROR_MESSAGES, MESSAGE_TYPES } from '@/core/constants';
import { requestVault } from '@/core/messages';
import type { Settings } from '@/core/types';

/** 设置读写 Hook。 */
export function useSettings() {
  const [settings, setSettings] = useState<Settings>({
    autoLockMinutes: 5,
    domainMatch: 'exact',
    autoFillEnabled: false,
    clipboardClearSeconds: 30,
    theme: 'system',
  });
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (): Promise<Settings> => {
    setLoading(true);
    setError(null);
    try {
      const response = await requestVault(MESSAGE_TYPES.GET_SETTINGS);
      setSettings(response.settings);
      return response.settings;
    } catch {
      setError(ERROR_MESSAGES.UNKNOWN_ERROR);
      return settings;
    } finally {
      setLoading(false);
    }
  }, [settings]);

  const update = useCallback(async (patch: Partial<Settings>): Promise<Settings | null> => {
    setLoading(true);
    setError(null);
    try {
      const response = await requestVault(MESSAGE_TYPES.UPDATE_SETTINGS, { patch });
      setSettings(response.settings);
      return response.settings;
    } catch {
      setError(ERROR_MESSAGES.VALIDATION_ERROR);
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    // 仅在挂载时加载一次；settings 变化由 update/load 自己维护。
  }, []);

  return { settings, loading, error, load, update, setError };
}

export type UseSettingsResult = ReturnType<typeof useSettings>;
