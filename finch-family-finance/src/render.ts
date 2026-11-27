import type { Metrics } from './metrics';
import { fmt } from './metrics';
import type { Snapshot } from './types';
import { NATURE_LABELS } from './types';
import { inlineIcon } from './icons';
// finch-ui 的预编译样式（Tailwind v4，无 @import）。只当 devDependency 用来取样式，
// 不把 React 组件打进包。只给小程序面板用；HTML 报表是独立成品文件，保持自己的一套。
import FINCH_UI_CSS from '@finchtoys/ui/style.css';
import { remainingInterest, remainingPeriods } from './amort';

export const CSS = `
:root{
  color-scheme:light;
  /* 面板里 --ui-* 由 finch-ui 的 style.css 定义（它自己就是 var(--finch-*, fallback)），
     所以这里把 --ui-* 放在第一位，面板自动跟随 Finch 主题与自定义皮肤；
     报表不引 finch-ui，--ui-* 不存在，就落到后面的 --finch-* / 字面量。 */
  --bg:var(--ui-bg-root,var(--finch-bg-root,var(--ui-bg-main,var(--finch-bg-main,#f5f7fb)))); --bg2:var(--ui-bg-elevated,var(--finch-bg-elevated,#ffffff));
  --fg:var(--ui-text-primary,var(--finch-text-primary,#172033));
  --fg2:var(--ui-text-secondary,var(--finch-text-secondary,#64748b)); --fg3:var(--ui-text-tertiary,var(--finch-text-tertiary,#94a3b8));
  --line:var(--ui-border,var(--finch-border,#e5eaf1)); --line2:var(--ui-border-subtle,var(--finch-border-subtle,#edf1f6));
  /* 卡片 / section 底：Finch 浅色下 bg-elevated 比 bg-main 还深（简白：#f0f1f3 vs #fff），
     直接拿它当卡底就会“卡片比页面还暗”。只往页面底混一点，靠描边 + 阴影分层。
     深色主题下 bg-elevated 比页面亮，同一个公式往反方向走，方向仍然对。 */
  --card:color-mix(in srgb, var(--bg2) 25%, var(--bg));
  /* 次级面（表尾行 / 进条底 / 分组表头）：用前景色压一层薄纱，不是 bg-hover——
     bg-hover 是交互遮罩色（简白下本质是个 #000 的透罩），当背景用会发脏。 */
  --bg3:color-mix(in srgb, var(--fg) 6%, var(--card));
  --accent:var(--ui-accent,var(--finch-accent,#2563eb));
  --accent-dim:var(--ui-accent-dim,var(--finch-accent-dim,#e6ecfd)); --danger:var(--ui-danger,var(--finch-danger,#dc2626));
  --good:#059669; --warn:#d97706; --bad:#dc2626; --pos:#dc2626; --neg:#059669;
  --radius:var(--ui-radius-md,var(--finch-radius-md,14px));
  --shadow:var(--ui-shadow-sm,0 1px 2px rgba(15,23,42,.03),0 8px 28px rgba(15,23,42,.035));
}
@media (prefers-color-scheme:dark){
  :root{color-scheme:dark;
    --bg:var(--ui-bg-root,var(--finch-bg-root,var(--ui-bg-main,var(--finch-bg-main,#10131a)))); --bg2:var(--ui-bg-elevated,var(--finch-bg-elevated,#171c26));
    --fg:var(--ui-text-primary,var(--finch-text-primary,#edf2f7));
    --fg2:var(--ui-text-secondary,var(--finch-text-secondary,#a5b0c0)); --fg3:var(--ui-text-tertiary,var(--finch-text-tertiary,#718096));
    --line:var(--ui-border,var(--finch-border,#293243));
    --good:#34d399; --warn:#fbbf24; --bad:#f87171;
    --pos:#f87171; --neg:#34d399;
    --shadow:var(--ui-shadow-md,0 1px 2px rgba(0,0,0,.18),0 10px 30px rgba(0,0,0,.12));
  }
}
*{box-sizing:border-box}
html{scroll-behavior:smooth}
body{margin:0;padding:16px;background:var(--bg);color:var(--fg);
  font-family:var(--finch-font-body,-apple-system,BlinkMacSystemFont,"PingFang SC","Segoe UI",sans-serif);
  font-size:var(--finch-message-font-size,14px);line-height:var(--finch-message-line-height,1.65);
  -webkit-font-smoothing:antialiased;font-variant-numeric:tabular-nums lining-nums}
button,select,input{font:inherit}
h2{font-size:15px;margin:0;font-weight:680;letter-spacing:-.01em;display:flex;align-items:baseline;gap:9px}
h2 .sub,.section-head .sub{font-size:11.5px;color:var(--fg3);font-weight:450;letter-spacing:0}
.section{background:var(--card);border:1px solid var(--line);border-radius:var(--radius);
  padding:18px;margin:16px 0;min-width:0}
.section-head{display:flex;align-items:baseline;justify-content:space-between;gap:12px;margin-bottom:15px}
.section-head h2{min-width:0}
.section-head .sub{margin-left:auto;text-align:right}
.section.compact{padding:14px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(155px,100%),1fr));gap:14px;min-width:0}
/* 卡片内容（长数字、表格）不得撑宽轨道，否则 auto-fit 会算出比容器更宽的列 */
.grid>*{min-width:0}
/* 概览头部：不用卡片，纯大数字；第一排三个，第二排两个错开居中 */
.hero{padding:22px 8px 18px;display:flex;flex-direction:column;gap:26px;position:relative;overflow:hidden}
/* 概览头部背景动效：三层叠在一起，全部在数字后面、pointer-events:none。
   1. 三个大光斑各自慢速漂移，周期互质（27/34/31s），看起来不会同步循环；
   2. 一层发丝网格，用椭圆 mask 只在中间浮出来，背景缓慢平移；
   3. 一道斜向光带，大部分时间停在屏外，每 19s 扫过一次。
   颜色全部走 color-mix 叠在 --bg 上，浅色皮肤下也不会洗白。 */
.hero>*{position:relative;z-index:1}
.hero-bg{position:absolute;inset:0;z-index:0;pointer-events:none;overflow:hidden}
.hero-bg i{position:absolute;display:block;border-radius:50%;filter:blur(54px);opacity:.34;will-change:transform}
.hero-bg .g1{width:44%;aspect-ratio:1;left:1%;top:-30%;
  background:radial-gradient(circle,color-mix(in srgb,var(--accent) 80%,transparent),transparent 68%);
  animation:hfloat1 27s ease-in-out infinite}
.hero-bg .g2{width:36%;aspect-ratio:1;left:33%;top:-16%;
  background:radial-gradient(circle,color-mix(in srgb,var(--good) 72%,transparent),transparent 68%);
  animation:hfloat2 34s ease-in-out infinite}
.hero-bg .g3{width:40%;aspect-ratio:1;right:1%;top:-26%;
  background:radial-gradient(circle,color-mix(in srgb,#8b5cf6 72%,transparent),transparent 68%);
  animation:hfloat3 31s ease-in-out infinite}
.hero-bg .grid{position:absolute;inset:-45% -20%;opacity:.15;
  background-image:linear-gradient(to right,color-mix(in srgb,var(--fg3) 26%,transparent) 1px,transparent 1px),
    linear-gradient(to bottom,color-mix(in srgb,var(--fg3) 26%,transparent) 1px,transparent 1px);
  background-size:38px 38px;
  -webkit-mask-image:radial-gradient(ellipse 62% 72% at 50% 32%,#000,transparent 72%);
  mask-image:radial-gradient(ellipse 62% 72% at 50% 32%,#000,transparent 72%);
  animation:hpan 46s linear infinite}
.hero-bg .sheen{position:absolute;top:-10%;left:-65%;width:52%;height:120%;filter:blur(20px);
  background:linear-gradient(100deg,transparent,color-mix(in srgb,var(--accent) 22%,transparent),transparent);
  animation:hsweep 19s ease-in-out infinite}
@keyframes hfloat1{0%,100%{transform:translate3d(0,0,0) scale(1)}50%{transform:translate3d(9%,7%,0) scale(1.18)}}
@keyframes hfloat2{0%,100%{transform:translate3d(0,0,0) scale(1.08)}50%{transform:translate3d(-11%,6%,0) scale(.9)}}
@keyframes hfloat3{0%,100%{transform:translate3d(0,0,0) scale(.95)}50%{transform:translate3d(-8%,11%,0) scale(1.16)}}
@keyframes hpan{to{background-position:38px 38px}}
@keyframes hsweep{0%,68%{transform:translateX(0)}100%{transform:translateX(320%)}}
@media (prefers-reduced-motion:reduce){.hero-bg i,.hero-bg .grid,.hero-bg .sheen{animation:none}}
.hero-row{display:flex;justify-content:center;align-items:flex-start;gap:clamp(24px,6vw,96px);flex-wrap:wrap}
.hero-item{min-width:0;text-align:center}
.hero-k{font-size:11px;color:var(--fg3);letter-spacing:.09em;font-weight:560}
.hero-v{font-size:clamp(26px,3.6vw,40px);line-height:1.15;font-weight:700;letter-spacing:-.045em;margin-top:9px;
  font-variant-numeric:tabular-nums;white-space:nowrap}
.hero-item.primary .hero-v{color:var(--accent)}
.hero-v.good{color:var(--good)} .hero-v.warn{color:var(--warn)} .hero-v.bad{color:var(--bad)}
.hero-n{font-size:11px;color:var(--fg3);margin-top:6px;white-space:nowrap}
@media(max-width:640px){.hero{gap:20px}.hero-row{gap:20px 30px}}
.headline-grid{grid-template-columns:repeat(auto-fit,minmax(min(160px,100%),1fr));gap:12px;margin:16px 0}
.card{position:relative;background:var(--card);border:1px solid var(--line);border-radius:var(--radius);
  padding:14px 15px;min-width:0;transition:transform .18s ease,border-color .18s ease}
.headline-grid .card{background:linear-gradient(145deg,var(--card),var(--bg));overflow:hidden}
.headline-grid .card::before{content:"";position:absolute;inset:0 auto auto 0;width:100%;height:2px;
  background:linear-gradient(90deg,var(--accent),transparent 75%);opacity:.38}
.card.primary{border-color:color-mix(in srgb,var(--accent) 34%,var(--line));
  background:linear-gradient(135deg,color-mix(in srgb,var(--accent) 10%,var(--card)),var(--card))}
.card.primary::before{opacity:1;height:3px}
@media (hover:hover){.headline-grid .card:hover{transform:translateY(-2px);border-color:color-mix(in srgb,var(--accent) 30%,var(--line))}}
.card .k{font-size:11px;color:var(--fg2);letter-spacing:.055em;font-weight:560}
.card .v{font-size:clamp(19px,2.3vw,24px);line-height:1.3;font-weight:720;letter-spacing:-.035em;
  margin-top:6px;font-variant-numeric:tabular-nums;white-space:nowrap}
.card.primary .v{color:var(--accent);font-size:clamp(22px,2.7vw,28px)}
.card .n{font-size:11px;color:var(--fg3);margin-top:5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.v.good{color:var(--good)} .v.warn{color:var(--warn)} .v.bad{color:var(--bad)}
table{width:100%;border-collapse:collapse;font-size:12.5px;font-variant-numeric:tabular-nums}
.table-wrap{width:100%;overflow:auto;border-radius:9px;scrollbar-width:thin}
th{text-align:left;color:var(--fg3);font-weight:570;font-size:10.5px;letter-spacing:.035em;
  padding:8px 10px;border-bottom:1px solid var(--line);white-space:nowrap}
td{padding:9px 10px;border-bottom:1px solid var(--line);vertical-align:middle}
tbody tr{transition:background .15s ease}
tbody tr:hover{background:color-mix(in srgb,var(--accent) 3%,transparent)}
tbody tr:last-child td{border-bottom-color:transparent}
td.r,th.r{text-align:right;white-space:nowrap}
tr.total td{font-weight:680;border-top:1px solid var(--fg3);border-bottom:none;background:var(--bg3)}
.bar{height:8px;border-radius:99px;background:var(--bg3);overflow:hidden;display:flex}
/* 分段条：只有两端圆角，中间段直角，否则段与段之间会鼓出缺口 */
.bar i{display:block;height:100%;transition:width .45s ease}
.bar i:first-child{border-radius:99px 0 0 99px}
.bar i:last-child{border-radius:0 99px 99px 0}
.bar i:only-child{border-radius:99px}
.bar i[data-tip]{cursor:crosshair}
.bar i[data-tip]:hover{filter:brightness(1.08)}
.row{display:flex;justify-content:space-between;align-items:baseline;gap:12px;padding:8px 0;border-bottom:1px solid var(--line)}
.row:last-child{border-bottom:none}
.row .lbl{color:var(--fg2);font-size:12px;min-width:0}
.row .val{font-weight:620;font-variant-numeric:tabular-nums;text-align:right;white-space:nowrap}
.pill{display:inline-flex;align-items:center;padding:2px 8px;border-radius:99px;font-size:10.5px;
  line-height:1.5;background:var(--bg3);color:var(--fg2);white-space:nowrap}
.pill.good{background:color-mix(in srgb,var(--good) 12%,transparent);color:var(--good)}
.pill.warn{background:color-mix(in srgb,var(--warn) 13%,transparent);color:var(--warn)}
.pill.bad{background:color-mix(in srgb,var(--bad) 12%,transparent);color:var(--bad)}
/* 「还差什么数据」的提示：一行一条、次要色、无底纹无图标，位置在 KPI 下方。
   集中度/超阈值这类配置观点不进这里（见 QUIET_WARNINGS）。 */
.notes{list-style:none;margin:10px 0 0;padding:0;display:flex;flex-direction:column;gap:3px}
.notes li{font-size:11.5px;line-height:1.6;color:var(--fg3)}
.notes li::before{content:"·";margin-right:6px;color:var(--fg3)}
.muted{color:var(--fg3);font-size:12px}
.two{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;align-items:stretch}
.two>.section{margin:0;display:flex;flex-direction:column}
.two>.section>.pie{flex:1 1 auto;justify-content:center}
svg{display:block;width:100%;height:auto;overflow:visible}
.empty,.state{padding:36px 20px;text-align:center;color:var(--fg3);border:1px dashed var(--line);border-radius:12px;background:var(--bg);margin:12px 0}
.state-icon{width:30px;height:30px;margin:0 auto 10px;opacity:.65}
/* 空库首屏的引导卡片：扁平、只有 1px 描边，配色全部走皮肤变量 */
.onboard{padding:4px 0 8px}
.onboard-lead{margin:0 0 14px;font-size:12.5px;color:var(--fg2);line-height:1.7}
.onboard-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(210px,100%),1fr));gap:12px}
.onboard-card{display:flex;flex-direction:column;align-items:flex-start;gap:6px;text-align:left;
  padding:14px 15px;background:var(--card);border:1px solid var(--line);border-radius:var(--radius);
  color:var(--fg);cursor:pointer;font:inherit;
  transition:border-color .15s ease,background-color .15s ease,transform .15s ease}
.onboard-card:hover{border-color:color-mix(in srgb,var(--accent) 34%,var(--line));
  background:color-mix(in srgb,var(--accent) 4%,var(--card))}
.onboard-card:active{transform:scale(.99)}
.onboard-card:focus-visible{outline:2px solid var(--ui-accent);outline-offset:-2px}
.onboard-ic{display:flex;color:var(--accent)}
.onboard-ic svg{width:18px;height:18px}
.onboard-card b{font-size:13px;font-weight:650;letter-spacing:-.01em}
.onboard-desc{font-size:11.5px;color:var(--fg3);line-height:1.6}
.onboard-go{font-size:11px;color:var(--accent);margin-top:2px}
.onboard-hint{margin:14px 0 0;font-size:11.5px;color:var(--fg3);line-height:1.7}
.state b{display:block;color:var(--fg2);font-size:13px;margin-bottom:3px}
.pie{display:flex;flex-direction:column;gap:12px;min-width:0}
.pie svg{width:100%;height:auto}
.pie.pie-donut svg{max-width:270px;align-self:center;filter:drop-shadow(0 8px 16px rgba(15,23,42,.05))}
.chart-scroll{width:100%;overflow-x:auto;overflow-y:hidden;scrollbar-width:thin;padding-bottom:2px}
/* 轴标签一律走 HTML 层，不用 SVG <text>：.pie svg 是 width:100%，viewBox 会等比缩放，
   <text font-size="12"> 在宽面板上被拉到 20 多 px、窄面板上又缩到几 px。
   HTML 层是真 12px / font-weight 500，不随容器宽度变。
   y 轴放在滚动区外面（x 横向滚动时它钉住不动），x 轴放在滚动区里面跟着图一起滚。
   坐标一律用 viewBox 像素换算成百分比，所以 SVG 怎么缩放都对得齐网格线。 */
.chart-wrap{display:flex;align-items:stretch;min-width:0}
/* 图例必须在 .chart-wrap 外面：y 轴列靠 align-items:stretch 拿到和 SVG 一样高，
   刻度是按 SVG 高度换算的百分比，图例一旦放进这一行，列就被撑高、刻度全部错位。 */
.chart-block>.legend{padding-top:10px;border-top:1px solid var(--line)}
/* 列宽不能写死：写 70px 时「￥3,450.1 万」这种长刻度装不下，会往左溢出到卡片外面。
   用一根不可见的 ysizer（普通流里、取最长那条刻度）把列宽顶出来，绝对定位的刻度只负责纵向对位。 */
.yaxis{position:relative;flex:0 0 auto;pointer-events:none}
.yaxis i.ysizer{visibility:hidden;display:block;white-space:nowrap;font-size:10px;font-weight:500;padding-right:10px;font-variant-numeric:tabular-nums}
.yaxis.right i.ysizer{padding-right:0;padding-left:10px}
.yaxis span{position:absolute;right:10px;transform:translateY(-50%);font-size:10px;font-weight:500;color:var(--fg3);white-space:nowrap;font-variant-numeric:tabular-nums}
.yaxis.right span{right:auto;left:10px}
.chart-scroll{flex:1 1 auto;min-width:0}
/* 隐藏横向滚动条：图还是能横向滚（触控板/滚轮），只是不把滚动条摆出来占行高。 */
.chart-scroll{scrollbar-width:none}
.chart-scroll::-webkit-scrollbar{display:none;height:0}
.plot{position:relative}
.xaxis{position:absolute;inset:0;pointer-events:none}
.xaxis span{position:absolute;transform:translate(-50%,-50%);font-size:10px;font-weight:500;color:var(--fg3);white-space:nowrap;font-variant-numeric:tabular-nums}
.chart{min-width:0}
.chart .legend{padding-top:10px;border-top:1px solid var(--line)}
.legend{display:flex;flex-wrap:wrap;gap:7px 18px;font-size:11.5px}
.lrow{display:flex;align-items:center;gap:7px;min-width:112px}
.dot{width:9px;height:9px;border-radius:3px;flex:0 0 auto;box-shadow:inset 0 0 0 1px rgba(0,0,0,.05)}
.lname{color:var(--fg2)}
.lval{margin-left:auto;color:var(--fg);font-variant-numeric:tabular-nums;font-weight:620;padding-left:10px}
/* 单品跟踪两态，同一份 DOM 只切 class（dashboard.html 按宽度决定）：
   窄：左右并排放不下，产品列表是从 tab 行 ☰ 展开的浮层，压在详情上、不占高度；
   宽：左右两栏常驻，左栏固定宽度的产品列表、右栏占剩余宽度，没有展开/收起按钮。
   z-index 压在吸顶 tab 行（.sticky-head z-index:20）之下，滚动时列表不会盖住它。 */
.split{display:block}
.tdrop{position:relative;height:0}
.split.collapsed .tdrop{display:none}
/* 浮层必须完全不透：宿主皮肤给的 --card / --bg3 可能带 alpha，直接铺会在浮层上透出
   底下的标题。先垫一层不透明的页面底色（--bg），再把卡色盖上去。
   顶端 top:0 就是它盖住的那排 KPI 卡片的顶线（.tdrop 紧跟在标题行的下边距之后），
   不做任何补偿；浮层这一态也不挂 mask 淡出——mask 会把元素自身连同底色一起裁成
   半透明，底下内容照样透出来（分组表头本来就 sticky，顶部也不需要淡出）。 */
.alist{position:absolute;top:0;left:0;z-index:15;
  width:min(320px,92vw);max-width:100%;max-height:min(60vh,540px);overflow:auto;overscroll-behavior:contain;
  background:linear-gradient(var(--card),var(--card)) var(--bg);
  border:1px solid var(--line);border-radius:12px;scrollbar-width:thin}
.agrp + .agrp{border-top:1px solid var(--line)}
/* 分组表头粘在列表顶部：底色同样垫实，不要再叠 backdrop-filter（不透明后它只是白耗） */
/* 分组表头：底色比 --bg3 再往页面底色混一半（还是浅灰带，能看出是分组头）； */
.agh{display:flex;justify-content:space-between;gap:8px;padding:8px 11px;font-size:11px;
  font-weight:620;--agh-bg:color-mix(in srgb, var(--bg3) 50%, var(--bg));
  background:linear-gradient(var(--agh-bg),var(--agh-bg)) var(--bg);
  position:sticky;top:0;z-index:1}
.agh b{color:var(--fg);font-variant-numeric:tabular-nums}
/* 分组标题前的图标：路径取自 lucide-static，描边 1.8（比 lucide 默认的 2 细一点，
   只作用在这条图标上，工具栏那几颗 eye/eye-off 不受影响）；颜色直接继承标题的分类色 */
.agh-l{display:flex;align-items:center;gap:5px;min-width:0}
.agh-ic{width:12px;height:12px;flex:0 0 auto;stroke-width:1.8}
/* 宽态列表的上下淡出带：不裁切元素（mask 会把不透明底色一起裁掉、透出后面的内容），
   改成一层盖在内容上面的渐变——上层是列表自己的卡色、下层是不透明的页面底色，
   两条一起淡到透明，于是内容"淡进底色"。
   z-index:0 让它压在普通行之上、又低于 sticky 分组表头（.agh 的 z-index:1），表头始终清晰；
   position:sticky 让它跟着滚动口钉住，不跟着内容走；负外边距抵消掉自身占的高度。 */
.alist-fade{display:none}
.split.wide .alist-fade{display:block;position:sticky;left:0;height:16px;z-index:0;pointer-events:none;
  opacity:0;transition:opacity .15s ease;
  background-image:linear-gradient(to bottom,var(--card),color-mix(in srgb,var(--card) 0%,transparent)),
    linear-gradient(to bottom,var(--bg),color-mix(in srgb,var(--bg) 0%,transparent))}
.split.wide .alist-fade-t{top:var(--agh-h, 27px);margin-bottom:-16px}
.split.wide .alist-fade-b{bottom:0;margin-top:-16px;
  background-image:linear-gradient(to top,var(--card),color-mix(in srgb,var(--card) 0%,transparent)),
    linear-gradient(to top,var(--bg),color-mix(in srgb,var(--bg) 0%,transparent))}
.split.wide .alist.fade-top .alist-fade-t{opacity:1}
.split.wide .alist.fade-bottom .alist-fade-b{opacity:1}
.apick{display:flex;justify-content:space-between;align-items:baseline;gap:8px;padding:8px 11px;
  cursor:pointer;font-size:12px;border-left:2px solid transparent;transition:background .15s ease,border-color .15s ease}
.apick:hover{background:var(--bg3)}
.apick.on{background:color-mix(in srgb,var(--accent) 8%,var(--card));border-left-color:var(--accent)}
.apick.on .an{color:var(--accent);font-weight:620}
.apick .an{color:var(--fg);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.apick .av{color:var(--fg2);font-variant-numeric:tabular-nums;flex:0 0 auto;font-size:11px}
.tright{width:100%;min-width:0}
/* 宽态：左栏常驻（列表进普通流），右栏吃掉剩余宽度。
   标题行单独一格，列表跨两行贴着左栏顶端，和标题行同一条水平线；
   左栏自己是 sticky 的，页面往下滚时钉在 fixed 的 tab 区下面：
   --sticky-bottom 是 tab 区实测高度、--head-fade 是它下沿那条渐变的高度，
   两个都由 dashboard.html / 这份 CSS 给，不写死数字。 */
.split.wide{display:grid;grid-template-columns:var(--track-left,248px) minmax(0,1fr);
  grid-template-rows:auto 1fr;column-gap:16px;align-items:start}
.split.wide .tdrop{grid-column:1;grid-row:1 / span 2;display:block;height:auto;
  position:sticky;top:calc(var(--sticky-bottom, 32px) + var(--head-fade, 20px) + 8px)}
.split.wide .tname-row{grid-column:2;grid-row:1}
.split.wide .tright{grid-column:2;grid-row:2}
.split.wide .alist{position:static;top:auto;left:auto;z-index:auto;width:auto;max-width:none;
  max-height:calc(100vh - 132px)}
/* 详情标题行：窄态最左边是产品列表的开关（☰/«），浮层从这一行下面展开；
   宽态按钮不出现，标题照旧。 */
.tname-row{display:flex;align-items:center;gap:4px;margin-bottom:12px}
.tname{display:flex;align-items:center;gap:8px;font-size:17px;font-weight:680;letter-spacing:-.015em;min-width:0}
.tname .muted{font-size:11px;font-weight:400;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tname .dot{width:10px;height:10px;border-radius:3px;flex:0 0 auto}

/* 悬停提示：曲线图逐月热区 + 跟随鼠标的气泡 */
.hz{fill:transparent;pointer-events:all;cursor:crosshair}
.hz:hover{fill:var(--accent);fill-opacity:.055}
/* 悬停列上的圆点：默认 r=0 藏起来，鼠标进这一列就弹出、离开缩回去。
   r 在 Chromium 里是可动画的 CSS 属性，配一条回弹曲线就是“动画显示/隐藏”；
   圆点必须和 rect 同在一个 <g class="col"> 里，纯 CSS 联动，不用 JS。 */
.col .dot{r:0;opacity:0;fill:var(--c);stroke:var(--bg2);stroke-width:2;pointer-events:none;
  transition:r .2s cubic-bezier(.34,1.56,.64,1),opacity .12s ease}
.col:hover .dot{r:3.6;opacity:1}
.hzz{cursor:pointer;transition:opacity .16s ease,filter .16s ease;transform-origin:center}
.hzz:hover,.hzz:focus{opacity:.82;filter:brightness(1.06);outline:none}
#tip{position:fixed;z-index:99;pointer-events:none;background:color-mix(in srgb,var(--bg2) 94%,transparent);color:var(--fg);
  border:1px solid var(--line);border-radius:10px;padding:9px 11px;font-size:11.5px;line-height:1.55;
  backdrop-filter:blur(14px);display:none;max-width:min(280px,calc(100vw - 16px))}
#tip .tt{color:var(--fg3);margin-bottom:5px;font-size:10.5px;letter-spacing:.04em}
#tip .tr{display:flex;justify-content:space-between;gap:16px;white-space:nowrap;line-height:1.6}
#tip .tr b{font-variant-numeric:tabular-nums;font-weight:650}

/* 健康度卡片：色彩只作辅助，文字与数值仍可读 */
.hcards{margin-top:2px;grid-template-columns:repeat(auto-fit,minmax(min(170px,100%),1fr))}
.hcard{border:1px solid var(--line);border-left:3px solid var(--line);background:var(--card)}
.hcard.ok{border-left-color:var(--good)}
.hcard.warn{border-left-color:var(--warn)}
.hcard.bad{border-left-color:var(--bad)}
.hcard .v{font-size:25px}
.hcard .n{font-size:10.5px;line-height:1.5;white-space:normal}

table.det{width:100%;border-collapse:collapse;font-size:11.5px}
table.det.liab td:first-child,table.det.liab th:first-child{white-space:nowrap}
table.det th{text-align:left;color:var(--fg3);font-weight:570;padding:8px 9px;border-bottom:1px solid var(--line);
  position:sticky;top:0;background:var(--card);z-index:1}
table.det td{padding:8px 9px;border-bottom:1px solid var(--line);font-variant-numeric:tabular-nums}
/* 类名 .n 必须 th / td 一起给：只给 td 时表头还是左对齐，跟右对齐的数字对不上。 */
table.det td.n,table.det th.n{text-align:right;white-space:nowrap}
table.det tr:hover td{background:color-mix(in srgb,var(--accent) 3%,transparent)}
/* ---- finch-ui 基础组件（class 逐条抄自 @finchtoys/ui 的 classes.ts，不另造规则）----
   Button: base + variant + size + round，尺寸 h-21/28/36、圆角走 --ui-radius-*。 */
.fbtn{display:inline-flex;align-items:center;justify-content:center;font-weight:500!important;user-select:none;
  cursor:pointer;transition:background-color .12s ease,border-color .12s ease,color .12s ease,opacity .12s ease;
  border-radius:var(--ui-radius-sm)}
.fbtn:disabled{opacity:.4;pointer-events:none}
.fbtn:active{transform:scale(.95)}
.fbtn.md{height:28px;padding:0 16px;gap:8px;font-size:14px}
.fbtn.sm{height:21px;padding:0 8px;gap:6px;font-size:13px}
.fbtn.lg{height:36px;padding:0 20px;gap:10px;font-size:14px}
.fbtn.rounded{border-radius:var(--ui-radius-md)}
.fbtn.primary{background:var(--ui-accent);color:#fff;
  transition:background-color .12s ease,filter .12s ease}
.fbtn.primary:hover{background:color-mix(in srgb,var(--ui-accent) 90%,transparent)}
.fbtn.primary:active{filter:brightness(.95)}
.fbtn.secondary{background:color-mix(in srgb,var(--ui-bg-inset,#0000) 30%,var(--ui-bg-hover) 70%);
  color:var(--ui-text-secondary);transition:background-color .12s ease,color .12s ease}
.fbtn.secondary:hover{background:var(--ui-bg-hover);color:var(--ui-text-primary)}
.fbtn.secondary:active{background:var(--ui-bg-active)}
.fbtn.ghost{color:var(--ui-text-secondary);transition:background-color .12s ease,color .12s ease}
.fbtn.ghost:hover{background:var(--ui-bg-hover);color:var(--ui-text-primary)}
.fbtn.ghost:active{background:var(--ui-bg-active)}
.fbtn.outline{border:1px solid var(--ui-border-subtle);color:var(--ui-text-secondary);
  transition:background-color .12s ease,border-color .12s ease,color .12s ease}
.fbtn.outline:hover{background:var(--ui-bg-hover);color:var(--ui-text-primary)}
.fbtn.outline:active{background:var(--ui-bg-active)}
.fbtn.danger{background:var(--ui-danger-dim,color-mix(in srgb,var(--ui-danger) 16%,transparent));
  color:var(--ui-danger)}
.fbtn svg{width:14px;height:14px;flex:0 0 auto}
.fbtn.sm svg{width:12px;height:12px}

/* 分段控件式 tab：容器 inset 底，选中项浮起成胶囊 */
.tabs{display:inline-flex;align-items:center;gap:2px;padding:3px;background:var(--ui-bg-hover);
  border-radius:var(--ui-radius-md)}
.tab{height:26px;padding:0 12px;font-size:13px;font-weight:500;color:var(--ui-text-secondary);cursor:pointer;
  border:0;background:transparent;border-radius:var(--ui-radius-sm);white-space:nowrap;
  transition:background-color .12s ease,color .12s ease}
.tab:hover{color:var(--ui-text-primary);background:color-mix(in srgb,var(--ui-bg-elevated) 55%,transparent)}
.tab.on{color:var(--ui-text-primary);font-weight:600;background:var(--ui-bg-elevated);box-shadow:var(--ui-shadow-sm)}
.tab:focus-visible,.apick:focus-visible{outline:2px solid var(--ui-accent);outline-offset:-2px}
.pos{color:var(--pos)} .neg{color:var(--neg)}
.report-header{position:relative;overflow:hidden;border:1px solid var(--line);border-radius:18px;
  padding:26px 28px;background:linear-gradient(135deg,color-mix(in srgb,var(--accent) 9%,var(--card)),var(--card) 58%)}
.report-header::after{content:"";position:absolute;width:240px;height:240px;right:-80px;top:-130px;border-radius:50%;
  background:var(--accent);opacity:.07;pointer-events:none}
.eyebrow{color:var(--accent);font-size:10px;font-weight:700;letter-spacing:.16em;text-transform:uppercase;margin-bottom:7px}
.report-title{font-size:27px;line-height:1.25;letter-spacing:-.04em;margin:0;font-weight:750}
.report-meta{margin:9px 0 0;color:var(--fg2);font-size:11.5px}
.report-footer{color:var(--fg3);font-size:10.5px;text-align:center;padding:18px 0 4px}
.skeleton{border-radius:12px;background:linear-gradient(90deg,var(--bg3) 25%,var(--bg2) 50%,var(--bg3) 75%);
  background-size:200% 100%;animation:shimmer 1.4s infinite}
.skeleton.kpis{height:106px;margin:12px 0}.skeleton.chart-skeleton{height:280px;margin:14px 0}
@keyframes shimmer{to{background-position:-200% 0}}
@media (max-width:760px){
  .two{grid-template-columns:1fr}.section{padding:15px}.section-head{align-items:flex-start;flex-direction:column;gap:3px;margin-bottom:12px}
  .section-head .sub{margin-left:0;text-align:left}.card .n{white-space:normal}.report-header{padding:22px 20px}.report-title{font-size:24px}
}
@media (max-width:640px){.chart-scroll>.chart{min-width:580px}.table-wrap table.det{min-width:580px}.tabs{overflow-x:auto;scrollbar-width:none}}
@media (max-width:390px){body{padding:10px}.headline-grid{grid-template-columns:1fr 1fr;gap:8px}.headline-grid .card{padding:12px 10px}
  .card .v{font-size:17px;letter-spacing:-.045em}.card.primary .v{font-size:19px}.card .k{font-size:10px}.card .n{font-size:9.5px}
  .section{padding:13px 11px}.report-header{padding:18px 16px}.report-title{font-size:22px}}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important;scroll-behavior:auto!important}}
@media print{
  @page{size:A4;margin:12mm}
  :root{color-scheme:light;--bg:#fff;--bg2:#fff;--bg3:#f3f4f6;--fg:#111827;--fg2:#4b5563;--fg3:#6b7280;--line:#d1d5db}
  html,body{background:#fff!important}body{max-width:none!important;margin:0!important;padding:0!important;font-size:10pt;-webkit-print-color-adjust:exact;print-color-adjust:exact}
  .topbar,.tabs,#tip,.report-footer{display:none!important}.section,.card,.report-header{box-shadow:none!important;break-inside:avoid-page}
  .section{margin:9px 0;padding:12px}.headline-grid{gap:7px;margin:10px 0}.headline-grid .card{padding:10px}
  .chart-scroll,.table-wrap{overflow:visible}.chart-scroll>.chart{min-width:0!important}.two{grid-template-columns:1fr 1fr;gap:9px}
  tr{break-inside:avoid}thead{display:table-header-group}.report-header{padding:18px;margin-bottom:12px}.report-title{font-size:22px}
}
`;

