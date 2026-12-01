// 功能参考 MyRP v1.24.5（作者 chenyifeiai）
const LAYOUTS = [
    ['classic', '原版经典', ''], ['ios', '苹果', '#007aff'], ['xbox', 'Xbox', '#107c10'],
    ['aero', '轻氧玻璃', '#459ed4'], ['ink', '水墨古卷', '#826b50'], ['cyber', '赛博终端', '#00a89d'],
    ['galgame', '恋语物语', '#e66b9c'], ['comic', '二次元漫画', '#e54b4b'],
    ['win98', '复古桌面', '#008080'], ['editorial', '极简书刊', '#9b6443']
];
const LAYOUT_GRID = '.grid:has(>.char-grid-item)';
const LAYOUT_CARD = LAYOUT_GRID + '>.char-grid-item';
// 手机图片是卡片的直接子节点；电脑图片和标题在同一个封面容器内。
const LAYOUT_COVER = LAYOUT_CARD + '>div:has(>.character-card-cover)';
const LAYOUT_INFO = LAYOUT_CARD + ' div:has(>h3)';
const LAYOUT_BASE = `
${LAYOUT_GRID}{grid-template-columns:repeat(2,minmax(0,1fr))!important;gap:14px!important;counter-reset:layout-card}
${LAYOUT_CARD}{min-width:0;isolation:isolate;counter-increment:layout-card;background:var(--c-surface)!important;border:1px solid var(--c-border)!important;aspect-ratio:3/4!important;box-shadow:var(--tw-ring-offset-shadow,0 0 transparent),var(--tw-ring-shadow,0 0 transparent),var(--layout-card-shadow,var(--shadow-1))!important}
${LAYOUT_CARD}>img,${LAYOUT_CARD} .character-card-cover{object-fit:cover;object-position:center 30%}
${LAYOUT_COVER}{height:260px!important;min-width:0}
${LAYOUT_INFO}{padding:10px 12px!important;background:var(--c-surface);border-top:1px solid var(--c-border);color:var(--c-text)}
${LAYOUT_INFO}>h3{font-size:1rem!important;line-height:1.4;margin-bottom:5px!important;color:var(--c-text)!important;filter:none!important;text-shadow:none!important}
${LAYOUT_INFO} span{color:var(--c-text-2)!important;background:var(--c-raised)!important;border-color:var(--c-border)!important;font-size:9px!important}
${LAYOUT_CARD} .character-card-actions{gap:5px!important;opacity:1!important;z-index:20}
${LAYOUT_CARD} .character-card-actions>button{width:30px;height:30px;padding:6px!important;box-shadow:var(--shadow-1);background:var(--glass-bg-strong);color:var(--c-text-2);border:1px solid var(--c-border)}
${LAYOUT_CARD} div:has(>span.rounded-full){font-size:9px!important;padding:3px 6px!important}
${LAYOUT_CARD} div:has(>span.rounded-full)>span{width:5px!important;height:5px!important;margin-right:4px!important}
.input-island{min-width:0}
.input-island:focus-within{border-color:rgb(var(--primary-500))!important}
.rph-nav-bar .rph-nav-tab.is-current{background:var(--c-accent-soft);color:var(--c-text)}
@media(min-width:768px){
  ${LAYOUT_GRID}{grid-template-columns:repeat(3,minmax(0,1fr))!important;gap:20px!important}
}
`;

