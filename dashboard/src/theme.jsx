import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { theme as antTheme } from 'antd';

// Only a harmless UI preference is stored (never the Owner code or CSRF token).
const KEY = 'agentforge.theme';
const ThemeContext = createContext({mode: 'dark', toggle: () => {}});
export const useThemeMode = () => useContext(ThemeContext);

const initialMode = () => {
  try {
    const saved = window.localStorage.getItem(KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch { /* storage may be blocked */ }
  return 'dark'; // Explicit owner default; saved light preference remains respected.
};

function buildTheme(mode) {
  const dark = mode === 'dark';
  return {
    algorithm: dark ? antTheme.darkAlgorithm : antTheme.defaultAlgorithm,
    token: {
      colorPrimary: dark ? '#ad92ff' : '#643cca',
      colorInfo: dark ? '#8fd0bf' : '#246a5b',
      colorSuccess: '#16a34a',
      colorWarning: '#f59e0b',
      colorError: '#e5484d',
      colorInfoBg: dark ? '#21322f' : '#e6f2ef',
      colorInfoBorder: dark ? '#35594f' : '#c0dad1',
      colorBgBase: dark ? '#141120' : '#ffffff',
      colorBgLayout: dark ? '#13101e' : '#f5f2fc',
      colorBgContainer: dark ? '#1d192b' : '#ffffff',
      colorBgElevated: dark ? '#242037' : '#ffffff',
      colorTextBase: dark ? '#f6f2ff' : '#241d37',
      colorBorder: dark ? '#3b3151' : '#ded5ef',
      colorBorderSecondary: dark ? '#332a47' : '#eae4f6',
      borderRadius: 8,
      borderRadiusLG: 12,
      fontFamily: 'Inter, "Segoe UI Variable", "Segoe UI", system-ui, -apple-system, sans-serif',
      fontFamilyCode: 'ui-monospace, "Cascadia Code", Consolas, monospace',
      controlHeight: 38,
      motionDurationMid: '.18s',
    },
    components: {
      Layout: {siderBg: '#171323', headerBg: 'transparent', bodyBg: dark ? '#13101e' : '#f5f2fc',
        triggerBg: '#171323'},
      Menu: {darkItemBg: 'transparent', darkSubMenuItemBg: 'transparent',
        darkItemSelectedBg: 'rgba(165,141,255,.18)', darkItemSelectedColor: '#fff',
        darkItemHoverBg: 'rgba(255,255,255,.06)', darkItemColor: '#c6bddf', itemHeight: 44,
        itemMarginInline: 0, itemBorderRadius: 10},
      Card: {headerFontSize: 15, headerHeight: 54},
      Table: {headerBg: dark ? '#28223a' : '#f7f3fb', headerColor: dark ? '#c6bddf' : '#5f5575',
        headerSplitColor: 'transparent', cellPaddingBlock: 14},
      Tabs: {horizontalItemPadding: '12px 4px', itemColor: dark ? '#c5bade' : '#655b78'},
      Button: {fontWeight: 500, primaryShadow: 'none', primaryColor: dark ? '#1a103a' : '#ffffff'},
      Tooltip: {colorBgSpotlight: dark ? '#3a3153' : '#30253f',
        colorTextLightSolid: '#fff9ff', borderRadius: 8},
      Modal: {titleFontSize: 18, paddingContentHorizontalLG: 24},
      Drawer: {colorBgElevated: dark ? '#1b162c' : '#ffffff'},
    },
  };
}

export function ThemeProvider({children, render}) {
  const [mode, setMode] = useState(initialMode);
  useEffect(() => {
    document.documentElement.dataset.theme = mode;
    document.querySelector('meta[name="color-scheme"]')?.setAttribute('content', mode);
    try { window.localStorage.setItem(KEY, mode); } catch { /* ignore */ }
  }, [mode]);
  const toggle = useCallback(() => setMode(m => (m === 'dark' ? 'light' : 'dark')), []);
  const value = useMemo(() => ({mode, toggle}), [mode, toggle]);
  return <ThemeContext.Provider value={value}>{render(buildTheme(mode))}</ThemeContext.Provider>;
}