/** 面板专用：finch-ui 的预编译样式 + 共用样式。只有小程序面板引这份，
 *  HTML 报表继续用上面的 CSS，不带 Tailwind 那一大包。 */
export const PANEL_CSS = `${FINCH_UI_CSS}${CSS}`;

export const CLASS_COLORS: Record<string, string> = {
  realty: '#6366f1',
  equity: '#ef4444',
  fixedincome: '#10b981',
  fund: '#f59e0b',
  insurance: '#8b5cf6',
  cash: '#06b6d4',
  receivable: '#94a3b8',
};

const esc = (s: unknown) =>
  String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string);

export function section(title: string, content: string, sub = '', className = ''): string {
  return `<section class="section ${className}"><div class="section-head"><h2>${esc(title)}</h2>${
    sub ? `<span class="sub">${esc(sub)}</span>` : ''
  }</div>${content}</section>`;
}

export function emptyState(message: string, title = '暂无数据'): string {
  return `<div class="state"><svg class="state-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M4 19V5m0 14h16M7 15l4-4 3 2 5-6"/><path d="M15 7h4v4"/></svg><b>${esc(title)}</b><span>${esc(message)}</span></div>`;
}

/** 打包 Skill 的 id：和 skills/<id>/SKILL.md 的 frontmatter name、目录名一致，
 *  check:skill 会校验三者相同。面板点击时用 `/family-finance` 的写法把它作为
 *  token 填进输入框（Composer 会渲染成技能 chip，模型据此 invoke）。 */