// 配色读取皮肤变量；底栏这里只改外观，创建、显隐、位置和入口顺序仍归导航插件。
const LAYOUT_CSS = {
    ios: `
${LAYOUT_GRID}{grid-template-columns:1fr!important;gap:10px!important}
${LAYOUT_CARD}{display:grid!important;grid-template-columns:76px minmax(0,1fr);align-items:center;gap:12px;aspect-ratio:auto!important;min-height:124px;padding:12px!important;border-radius:20px!important;--layout-card-shadow:0 3px 12px rgb(var(--gray-900)/.06)}
${LAYOUT_CARD}>img{position:static!important;width:76px!important;height:88px!important;border-radius:14px}
${LAYOUT_CARD}>div[class*=bg-gradient]{display:none}
${LAYOUT_INFO}{position:static!important;min-width:0;padding:0 0 34px!important;border:0;background:transparent}
${LAYOUT_CARD} .character-card-actions{top:auto!important;bottom:10px;right:12px!important;flex-direction:row!important}
${LAYOUT_CARD} .character-card-actions>button{border-radius:50%;box-shadow:none;background:var(--c-raised)}
.msg-bubble-glass{border-radius:20px 20px 20px 6px!important;border-color:var(--c-border-soft)!important;box-shadow:0 2px 7px rgb(var(--gray-900)/.05)!important;background:var(--c-surface)}
.msg-bubble--self{border-radius:20px 20px 6px 20px!important;background:var(--c-accent-soft)}
.msg-name-tag{padding:2px 7px;border:0;box-shadow:none;background:var(--glass-bg-strong);color:var(--c-text-2);font-weight:500}
.msg-avatar{border-radius:50%!important}
.input-island{border-radius:26px!important;padding:5px 7px!important;background:var(--c-surface);box-shadow:var(--shadow-2)}
.island-input{padding:10px 12px 4px}
.island-toolbar{padding:2px 4px 3px}
.island-button,.island-send{border-radius:50%}
.rph-nav-bar{gap:5px;border-radius:18px 18px 0 0;background:var(--glass-bg-strong)!important;backdrop-filter:blur(20px)}
.rph-nav-bar .rph-nav-tab{border-radius:14px}
@media(min-width:768px){
  ${LAYOUT_GRID}{grid-template-columns:repeat(2,minmax(0,1fr))!important}
  ${LAYOUT_CARD}{display:block!important;padding:0!important}
  ${LAYOUT_COVER}{display:grid;grid-template-columns:112px minmax(0,1fr);gap:18px;align-items:center;height:160px!important;padding:14px}
  ${LAYOUT_COVER}>img{width:112px;height:132px;border-radius:14px}
  ${LAYOUT_COVER}>div[class*=bg-gradient]{display:none}
  ${LAYOUT_INFO}{padding-bottom:38px!important}
}
`,
    xbox: `
${LAYOUT_GRID}{gap:8px!important}
${LAYOUT_CARD}{aspect-ratio:1!important;border-radius:3px!important;border-width:2px!important;--layout-card-shadow:0 0 transparent}
${LAYOUT_INFO}{padding:8px 10px!important;border-top:3px solid rgb(var(--primary-500));background:var(--c-surface)}
${LAYOUT_INFO}>h3{font-weight:800;letter-spacing:.015em}
${LAYOUT_CARD} .character-card-actions{top:8px!important;right:8px!important;flex-direction:row!important;gap:3px!important}
${LAYOUT_CARD}>div[class*=top-3][class*=left-3],${LAYOUT_COVER}>div[class*=top-4][class*=left-4]{top:48px!important;left:8px!important}
${LAYOUT_CARD} .character-card-actions>button{border-radius:3px;width:28px;height:28px;padding:5px!important}
.msg-bubble-glass{border-radius:3px!important;border:1px solid var(--c-border)!important;border-left:4px solid rgb(var(--primary-500))!important;box-shadow:none!important;background:var(--c-surface)}
.msg-bubble--self{border-left:1px solid var(--c-border)!important;border-right:4px solid rgb(var(--primary-500))!important;background:var(--c-accent-soft)}
.msg-name-tag{border-radius:2px;border:0;box-shadow:none;padding:4px 9px;background:var(--c-accent-soft);color:var(--c-text)}
.msg-avatar{border-radius:5px!important}
.input-island{border-radius:4px!important;border:2px solid var(--c-border)!important;padding:0!important;box-shadow:none;background:var(--c-surface)}
.island-input{padding:12px}
.island-toolbar{padding:6px 8px;border-top:1px solid var(--c-border);background:var(--c-raised)}
.island-button,.island-send{border-radius:3px}
.rph-nav-bar{gap:2px;border-radius:0;background:var(--c-surface)!important}
.rph-nav-bar .rph-nav-tab{border-radius:2px;border-top:3px solid transparent}
.rph-nav-bar .rph-nav-tab.is-current{border-top-color:rgb(var(--primary-500))}
@media(min-width:768px){
  ${LAYOUT_GRID}{grid-template-columns:repeat(3,minmax(0,1fr))!important;gap:12px!important}
  ${LAYOUT_COVER}{height:auto!important;aspect-ratio:1}
}
@media(min-width:1024px){${LAYOUT_GRID}{grid-template-columns:repeat(4,minmax(0,1fr))!important}}
`,
    aero: `
${LAYOUT_GRID}{gap:18px!important}
${LAYOUT_CARD}{aspect-ratio:4/5!important;border-radius:24px!important;border-color:var(--glass-edge)!important;--layout-card-shadow:0 8px 24px rgb(var(--primary-900)/.12)}
${LAYOUT_INFO}{padding:12px!important;background:var(--glass-bg-strong);backdrop-filter:blur(18px);border-top-color:var(--glass-edge)}
${LAYOUT_CARD} .character-card-actions>button{border-color:var(--glass-edge);background:var(--glass-bg);backdrop-filter:blur(12px)}
.msg-bubble-glass{border-radius:24px 24px 24px 8px!important;border:1px solid var(--glass-edge)!important;background:linear-gradient(135deg,var(--glass-sheen),transparent 70%),var(--glass-bg);box-shadow:var(--glass-highlight),0 6px 24px rgb(var(--primary-900)/.09)!important;backdrop-filter:blur(22px)}
.msg-bubble--self{border-radius:24px 24px 8px 24px!important;background:linear-gradient(135deg,rgb(var(--primary-300)/.2),transparent),var(--glass-bg)}
.msg-name-tag{border-radius:20px;padding:4px 10px;background:var(--glass-bg);box-shadow:var(--glass-highlight)}
.input-island{border-radius:28px!important;padding:7px 9px!important;border-color:var(--glass-edge)!important;background:linear-gradient(155deg,var(--glass-sheen),transparent 60%),var(--glass-bg-strong);box-shadow:var(--glass-highlight),var(--shadow-3)}
.island-toolbar{padding:2px 4px 4px}
.island-button,.island-send{border-radius:14px}
.rph-nav-bar{gap:5px;border-radius:22px 22px 0 0;border-color:var(--glass-edge)!important;background:var(--glass-bg)!important;box-shadow:var(--glass-highlight);backdrop-filter:blur(22px)}
.rph-nav-bar .rph-nav-tab{border-radius:16px}
.rph-nav-bar .rph-nav-tab.is-current{background:rgb(var(--primary-200)/.35)}
@media(min-width:768px){
  ${LAYOUT_GRID}{gap:24px!important}
  ${LAYOUT_COVER}{height:300px!important}
}
`,
    ink: `
${LAYOUT_GRID}{gap:18px 14px!important}
${LAYOUT_CARD}{aspect-ratio:auto!important;padding:7px!important;border-radius:3px!important;border-color:var(--c-border-strong)!important;--layout-card-shadow:4px 4px 0 var(--c-border-soft)}
${LAYOUT_CARD}>img{position:static!important;width:100%!important;height:180px!important}
${LAYOUT_CARD}>div[class*=bg-gradient],${LAYOUT_COVER}>div[class*=bg-gradient]{display:none}
${LAYOUT_INFO}{position:static!important;padding:10px 3px 4px!important;border-top:2px solid var(--c-text);background:transparent}
${LAYOUT_INFO}>h3{font-family:"Songti SC",SimSun,serif;letter-spacing:.12em}
${LAYOUT_CARD} .character-card-actions{top:13px!important;right:13px!important}
${LAYOUT_CARD} .character-card-actions>button{border-radius:2px}
.msg-bubble-glass{border-radius:2px!important;border:1px solid var(--c-border-strong)!important;border-left:3px solid var(--c-accent-text)!important;box-shadow:3px 3px 0 var(--c-border-soft)!important;background:var(--c-surface)}
.msg-bubble--self{background:var(--c-accent-soft)}
.msg-name-tag{border-radius:1px;padding:3px 10px;border:1px solid var(--c-border-strong);font-family:"Songti SC",SimSun,serif;letter-spacing:.12em;box-shadow:none;background:var(--c-surface)}
.msg-avatar{border-radius:3px!important}
.chat-view-root .markdown-body{font-family:"Songti SC",SimSun,serif}
.input-island{border-radius:3px!important;border:1px solid var(--c-border-strong)!important;border-top:3px double var(--c-text)!important;padding:4px 6px!important;box-shadow:3px 3px 0 var(--c-border-soft);background:var(--c-surface)}
.island-input{padding:10px 8px 5px}
.island-toolbar{padding:5px 3px 2px;border-top:1px dashed var(--c-border-strong)}
.island-button,.island-send{border-radius:3px}
.rph-nav-bar{gap:6px;border-top:3px double var(--c-border-strong)!important;background:var(--c-surface)!important}
.rph-nav-bar .rph-nav-tab{border-radius:0;border-bottom:2px solid transparent;font-family:"Songti SC",SimSun,serif}
.rph-nav-bar .rph-nav-tab.is-current{border-bottom-color:var(--c-accent-text);background:var(--c-accent-soft)}
@media(min-width:768px){
  ${LAYOUT_GRID}{grid-template-columns:repeat(4,minmax(0,1fr))!important}
  ${LAYOUT_COVER}{height:auto!important;overflow:visible}
  ${LAYOUT_COVER}>img{height:210px}
}
`,
    cyber: `
${LAYOUT_GRID}{gap:12px!important}
${LAYOUT_CARD}{aspect-ratio:4/5!important;border-radius:2px 24px 2px 2px!important;border-color:rgb(var(--primary-500))!important;--layout-card-shadow:3px 3px 0 rgb(var(--primary-500)/.18)}
${LAYOUT_INFO}{padding:9px 10px!important;border-top:1px solid rgb(var(--primary-500));background:var(--c-surface)}
${LAYOUT_INFO}>h3::before{content:counter(layout-card,decimal-leading-zero) ' / ';color:var(--c-accent-text);font-family:ui-monospace,monospace;font-size:.75em}
${LAYOUT_CARD} .character-card-actions>button{border-radius:0;border-color:var(--c-accent-edge)}
.msg-bubble-glass{border-radius:1px 18px 1px 1px!important;border:1px solid rgb(var(--primary-500)/.6)!important;box-shadow:3px 3px 0 rgb(var(--primary-500)/.12)!important;background:var(--c-surface)}
.msg-bubble--self{border-radius:18px 1px 1px 1px!important;background:var(--c-accent-soft)}
.msg-name-tag{border-radius:0;border:0;border-left:3px solid rgb(var(--primary-500));padding:3px 8px;background:var(--c-accent-soft);color:var(--c-text);box-shadow:none;font-family:ui-monospace,monospace}
.msg-name-tag::before{content:'> ';font-weight:400}
.msg-avatar{border-radius:2px!important}
.input-island{border-radius:0 18px 0 0!important;border:1px solid rgb(var(--primary-500)/.6)!important;padding:0!important;background:var(--c-surface);box-shadow:0 0 0 3px rgb(var(--primary-500)/.07)}
.island-input{padding:12px 12px 8px}
.island-toolbar{border-top:1px solid var(--c-accent-edge);padding:6px 8px;background:repeating-linear-gradient(90deg,transparent 0 19px,rgb(var(--primary-500)/.06) 19px 20px)}
.island-button,.island-send{border-radius:1px 9px 1px 1px}
.rph-nav-bar{gap:3px;border-top-color:rgb(var(--primary-500))!important;background:var(--c-surface)!important;box-shadow:0 -3px 0 rgb(var(--primary-500)/.07)}
.rph-nav-bar .rph-nav-tab{border-radius:0;border:1px solid transparent}
.rph-nav-bar .rph-nav-tab.is-current{border-color:var(--c-accent-edge);background:var(--c-accent-soft)}
@media(min-width:768px){${LAYOUT_COVER}{height:260px!important}}
`,
    galgame: `
${LAYOUT_GRID}{grid-template-columns:1fr!important;gap:20px!important}
${LAYOUT_CARD}{aspect-ratio:auto!important;border-radius:26px 8px 26px 8px!important;border:2px solid var(--c-accent-edge)!important;--layout-card-shadow:0 7px 20px rgb(var(--primary-500)/.12)}
${LAYOUT_CARD}>img{position:static!important;width:100%!important;height:232px!important;object-position:center 25%}
${LAYOUT_CARD}>div[class*=bg-gradient],${LAYOUT_COVER}>div[class*=bg-gradient]{display:none}
${LAYOUT_INFO}{position:static!important;padding:13px 18px!important;border-top:2px solid var(--c-accent-edge);background:linear-gradient(110deg,var(--c-accent-soft),var(--c-surface) 70%)}
${LAYOUT_INFO}>h3{font-size:1.1rem!important;letter-spacing:.06em}
${LAYOUT_CARD} .character-card-actions>button{border-radius:12px}
.msg-bubble-glass{border-radius:22px 6px 22px 6px!important;border:2px solid var(--c-accent-edge)!important;background:var(--glass-bg-strong);box-shadow:0 5px 18px rgb(var(--primary-500)/.1)!important}
.msg-bubble--self{border-radius:6px 22px 6px 22px!important;background:var(--c-accent-soft)}
.msg-name-tag{border-radius:12px 4px 12px 4px;padding:5px 14px;border:1px solid var(--c-accent-edge);background:var(--c-accent-soft);color:var(--c-text);box-shadow:none;letter-spacing:.06em}
.msg-avatar{border-radius:12px!important}
.input-island{border-radius:24px 8px 24px 8px!important;border:2px solid var(--c-accent-edge)!important;padding:6px 9px!important;background:var(--glass-bg-strong);box-shadow:0 5px 18px rgb(var(--primary-500)/.12)}
.island-input{padding:10px 10px 4px}
.island-toolbar{padding:4px 3px 2px;border-top:1px solid var(--c-border-soft)}
.island-button,.island-send{border-radius:13px 5px 13px 5px}
.rph-nav-bar{gap:5px;border-radius:24px 24px 0 0;border-top-color:var(--c-accent-edge)!important;background:var(--c-surface)!important}
.rph-nav-bar .rph-nav-tab{border-radius:14px 5px 14px 5px}
@media(min-width:768px){
  ${LAYOUT_GRID}{grid-template-columns:repeat(2,minmax(0,1fr))!important;max-width:980px;margin-inline:auto}
  ${LAYOUT_COVER}{height:auto!important}
  ${LAYOUT_COVER}>img{height:280px;object-position:center 25%}
}
`,
    comic: `
${LAYOUT_GRID}{gap:22px 16px!important;padding:4px}
${LAYOUT_CARD}{aspect-ratio:3/4!important;border:2px solid var(--c-text)!important;border-radius:5px!important;--layout-card-shadow:4px 4px 0 var(--c-text)}
${LAYOUT_CARD}:nth-child(even){rotate:1deg}
${LAYOUT_CARD}:nth-child(odd){rotate:-.6deg}
${LAYOUT_INFO}{padding:9px 10px!important;border-top:2px solid var(--c-text);background:var(--c-surface)}
${LAYOUT_INFO}>h3{font-weight:900!important;letter-spacing:.025em}
${LAYOUT_CARD} .character-card-actions>button{border:1.5px solid var(--c-text);border-radius:6px;box-shadow:2px 2px 0 var(--c-text)}
.msg-bubble-glass{border-radius:20px 20px 20px 4px!important;border:2px solid var(--c-text)!important;background:var(--c-surface);box-shadow:3px 3px 0 var(--c-text)!important}
.msg-bubble--self{border-radius:20px 20px 4px 20px!important;background:var(--c-accent-soft)}
.msg-name-tag{border:1.5px solid var(--c-text);border-radius:3px;padding:3px 9px;background:var(--c-surface);color:var(--c-text);box-shadow:2px 2px 0 var(--c-text);font-weight:900}
.msg-avatar{border-radius:6px!important;outline:2px solid var(--c-text)}
.input-island{border:2px solid var(--c-text)!important;border-radius:8px!important;padding:3px 7px!important;background:var(--c-surface);box-shadow:4px 4px 0 var(--c-text)}
.island-input{padding:10px 8px 5px}
.island-toolbar{border-top:2px dotted var(--c-border-strong);padding:5px 2px 2px}
.island-button,.island-send{border-radius:5px}
.island-send{box-shadow:2px 2px 0 var(--c-text)}
.rph-nav-bar{gap:6px;border-top:2px solid var(--c-text)!important;background:var(--c-surface)!important}
.rph-nav-bar .rph-nav-tab{border-radius:4px;border:1.5px solid transparent}
.rph-nav-bar .rph-nav-tab.is-current{border-color:var(--c-text);box-shadow:2px 2px 0 var(--c-text)}
@media(min-width:768px){${LAYOUT_COVER}{height:290px!important}${LAYOUT_GRID}{gap:28px!important}}
`,
    win98: `
${LAYOUT_GRID}{gap:10px!important}
${LAYOUT_CARD}{aspect-ratio:3/4!important;padding:3px!important;border:3px outset var(--c-border-strong)!important;border-radius:0!important;--layout-card-shadow:2px 2px 0 rgb(var(--gray-900)/.2)}
${LAYOUT_INFO}{top:3px!important;bottom:auto!important;left:3px!important;right:3px!important;padding:6px 8px!important;border:0;background:var(--c-accent-soft)}
${LAYOUT_INFO}>h3{font-size:.875rem!important;font-weight:700;color:var(--c-text)!important}
${LAYOUT_INFO} span{font-size:8px!important;padding:1px 3px!important}
${LAYOUT_CARD} .character-card-actions{top:auto!important;bottom:8px;right:8px!important;flex-direction:row!important;gap:3px!important}
${LAYOUT_CARD} .character-card-actions>button{border:2px outset var(--c-border-strong);border-radius:0;background:var(--c-raised);box-shadow:none}
${LAYOUT_CARD}>div[class*=top-3][class*=left-3],${LAYOUT_COVER}>div[class*=top-4][class*=left-4]{top:72px!important;left:8px!important}
.msg-bubble-glass{border:2px inset var(--c-border-strong)!important;border-radius:0!important;background:var(--c-surface);box-shadow:none!important}
.msg-bubble--self{background:var(--c-accent-soft)}
.msg-name-tag{border:2px outset var(--c-border-strong);border-radius:0;padding:3px 8px;background:var(--c-accent-soft);color:var(--c-text);box-shadow:none}
.msg-avatar{border-radius:0!important;outline:2px outset var(--c-border-strong)}
.input-island{border:3px outset var(--c-border-strong)!important;border-radius:0!important;padding:5px!important;box-shadow:none;background:var(--c-raised)}
.island-input{border:2px inset var(--c-border-strong);border-radius:0;background:var(--c-field);padding:8px}
.island-toolbar{padding:5px 0 0;gap:4px}
.island-button,.island-send{border:2px outset var(--c-border-strong);border-radius:0;box-shadow:none}
.rph-nav-bar{gap:3px;border-top:3px outset var(--c-border-strong)!important;background:var(--c-raised)!important}
.rph-nav-bar .rph-nav-tab{border:2px outset var(--c-border-strong);border-radius:0}
.rph-nav-bar .rph-nav-tab.is-current{border-style:inset;background:var(--c-accent-soft)}
@media(min-width:768px){${LAYOUT_COVER}{height:260px!important}}
`,
    editorial: `
${LAYOUT_GRID}{grid-template-columns:1fr!important;gap:24px!important}
${LAYOUT_CARD}{display:grid!important;grid-template-columns:98px minmax(0,1fr);gap:16px;align-items:center;min-height:186px;aspect-ratio:auto!important;border:0!important;border-bottom:1px solid var(--c-border-strong)!important;border-radius:0!important;padding-bottom:16px!important;background:transparent!important;--layout-card-shadow:0 0 transparent}
${LAYOUT_CARD}>img{position:static!important;width:98px!important;height:166px!important}
${LAYOUT_CARD}>div[class*=bg-gradient],${LAYOUT_COVER}>div[class*=bg-gradient]{display:none}
${LAYOUT_INFO}{position:static!important;min-width:0;border:0;background:transparent;padding:0 0 34px!important}
${LAYOUT_INFO}>h3{font-size:1.15rem!important;font-family:Georgia,"Songti SC",SimSun,serif;letter-spacing:.04em}
${LAYOUT_INFO}>h3::before{content:counter(layout-card,decimal-leading-zero);display:block;font-family:ui-monospace,monospace;font-size:.65rem;font-weight:400;color:var(--c-text-3);margin-bottom:8px}
${LAYOUT_INFO} span{border:0!important;background:transparent!important;padding:0 6px 0 0!important}
${LAYOUT_CARD} .character-card-actions{top:auto!important;bottom:20px;right:0!important;flex-direction:row!important}
${LAYOUT_CARD} .character-card-actions>button{border:0;border-radius:0;box-shadow:none;background:transparent}
.msg-bubble-glass{border:0!important;border-top:1px solid var(--c-border-strong)!important;border-radius:0!important;box-shadow:none!important;background:var(--glass-bg-strong)}
.msg-bubble--self{border-top-color:var(--c-accent-edge)!important;background:var(--c-accent-soft)}
.msg-name-tag{border:0;border-radius:0;padding:2px 5px;background:var(--glass-bg-strong);color:var(--c-text);box-shadow:none;font-family:Georgia,"Songti SC",SimSun,serif;letter-spacing:.08em}
.msg-avatar{border-radius:0!important;box-shadow:none}
.chat-view-root .markdown-body{font-family:Georgia,"Songti SC",SimSun,serif;line-height:1.9}
.input-island{border:0!important;border-top:1px solid var(--c-text)!important;border-bottom:1px solid var(--c-border-strong)!important;border-radius:0!important;padding:6px 0!important;box-shadow:none;background:var(--c-surface)}
.island-input{padding:10px 4px 6px}
.island-toolbar{padding:4px 0 0;border-top:1px solid var(--c-border-soft)}
.island-button,.island-send{border-radius:0}
.rph-nav-bar{gap:10px;border-top:1px solid var(--c-border-strong)!important;background:var(--c-surface)!important}
.rph-nav-bar .rph-nav-tab{border-radius:0;border-bottom:2px solid transparent}
.rph-nav-bar .rph-nav-tab.is-current{background:transparent;border-bottom-color:var(--c-accent-text)}
@media(min-width:768px){
  ${LAYOUT_GRID}{grid-template-columns:repeat(2,minmax(0,1fr))!important;gap:32px!important}
  ${LAYOUT_CARD}{display:block!important}
  ${LAYOUT_COVER}{display:grid;grid-template-columns:132px minmax(0,1fr);gap:24px;align-items:center;height:200px!important}
  ${LAYOUT_COVER}>img{height:200px;width:132px}
  ${LAYOUT_INFO}{padding-bottom:40px!important}
  ${LAYOUT_CARD} .character-card-actions{bottom:4px}
}
`
};

