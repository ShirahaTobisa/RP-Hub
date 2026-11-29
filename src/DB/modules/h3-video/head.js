// H3 视频：把聊天里的一段内容做成短视频（15 秒、30 秒，或分段接成更长的），成片存在站点自己的云端。
// 页面做不了的事由测试版外壳的 /__h3 接口做（src/server/videos/）：调视频服务、把成片存进 R2。
// 改编自 houssetkrier-collab/rp（CC BY-NC 4.0）的 page/h3-video.js 和 page/adapter/rp-hub-v2.js，上游提交 8969028e。
// 这个目录里 head.js、tail.js 是我们写的；upstream.js 由 scripts/h3-video/port.mjs 从上游文件加补丁生成，要改它就改补丁再重新生成。
RPHubSDK.register({
    id: 'h3-video',
    name: 'H3 视频',
    version: '1.0.0',
    requiresApi: 11,
    async init(ctx) {
        // upstream.js 开头那几个读取函数（照搬上游适配器）读页面数据用的名字。
        const get = (name) => ctx.app.get(name);
        // 发给 AI 接口的请求内容要和上游一字不差，所以不往里加标记；这个插件发出的请求都走加载器的「自己的请求」，别的插件不会当成聊天请求去改。
        const fetch = (input, init) => ctx.requests.own(() => globalThis.fetch(input, init));
        // 任务号是视频服务给的一串字母数字，比不出先后：新的排前面要看下单时间。
        const validJobId = (id) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id);
        const newestFirst = (a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')) || String(b.id).localeCompare(String(a.id));

        // 上游把设置和记录直接写进 localStorage。这里换成插件自己的存储：随云同步走，卸载时清掉。
        // 大的几样（视频记录、分段提示词草稿、角色形象）放 ctx.data，启动时读进内存，之后照常同步读、后台写。
        const bigValues = new Map(await Promise.all(
            ['rph-h3-jobs-v2', 'rph-h3-script-drafts-v1', 'rp_hub_h3_visual_profiles_v1', 'rph-h3-subject-bible-v1']
                .map(async (key) => [key, await ctx.data.get(key).catch(() => null)])
        ));
        const store = {
            getItem: (key) => (bigValues.has(key) ? bigValues.get(key) ?? null : ctx.storage.get(key)),
            setItem(key, value) {
                if (!bigValues.has(key)) return ctx.storage.set(key, value);
                if (bigValues.get(key) === value) return;
                bigValues.set(key, value);
                ctx.data.set(key, value).catch((error) => ctx.log('保存失败', key, error));
            },
            removeItem(key) {
                if (!bigValues.has(key)) return ctx.storage.remove(key);
                if (bigValues.get(key) == null) return;
                bigValues.set(key, null);
                ctx.data.remove(key).catch((error) => ctx.log('保存失败', key, error));
            }
        };

        // 上游适配器里「打开预设管理」用到的页面状态：关导航、切换页面。
        const state = {
            closeNavigation: () => get('closeNavigation')?.(),
            currentView: { get value() { return get('currentView'); }, set value(view) { ctx.app.set('currentView', view); } }
        };

        // 上游页面要的两个接口：「H3 视频分镜」预设的开关（h3Preset，定义在 upstream.js 开头，照搬上游适配器），和读角色、聊天、世界书、预设。
        const RPHubExternal = {
            get h3Preset() { return h3Preset; },
            h3Context: {
                character: () => readCharacterProfile(),
                user: () => readUserProfile(),
                scene: (index) => readScene(index),
                history: (anchor, limit, before) => readHistory(anchor, limit, before),
                worldInfo: (text) => readWorldInfo(text),
                presets: () => readEnabledPresets(),
                presetList: (fallbackName) => readPresetList(fallbackName),
                // 接口地址交给官方的规则补全（各家的写法不一样），上游自己只会补 /v1。
                chatSettings() {
                    const live = readLiveChatSettings();
                    const endpoint = live?.apiUrl && globalThis.RPHubApiUtils?.buildApiEndpoint?.(live.apiUrl, 'chat/completions');
                    return endpoint ? { ...live, apiUrl: endpoint } : live;
                }
            }
        };

        // 导航里的入口；有视频在生成时把数量写在名字后面。
        const h3 = {};
        const nav = ctx.ui.addNavEntry({
            label: 'H3 视频',
            iconPaths: ['M5.5 5h13A2.5 2.5 0 0121 7.5v9a2.5 2.5 0 01-2.5 2.5h-13A2.5 2.5 0 013 16.5v-9A2.5 2.5 0 015.5 5z', 'M10 9.5l5 2.5-5 2.5v-5z'],
            onClick: () => h3.open('compose')
        });
        h3.setBadge = (running) => nav.setLabel(running ? `H3 视频（${running}）` : 'H3 视频');

        // 图库的缩略图和原图靠「图片管理」的登录 Cookie，那个页面没开过就没有：用同步密码换一次。
        let galleryAccessRequest = null;
        function galleryAccess() {
            galleryAccessRequest ||= fetch('/image/api/auth-status', { headers: { 'x-rp-sync-password': localStorage.getItem('rp_hub_sync_password_v1') || '' } })
                .catch(() => { galleryAccessRequest = null; });
            return galleryAccessRequest;
        }

        // 抽屉在 Shadow DOM 里，用不了 RPH 的下拉组件和开关：下拉框照 RPH 的样子另画，勾选框用样式改成开关和圆角方框。
        const CONTROL_STYLES = `
            select { display: none !important; }
            .pick {
                position: relative; min-height: 40px; width: 100%; min-width: 0; padding: 8px 28px 8px 10px; text-align: left;
                border: 1px solid var(--line-strong); border-radius: 10px; background: var(--field); color: var(--text); font-size: 14px; font-weight: 400;
                overflow: hidden; text-overflow: ellipsis; white-space: nowrap; transition: border-color .15s ease, box-shadow .15s ease;
            }
            .pick::after {
                content: ""; position: absolute; right: 11px; top: 50%; width: 6px; height: 6px;
                border-right: 1.6px solid var(--muted); border-bottom: 1.6px solid var(--muted); transform: translateY(-70%) rotate(45deg);
            }
            .pick[aria-expanded="true"] { border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); }
            .ai-grid .pick { min-height: 34px; padding: 4px 26px 4px 8px; font-size: 12.5px; border-radius: 8px; }
            .pick[data-for="compile-model"], .pick[data-for="profile-variant"] { width: auto; max-width: 100%; min-height: 32px; padding: 4px 26px 4px 8px; font-size: 12.5px; }
            .pick-menu {
                position: absolute; z-index: 5; display: grid; padding: 4px; overflow-y: auto; overscroll-behavior: contain;
                border: 1px solid var(--line); border-radius: 12px; background: var(--surface); box-shadow: var(--shadow);
            }
            .pick-menu button {
                min-height: 34px; padding: 6px 10px; border: 0; border-radius: 8px; background: transparent;
                color: var(--text); font-size: 13px; text-align: left; white-space: nowrap;
            }
            .pick-menu button:hover, .pick-menu button:focus-visible { background: var(--surface-2); outline: none; }
            .pick-menu [aria-selected="true"] { background: var(--accent-soft); color: var(--accent); font-weight: 650; }
            .check-row input[type=checkbox] {
                appearance: none; -webkit-appearance: none; position: relative; flex: none; width: 34px; height: 20px; margin: 0;
                border-radius: 999px; background: var(--line-strong); cursor: pointer; transition: background .16s ease;
            }
            .check-row input[type=checkbox]::after {
                content: ""; position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; border-radius: 50%;
                background: #fff; box-shadow: 0 1px 3px rgba(0, 0, 0, .24); transition: transform .16s ease;
            }
            .check-row input[type=checkbox]:checked { background: var(--accent); }
            .check-row input[type=checkbox]:checked::after { transform: translateX(14px); }
            .dlg-item input[type=checkbox], .job input[type=checkbox] {
                appearance: none; -webkit-appearance: none; display: grid; place-items: center; flex: none; width: 18px; height: 18px; margin: 0;
                border: 1.5px solid var(--line-strong); border-radius: 6px; background: var(--field); cursor: pointer;
            }
            .dlg-item input[type=checkbox]:checked, .job input[type=checkbox]:checked { border-color: var(--accent); background: var(--accent); }
            .dlg-item input[type=checkbox]:checked::after, .job input[type=checkbox]:checked::after {
                content: ""; width: 9px; height: 5px; border-left: 2px solid #fff; border-bottom: 2px solid #fff; transform: translateY(-1px) rotate(-45deg);
            }
            input[type=checkbox]:disabled { opacity: .5; cursor: default; }
            .dlg-item .dlg-preview { font-weight: 400; }
            dialog.ask {
                inset: 0; margin: auto; width: min(320px, calc(100vw - 48px)); height: fit-content; max-height: none; padding: 18px;
                border: 1px solid var(--line); border-radius: 16px; gap: 10px;
            }
            dialog.ask[open] { display: grid; }
            dialog.ask h3 { font-size: 15.5px; }
            dialog.ask p { color: var(--text-2); font-size: 13px; }
            dialog.ask .row { justify-content: flex-end; margin-top: 4px; }
            dialog.ask .btn.primary { background: var(--error); color: #fff; }
            @media (max-width: 639px) {
                .pick { min-height: 44px; font-size: 16px; }
                .ai-grid .pick, .pick[data-for="compile-model"], .pick[data-for="profile-variant"] { min-height: 40px; font-size: 14px; }
                .pick-menu button { min-height: 40px; font-size: 14px; }
            }
        `;
        let closeMenu = null;

        function openMenu(select, button, drawer) {
            const reopen = closeMenu?.owner !== select;
            closeMenu?.();
            if (!reopen) return;
            const menu = document.createElement('div');
            menu.className = 'pick-menu';
            menu.setAttribute('role', 'listbox');
            for (const option of select.options) {
                const item = document.createElement('button');
                item.type = 'button';
                item.setAttribute('role', 'option');
                item.setAttribute('aria-selected', String(option.selected));
                item.textContent = option.textContent;
                item.addEventListener('click', () => {
                    closeMenu();
                    button.focus();
                    if (select.value === option.value) return;
                    select.value = option.value;
                    select.dispatchEvent(new Event('input', { bubbles: true }));
                    select.dispatchEvent(new Event('change', { bubbles: true }));
                });
                menu.append(item);
            }
            drawer.append(menu);
            // 菜单挂在抽屉上（抽屉是最上层，挂到别处会被盖住），放在按钮下面；下面放不下就放上面。
            const at = button.getBoundingClientRect();
            const box = drawer.getBoundingClientRect();
            const below = box.bottom - at.bottom;
            const above = at.top - box.top;
            const up = below < Math.min(menu.scrollHeight, 280) + 12 && above > below;
            menu.style.left = at.left - box.left - drawer.clientLeft + 'px';
            menu.style.minWidth = at.width + 'px';
            menu.style.maxWidth = box.right - at.left - 8 + 'px';
            menu.style.maxHeight = Math.max(120, Math.min(280, (up ? above : below) - 12)) + 'px';
            menu.style[up ? 'bottom' : 'top'] = (up ? box.bottom - at.top : at.bottom - box.top) - drawer.clientTop + 4 + 'px';
            button.setAttribute('aria-expanded', 'true');
            (menu.querySelector('[aria-selected="true"]') || menu.firstElementChild)?.focus();
            const outside = (event) => {
                const path = event.composedPath();
                if (!path.includes(menu) && !path.includes(button)) closeMenu();
            };
            const onKey = (event) => {
                if (event.key === 'Escape') {
                    event.preventDefault();
                    event.stopPropagation();
                    closeMenu();
                    button.focus();
                } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                    event.preventDefault();
                    const items = [...menu.children];
                    const next = items.indexOf(drawer.getRootNode().activeElement) + (event.key === 'ArrowDown' ? 1 : -1);
                    items[(next + items.length) % items.length]?.focus();
                }
            };
            const body = drawer.querySelector('.body');
            // 内容滚走了菜单就对不上按钮，关掉；打开前那一下滚动的通知会晚到，按钮没动就不算。
            const moved = () => {
                if (Math.abs(button.getBoundingClientRect().top - at.top) > 1) closeMenu();
            };
            closeMenu = Object.assign(() => {
                menu.remove();
                button.setAttribute('aria-expanded', 'false');
                drawer.removeEventListener('pointerdown', outside, true);
                drawer.removeEventListener('keydown', onKey, true);
                body.removeEventListener('scroll', moved);
                closeMenu = null;
            }, { owner: select });
            drawer.addEventListener('pointerdown', outside, true);
            drawer.addEventListener('keydown', onKey, true);
            body.addEventListener('scroll', moved, { passive: true });
        }

        // 原生下拉框留着存值（上游代码照常读写它），旁边放一个显示当前选项的按钮。
        function styleSelect(select, drawer) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'pick';
            button.dataset.for = select.id;
            button.setAttribute('aria-haspopup', 'listbox');
            button.setAttribute('aria-expanded', 'false');
            if (select.getAttribute('aria-label')) button.setAttribute('aria-label', select.getAttribute('aria-label'));
            const sync = () => {
                button.textContent = select.selectedOptions[0]?.textContent || '';
                button.disabled = select.disabled;
                button.hidden = select.hidden;
            };
            // 代码里直接改 value 不会触发事件，接住它，按钮上的字才会跟着变。
            for (const name of ['value', 'selectedIndex']) {
                const native = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, name);
                Object.defineProperty(select, name, {
                    get: () => native.get.call(select),
                    set(value) { native.set.call(select, value); sync(); }
                });
            }
            new MutationObserver(sync).observe(select, { childList: true, attributes: true, attributeFilter: ['disabled', 'hidden'] });
            select.addEventListener('change', sync);
            button.addEventListener('click', () => openMenu(select, button, drawer));
            select.before(button);
            sync();
        }

        function styleControls(root) {
            const drawer = root.querySelector('dialog');
            const style = document.createElement('style');
            style.textContent = CONTROL_STYLES;
            root.append(style);
            drawer.insertAdjacentHTML('afterend', '<dialog class="ask"><h3></h3><p></p><form method="dialog" class="row">'
                + '<button class="btn" value="">取消</button><button class="btn primary" value="ok">删除</button></form></dialog>');
            for (const select of root.querySelectorAll('select')) styleSelect(select, drawer);
            drawer.addEventListener('close', () => closeMenu?.());
        }

        // 抽屉是最上层的弹窗，RPH 自己的确认框会被它盖住，所以用抽屉里这个小的。
        function ask(root, title, text) {
            const box = root.querySelector('dialog.ask');
            box.querySelector('h3').textContent = title;
            box.querySelector('p').textContent = text;
            box.returnValue = '';
            box.showModal();
            return new Promise((resolve) => box.addEventListener('close', () => resolve(box.returnValue === 'ok'), { once: true }));
        }