export const SKILL_ID = 'family-finance';

/** 空库首屏：四张引导卡片，点一下把提示语写进对话框（面板侧用 composer.fillText）。
 *  提示语写成能照着填的样子，带 xx 占位，不是「让 AI 录入」这种空话。 */
export function renderOnboarding(): string {
  const now = new Date();
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const cards = [
    {
      icon: 'home',
      title: '固定资产',
      desc: '房子、车位、车 —— 按当前市值估',
      prompt: `帮我录入 ${month} 的固定资产：房子 xx 小区 133 平，市值 xxx 万，无贷款；车位 xx 个，市值 xx 万；车 xx 型号，市值 xx 万。`,
    },
    {
      icon: 'trending-up',
      title: '投资资产',
      desc: '股票、基金、理财、保险 —— 有代码就带上',
      prompt: `帮我录入 ${month} 的投资资产：股票 xx（代码 hk00700）xxxx 股，现价 xx；基金 xx xxxx 份，净值 x.xx；理财 xx，本金 xxx 万，年化 x.x%；保险 xx，现金价值 xxx 万。`,
    },
    {
      icon: 'wallet',
      title: '现金存款',
      desc: '活期、定期、外币现金 —— 外币写原币金额',
      prompt: `帮我录入 ${month} 的现金存款：示例银行A 活期 xxx 元；示例银行B 活期 xxx 元；xx 银行 HKD x,xxx（按 x.xx 折算）；xx 证券账户 USD x,xxx。`,
    },
    {
      icon: 'credit-card',
      title: '负债',
      desc: '房贷、信用贷 —— 剩余本金与月供',
      prompt: `帮我录入 ${month} 的负债：房贷 xx 银行，剩余本金 xxx 万，利率 x.x%，月供 x,xxx 元，已还 x 年；信用贷 xx，剩余本金 xx 万，利率 x.x%。`,
    },
  ];
  return `<div class="onboard">
<p class="onboard-lead">还没有任何快照。挑一类先录，点卡片会把提示语写进对话框——把 xx 换成你的数字再发出去。</p>
<div class="onboard-grid">${cards
    .map(
      (c) =>
        `<button type="button" class="onboard-card" data-prompt="${esc(c.prompt)}" data-skill="${esc(SKILL_ID)}">` +
        `<span class="onboard-ic">${inlineIcon(c.icon)}</span>` +
        `<b>${esc(c.title)}</b>` +
        `<span class="onboard-desc">${esc(c.desc)}</span>` +
        `<span class="onboard-go">写入对话框</span>` +
        `</button>`,
    )
    .join('')}</div>
<p class="onboard-hint">四类可以分几次录；下个月只要补变化（申购、赎回、市值变动），不用重录一遍。</p>
</div>`;
}