// 非经典布局使用官方网格；离开角色管理或恢复经典时还原进入前的排列。
let layoutGridPrevious = null;
function syncLayoutView() {
    if (ctx.app.get('characterGridView') === undefined) return;
    const useGrid = ctx.app.get('currentView') === 'characters' && !!setting('layout');
    if (useGrid && layoutGridPrevious === null) {
        layoutGridPrevious = !!ctx.app.get('characterGridView');
        ctx.app.set('characterGridView', true);
    } else if (!useGrid && layoutGridPrevious !== null) {
        ctx.app.set('characterGridView', layoutGridPrevious);
        layoutGridPrevious = null;
    }
}
function layoutCss(id) {
    return LAYOUT_CSS[id] ? LAYOUT_BASE + LAYOUT_CSS[id] + `@media(min-width:768px){${LAYOUT_CARD}{aspect-ratio:auto!important}}` : '';
}
const LAYOUT_PICKER_CSS = `.rph-layout-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(6rem,1fr));gap:.5rem;max-width:40rem}.rph-layout-card{padding:.4rem;border:1px solid var(--c-border);border-radius:.6rem;background:var(--c-surface);color:var(--c-text);cursor:pointer;text-align:left}.rph-layout-card[aria-pressed="true"]{border-color:rgb(var(--primary-500));box-shadow:var(--ring)}.rph-layout-preview{display:grid;grid-template-columns:1fr 2fr;gap:3px;height:2.7rem;margin-bottom:.35rem;padding:4px;background:var(--c-canvas);border-radius:4px}.rph-layout-preview i{background:rgb(var(--primary-500)/.25);border:1px solid rgb(var(--primary-500)/.5);border-radius:var(--preview-radius,4px)}.rph-layout-preview i+ i{margin:6px 0 0}.rph-layout-card[data-layout="ios"] .rph-layout-preview,.rph-layout-card[data-layout="galgame"] .rph-layout-preview{grid-template-columns:1fr;grid-template-rows:1fr 1fr}.rph-layout-card[data-layout="ios"] .rph-layout-preview i+ i,.rph-layout-card[data-layout="galgame"] .rph-layout-preview i+ i{margin:0 0 0 30%}.rph-layout-card[data-layout="xbox"] .rph-layout-preview,.rph-layout-card[data-layout="cyber"] .rph-layout-preview,.rph-layout-card[data-layout="win98"] .rph-layout-preview{grid-template-columns:1fr 1fr}.rph-layout-card[data-layout="xbox"]{--preview-radius:1px}.rph-layout-card[data-layout="ios"]{--preview-radius:12px}.rph-layout-card[data-layout="comic"]{--preview-radius:0}.rph-layout-card[data-layout="comic"] i{border:2px solid var(--c-text)}.rph-layout-card[data-layout="win98"]{--preview-radius:0}.rph-layout-card[data-layout="editorial"] i{background:transparent;border-width:0 0 1px}.rph-layout-card[data-layout="cyber"] i{border-radius:0 8px}.rph-layout-card[data-layout="galgame"] i{border-radius:10px 2px}.rph-layout-card[data-layout="ink"] i{border-radius:1px;box-shadow:2px 2px rgb(var(--primary-500)/.2)}.rph-layout-card[data-layout="aero"] i{border-color:#fff;box-shadow:0 2px 5px #6799b966}.rph-reading-controls{display:grid;gap:.75rem;max-width:24rem;margin:1rem 0}.rph-reading-controls label{display:grid;gap:.25rem;color:var(--c-text-2);font-size:.8125rem}.rph-card-night{display:flex;align-items:center;justify-content:space-between;gap:.5rem;padding:.5rem;color:var(--c-text-2);font-size:.8125rem}.rph-card-night select,.rph-reading-controls select{padding:.4rem;border:1px solid var(--c-border);border-radius:.4rem;background:var(--c-surface);color:var(--c-text)}`;
