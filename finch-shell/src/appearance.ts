export const THEME_IDS = [
  'app',
  'cursor-dark',
  'cursor-light',
  'one-dark',
  'one-light',
  'catppuccin-mocha',
  'catppuccin-latte',
] as const;
export type ThemeId = (typeof THEME_IDS)[number];

export const FONT_IDS = ['system', 'iosevka-term', 'jetbrains-mono', 'cascadia-code', 'ubuntu-mono'] as const;
export type FontId = (typeof FONT_IDS)[number];

export interface AppearancePreferences {
  readonly theme: ThemeId;
  readonly font: FontId;
}

export const DEFAULT_APPEARANCE: AppearancePreferences = {
  theme: 'cursor-dark',
  font: 'iosevka-term',
};

export interface TerminalPalette {
  readonly background: string;
  readonly foreground: string;
  readonly cursor: string;
  readonly selection: string;
  readonly selectionActive: number;
  readonly selectionInactive: number;
  readonly black: string;
  readonly red: string;
  readonly green: string;
  readonly yellow: string;
  readonly blue: string;
  readonly magenta: string;
  readonly cyan: string;
  readonly white: string;
  readonly brightBlack: string;
  readonly brightRed: string;
  readonly brightGreen: string;
  readonly brightYellow: string;
  readonly brightBlue: string;
  readonly brightMagenta: string;
  readonly brightCyan: string;
  readonly brightWhite: string;
}

export interface ThemeOption {
  readonly id: ThemeId;
  readonly name: string;
  readonly nameZh?: string;
  readonly dark: boolean;
  readonly palette?: TerminalPalette;
}

// These palettes follow Ghostty's built-in themes, which is what system terminals
// configured with e.g. `theme = Cursor Dark` render. Selection is a translucent
// tint over the terminal background so ANSI backgrounds survive while selecting.
const CURSOR_DARK: TerminalPalette = {
  background: '#191919',
  foreground: '#D4D4D4',
  cursor: '#D4D4D4',
  selection: '#D4D4D4',
  selectionActive: 0.125,
  selectionInactive: 0.09,
  black: '#242424',
  red: '#FC6B83',
  green: '#3FA266',
  yellow: '#D2943E',
  blue: '#81A1C1',
  magenta: '#B48EAD',
  cyan: '#88C0D0',
  white: '#E4E4E4',
  brightBlack: '#4A4A4A',
  brightRed: '#FC6B83',
  brightGreen: '#70B489',
  brightYellow: '#F1B467',
  brightBlue: '#87A6C4',
  brightMagenta: '#B48EAD',
  brightCyan: '#88C0D0',
  brightWhite: '#E4E4E4',
};

const CURSOR_LIGHT: TerminalPalette = {
  background: '#F3F3F3',
  foreground: '#252525',
  cursor: '#252525',
  selection: '#252525',
  selectionActive: 0.126,
  selectionInactive: 0.09,
  black: '#252525',
  red: '#CF2D56',
  green: '#1F8A65',
  yellow: '#A16900',
  blue: '#3C7CAB',
  magenta: '#B8448B',
  cyan: '#4C7F8C',
  white: '#AFAFAF',
  brightBlack: '#5C5C5C',
  brightRed: '#E75E78',
  brightGreen: '#55A583',
  brightYellow: '#C08532',
  brightBlue: '#6299C3',
  brightMagenta: '#D06BA6',
  brightCyan: '#6F9BA6',
  brightWhite: '#FFFFFF',
};

const ONE_DARK: TerminalPalette = {
  background: '#21252B',
  foreground: '#ABB2BF',
  cursor: '#ABB2BF',
  selection: '#D7DEE8',
  selectionActive: 0.15,
  selectionInactive: 0.1,
  black: '#21252B',
  red: '#E06C75',
  green: '#98C379',
  yellow: '#E5C07B',
  blue: '#61AFEF',
  magenta: '#C678DD',
  cyan: '#56B6C2',
  white: '#ABB2BF',
  brightBlack: '#767676',
  brightRed: '#E06C75',
  brightGreen: '#98C379',
  brightYellow: '#E5C07B',
  brightBlue: '#61AFEF',
  brightMagenta: '#C678DD',
  brightCyan: '#56B6C2',
  brightWhite: '#ABB2BF',
};

const ONE_LIGHT: TerminalPalette = {
  background: '#F9F9F9',
  foreground: '#2A2C33',
  cursor: '#BBBBBB',
  selection: '#60A5FA',
  selectionActive: 0.25,
  selectionInactive: 0.16,
  black: '#000000',
  red: '#DE3E35',
  green: '#3F953A',
  yellow: '#D2B67C',
  blue: '#2F5AF3',
  magenta: '#950095',
  cyan: '#3F953A',
  white: '#BBBBBB',
  brightBlack: '#000000',
  brightRed: '#DE3E35',
  brightGreen: '#3F953A',
  brightYellow: '#D2B67C',
  brightBlue: '#2F5AF3',
  brightMagenta: '#A00095',
  brightCyan: '#3F953A',
  brightWhite: '#FFFFFF',
};