export function kpiCard(k: string, v: string, n?: string, tone = '', className = ''): string {
  return `<div class="card ${className}"><div class="k">${esc(k)}</div><div class="v ${tone}">${esc(v)}</div>${
    n ? `<div class="n" title="${esc(n)}">${esc(n)}</div>` : ''
  }</div>`;
}

/** 概览头部：五个关键数字，第一排三个、第二排两个，居中，不用卡片 */
export function heroStats(m: Metrics): string {
  const tone = m.debtRatio < 30 ? 'good' : m.debtRatio < 60 ? 'warn' : 'bad';
  const item = (k: string, v: string, n: string, toneCls = '', extra = '') =>
    `<div class="hero-item ${extra}"><div class="hero-k">${esc(k)}</div>` +
    `<div class="hero-v ${toneCls}">${esc(v)}</div><div class="hero-n">${esc(n)}</div></div>`;
  return `<div class="hero">
<div class="hero-bg" aria-hidden="true"><i class="g1"></i><i class="g2"></i><i class="g3"></i><span class="grid"></span><span class="sheen"></span></div>
<div class="hero-row">
${item('总资产', fmt.wan(m.totalAssets), `截至 ${m.asOf}`)}
${item('总负债', fmt.wan(m.totalLiabilities), `负债率 ${fmt.pct(m.debtRatio)}`, tone)}
${item('净资产', fmt.wan(m.netWorth), `另欠利息 ${fmt.wan(m.remainingInterest)}`, '', 'primary')}
</div>
<div class="hero-row">
${item('灵活资金池', fmt.wan(m.liquidPool), `占净资产 ${fmt.pct((m.liquidPool / m.netWorth) * 100)}`)}
${item('被动收入', `${fmt.wan(m.passive.annual)}/年`, `覆盖支出 ${fmt.x(m.coverage?.totalX)}`)}
</div>
</div>`;
}

