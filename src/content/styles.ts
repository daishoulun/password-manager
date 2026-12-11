/** 填充浮层样式：挂在 Shadow DOM 内，不受宿主页 CSS 影响，也不泄漏到宿主页。 */
export const OVERLAY_CSS = `
:host {
  all: initial;
  display: block;
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', 'Microsoft YaHei', sans-serif;
  font-size: 13px;
  line-height: 1.45;
  color: #1b2430;
  z-index: 2147483647;
}

.pv-trigger {
  position: fixed;
  box-sizing: border-box;
  width: 24px;
  height: 24px;
  padding: 0;
  margin: 0;
  border: 1px solid #cbd5e1;
  border-radius: 6px;
  background: #ffffff;
  color: #1565c0;
  font-size: 14px;
  line-height: 22px;
  text-align: center;
  cursor: pointer;
  box-shadow: 0 1px 4px rgba(15, 23, 42, 0.18);
}

.pv-trigger:hover,
.pv-trigger:focus {
  background: #e8f1fb;
  border-color: #1565c0;
  outline: none;
}

.pv-panel {
  position: fixed;
  box-sizing: border-box;
  width: 280px;
  max-height: 260px;
  overflow-y: auto;
  padding: 8px;
  border: 1px solid #d8e0ea;
  border-radius: 10px;
  background: #ffffff;
  box-shadow: 0 8px 28px rgba(15, 23, 42, 0.22);
  color: #1b2430;
}

.pv-panel[hidden] {
  display: none !important;
}

.pv-title {
  margin: 2px 4px 8px;
  font-weight: 600;
  font-size: 12px;
  color: #5b6776;
}

.pv-item {
  display: block;
  width: 100%;
  padding: 7px 8px;
  margin: 0 0 4px;
  border: 0;
  border-radius: 6px;
  background: #f5f8fc;
  color: #1b2430;
  text-align: left;
  font: inherit;
  cursor: pointer;
}

.pv-item:hover,
.pv-item:focus {
  background: #e8f1fb;
  outline: none;
}

.pv-site {
  display: block;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pv-meta {
  display: block;
  margin-top: 2px;
  color: #5b6776;
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pv-hint {
  padding: 8px;
  color: #c62828;
  background: #fff4f4;
  border-radius: 6px;
}
`;
