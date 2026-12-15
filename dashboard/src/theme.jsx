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
      colorPrimary: dark ? '#eab878' : '#9b5a24',
      colorInfo: dark ? '#8fd0bf' : '#246a5b',
      colorSuccess: '#16a34a',
      colorWarning: '#f59e0b',
      colorError: '#e5484d',
      colorInfoBg: dark ? '#21322f' : '#e6f2ef',
      colorInfoBorder: dark ? '#35594f' : '#c0dad1',
      colorBgBase: dark ? '#171614' : '#ffffff',
      colorBgLayout: dark ? '#161513' : '#f6f2eb',
      colorBgContainer: dark ? '#201e1b' : '#ffffff',
      colorBgElevated: dark ? '#282520' : '#ffffff',
      colorTextBase: dark ? '#f5eee5' : '#29231d',
      colorBorder: dark ? '#423a31' : '#ded5c8',
      colorBorderSecondary: dark ? '#393128' : '#eee7dc',
      borderRadius: 8,
      borderRadiusLG: 12,
      fontFamily: 'Inter, "Segoe UI Variable", "Segoe UI", system-ui, -apple-system, sans-serif',
      fontFamilyCode: 'ui-monospace, "Cascadia Code", Consolas, monospace',
      controlHeight: 38,
      motionDurationMid: '.18s',
    },
    components: {
      Layout: {siderBg: '#1b1916', headerBg: 'transparent', bodyBg: dark ? '#161513' : '#f6f2eb',
        triggerBg: '#1b1916'},
      Menu: {darkItemBg: 'transparent', darkSubMenuItemBg: 'transparent',
        darkItemSelectedBg: 'rgba(235,179,113,.12)', darkItemSelectedColor: '#fff',
        darkItemHoverBg: 'rgba(255,255,255,.06)', darkItemColor: '#c6bbaa', itemHeight: 44,
        itemMarginInline: 0, itemBorderRadius: 10},
      Card: {headerFontSize: 15, headerHeight: 54},
      Table: {headerBg: dark ? '#2a2620' : '#f8f4ee', headerColor: dark ? '#c6bbaa' : '#62564c',
        headerSplitColor: 'transparent', cellPaddingBlock: 14},
      Tabs: {horizontalItemPadding: '12px 4px', itemColor: dark ? '#c3b5a4' : '#6a5d51'},
      Button: {fontWeight: 500, primaryShadow: 'none', primaryColor: dark ? '#23190f' : '#fffaf4'},
      Tooltip: {colorBgSpotlight: dark ? '#3c342b' : '#302820',
        colorTextLightSolid: '#fff7ea', borderRadius: 8},
      Modal: {titleFontSize: 18, paddingContentHorizontalLG: 24},
      Drawer: {colorBgElevated: dark ? '#211e1a' : '#ffffff'},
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