export function headlineCards(m: Metrics): string {
  const tone = m.debtRatio < 30 ? 'good' : m.debtRatio < 60 ? 'warn' : 'bad';
  return `<div class="grid headline-grid">
${kpiCard('总资产', fmt.wan(m.totalAssets), `截至 ${m.asOf}`)}
${kpiCard('总负债', fmt.wan(m.totalLiabilities), `负债率 ${fmt.pct(m.debtRatio)}`, tone)}
${kpiCard('净资产', fmt.wan(m.netWorth), `另欠利息 ${fmt.wan(m.remainingInterest)}`, '', 'primary')}
${kpiCard('灵活资金池', fmt.wan(m.liquidPool), `占净资产 ${fmt.pct((m.liquidPool / m.netWorth) * 100)}`)}
${kpiCard('被动收入', fmt.wan(m.passive.annual) + '/年', `覆盖支出 ${fmt.x(m.coverage?.totalX)}`)}
</div>`;
}

/** 资产结构：环形图 + 下方图例 */
export function allocationChart(m: Metrics): string {
  const items = m.byClass
    .filter((c) => c.value > 0)
    .map((c) => ({ label: `${c.label} ${fmt.wan(c.value)}`, value: c.value, color: CLASS_COLORS[c.cls] }));
  return pieChart(items, { donut: true, size: 340 });
}

/** 负债明细表：除了本金/利率/月供，把期数（已还/总 · 剩）和剩余利息也摆出来。
 *  面板的「负债」区和 HTML 报表的「负债明细」共用这一份，两边不会说两套话。 */
export function liabilityTable(snap: Snapshot): string {
  if (!snap.liabilities?.length) return emptyState('本月没有登记负债。', '无负债');
  // 只有一笔录了原始额就把这列开出来，全没录就别多一个空列。
  const hasOrig = snap.liabilities.some((l) => l.original != null);
  const rows = snap.liabilities
    .map((l) => {
      const left = remainingPeriods(l);
      const term =
        l.paidPeriods != null && l.totalPeriods
          ? `${l.paidPeriods}/${l.totalPeriods}${left ? ` · 剩 ${left}` : ''}`
          : '—';
      const ri = l.remainingInterest ?? remainingInterest(l);
      // 原始贷款额顺带算出已还掉多少本金，没录原始额就留空。
      const orig =
        l.original != null
          ? `${fmt.wan(l.original)}<span class="muted"> · 已还 ${fmt.wan(Math.max(0, l.original - l.principal))}</span>`
          : '—';
      return `<tr><td>${esc(l.name)}</td>${hasOrig ? `<td class="n">${orig}</td>` : ''}<td class="n">${fmt.yuan(l.principal)}</td><td class="n">${
        l.rate ? fmt.pct(l.rate * 100) : '—'
      }</td><td class="n">${l.monthly ? fmt.yuan(l.monthly) : '—'}</td><td class="n">${term}</td><td class="n">${
        ri != null ? fmt.wan(ri) : '—'
      }</td></tr>`;
    })
    .join('');
  return `<div class="table-wrap"><table class="det liab"><thead><tr><th>项目</th>${
    hasOrig ? '<th class="n">原始贷款</th>' : ''
  }<th class="n">本金</th><th class="n">利率</th><th class="n">月供</th><th class="n">期数</th><th class="n">剩余利息</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

export function classTable(m: Metrics): string {
  const rows = m.byClass
    .map(
      (c) =>
        `<tr><td><span class="pill" style="background:${CLASS_COLORS[c.cls]}22;color:${CLASS_COLORS[c.cls]}">${esc(c.label)}</span></td>
<td class="r">${fmt.yuan(c.value)}</td><td class="r">${fmt.pct(c.pctTotal)}</td><td class="r">${fmt.pct(c.pctNet)}</td></tr>`,
    )
    .join('');
  return `<div class="table-wrap"><table><thead><tr><th>类别</th><th class="r">金额</th><th class="r">占总资产</th><th class="r">占净资产</th></tr></thead>
<tbody>${rows}<tr class="total"><td>总资产</td><td class="r">${fmt.yuan(m.totalAssets)}</td><td class="r">100%</td><td class="r">${fmt.pct((m.totalAssets / m.netWorth) * 100)}</td></tr></tbody></table></div>`;
}

export function liquidityCard(m: Metrics): string {
  const total = m.liquidPool + m.semiPool + m.lockedPool || 1;
  const rows: [string, number, string][] = [
    ['灵活（现金+理财+基金）', m.liquidPool, '#10b981'],
    ['半流动（封闭期理财）', m.semiPool, '#f59e0b'],
    ['不灵活（股票+保险+房产）', m.lockedPool, '#94a3b8'],
  ];
  const bar = rows
    .filter(([, v]) => v > 0)
    .map(([n, v, c]) => `<i style="width:${((v / total) * 100).toFixed(2)}%;background:${c}"${tipAttr(n, [`${fmt.wan(v)}:${fmt.pct((v / total) * 100)}`])}></i>`)
    .join('');
  const list = rows
    .map(([n, v]) => `<div class="row"><span class="lbl">${esc(n)}</span><span class="val">${fmt.wan(v)} · ${fmt.pct((v / total) * 100)}</span></div>`)
    .join('');
  return `<div class="bar" style="margin-bottom:10px">${bar}</div>${list}`;
}

export function passiveTable(m: Metrics): string {
  const rows = m.passive.lines
    .map((l) => `<tr><td>${esc(l.name)}${l.note ? ` <span class="muted">${esc(l.note)}</span>` : ''}</td><td class="r">${fmt.yuan(l.annual)}</td></tr>`)
    .join('');
  return `<div class="table-wrap"><table><tbody>${rows}<tr class="total"><td>被动收入合计</td><td class="r">${fmt.yuan(m.passive.annual)}</td></tr></tbody></table></div>`;
}

export function coverageCard(m: Metrics): string {
  const c = m.coverage;
  if (!c) return emptyState('本月未填写收支数据，补充后即可计算被动收入覆盖倍数。', '覆盖度待计算');
  const line = (label: string, annual: number, x: number | null) => {
    const tone = x == null ? '' : x >= 1 ? 'good' : x >= 0.8 ? 'warn' : 'bad';
    const w = Math.min(100, (x ?? 0) * 100);
    const color = tone === 'good' ? 'var(--good)' : tone === 'warn' ? 'var(--warn)' : 'var(--bad)';
    return `<div style="margin-bottom:12px">
<div class="row" style="border:none;padding-bottom:2px"><span class="lbl">${esc(label)}</span>
<span class="val">${fmt.wan(annual)}/年 · <span class="pill ${tone}">${fmt.x(x)}</span></span></div>
<div class="bar"><i style="width:${w}%;background:${color}"></i></div></div>`;
  };
  return (
    line('仅房贷', c.mortgageAnnual, c.mortgageX) +
    line('个人日常（不含房贷）', c.personalAnnual, c.personalX) +
    line('个人消费合计（含房贷）', c.annualExpense, c.totalX)
  );
}

export function safetyCard(m: Metrics): string {
  const s = m.safety;
  if (!s) return emptyState('本月没有可用房贷数据。', '暂无房贷');
  const tone = (s.safetyMultiple ?? 0) >= 1.5 ? 'good' : (s.safetyMultiple ?? 0) >= 1 ? 'warn' : 'bad';
  const rows = s.scenarios
    .map(
      (sc) =>
        `<tr><td>${esc(sc.label)}</td><td class="r">${fmt.swan(sc.annualGap)}</td>
<td class="r">${sc.years == null ? '<span class="pill good">不需动用</span>' : fmt.years(sc.years)}</td></tr>`,
    )
    .join('');
  return `<div class="grid" style="margin-bottom:12px">
${kpiCard('灵活资金 / 年房贷', fmt.years(s.liquidYearsOfMortgage), '可覆盖年限')}
${kpiCard('剩余房贷年限', fmt.years(s.remainingYears), m.mortgage?.name ?? '')}
${kpiCard('安全倍数', fmt.x(s.safetyMultiple), '≥1 即安全', tone)}
</div>
<div class="table-wrap"><table><thead><tr><th>压力情景</th><th class="r">年缺口</th><th class="r">灵活资金可撑</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

export function concentrationCard(m: Metrics): string {
  const top = m.concentration.top
    .map(
      (t) =>
        `<tr><td>${esc(t.name)}</td><td class="r">${fmt.wan(t.value)}</td><td class="r">${fmt.pct(t.pctNet)}</td><td class="r">${fmt.pct(t.pctInvestable)}</td></tr>`,
    )
    .join('');
  const tags = m.concentration.tagged
    .map((t) => `<span class="pill" style="margin:0 6px 6px 0;display:inline-block">${esc(t.tag)} ${fmt.pct(t.pctNet)}</span>`)
    .join('');
  return `<div class="table-wrap"><table><thead><tr><th>单一标的 TOP</th><th class="r">市值</th><th class="r">占净资产</th><th class="r">占可投资</th></tr></thead><tbody>${top}</tbody></table></div>
<div style="margin-top:10px">${tags}</div>`;
}

export function cashflowCard(snap: Snapshot): string {
  const cf = snap.cashflow;
  if (!cf) return emptyState('填写月度收入、支出与分类明细后，这里会展示现金流向。', '收支待补充');
  type Item = NonNullable<typeof cf.breakdown> extends (infer U)[] ? U : never;
  const groups = new Map<string, { amount: number; items: Item[] }>();
  for (const it of cf.breakdown ?? []) {
    const g = groups.get(it.nature) ?? { amount: 0, items: [] };
    g.amount += it.amount;
    g.items.push(it);
    groups.set(it.nature, g);
  }
  const body = [...groups.entries()]
    .map(([nature, g]) => {
      const items = g.items
        .map((i) => `<div class="row"><span class="lbl">${esc(i.category)}</span><span class="val">${fmt.yuan(i.amount)}</span></div>`)
        .join('');
      return `<div style="margin-bottom:10px"><div class="row"><b>${esc(NATURE_LABELS[nature as keyof typeof NATURE_LABELS])}</b><span class="val">${fmt.yuan(g.amount)}</span></div>${items}</div>`;
    })
    .join('');
  return `<div class="row"><span class="lbl">月收入</span><span class="val">${fmt.yuan((cf.incomeMonthly ?? 0) + (cf.incomeOtherMonthly ?? 0))}</span></div>
<div class="row"><span class="lbl">月支出</span><span class="val">${fmt.yuan(cf.expenseMonthly ?? 0)}</span></div>
<div class="row"><span class="lbl">月结余</span><span class="val">${fmt.yuan((cf.incomeMonthly ?? 0) + (cf.incomeOtherMonthly ?? 0) - (cf.expenseMonthly ?? 0))}</span></div>
${cf.note ? `<div class="muted" style="margin:8px 0">${esc(cf.note)}</div>` : ''}
${body}`;
}

export function movementsCard(snap: Snapshot): string {
  const KIND: Record<string, string> = { new: '新增建仓', closed: '本月清仓', in: '申购/转入', out: '赎回/转出' };
  const rows: string[] = [];
  for (const a of snap.assets) {
    const kind = a.status ?? ((a.inMonth ?? 0) > 0 ? 'in' : (a.outMonth ?? 0) > 0 ? 'out' : undefined);
    if (!kind) continue;
    const amount = a.status === 'closed' ? (a.outMonth ?? 0) : kind === 'out' ? (a.outMonth ?? 0) : (a.inMonth ?? a.valueCny);
    rows.push(
      `<div class="row"><span class="lbl"><b>${KIND[kind]}</b> ${esc(a.name)}<span class="muted"> · ${esc(a.account)}</span></span>` +
        `<span class="val"${origTip(a)}>${fmt.yuan(amount)}${kind === 'closed' ? '' : ` <span class="muted">→ ${fmt.wan(a.valueCny)}</span>`}</span></div>`,
    );
  }
  const unreal = snap.assets
    .filter((a) => a.cost && a.cost > 0)
    .map((a) => ({ a, pnl: a.valueCny - a.cost!, pct: ((a.valueCny - a.cost!) / a.cost!) * 100 }))
    .sort((x, y) => Math.abs(y.pnl) - Math.abs(x.pnl));
  const upnl = unreal
    .slice(0, 10)
    .map(
      ({ a, pnl, pct }) =>
        `<div class="row"><span class="lbl">${esc(a.name)}<span class="muted"> · 成本 ${fmt.wan(a.cost!)}</span></span>` +
        `<span class="val ${pnl >= 0 ? 'pos' : 'neg'}">${fmt.syuan(pnl)}（${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%）</span></div>`,
    )
    .join('');

  if (!rows.length && !upnl) {
    return emptyState('在快照中补充 inMonth / outMonth / cost，即可查看本月申赎与单品浮盈。', '本月暂无产品变动');
  }
  return `${rows.join('\n')}${
    rows.length ? '' : '<div class="muted">本月没有产品申购赎回</div>'
  }${upnl ? `<div class="muted" style="margin:10px 0 4px">单品浮盈（有成本价）</div>${upnl}` : ''}`;
}

/** 净资产趋势：面积渐变 + 去年同期虚线，整列热区同时给出同比 */
export function netWorthChart(series: { month: string; net: number }[]): string {
  if (series.length < 2) return emptyState('至少需要两个月快照才能画出趋势线。', '趋势待形成');
  const H = 320;
  const W = 900;
  const pad = { l: 12, r: 16, t: 24, b: 34 };
  const vals = series.map((s) => s.net);
  const rawMin = Math.min(...vals);
  const rawMax = Math.max(...vals);
  const breathing = (rawMax - rawMin) * 0.08 || Math.abs(rawMax) * 0.02 || 1;
  const min = rawMin - breathing;
  const max = rawMax + breathing;
  const x = (i: number) => pad.l + (i * (W - pad.l - pad.r)) / (series.length - 1);
  const y = (v: number) => pad.t + (1 - (v - min) / (max - min || 1)) * (H - pad.t - pad.b);
  const pts = series.map((s, i) => `${x(i)},${y(s.net)}`).join(' ');
  const area = `${pad.l},${y(min)} ${pts} ${x(series.length - 1)},${y(min)}`;
  const gridTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => ({ v: min + (max - min) * f, y: y(min + (max - min) * f) }));
  const grid = gridTicks
    .map((t) => `<line x1="${pad.l}" y1="${t.y}" x2="${W - pad.r}" y2="${t.y}" stroke="var(--line)" stroke-width=".8"/>`)
    .join('');
  const leftAxis = gridTicks.map((t) => ({ at: t.y, text: `${(t.v / 10000).toFixed(0)}万` }));
  const step = Math.max(1, Math.ceil(series.length / 9));
  const labels = series
    .map((s, i) =>
      i % step === 0 || i === series.length - 1
        ? { at: x(i), text: s.month.endsWith('-01') ? `${s.month.slice(0, 4)}年` : s.month.slice(2).replace('-', '/') }
        : null,
    )
    .filter((v): v is { at: number; text: string } => v !== null);
  const ref = series.length > 12
    ? `<polyline points="${series.slice(12).map((_, i) => `${x(i + 12)},${y(series[i].net)}`).join(' ')}" fill="none" stroke="var(--fg3)" stroke-width="1.4" stroke-dasharray="5 5" opacity=".75"/>`
    : '';
  const colw = (W - pad.l - pad.r) / Math.max(1, series.length);
  const hover = series
    .map((s, i) => {
      const rows = [`净资产:${fmt.wan(s.net)}`];
      if (i >= 12) {
        const prev = series[i - 12].net;
        rows.push(`去年同期:${fmt.wan(prev)}`);
        if (prev) rows.push(`同比:${((s.net - prev) / prev * 100).toFixed(1)}%`);
      }
      return hoverCol(
        `<rect class="hz" x="${(x(i) - colw / 2).toFixed(1)}" y="${pad.t}" width="${colw.toFixed(1)}" height="${H - pad.t - pad.b}"${tipAttr(s.month, rows)}/>`,
        [{ cx: x(i), cy: y(s.net), color: 'var(--accent)' }],
      );
    })
    .join('');
  const last = series[series.length - 1];
  const legend = `<div class="legend"><div class="lrow"><span class="dot" style="background:var(--accent)"></span><span class="lname">净资产</span></div>${
    ref ? '<div class="lrow"><span style="width:18px;border-top:1px dashed var(--fg3)"></span><span class="lname">去年同期</span></div>' : ''
  }</div>`;
  return chartFrame({
    W,
    H,
    left: leftAxis,
    x: labels,
    xAt: H - 14,
    legend,
    svg: `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="净资产趋势">
<defs><linearGradient id="net-area" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--accent)" stop-opacity=".28"/><stop offset="1" stop-color="var(--accent)" stop-opacity=".015"/></linearGradient></defs>
${grid}<polygon points="${area}" fill="url(#net-area)"/>${ref}
<polyline points="${pts}" fill="none" stroke="var(--accent)" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>
${hover}<circle cx="${x(series.length - 1)}" cy="${y(last.net)}" r="4.5" fill="var(--accent)" stroke="var(--bg2)" stroke-width="2" pointer-events="none"/>
</svg>`,
  });
}

