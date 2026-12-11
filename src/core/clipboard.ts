/** 剪贴板工具：复制敏感内容后按配置延时清空（P1 已知限制：popup 关闭后计时失效）。 */

let clearTimer: ReturnType<typeof setTimeout> | null = null;
let ownsClipboard = false;

function clipboard(): Clipboard | null {
  const candidate = (globalThis as unknown as { navigator?: Navigator }).navigator;
  return candidate?.clipboard ?? null;
}

/** 取消尚未执行的剪贴板清理任务。 */
export function cancelClipboardClear(): void {
  if (clearTimer !== null) {
    clearTimeout(clearTimer);
    clearTimer = null;
  }
  ownsClipboard = false;
}

/**
 * 复制文本到剪贴板并在 clearSeconds 秒后清空。
 * @returns 是否复制成功
 */
export async function copyToClipboard(text: string, clearSeconds: number = 30): Promise<boolean> {
  const target = clipboard();
  if (!target || typeof target.writeText !== 'function') {
    return false;
  }
  try {
    await target.writeText(text);
    cancelClipboardClear();
    ownsClipboard = true;
    if (clearSeconds > 0) {
      clearTimer = setTimeout(() => {
        clearTimer = null;
        if (ownsClipboard) {
          void target.writeText('').catch(() => undefined);
          ownsClipboard = false;
        }
      }, clearSeconds * 1000);
    }
    return true;
  } catch {
    ownsClipboard = false;
    return false;
  }
}