const CATPPUCCIN_MOCHA: TerminalPalette = {
  background: '#1E1E2E',
  foreground: '#CDD6F4',
  cursor: '#F5E0DC',
  selection: '#F5E0DC',
  selectionActive: 0.32,
  selectionInactive: 0.22,
  black: '#45475A',
  red: '#F38BA8',
  green: '#A6E3A1',
  yellow: '#F9E2AF',
  blue: '#89B4FA',
  magenta: '#F5C2E7',
  cyan: '#94E2D5',
  white: '#BAC2DE',
  brightBlack: '#585B70',
  brightRed: '#F7AEC2',
  brightGreen: '#C2ECBF',
  brightYellow: '#FCD682',
  brightBlue: '#AECCFC',
  brightMagenta: '#F398DA',
  brightCyan: '#B1EAE1',
  brightWhite: '#A6ADC8',
};

const CATPPUCCIN_LATTE: TerminalPalette = {
  background: '#EFF1F5',
  foreground: '#4C4F69',
  cursor: '#DC8A78',
  selection: '#DC8A78',
  selectionActive: 0.35,
  selectionInactive: 0.24,
  black: '#BCC0CC',
  red: '#D20F39',
  green: '#40A02B',
  yellow: '#DF8E1D',
  blue: '#1E66F5',
  magenta: '#EA76CB',
  cyan: '#179299',
  white: '#5C5F77',
  brightBlack: '#ACB0BE',
  brightRed: '#E7103F',
  brightGreen: '#46B02F',
  brightYellow: '#E49931',
  brightBlue: '#3878F6',
  brightMagenta: '#EF95D7',
  brightCyan: '#19A1A8',
  brightWhite: '#6C6F85',
};

export const THEME_OPTIONS: readonly ThemeOption[] = [
  { id: 'app', name: 'Follow app', nameZh: '跟随应用', dark: false },
  { id: 'cursor-dark', name: 'Cursor Dark', dark: true, palette: CURSOR_DARK },
  { id: 'cursor-light', name: 'Cursor Light', dark: false, palette: CURSOR_LIGHT },
  { id: 'one-dark', name: 'One Dark', dark: true, palette: ONE_DARK },
  { id: 'one-light', name: 'One Light', dark: false, palette: ONE_LIGHT },
  { id: 'catppuccin-mocha', name: 'Catppuccin Mocha', dark: true, palette: CATPPUCCIN_MOCHA },
  { id: 'catppuccin-latte', name: 'Catppuccin Latte', dark: false, palette: CATPPUCCIN_LATTE },
];

export interface FontOption {
  readonly id: FontId;
  readonly name: string;
  readonly nameZh?: string;
  readonly cssFamily: string;
  readonly fontSizeMac: number;
  readonly fontSizeOther: number;
  readonly lineHeight: number;
}

function systemMono(platform: string): string {
  if (/Mac/i.test(platform)) return 'Menlo, "SF Mono", Monaco, monospace';
  if (/Win/i.test(platform)) return 'Consolas, "Cascadia Mono", "Lucida Console", monospace';
  return '"DejaVu Sans Mono", "Liberation Mono", "Ubuntu Mono", monospace';
}

export const FONT_OPTIONS: readonly FontOption[] = [
  {
    id: 'system',
    name: 'System default',
    nameZh: '系统默认',
    cssFamily: systemMono(typeof navigator === 'undefined' ? '' : navigator.platform),
    fontSizeMac: 13,
    fontSizeOther: 13,
    lineHeight: 1,
  },
  {
    id: 'iosevka-term',
    name: 'Iosevka Term',
    cssFamily: '"Finch Iosevka Term", "Iosevka Term", "Finch Terminal Han", "PingFang SC", "Microsoft YaHei", monospace',
    fontSizeMac: 13,
    fontSizeOther: 13,
    // Ghostty rounds Iosevka's 16.25px line box to 16.5px at 2x (33 device px);
    // xterm measures a 32px device char box, so 33 / 32 matches the baseline grid.
    lineHeight: 1.03125,
  },
  {
    id: 'jetbrains-mono',
    name: 'JetBrains Mono',
    cssFamily: '"Finch JetBrains Mono", "JetBrains Mono", "PingFang SC", "Microsoft YaHei", monospace',
    fontSizeMac: 13,
    fontSizeOther: 13,
    lineHeight: 1,
  },
  {
    id: 'cascadia-code',
    name: 'Cascadia Code',
    cssFamily: '"Finch Cascadia Code", "Cascadia Code", "PingFang SC", "Microsoft YaHei", monospace',
    fontSizeMac: 13,
    fontSizeOther: 13,
    lineHeight: 1,
  },
  {
    id: 'ubuntu-mono',
    name: 'Ubuntu Mono',
    cssFamily: '"Ubuntu Mono", "PingFang SC", "Microsoft YaHei", monospace',
    fontSizeMac: 13,
    fontSizeOther: 13,
    lineHeight: 1,
  },
];

export function isThemeId(value: unknown): value is ThemeId {
  return typeof value === 'string' && (THEME_IDS as readonly string[]).includes(value);
}

export function isFontId(value: unknown): value is FontId {
  return typeof value === 'string' && (FONT_IDS as readonly string[]).includes(value);
}

export function themeOption(id: ThemeId): ThemeOption {
  return THEME_OPTIONS.find((option) => option.id === id) ?? THEME_OPTIONS[1];
}

export function fontOption(id: FontId): FontOption {
  return FONT_OPTIONS.find((option) => option.id === id) ?? FONT_OPTIONS[1];
}

export function themeLabel(id: ThemeId, isZh: boolean): string {
  const option = themeOption(id);
  return isZh ? option.nameZh ?? option.name : option.name;
}

export function fontLabel(id: FontId, isZh: boolean): string {
  const option = fontOption(id);
  return isZh ? option.nameZh ?? option.name : option.name;
}