/** 悬停列：rect 负责 tooltip 和高亮带，圆点默认藏起来，:hover 时弹出。
 *  两者必须包在同一个 <g class="col"> 里，CSS 的 .col:hover .dot 才能联动。 */
function hoverCol(rect: string, dots: { cx: number; cy: number; color: string }[]) {
  return `<g class="col">${rect}${dots
    .map((d) => `<circle class="dot" cx="${d.cx.toFixed(1)}" cy="${d.cy.toFixed(1)}" style="--c:${d.color}"/>`)
    .join('')}</g>`;
}

/** 图表外框：y 轴固定在滚动区外，x 轴在滚动区内跟着横向滚动。
 *  at 一律传 viewBox 像素坐标，内部换算成百分比，SVG 缩放后仍与网格线对齐。 */
export function chartFrame(o: {
  W: number;
  H: number;
  left?: { at: number; text: string }[];
  right?: { at: number; text: string }[];
  x?: { at: number; text: string }[];
  xAt: number;
  svg: string;
  legend?: string;
}): string {
  const pct = (v: number, total: number) => `${((v / total) * 100).toFixed(3)}%`;
  const axis = (items: { at: number; text: string }[] | undefined, right = false) =>
    items?.length
      ? `<div class="yaxis${right ? ' right' : ''}"><i class="ysizer">${esc(
          items.reduce((a, b) => (b.text.length > a.text.length ? b : a)).text,
        )}</i>${items
          .map((it) => `<span style="top:${pct(it.at, o.H)}">${esc(it.text)}</span>`)
          .join('')}</div>`
      : '';
  const xrow = o.x?.length
    ? `<div class="xaxis">${o.x
        .map((it) => `<span style="left:${pct(it.at, o.W)};top:${pct(o.xAt, o.H)}">${esc(it.text)}</span>`)
        .join('')}</div>`
    : '';
  const left = axis(o.left);
  const right = axis(o.right, true);
  return `<div class="chart-block"><div class="chart-wrap">${left}<div class="chart-scroll"><div class="pie chart"><div class="plot">${o.svg}${xrow}</div></div></div>${right}</div>${o.legend ?? ''}</div>`;
}

/** 净资产（左轴，面积）+ 同比收益率（右轴，虚线）双轴合并图 */

