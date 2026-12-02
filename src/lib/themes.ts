export type VisualThemeId =
  | 'default'
  | 'retro'
  | 'gaming'
  | 'aesthetic'
  | 'cyber';

export interface VisualThemeOption {
  id: VisualThemeId;
  label: string;
  tagline: string;
  swatchPrimary: string;
  swatchAccent: string;
}

export const VISUAL_THEME_STORAGE_KEY = 'weekledger-visual-theme';

export const VISUAL_THEMES: VisualThemeOption[] = [
  {
    id: 'default',
    label: 'Default',
    tagline: 'Clean ledger',
    swatchPrimary: '#ffffff',
    swatchAccent: '#047857',
  },
  {
    id: 'retro',
    label: 'Retro',
    tagline: 'Vintage print',
    swatchPrimary: '#F3EDE0',
    swatchAccent: '#C2410C',
  },
  {
    id: 'gaming',
    label: 'Gaming',
    tagline: 'Arcade HUD',
    swatchPrimary: '#121826',
    swatchAccent: '#84CC16',
  },
  {
    id: 'aesthetic',
    label: 'Aesthetic',
    tagline: 'Soft matcha',
    swatchPrimary: '#F6F3EC',
    swatchAccent: '#3D634C',
  },
  {
    id: 'cyber',
    label: 'Cyber',
    tagline: 'Terminal grid',
    swatchPrimary: '#05080F',
    swatchAccent: '#00D4B8',
  },
];

export function isVisualThemeId(value: string | null): value is VisualThemeId {
  return (
    value === 'default' ||
    value === 'retro' ||
    value === 'gaming' ||
    value === 'aesthetic' ||
    value === 'cyber'
  );
}

export function loadSavedVisualTheme(): VisualThemeId {
  try {
    const attr = document.documentElement.getAttribute('data-theme');
    if (isVisualThemeId(attr)) return attr;
    const saved = localStorage.getItem(VISUAL_THEME_STORAGE_KEY);
    if (isVisualThemeId(saved)) return saved;
  } catch {
    // ignore storage errors
  }
  return 'default';
}

export function applyVisualTheme(themeId: VisualThemeId) {
  document.documentElement.setAttribute('data-theme', themeId);
  try {
    localStorage.setItem(VISUAL_THEME_STORAGE_KEY, themeId);
  } catch {
    // ignore storage errors
  }
}
