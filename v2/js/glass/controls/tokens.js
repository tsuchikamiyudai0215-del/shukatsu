// 就活ボードへの移植：Liquid Glass UI（https://github.com/bilalgursen/liquid-glass）の controls/glass/tokens.ts から型を外しただけのもの。
// 中身は1文字も変えていない（import の行き先に .js を付けたのと、行末の空白を落としたのを除く）。
// MIT License — Copyright (c) 2026 Bilal Abdullah Gürşen。全文は js/glass/LICENSE にある。

// Theme colors shared by every canvas glass control; light/dark match the hero slider.















export const glassTokens                                      = {
  light: {
    surface: '#dedfe2',
    track: '#c6c5c9',
    accent: '#3291FF',
    accentDeep: '#02458f',
    frostCenter: '#f9fafc',
    frostEdge: '#e2e4e9',
    text: '#1d1d1f',
    textMuted: '#6e6e75',
    well: 'rgba(0, 0, 0, 0.055)',
  },
  dark: {
    surface: '#17181c',
    track: '#34353b',
    accent: '#3291FF',
    accentDeep: '#02458f',
    frostCenter: '#2a2c31',
    frostEdge: '#1c1d21',
    text: '#f5f5f7',
    textMuted: '#8d8d95',
    well: 'rgba(255, 255, 255, 0.06)',
  },
}

export function hexToRgb(hex        )                           {
  const h = hex.replace('#', '')
  const n = parseInt(h.length === 3 ? h.replace(/./g, '$&$&') : h.slice(0, 6), 16)
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]
}