export function netWorthDualChart(
  series: { month: string; value: number }[],
  yoy: { month: string; value: number }[],
): string {
  if (series.length < 2) return emptyState('至少需要两个月快照才能画出趋势线。', '趋势待形成');
  const H = 340;
  const W = 900;
  const pad = { l: 12, r: 16, t: 26, b: 34 };
  const months = series.map((s) => s.month);
  const idx = new Map(months.map((m, i) => [m, i]));
  const nvals = series.map((s) => s.value);
  const nBreath = (Math.max(...nvals) - Math.min(...nvals)) * 0.08 || Math.abs(Math.max(...nvals)) * 0.02 || 1;
  const nMin = Math.min(...nvals) - nBreath;
  const nMax = Math.max(...nvals) + nBreath;
  const x = (i: number) => pad.l + (i * (W - pad.l - pad.r)) / (months.length - 1);
  const yN = (v: number) => pad.t + (1 - (v - nMin) / (nMax - nMin || 1)) * (H - pad.t - pad.b);

  // 右轴：同比 %，零轴尽量落在画面内
  const yv = yoy.map((p) => p.value);
  const vAbs = yv.length ? Math.max(4, Math.ceil(Math.max(...yv.map(Math.abs)) / 5) * 5) : 10;
  const vMin = -vAbs;
  const vMax = vAbs;
  const yV = (v: number) => pad.t + (1 - (v - vMin) / (vMax - vMin)) * (H - pad.t - pad.b);

  const gridTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => ({ v: nMin + (nMax - nMin) * f, y: yN(nMin + (nMax - nMin) * f) }));
  const grid = gridTicks
    .map(
      (t) =>
        `<line x1="${pad.l}" y1="${t.y}" x2="${W - pad.r}" y2="${t.y}" stroke="var(--line)" stroke-width=".8"/>`,
    )
    .join('');
  const leftAxis = gridTicks.map((t) => ({ at: t.y, text: `${(t.v / 10000).toFixed(0)}万` }));
  const rightTicks = yoy.length ? [vMax, 0, -vMax] : [];
  const rightAxis = yoy.length
    ? `<line x1="${pad.l}" y1="${yV(0)}" x2="${W - pad.r}" y2="${yV(0)}" stroke="var(--fg3)" stroke-width="1" stroke-dasharray="4 4" opacity=".55"/>`
    : '';
  const rightAxisLabels = rightTicks.map((v) => ({ at: yV(v), text: `${v > 0 ? '+' : ''}${v}%` }));

  const pts = series.map((s, i) => `${x(i)},${yN(s.value)}`).join(' ');
  const area = `${pad.l},${yN(nMin)} ${pts} ${x(series.length - 1)},${yN(nMin)}`;
  const step = Math.max(1, Math.ceil(months.length / 9));
  const labels = series
    .map((s, i) =>
      i % step === 0 || i === series.length - 1
        ? { at: x(i), text: s.month.endsWith('-01') ? `${s.month.slice(0, 4)}年` : s.month.slice(2).replace('-', '/') }
        : null,
    )
    .filter((v): v is { at: number; text: string } => v !== null);

  const yoyLine = yoy.length
    ? `<polyline points="${yoy
        .filter((p) => idx.has(p.month))
        .map((p) => `${x(idx.get(p.month)!)},${yV(p.value)}`)
        .join(' ')}" fill="none" stroke="#f59e0b" stroke-width="2" stroke-dasharray="6 4" stroke-linecap="round" stroke-linejoin="round"/>`
    : '';
  const yoyDots = yoy
    .filter((p) => idx.has(p.month))
    .map((p) => `<circle cx="${x(idx.get(p.month)!)}" cy="${yV(p.value)}" r="3" fill="#f59e0b" pointer-events="none"/>`)
    .join('');

  const colw = (W - pad.l - pad.r) / Math.max(1, months.length);
  const yoyMap = new Map(yoy.map((p) => [p.month, p.value]));
  const hover = series
    .map((s, i) => {
      const rows = [`净资产:${fmt.wan(s.value)}`];
      if (i >= 12) rows.push(`去年同期:${fmt.wan(series[i - 12].value)}`);
      const g = yoyMap.get(s.month);
      if (g != null) rows.push(`同比收益率:${g >= 0 ? '+' : ''}${g.toFixed(1)}%`);
      return hoverCol(
        `<rect class="hz" x="${(x(i) - colw / 2).toFixed(1)}" y="${pad.t}" width="${colw.toFixed(1)}" height="${H - pad.t - pad.b}"${tipAttr(s.month, rows)}/>`,
        [
          { cx: x(i), cy: yN(s.value), color: 'var(--accent)' },
          // 同比虚线也挂一个，颜色跟线一致；没有同比数据的那几个月不画。
          ...(g != null ? [{ cx: x(i), cy: yV(g), color: '#f59e0b' }] : []),
        ],
      );
    })
    .join('');
  const last = series[series.length - 1];
  const legend = `<div class="legend"><div class="lrow"><span class="dot" style="background:var(--accent)"></span><span class="lname">净资产（左轴）</span></div>${
    yoy.length ? '<div class="lrow"><span style="width:18px;border-top:2px dashed #f59e0b"></span><span class="lname">同比收益率（右轴）</span></div>' : ''
  }</div>`;

  return chartFrame({
    W,
    H,
    left: leftAxis,
    right: rightAxisLabels,
    x: labels,
    xAt: H - 14,
    legend,
    svg: `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="净资产趋势与同比收益率">
<defs><linearGradient id="net-area" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--accent)" stop-opacity=".26"/><stop offset="1" stop-color="var(--accent)" stop-opacity=".015"/></linearGradient></defs>
${grid}${rightAxis}<polygon points="${area}" fill="url(#net-area)"/>
<polyline points="${pts}" fill="none" stroke="var(--accent)" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>
${yoyLine}${yoyDots}${hover}<circle cx="${x(series.length - 1)}" cy="${yN(last.value)}" r="4.5" fill="var(--accent)" stroke="var(--bg2)" stroke-width="2" pointer-events="none"/>
</svg>`,
  });
}

/** 原币是次要信息：现金类（price=1）有 qty/unit 且不是人民币时给一个 data-tip，
    悬停才出现、不占行高；数字走同一套千分位，隐私遮罩会连 data-tip 一起遮。 */
export function origTip(a: { unit?: string; qty?: number; price?: number; fx?: number; valueCny: number }): string {
  if (!a.unit || a.qty == null || (a.price != null && a.price !== 1)) return '';
  if (a.unit.toUpperCase() === 'CNY') return '';
  const rate = a.fx ?? (a.qty ? a.valueCny / a.qty : null);
  const parts = [`原币 ${a.unit} ${fmt.amount(a.qty)}`, `折合:${fmt.yuan(a.valueCny)}`];
  if (rate != null) parts.push(`汇率:${fmt.rate(rate)}`);
  return ` data-tip="${esc(parts.join('||'))}"`;
}

/** 不挂橙色提示条的口径说明：历史汇总快照的「大类走势」副标题已经写明口径，
    顶部再挂一条只会重复。数据本身与缺失字段的留空规则都不受影响；
    m.warnings 里仍然保留这条，给 AI 自己看（工具返回的文本还带着它）。 */
const QUIET_WARNINGS = [
  /^历史汇总快照/,        // 口径说明，已经在「大类走势」副标题里
  /^单一标的/,            // 投资配置观点，不是数据异常——别在首屏教训用户
  /^不动产占净资产/,      // 同上：集中度是配置选择，留给 AI 的 m.warnings
];

export function dataNotes(ws: string[]): string {
  const shown = ws.filter((w) => !QUIET_WARNINGS.some((re) => re.test(w)));
  if (!shown.length) return '';
  // 只陈述缺什么、影响什么，不下结论：一行一条、次要色、无底纹，不抢首屏视线
  return `<ul class="notes">${shown.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>`;
}

/** 饼图：按分类或任意分组画占比，图例在下方 */
export function pieChart(items: { label: string; value: number; color?: string }[], opts: { size?: number; donut?: boolean; minH?: number } = {}): string {
  const size = opts.size ?? 300;
  const boxStyle = opts.minH ? ` style="min-height:${opts.minH}px"` : '';
  const cx = size / 2;
  const cy = size / 2;
  const r = size / 2 - 6;
  const inner = opts.donut ? r * 0.58 : 0;
  const total = items.reduce((s, i) => s + i.value, 0);
  if (!total) return emptyState('当前筛选下没有可绘制的数据。');
  let angle = -Math.PI / 2;
  const positive = items.filter((i) => i.value > 0);
  const paths = positive.length === 1 && inner
    ? `<circle class="hzz" cx="${cx}" cy="${cy}" r="${(r + inner) / 2}" fill="none" stroke="${positive[0].color ?? CLASS_PALETTE[0]}" stroke-width="${r - inner}"${tipAttr(positive[0].label, [`${fmt.wan(positive[0].value)}:100.0%`])}></circle>`
    : positive.map((it, idx) => {
      const frac = it.value / total;
      const a0 = angle;
      const a1 = angle + frac * Math.PI * 2;
      angle = a1;
      const color = it.color ?? CLASS_PALETTE[idx % CLASS_PALETTE.length];
      const large = a1 - a0 > Math.PI ? 1 : 0;
      const p = (a: number, rad: number) => `${(cx + rad * Math.cos(a)).toFixed(2)},${(cy + rad * Math.sin(a)).toFixed(2)}`;
      const d = inner
        ? `M${p(a0, r)} A${r},${r} 0 ${large} 1 ${p(a1, r)} L${p(a1, inner)} A${inner},${inner} 0 ${large} 0 ${p(a0, inner)} Z`
        : `M${cx},${cy} L${p(a0, r)} A${r},${r} 0 ${large} 1 ${p(a1, r)} Z`;
      return `<path class="hzz" d="${d}" fill="${color}" stroke="var(--bg2)" stroke-width="2" tabindex="0"${tipAttr(it.label, [`${fmt.wan(it.value)}:${(frac * 100).toFixed(1)}%`])}></path>`;
    })
    .join('');
  // 中内环标出总额
  const center = inner
    ? `<text x="${cx}" y="${cy - 4}" text-anchor="middle" font-size="15" font-weight="600" fill="var(--fg)">${esc(fmt.wan(total))}</text>` +
      `<text x="${cx}" y="${cy + 16}" text-anchor="middle" font-size="12" fill="var(--fg3)">合计</text>`
    : '';
  const legend = items
    .filter((i) => i.value > 0)
    .map(
      (it, idx) =>
        `<div class="lrow"><span class="dot" style="background:${it.color ?? CLASS_PALETTE[idx % CLASS_PALETTE.length]}"></span>` +
        `<span class="lname">${esc(it.label)}</span><span class="lval">${((it.value / total) * 100).toFixed(1)}%</span></div>`,
    )
    .join('');
  return `<div class="pie${inner ? ' pie-donut' : ''}"${boxStyle}><svg viewBox="0 0 ${size} ${size}" role="img" aria-label="结构占比图">${paths}${center}</svg><div class="legend">${legend}</div></div>`;
}

const CLASS_PALETTE = ['#6366f1', '#ef4444', '#f59e0b', '#10b981', '#3b82f6', '#8b5cf6', '#ec4899', '#14b8a6', '#f97316', '#64748b'];

/** 悬停提示文本：首段是标题，后面每段一行。用 || 分隔，避开 esc() 转义 */
function tipAttr(title: string, rows: string[]): string {
  return ` data-tip="${esc([title, ...rows].join('||'))}"`;
}

