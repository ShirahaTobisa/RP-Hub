import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { startHarness, initializeFixture, chromium, chrome, defaultUpstream, root } from './sync-195.helpers.mjs';
await mkdir(root + '/evidence/b-group', { recursive: true });
const harness = await startHarness({ upstream: defaultUpstream });
const browser = await chromium.launch({ executablePath: chrome, headless: true });
const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
const layoutsArg = process.argv.indexOf('--layouts');
const outputDir = layoutsArg < 0 ? null : path.resolve(process.argv[layoutsArg + 1] || 'D:/tools/codex/tmp/rph-round3-layouts');
if (outputDir) await mkdir(path.join(outputDir, 'raw'), { recursive: true });
const errors = [];
page.on('pageerror', error => errors.push(error.message));
const view = name => page.evaluate(target => { const app = document.querySelector('#app').__vue_app__; (app._instance || app._container._vnode.component).proxy.currentView = target; }, name);
try {
    await page.route('**/v1/**', route => route.fulfill({ json: { data: [] } }));
    await page.goto(harness.url + '/seed.html');
    await initializeFixture(page);
    await page.evaluate(async base => {
        localStorage.setItem('roleplay_hub_update_id', '9999999990');
        localStorage.setItem('rp_hub_workshop_modules_v1', JSON.stringify(['skins', 'navigation'].map(name => ({ url: base + '/DB/modules/' + name + '.js', enabled: true }))));
        const colors = [['#d98f86','#edc8a6'], ['#669899','#d5c78e'], ['#776f9f','#d3a8b7'], ['#7796bf','#ebc7aa'], ['#a38c65','#e0c793'], ['#8c9b87','#d9a994']];
        const chars = ['feature-a', 'feature-b', 'feature-c', 'feature-d', 'feature-e', 'feature-f'].map((uuid, i) => {
            const [sky, sun] = colors[i];
            const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="600" viewBox="0 0 400 600"><rect width="400" height="600" fill="${sky}"/><circle cx="290" cy="125" r="70" fill="${sun}"/><path d="M0 410L110 260 210 395 300 290 400 420V600H0Z" fill="#405b68"/><path d="M0 470Q150 380 400 480V600H0Z" fill="#283c4d"/><circle cx="150" cy="330" r="36" fill="#192d3c"/><path d="M90 520Q92 372 150 373T210 520Z" fill="#192d3c"/></svg>`;
            return { uuid, name: ['林间旅人','海边来信','山城旧梦','雨夜书店','远方灯塔','晨光花园'][i], avatar: 'data:image/svg+xml;base64,' + btoa(svg), description: '一段等待展开的旅程。', first_mes: '晚风吹过街角，我在这里等你。今天想从哪里开始？', worldInfo: [], regexScripts: [], uiTemplates: [] };
        });
        const user = { uuid: 'fixture-user', name: '测试用户', person: 'second' };
        const db = await fixture.db();
        await fixture.write(db, [
            ['rp_hub_character_index', { order: chars.map(c => c.uuid) }], ...chars.map(c => ['rp_hub_character_' + c.uuid, c]),
            ...chars.map(c => ['rp_hub_chat_' + c.uuid, [
                { id: 'greeting', role: 'assistant', name: c.name, content: c.first_mes },
                { id: 'fixture-user-message', role: 'user', name: '测试用户', content: '我们沿着河边走走吧，听说傍晚能看到很好看的天空。' },
                { id: 'fixture-reply', role: 'assistant', name: c.name, content: '好啊，我带了热茶。等天色暗下来，我们再慢慢走回去。' }
            ]]),
            ['rp_hub_settings', { autoFetchModels: false, apiUrl: base + '/v1', apiKey: 'key', model: 'model', stream: false }],
            ['rp_hub_global_worldinfo', []], ['rp_hub_worldinfo', []], ['rp_hub_global_regex', []], ['rp_hub_regex', []],
            ['rp_hub_user', user], ['rp_hub_user_profiles', [user]], ['rp_hub_active_profile_id', user.uuid], ['rp_hub_last_active_char', 0]
        ]); db.close();
    }, harness.url);
    await page.goto(harness.url, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.rph-nav-bar', { timeout: 45000 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.rph-nav-bar', { state: 'attached', timeout: 45000 });
    await page.waitForFunction(() => { const splash = document.querySelector('.entry-transition'); return !splash || Number(getComputedStyle(splash).opacity) < .01; });
    await view('settings');
    await page.waitForSelector('.rph-layout-card');
    const ids = ['classic','ios','xbox','aero','ink','cyber','galgame','comic','win98','editorial'];
    const labels = ['原版经典','苹果','Xbox','轻氧玻璃','水墨古卷','赛博终端','恋语物语','二次元漫画','复古桌面','极简书刊'];
    assert.deepEqual(await page.locator('.rph-layout-card').evaluateAll(nodes => nodes.map(n => n.dataset.layout)), ids);
    const composePage = outputDir ? await browser.newPage() : null;
    const shots = [];
    const devices = outputDir ? [['phone', 390, 844], ['desktop', 1280, 800]] : [['phone', 390, 844]];
    const settle = async () => {
        await page.evaluate(async () => { await Promise.all([...document.images].map(img => img.decode().catch(() => {}))); });
        await page.locator('.toast-item:visible').first().waitFor({ state: 'hidden', timeout: 15000 });
        await page.waitForTimeout(300);
    };
    const checkWidth = async () => {
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'document horizontal overflow');
        for (const locator of [page.locator('.rph-nav-bar'), page.locator('.island-send')]) {
            if (await locator.isVisible()) {
                const box = await locator.boundingBox();
                assert.ok(box && box.x >= -1 && box.x + box.width <= page.viewportSize().width + 1, JSON.stringify(box));
            }
        }
    };
    for (const id of ids) {
        for (const [device, width, height] of devices) {
            await page.setViewportSize({ width, height });
            for (const theme of ['light', 'dark']) {
                await view('settings');
                await page.waitForSelector(`[data-layout="${id}"]`);
                await page.evaluate(t => document.documentElement.dataset.appTheme = t, theme);
                await page.locator(`[data-layout="${id}"]`).click();
                assert.equal(await page.locator(`[data-layout="${id}"]`).getAttribute('aria-pressed'), 'true');
                assert.equal(await page.locator('.rph-nav-bar').isVisible(), device === 'phone');
                await view('characters');
                if (id === 'classic' && device === 'desktop') await page.getByRole('button', { name: '切换为网格布局' }).click();
                if (id === 'classic' && device === 'phone') await page.waitForSelector('.character-deck:visible');
                else await page.waitForSelector('.grid > .char-grid-item:visible');
                if (id === 'ios') assert.equal(await page.locator('.grid:has(> .char-grid-item)').evaluate(n => getComputedStyle(n).gridTemplateColumns.split(' ').length), device === 'phone' ? 1 : 2);
                await settle(); await checkWidth();
                let characters;
                if (outputDir) characters = await page.screenshot({ path: path.join(outputDir, 'raw', `${id}-${theme}-${device}-characters.png`) });
                if (id === 'classic' && device === 'desktop') await page.getByRole('button', { name: '切换为叠卡布局' }).click();
                await view('chat');
                await page.waitForSelector('.island-send:visible');
                await settle(); await checkWidth();
                if (outputDir) {
                    const chat = await page.screenshot({ path: path.join(outputDir, 'raw', `${id}-${theme}-${device}-chat.png`) });
                    const name = `${id}-${theme}-${device}.png`;
                    await composePage.setViewportSize({ width: width * 2, height: height + 48 });
                    await composePage.setContent(`<style>body{margin:0;background:#20232a;color:white;font:20px sans-serif} header{height:48px;display:flex;align-items:center;padding:0 16px}main{display:flex}img{width:${width}px;height:${height}px}</style><header>${labels[ids.indexOf(id)]} · ${theme === 'light' ? '日间' : '夜间'} · ${device === 'phone' ? '手机' : '电脑'} ${width}×${height}</header><main><img src="data:image/png;base64,${characters.toString('base64')}"><img src="data:image/png;base64,${chat.toString('base64')}"></main>`);
                    await composePage.screenshot({ path: path.join(outputDir, name) });
                    shots.push({ id, theme, device, name });
                    console.log('LAYOUT', path.join(outputDir, name));
                }
            }
        }
    }
    if (outputDir) {
        const grid = items => `<div class="grid">${items.map(s => `<figure><figcaption>${labels[ids.indexOf(s.id)]} · ${s.theme === 'light' ? '日间' : '夜间'} · ${s.device === 'phone' ? '手机' : '电脑'}</figcaption><img src="${s.name}"></figure>`).join('')}</div>`;
        const style = `<style>body{margin:0;padding:20px;background:#222;color:#fff;font:18px sans-serif}.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}figure{margin:0;background:#333}figcaption{padding:8px}img{width:100%;display:block}</style>`;
        await writeFile(path.join(outputDir, 'index.html'), `<!doctype html><meta charset="utf-8"><title>布局截图</title>${style}${grid(shots)}`);
        for (const [device] of devices) for (const theme of ['light', 'dark']) {
            const items = shots.filter(s => s.device === device && s.theme === theme);
            const images = await Promise.all(items.map(async s => ({ ...s, name: 'data:image/png;base64,' + (await readFile(path.join(outputDir, s.name))).toString('base64') })));
            await composePage.setViewportSize({ width: 1800, height: 800 });
            await composePage.setContent(`<!doctype html><meta charset="utf-8">${style}${grid(images)}`);
            await composePage.screenshot({ path: path.join(outputDir, `overview-${device}-${theme}.png`), fullPage: true });
        }
        await composePage.close();
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(base => {
        localStorage.setItem('rp_hub_workshop_modules_v1', JSON.stringify(['skins', 'navigation', 'reading-tools', 'story-director'].map(name => ({ url: base + '/DB/modules/' + name + '.js', enabled: true }))));
    }, harness.url);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.rph-nav-bar', { state: 'attached', timeout: 45000 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.rph-nav-bar', { state: 'attached', timeout: 45000 });
    await page.waitForFunction(() => { const splash = document.querySelector('.entry-transition'); return !splash || Number(getComputedStyle(splash).opacity) < .01; });
    await view('settings');
    await page.locator('.rph-skin-card[data-skin="akane"]').click();
    const skinColor = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--primary-500'));
    await page.locator('[data-layout="xbox"]').click();
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--primary-500')), skinColor);
    await page.locator('.rph-skin-card[data-skin=""]').click();
    await page.locator('[data-layout="ios"]').click();
    await view('characters');
    await page.waitForSelector('.grid > .char-grid-item');
    assert.equal(await page.locator('.grid:has(> .char-grid-item)').evaluate(n => getComputedStyle(n).gridTemplateColumns.split(' ').length), 1);
    await page.screenshot({ path: root + '/evidence/b-group/skins-layout-ios-phone.png' });
    await view('settings');
    await page.locator('[data-layout="galgame"]').click();
    await view('characters');
    await page.waitForSelector('.grid > .char-grid-item');
    assert.ok(await page.locator('.grid > .char-grid-item > img').first().evaluate(n => n.getBoundingClientRect().height) >= 200);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.screenshot({ path: root + '/evidence/b-group/skins-layout-galgame-desktop.png' });
    await page.setViewportSize({ width: 390, height: 844 });
    await view('settings');
    await page.locator('.rph-skin-card[data-skin="custom"]').click();
    await view('chat'); await view('settings');
    await page.waitForSelector('.rph-skin-card[data-skin="custom"]');
    assert.equal(await page.locator('.rph-skin-card[data-skin="custom"]').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('[data-rph-workshop-attach="skins"] input[type=color]').count(), 1);
    await page.locator('[data-layout="comic"]').click();
    assert.equal(await page.locator('[data-layout="comic"]').getAttribute('aria-pressed'), 'true');
    // 字号、字体、缩放用的是 RPH 自己的下拉框：点开，再点里面那一项。
    const choose = async (key, label) => {
        await page.locator(`[data-reading="${key}"] + div button`).click();
        await page.getByRole('option', { name: label }).click();
    };
    await choose('size', '21px');
    await choose('font', '宋体');
    await choose('scale', '110%');
    await page.screenshot({ path: root + '/evidence/b-group/skins-features-phone.png' });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.screenshot({ path: root + '/evidence/b-group/skins-features-desktop.png' });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.rph-nav-bar', { state: 'attached', timeout: 45000 });
    await page.waitForFunction(() => { const splash = document.querySelector('.entry-transition'); return !splash || Number(getComputedStyle(splash).opacity) < .01; });
    await view('settings'); await page.waitForSelector('.rph-layout-card');
    assert.equal(await page.locator('[data-layout="comic"]').getAttribute('aria-pressed'), 'true');
    for (const [key, value] of [['size','21'], ['font','serif'], ['scale','110']]) assert.equal(await page.locator(`[data-reading="${key}"]`).inputValue(), value);
    assert.match(await page.evaluate(() => localStorage.getItem('rph_mod_skins::early-style')), /font-size:21px!important/);
    await page.setViewportSize({ width: 390, height: 844 });
    await choose('scale', '120%');
    await view('chat');
    await page.getByRole('button', { name: '快捷面板' }).click();
    const quick = page.locator('#chat-quick-panel');
    await quick.waitFor();
    const withinScreen = async locator => { const box = await locator.boundingBox(); assert.ok(box && box.x >= -1 && box.x + box.width <= 391 && box.y >= -1 && box.y + box.height <= 845, JSON.stringify(box)); };
    await page.waitForTimeout(350); // 等快捷面板的入场动画完成。
    await withinScreen(quick);
    await withinScreen(page.locator('.rph-nav-bar'));
    await withinScreen(page.locator('.island-send'));
    await page.screenshot({ path: root + '/evidence/b-group/skins-scale-quick-phone.png' });
    await page.getByRole('button', { name: '关闭快捷面板' }).click();
    for (const [button, title] of [['搜索与收藏', '搜索与收藏'], ['场景与导演', '场景与导演']]) {
        await page.getByRole('button', { name: '插件', exact: true }).click();
        await withinScreen(page.locator('.rph-composer-menu'));
        await page.getByRole('button', { name: button }).click();
        const dialog = page.getByRole('dialog', { name: title });
        await dialog.waitFor(); await page.waitForTimeout(350); await withinScreen(dialog);
        await page.screenshot({ path: root + '/evidence/b-group/skins-scale-' + (title === '搜索与收藏' ? 'reading' : 'director') + '-phone.png' });
        await dialog.getByRole('button', { name: '关闭' }).click();
        await dialog.waitFor({ state: 'hidden' });
    }
    await view('settings');
    await choose('scale', '跟随官方');
    await view('chat');
    await page.evaluate(() => {
        document.documentElement.dataset.appTheme = 'dark';
        const chat = document.querySelector('.chat-view-root');
        const fixture = document.createElement('div'); fixture.className = 'msg-bubble-glass'; fixture.dataset.chatIndex = '999';
        fixture.innerHTML = `<div class="markdown-body"><div id="white-card" style="background:white;color:black"><span>白卡</span><img id="card-image" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="></div><div id="gradient-card" style="background:#fff linear-gradient(120deg,#fff,#eee);color:#111">渐变白卡</div><div id="dark-card" style="background:rgb(20,20,20);color:white">黑卡<span id="dark-chip" style="background:white;color:black">白标签</span></div><div id="photo-card" style="background:white url(data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==);color:black">图片背景</div><iframe id="opaque-frame" sandbox srcdoc="<body>外部卡</body>"></iframe><iframe id="card-frame" srcdoc="<body style='background:white;color:black'><p>iframe</p><img id='frame-image' src='data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='></body>"></iframe></div>`;
        chat.appendChild(fixture);
    });
    await page.waitForFunction(() => document.querySelector('#white-card').style.getPropertyPriority('background-color') === 'important' && document.querySelector('#card-frame')?.contentDocument?.body?.style.getPropertyPriority('background-color') === 'important');
    // 内联样式会先变，等浏览器完成主题过渡后再核对最终颜色。
    await page.waitForFunction(() => ['#white-card', '#gradient-card'].every(selector =>
        getComputedStyle(document.querySelector(selector)).backgroundColor === 'rgb(37, 40, 49)'));
    assert.equal(await page.locator('#white-card').evaluate(n => getComputedStyle(n).backgroundColor), 'rgb(37, 40, 49)');
    assert.equal(await page.locator('#dark-card').evaluate(n => getComputedStyle(n).backgroundColor), 'rgb(20, 20, 20)');
    assert.equal(await page.locator('#dark-chip').evaluate(n => [n.style.backgroundColor, n.style.color].join('|')), 'white|black');
    assert.equal(await page.locator('#gradient-card').evaluate(n => [getComputedStyle(n).backgroundColor, getComputedStyle(n).color].join('|')), 'rgb(37, 40, 49)|rgb(232, 233, 237)');
    assert.ok((await page.locator('#gradient-card').evaluate(n => getComputedStyle(n).backgroundImage)).includes('rgb(37, 40, 49)'));
    assert.equal(await page.locator('#photo-card').evaluate(n => [n.style.backgroundColor, n.style.color].join('|')), 'white|black');
    assert.equal(await page.locator('#card-image').evaluate(n => [n.getAttribute('style'), getComputedStyle(n).filter, getComputedStyle(n.parentElement).filter].join('|')), '|none|none');
    assert.equal(await page.locator('#card-frame').evaluate(n => [getComputedStyle(n).filter, n.contentDocument.querySelector('img').getAttribute('style')].join('|')), 'none|');
    assert.equal(await page.locator('#opaque-frame').evaluate(n => n.contentDocument), null);
    await page.waitForTimeout(500); // 等 iframe 加载及已有楼层的节流更新结束。
    await page.evaluate(() => {
        window.oldStyleReads = 0;
        window.originalComputedStyle = window.getComputedStyle;
        window.getComputedStyle = function(node, ...args) {
            if (node.closest?.('#white-card')) window.oldStyleReads++;
            return window.originalComputedStyle.call(window, node, ...args);
        };
        const row = document.createElement('div'); row.dataset.chatIndex = '1000';
        row.innerHTML = '<div class="markdown-body"><div id="new-card" style="background:white;color:black">新卡</div></div>';
        document.querySelector('.chat-view-root').appendChild(row);
    });
    await page.waitForFunction(() => document.querySelector('#new-card')?.style.backgroundColor === 'rgb(37, 40, 49)');
    assert.equal(await page.evaluate(() => window.oldStyleReads), 0);
    await page.evaluate(() => { window.getComputedStyle = window.originalComputedStyle; });
    assert.equal(await page.locator('.chat-view-root .markdown-body').last().evaluate(n => getComputedStyle(n).fontSize), '21px');
    await page.getByRole('button', { name: '快捷面板' }).click();
    await page.locator('#white-card').evaluate(node => { node.style.transition = 'background-color .2s, color .2s'; });
    for (const mode of ['on', 'auto']) {
        await page.locator(`[data-card-night="${mode}"]`).click();
        await page.waitForFunction(() => {
            const node = document.querySelector('#white-card');
            return node.style.backgroundColor === 'rgb(37, 40, 49)' && getComputedStyle(node).backgroundColor === 'rgb(37, 40, 49)';
        });
        assert.deepEqual(await page.locator('#white-card').evaluate(node => node.style.transitionProperty.split(',').map(value => value.trim())), ['background-color', 'color']);
        assert.equal(await page.locator('#white-card').evaluate(node => node.style.getPropertyPriority('transition-property')), '');
    }
    await page.locator('[data-card-night="off"]').click();
    assert.equal(await page.locator('#white-card').evaluate(n => n.style.backgroundColor), 'white');
    assert.match(await page.locator('#gradient-card').evaluate(n => n.style.backgroundImage), /rgb\(255, 255, 255\)/);
    assert.equal(await page.locator('#card-frame').evaluate(n => n.contentDocument.body.style.backgroundColor), 'white');
    const storedModes = () => page.evaluate(() => JSON.parse(localStorage.getItem('rph_mod_skins::card-night')));
    assert.equal((await storedModes())['feature-a'], 'off');
    await page.evaluate(() => { const app = document.querySelector('#app').__vue_app__; (app._instance || app._container._vnode.component).proxy.currentCharacterIndex = 1; });
    await page.waitForFunction(() => document.querySelector('[data-card-night].is-active')?.dataset.cardNight === 'auto');
    await page.locator('[data-card-night="on"]').click();
    assert.deepEqual(await storedModes(), { 'feature-a': 'off', 'feature-b': 'on' });
    await page.evaluate(() => document.documentElement.dataset.appTheme = 'light');
    await page.waitForFunction(() => document.querySelector('#white-card').style.backgroundColor === 'rgb(37, 40, 49)');
    await page.locator('[data-card-night="off"]').click();
    assert.equal(await page.locator('#white-card').evaluate(n => n.style.backgroundColor), 'white');
    assert.deepEqual(errors, []);
    console.log('PASS ten layouts, light/dark navigation, reading persistence and per-card night adaptation');
} finally { await browser.close(); await harness.close(); }
