/** 运行时图标包：Finch 内置的 lucide 集合是固定的一份，没有 eye / eye-off，
 *  所以自己按 lucide v0.556 的路径注册进来，manifest 里用 ext:<pack>/<id> 引用。 */
export const ICON_PACK = 'family-finance';

const WRAP = 'xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" ' +
  'stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';

export const ICONS: Record<string, { svg: string }> = {
  eye: {
    svg: `<svg ${WRAP}><path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/></svg>`,
  },
  'eye-off': {
    svg: `<svg ${WRAP}><path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49"/><path d="M14.084 14.158a3 3 0 0 1-4.242-4.242"/><path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143"/><path d="m2 2 20 20"/></svg>`,
  },
};

/** 工具栏引用的写法：显式带包名，避免和内置图标名撞车。 */
export const iconRef = (id: string) => `ext:${ICON_PACK}/${id}`;

/** 面板内容里直接内联的 SVG（面板没有 React，也用不了 ext: 组件引用）。
 *  路径逐条取自 lucide-static 1.61.0 的 icons/<name>.svg，没有手画。 */
const INLINE_WRAP = 'xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" ' +
  'stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';

export const INLINE_PATHS: Record<string, string> = {
  home: '<path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/><path d="M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  'trending-up': '<path d="M16 7h6v6"/><path d="m22 7-8.5 8.5-5-5L2 17"/>',
  landmark: '<path d="M10 18v-7"/><path d="M11.119 2.205a2 2 0 0 1 1.762 0l7.84 3.846A.5.5 0 0 1 20.5 7h-17a.5.5 0 0 1-.22-.949z"/><path d="M14 18v-7"/><path d="M18 18v-7"/><path d="M3 22h18"/><path d="M6 18v-7"/>',
  'chart-line': '<path d="M3 3v16a2 2 0 0 0 2 2h16"/><path d="m19 9-5 5-4-4-3 3"/>',
  shield: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>',
  wallet: '<path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1"/><path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4"/>',
  'hand-coins': '<path d="M11 15h2a2 2 0 1 0 0-4h-3c-.6 0-1.1.2-1.4.6L3 17"/><path d="m7 21 1.6-1.4c.3-.4.8-.6 1.4-.6h4c1.1 0 2.1-.4 2.8-1.2l4.6-4.4a2 2 0 0 0-2.75-2.91l-4.2 3.9"/><path d="m2 16 6 6"/><circle cx="16" cy="9" r="2.9"/><circle cx="6" cy="5" r="3"/>',
  'credit-card': '<rect width="20" height="14" x="2" y="5" rx="2"/><path d="M6 14h2"/>',
  'chevron-down': '<path d="m6 9 6 6 6-6"/>',
  menu: '<line x1="4" x2="20" y1="6" y2="6"/><line x1="4" x2="20" y1="12" y2="12"/><line x1="4" x2="20" y1="18" y2="18"/>',
};

/** 内联图标的完整 <svg>，class 由调用方给（尺寸/对齐/颜色都走样式表） */
export function inlineIcon(name: string, className = ''): string {
  const body = INLINE_PATHS[name];
  if (!body) return '';
  return `<svg ${INLINE_WRAP}${className ? ` class="${className}"` : ''} aria-hidden="true">${body}</svg>`;
}

/** 资产分类 → lucide 图标（取语义最近的）：不动产=家、股票=走势、固收/理财=银行门面、
 *  基金/私募=折线图、保险=盾牌、现金=钱包、债权=手接硬币。
 *  负债不是资产分类（负债详情单独渲染），所以用不上 minus-circle。 */
export const CLASS_ICON: Record<string, string> = {
  realty: 'home',
  equity: 'trending-up',
  fixedincome: 'landmark',
  fund: 'chart-line',
  insurance: 'shield',
  cash: 'wallet',
  receivable: 'hand-coins',
};