/** 多线趋势图：网格留白、零轴、断月分段；单系列增加轻量面积渐变 */
let chartSequence = 0;
export function multiLineChart(
  series: { label: string; color: string; points: { month: string; value: number }[] }[],
  opts: { height?: number; format?: (n: number) => string } = {},
): string {
  const all = series.flatMap((s) => s.points);
  if (all.length < 2) return emptyState('至少积累两个月数据后，这里会展示变化趋势。', '趋势待形成');
  const H = opts.height ?? 320;
  const W = 900;
  const pad = { l: 12, r: 16, t: 20, b: 34 };
  const months = [...new Set(series.flatMap((s) => s.points.map((p) => p.month)))].sort();
  const rawMin = Math.min(...all.map((p) => p.value));
  const rawMax = Math.max(...all.map((p) => p.value));
  const breathing = (rawMax - rawMin) * 0.09 || Math.abs(rawMax) * 0.025 || 1;
  const min = rawMin - breathing;
  const max = rawMax + breathing;
  const span = max - min || 1;
  const x = (i: number) => pad.l + (i * (W - pad.l - pad.r)) / Math.max(1, months.length - 1);
  const y = (v: number) => pad.t + (1 - (v - min) / span) * (H - pad.t - pad.b);
  const fmtv = opts.format ?? ((n: number) => fmt.wan(n));
  const monthIndex = new Map(months.map((m, i) => [m, i]));
  const monthNumber = (m: string) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7));
  const gradientId = `area-${++chartSequence}`;

  const gridTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => ({ v: min + span * f, y: y(min + span * f) }));
  const grid = gridTicks
    .map(
      (t) => `<line x1="${pad.l}" y1="${t.y}" x2="${W - pad.r}" y2="${t.y}" stroke="var(--line)" stroke-width=".8"/>`,
    )
    .join('');
  const leftAxis = gridTicks.map((t) => ({ at: t.y, text: fmtv(t.v) }));
  const zero = rawMin < 0 && rawMax > 0
    ? `<line x1="${pad.l}" y1="${y(0)}" x2="${W - pad.r}" y2="${y(0)}" stroke="var(--fg3)" stroke-width="1" stroke-dasharray="4 4" opacity=".7"/>`
    : '';

  const step = Math.max(1, Math.ceil(months.length / 9));
  const labels = months
    .map((m, i) =>
      i % step === 0 || i === months.length - 1
        ? { at: x(i), text: m.slice(2).replace('-', '/') }
        : null,
    )
    .filter((v): v is { at: number; text: string } => v !== null);

  const lines = series
    .map((s) => {
      const segments: typeof s.points[] = [];
      for (const p of s.points) {
        const prev = segments[segments.length - 1]?.at(-1);
        if (!prev || monthNumber(p.month) - monthNumber(prev.month) > 1) segments.push([]);
        segments[segments.length - 1].push(p);
      }
      return segments.map((segment) => {
        const pts = segment.map((p) => `${x(monthIndex.get(p.month)!)},${y(p.value)}`).join(' ');
        const line = segment.length > 1
          ? `<polyline points="${pts}" fill="none" stroke="${s.color}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>`
          : '';
        const dots = (months.length <= 12 || segment.length === 1 ? segment : segment.slice(-1))
          .map((p) => `<circle cx="${x(monthIndex.get(p.month)!)}" cy="${y(p.value)}" r="3.4" fill="${s.color}" stroke="var(--bg2)" stroke-width="1.5" pointer-events="none"/>`)
          .join('');
        const area = series.length === 1 && segment.length > 1
          ? `<polygon points="${x(monthIndex.get(segment[0].month)!)},${y(min)} ${pts} ${x(monthIndex.get(segment[segment.length - 1].month)!)},${y(min)}" fill="url(#${gradientId})"/>`
          : '';
        return area + line + dots;
      }).join('');
    })
    .join('');

  // 逐月透明热区：整列可悬停，不用瞄准细线
  const colw = (W - pad.l - pad.r) / Math.max(1, months.length);
  const hover = months
    .map((m, i) => {
      const rows = series
        .map((s) => {
          const p = s.points.find((q) => q.month === m);
          return p ? `${s.label}:${fmtv(p.value)}` : '';
        })
        .filter(Boolean);
      return hoverCol(
        `<rect class="hz" x="${(x(i) - colw / 2).toFixed(1)}" y="${pad.t}" width="${colw.toFixed(1)}" height="${H - pad.t - pad.b}"${tipAttr(m, rows)}/>`,
        series
          .map((s) => {
            const p = s.points.find((q) => q.month === m);
            return p ? { cx: x(i), cy: y(p.value), color: s.color } : null;
          })
          .filter((d): d is { cx: number; cy: number; color: string } => d !== null),
      );
    })
    .join('');

  const legend = series
    .map((s) => `<div class="lrow"><span class="dot" style="background:${s.color}"></span><span class="lname">${esc(s.label)}</span></div>`)
    .join('');

  return chartFrame({
    W,
    H,
    left: leftAxis,
    x: labels,
    xAt: H - 12,
    legend: `<div class="legend">${legend}</div>`,
    svg: `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(series.map((s) => s.label).join('、'))}趋势">
<defs><linearGradient id="${gradientId}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${series[0]?.color ?? 'var(--accent)'}" stop-opacity=".22"/><stop offset="1" stop-color="${series[0]?.color ?? 'var(--accent)'}" stop-opacity=".01"/></linearGradient></defs>
${grid}${zero}${lines}${hover}</svg>`,
  });
}

/** 资产健康度：大数字卡片，红黄绿用左边框 + 数字颜色区分 */
export function healthCard(
  items: { label: string; value: string; ok: boolean; warn?: boolean; detail: string }[],
): string {
  return `<div class="grid hcards">${items
    .map(
      (i) =>
        `<div class="card hcard ${i.ok ? 'ok' : i.warn ? 'warn' : 'bad'}" tabindex="0"${tipAttr(i.label, [i.detail])}>` +
        `<div class="k">${esc(i.label)}</div>` +
        `<div class="v ${i.ok ? 'good' : i.warn ? 'warn' : 'bad'}">${esc(i.value)}</div>` +
        `<div class="n">${esc(i.detail)}</div></div>`,
    )
    .join('')}</div>`;
}

export function renderBody(m: Metrics, snap: Snapshot, series: { month: string; net: number }[]): string {
  const net = series.map((s) => ({ month: s.month, value: s.net }));
  const yoy: { month: string; value: number }[] = [];
  for (let i = 12; i < series.length; i++) {
    const prev = series[i - 12].net;
    if (prev) yoy.push({ month: series[i].month, value: ((series[i].net - prev) / prev) * 100 });
  }
  return `
${heroStats(m)}
${dataNotes(m.warnings)}
${section('净资产趋势与同比收益率', netWorthDualChart(net, yoy), `${series.length} 个快照`)}
${section('资产结构', allocationChart(m), `合计 ${fmt.wan(m.totalAssets)}`)}
<div class="two">
${section('分类明细', classTable(m), '金额与占比')}
${section('流动性分层', liquidityCard(m), `灵活资金池 ${fmt.wan(m.liquidPool)}`)}
</div>
<div class="two">
${section('被动收入', passiveTable(m), `合计 ${fmt.wan(m.passive.annual)}/年`)}
${section('覆盖度', coverageCard(m), '被动收入 ÷ 支出')}
</div>
${section('房贷安全线', safetyCard(m), '灵活资金与压力情景')}
${section('集中度', concentrationCard(m), '单一标的与标签敞口')}
${section('本月产品变动', movementsCard(snap), '申购 / 赎回 / 建仓 / 清仓')}
${section('负债明细', liabilityTable(snap), '本金、利率、月供与期数')}
${section('收支', cashflowCard(snap) + (snap.note ? `<p class="muted">${esc(snap.note)}</p>` : ''), snap.month)}
`;
}

/** 悬停提示的通用实现：面板和独立报表共用。读 data-tip，首段是标题，|| 分隔的后面每段一行 */
export const TIP_JS = `(function(){
var tip=document.getElementById('tip');if(!tip)return;var cur=null;
function fill(el){var parts=(el.getAttribute('data-tip')||'').split('||');tip.textContent='';
var h=document.createElement('div');h.className='tt';h.textContent=parts[0];tip.appendChild(h);
parts.slice(1).forEach(function(r){var i=r.indexOf(':');var row=document.createElement('div');row.className='tr';
if(i<0){row.textContent=r;}else{row.appendChild(document.createTextNode(r.slice(0,i)));var b=document.createElement('b');b.textContent=r.slice(i+1);row.appendChild(b);}tip.appendChild(row);});}
function place(x,y){var w=tip.offsetWidth,h=tip.offsetHeight;var l=x+14,t=y+16;
if(l+w>innerWidth-8)l=x-w-14;if(t+h>innerHeight-8)t=y-h-14;
tip.style.left=Math.max(8,l)+'px';tip.style.top=Math.max(8,t)+'px';}
function show(el,x,y){if(el!==cur){cur=el;fill(el);}tip.style.display='block';place(x,y);}
document.addEventListener('mouseover',function(e){var el=e.target&&e.target.closest&&e.target.closest('[data-tip]');
if(!el){tip.style.display='none';cur=null;return;}show(el,e.clientX,e.clientY);});
document.addEventListener('mousemove',function(e){if(cur)place(e.clientX,e.clientY);});
document.addEventListener('focusin',function(e){var el=e.target&&e.target.closest&&e.target.closest('[data-tip]');
if(el){var r=el.getBoundingClientRect();show(el,r.left+r.width/2,r.top+r.height/2);}});
document.addEventListener('focusout',function(){tip.style.display='none';cur=null;});
document.addEventListener('pointerdown',function(e){if(e.pointerType==='touch'){var el=e.target&&e.target.closest&&e.target.closest('[data-tip]');
if(el)show(el,e.clientX,e.clientY);}});
document.addEventListener('scroll',function(){tip.style.display='none';cur=null;},true);
})();`;

export function renderReport(m: Metrics, snap: Snapshot, series: { month: string; net: number }[]): string {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>家庭财务盘点 ${esc(snap.month)}</title><style>${CSS}
body{max-width:960px;margin:0 auto;padding:32px 24px}</style></head>
<body><header class="report-header"><div class="eyebrow">Family balance sheet</div>
<h1 class="report-title">家庭财务盘点 · ${esc(snap.month)}</h1>
<p class="report-meta">盘点日 ${esc(snap.asOf)}${
    snap.sources?.length ? ' · 来源 ' + esc(snap.sources.join('、')) : ''
  }</p></header>
${renderBody(m, snap, series)}
<div class="report-footer">基于月度快照生成 · 金额均按人民币折算 · 只读报表</div>
<div id="tip"></div><script>${TIP_JS}<\/script></body></html>`;
}
