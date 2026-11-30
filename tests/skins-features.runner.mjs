import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { startHarness, initializeFixture, chromium, chrome, defaultUpstream, root } from './sync-195.helpers.mjs';
await mkdir(root + '/evidence/b-group', { recursive: true });
const harness = await startHarness({ upstream: defaultUpstream });
const browser = await chromium.launch({ executablePath: chrome, headless: true });
const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
const errors = [];
page.on('pageerror', error => errors.push(error.message));
const view = name => page.evaluate(target => { const app = document.querySelector('#app').__vue_app__; (app._instance || app._container._vnode.component).proxy.currentView = target; }, name);
try {
    await page.route('**/v1/**', route => route.fulfill({ json: { data: [] } }));
    await page.goto(harness.url + '/seed.html');
    await initializeFixture(page);
    await page.evaluate(async base => {
        localStorage.setItem('roleplay_hub_update_id', '9999999990');
        localStorage.setItem('rp_hub_workshop_modules_v1', JSON.stringify(['skins', 'navigation', 'reading-tools', 'story-director'].map(name => ({ url: base + '/DB/modules/' + name + '.js', enabled: true }))));
        const chars = ['feature-a', 'feature-b'].map(uuid => ({ uuid, name: uuid, avatar: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', description: '', first_mes: '测试', worldInfo: [], regexScripts: [], uiTemplates: [] }));
        const user = { uuid: 'fixture-user', name: '测试用户', person: 'second' };
        const db = await fixture.db();
        await fixture.write(db, [
            ['rp_hub_character_index', { order: chars.map(c => c.uuid) }], ...chars.map(c => ['rp_hub_character_' + c.uuid, c]),
            ...chars.map(c => ['rp_hub_chat_' + c.uuid, [{ id: 'greeting', role: 'assistant', name: c.name, content: c.first_mes }]]),
            ['rp_hub_settings', { autoFetchModels: false, apiUrl: base + '/v1', apiKey: 'key', model: 'model', stream: false }],
            ['rp_hub_global_worldinfo', []], ['rp_hub_worldinfo', []], ['rp_hub_global_regex', []], ['rp_hub_regex', []],
            ['rp_hub_user', user], ['rp_hub_user_profiles', [user]], ['rp_hub_active_profile_id', user.uuid], ['rp_hub_last_active_char', 0]
        ]); db.close();
    }, harness.url);
    await page.goto(harness.url, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.rph-nav-bar', { timeout: 45000 });
    await view('settings');
    await page.waitForSelector('.rph-layout-card');
    const ids = ['classic','ios','xbox','aero','ink','cyber','galgame','comic','win98','editorial'];
    assert.deepEqual(await page.locator('.rph-layout-card').evaluateAll(nodes => nodes.map(n => n.dataset.layout)), ids);
    for (const theme of ['light', 'dark']) {
        await page.evaluate(t => document.documentElement.dataset.appTheme = t, theme);
        for (const id of ids) {
            await page.locator(`[data-layout="${id}"]`).click();
            assert.equal(await page.locator(`[data-layout="${id}"]`).getAttribute('aria-pressed'), 'true');
            assert.ok(await page.locator('.rph-nav-bar').isVisible());
            await view('characters');
            if (id === 'classic') await page.waitForSelector('.character-deck:visible');
            else await page.waitForSelector('.grid > .char-grid-item:visible');
            await view('settings');
            await page.waitForSelector('[data-layout="' + id + '"]');
            assert.equal(await page.locator('[data-layout="' + id + '"]').getAttribute('aria-pressed'), 'true');
        }
    }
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
    assert.equal(await page.locator('.grid > .char-grid-item > img').first().evaluate(n => getComputedStyle(n).height), '176px');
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
    await page.locator('[data-reading="size"]').selectOption('21');
    await page.locator('[data-reading="font"]').selectOption('serif');
    await page.locator('[data-reading="scale"]').selectOption('110');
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
    await page.locator('[data-reading="scale"]').selectOption('120');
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
    for (const [button, title] of [['搜索聊天', '阅读工具'], ['场景与导演', '场景与导演']]) {
        await page.getByRole('button', { name: button }).click();
        const dialog = page.getByRole('dialog', { name: title });
        await dialog.waitFor(); await page.waitForTimeout(350); await withinScreen(dialog);
        await page.screenshot({ path: root + '/evidence/b-group/skins-scale-' + (title === '阅读工具' ? 'reading' : 'director') + '-phone.png' });
        await dialog.getByRole('button', { name: '关闭' }).click();
        await dialog.waitFor({ state: 'hidden' });
    }
    await view('settings');
    await page.locator('[data-reading="scale"]').selectOption('');
    await view('chat');
    await page.evaluate(() => {
        document.documentElement.dataset.appTheme = 'dark';
        const chat = document.querySelector('.chat-view-root');
        const fixture = document.createElement('div'); fixture.className = 'msg-bubble-glass'; fixture.dataset.chatIndex = '999';
        fixture.innerHTML = `<div class="markdown-body"><div id="white-card" style="background:white;color:black"><span>白卡</span><img id="card-image" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="></div><div id="gradient-card" style="background:#fff linear-gradient(120deg,#fff,#eee);color:#111">渐变白卡</div><div id="dark-card" style="background:rgb(20,20,20);color:white">黑卡<span id="dark-chip" style="background:white;color:black">白标签</span></div><div id="photo-card" style="background:white url(data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==);color:black">图片背景</div><iframe id="opaque-frame" sandbox srcdoc="<body>外部卡</body>"></iframe><iframe id="card-frame" srcdoc="<body style='background:white;color:black'><p>iframe</p><img id='frame-image' src='data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='></body>"></iframe></div>`;
        chat.appendChild(fixture);
    });
    await page.waitForFunction(() => document.querySelector('#white-card').style.getPropertyPriority('background-color') === 'important' && document.querySelector('#card-frame')?.contentDocument?.body?.style.getPropertyPriority('background-color') === 'important');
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
        await page.locator('[data-card-night]').selectOption(mode);
        await page.waitForFunction(() => {
            const node = document.querySelector('#white-card');
            return node.style.backgroundColor === 'rgb(37, 40, 49)' && getComputedStyle(node).backgroundColor === 'rgb(37, 40, 49)';
        });
        assert.deepEqual(await page.locator('#white-card').evaluate(node => node.style.transitionProperty.split(',').map(value => value.trim())), ['background-color', 'color']);
        assert.equal(await page.locator('#white-card').evaluate(node => node.style.getPropertyPriority('transition-property')), '');
    }
    await page.locator('[data-card-night]').selectOption('off');
    assert.equal(await page.locator('#white-card').evaluate(n => n.style.backgroundColor), 'white');
    assert.match(await page.locator('#gradient-card').evaluate(n => n.style.backgroundImage), /rgb\(255, 255, 255\)/);
    assert.equal(await page.locator('#card-frame').evaluate(n => n.contentDocument.body.style.backgroundColor), 'white');
    const storedModes = () => page.evaluate(() => JSON.parse(localStorage.getItem('rph_mod_skins::card-night')));
    assert.equal((await storedModes())['feature-a'], 'off');
    await page.evaluate(() => { const app = document.querySelector('#app').__vue_app__; (app._instance || app._container._vnode.component).proxy.currentCharacterIndex = 1; });
    await page.waitForFunction(() => document.querySelector('[data-card-night]')?.value === 'auto');
    await page.locator('[data-card-night]').selectOption('on');
    assert.deepEqual(await storedModes(), { 'feature-a': 'off', 'feature-b': 'on' });
    await page.evaluate(() => document.documentElement.dataset.appTheme = 'light');
    await page.waitForFunction(() => document.querySelector('#white-card').style.backgroundColor === 'rgb(37, 40, 49)');
    await page.locator('[data-card-night]').selectOption('off');
    assert.equal(await page.locator('#white-card').evaluate(n => n.style.backgroundColor), 'white');
    assert.deepEqual(errors, []);
    console.log('PASS ten layouts, light/dark navigation, reading persistence and per-card night adaptation');
} finally { await browser.close(); await harness.close(); }
