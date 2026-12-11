export type TargetBrowser = 'chrome' | 'firefox';

interface Manifest {
  manifest_version: 3;
  name: string;
  short_name: string;
  version: string;
  description: string;
  action: {
    default_popup: string;
    default_title: string;
  };
  options_page: string;
  background: Record<string, unknown>;
  permissions: string[];
  content_scripts: Array<Record<string, unknown>>;
  content_security_policy: Record<string, string>;
  browser_specific_settings?: {
    gecko: {
      id: string;
      strict_min_version: string;
    };
  };
}

/**
 * 依据构建目标生成 Manifest V3。
 * 关键安全约束：绝不声明 host_permissions；不请求任何网络权限。
 */
export function getManifest(target: TargetBrowser): Manifest {
  const background: Record<string, unknown> =
    target === 'firefox'
      ? { scripts: ['assets/background.js'] }
      : { service_worker: 'assets/background.js' };

  const manifest: Manifest = {
    manifest_version: 3,
    name: '本地密码保险箱',
    short_name: '密码保险箱',
    version: '1.0.0',
    description: '完全离线、主密码加密的本地凭据管理器，零网络请求。',
    action: {
      default_popup: 'popup.html',
      default_title: '打开本地密码保险箱',
    },
    options_page: 'options.html',
    background,
    permissions: ['storage', 'alarms', 'activeTab', 'scripting'],
    content_scripts: [
      {
        matches: ['<all_urls>'],
        js: ['assets/content.js'],
        run_at: 'document_idle',
        all_frames: false,
      },
    ],
    content_security_policy: {
      extension_pages: "script-src 'self'; object-src 'self'",
    },
  };

  if (target === 'firefox') {
    manifest.browser_specific_settings = {
      gecko: {
        id: 'local-password-vault@example.local',
        strict_min_version: '109.0',
      },
    };
  }

  return manifest;
}
