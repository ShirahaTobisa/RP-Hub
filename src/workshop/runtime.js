    function setRuntimeStatus(runtime, status) {
        runtime.entry.lastStatus = status;
        if (status.endsWith('error') || status === 'api-mismatch') window.RPHubDiagnostics?.record('plugin-error', { plugin: runtime.entry.id });
        writeInstallations();
        refreshManagementPanel();
    }

    async function initializeRuntime(runtime) {
        try {
            await runtime.manifest.init(runtime.ctx);
            setRuntimeStatus(runtime, 'ok');
            log(`module ${runtime.manifest.id} ready`);
        } catch (error) {
            runtime.initError = error;
            releaseSidebarEntries(runtime.manifest.id);
            setRuntimeStatus(runtime, 'init-error');
            log(`module ${runtime.manifest.id} initialization failed`, error);
        }
    }

    function validateManifest(manifest) {
        if (!manifest || typeof manifest !== 'object') return null;
        if (typeof manifest.id !== 'string' || !MODULE_ID_PATTERN.test(manifest.id)) return null;
        if (typeof manifest.name !== 'string' || !manifest.name.trim()) return null;
        if (typeof manifest.version !== 'string' || !manifest.version.trim()) return null;
        if (!Number.isInteger(manifest.requiresApi)) return null;
        if (typeof manifest.init !== 'function') return null;
        return {
            id: manifest.id,
            name: manifest.name.trim(),
            version: manifest.version.trim(),
            requiresApi: manifest.requiresApi,
            init: manifest.init,
            beforeMount: typeof manifest.beforeMount === 'function' ? manifest.beforeMount : null,
            hooks: manifest.hooks === true
        };
    }

    function register(manifest) {
        const runtime = state.runtimesByScript.get(document.currentScript);
        if (!runtime || runtime.registrationAttempted) {
            log('ignored register call outside an active module script');
            return false;
        }
        runtime.registrationAttempted = true;
        if (runtime.registrationTimer) clearTimeout(runtime.registrationTimer);
        runtime.registrationTimer = null;
        let checked;
        try { checked = validateManifest(manifest); }
        catch (error) { log('module manifest validation failed', error); }
        if (!checked || state.registeredIds.has(checked.id)) {
            setRuntimeStatus(runtime, 'load-error');
            return false;
        }
        runtime.manifest = checked;
        if (checked.requiresApi > API_VERSION) {
            setRuntimeStatus(runtime, 'api-mismatch');
            showToast(`${checked.name} 需要更新测试版`);
            return false;
        }
        state.registeredIds.set(checked.id, runtime);
        runtime.entry.id = checked.id;
        runtime.entry.name = checked.name;
        runtime.entry.version = checked.version;
        runtime.entry.lastStatus = '';
        runtime.ctx = buildContext(checked.id);
        if ((checked.beforeMount && !runtime.entry.beforeMount) || (checked.hooks && !runtime.entry.hooks)) {
            showToast(`${checked.name} 需要再刷新一次才能完全生效`, { kind: 'info' });
        }
        runtime.entry.beforeMount = !!checked.beforeMount;
        runtime.entry.hooks = checked.hooks;
        writeInstallations();
        refreshManagementPanel();
        const ready = runtime.entry.userscript && runtime.entry.runAt === 'document-start' ? Promise.resolve()
            : runtime.entry.userscript && runtime.entry.runAt === 'document-end' ? domReady() : appSettled;
        runtime.initializing = ready.then(() => initializeRuntime(runtime));
        return true;
    }

    const sdk = Object.freeze({ apiVersion: API_VERSION, register, flush: flushWorkshop });
    globalThis.RPHubSDK = sdk;

    function createRuntime(entry) {
        const runtime = {
            entry,
            manifest: null,
            registrationAttempted: false,
            registrationTimer: null
        };
        state.runtimesByUrl.set(entry.url, runtime);
        entry.lastStatus = '';
        if (!entry.builtin && !allowedUrl(entry.url) && !entry.url.startsWith('rphub-file:')) {
            setRuntimeStatus(runtime, 'load-error');
            return;
        }
        const script = document.createElement('script');
        script.setAttribute('data-rph-workshop-module-script', '');
        state.runtimesByScript.set(script, runtime);
        script.onerror = () => {
            if (!runtime.registrationAttempted) setRuntimeStatus(runtime, 'load-error');
        };
        const awaitRegistration = () => {
            if (runtime.registrationAttempted) return;
            runtime.registrationTimer = setTimeout(() => {
                runtime.registrationTimer = null;
                if (!runtime.registrationAttempted) setRuntimeStatus(runtime, 'load-error');
            }, REGISTER_TIMEOUT_MS);
        };
        runtime.loading = (entry.userscript || entry.beforeMount ? Promise.resolve() : appSettled).then(async () => {
            const code = await loadModuleSource(entry);
            if (entry.userscript) {
                script.rphUserScriptManifest = userScriptManifest(entry, code);
                script.textContent = 'RPHubSDK.register(document.currentScript.rphUserScriptManifest);';
            } else script.textContent = code;
            document.head.appendChild(script);
            awaitRegistration();
            if (entry.userscript && entry.runAt === 'document-start') await runtime.initializing;
        }).catch(error => {
            setRuntimeStatus(runtime, 'load-error');
            log('module source load failed', entry.url, error);
        });
    }

    function settleApp() {
        if (state.appSettled) return;
        state.appSettled = true;
        state.resolveAppSettled();
        dispatchEvent('ready');
        if (appState()) window.RPHubDiagnostics?.attachApp({ get: appGet, watch: appWatch });
    }

    function startDomRuntime() {

        if (state.safeMode) {
            const enabledCount = state.installations.filter((entry) => entry.enabled).length;
            showToast(`安全模式：已跳过 ${enabledCount} 个插件`, { kind: 'info' });
        }
        if (state.runtimeActive) installRuntimeHooks();
        Promise.resolve(state.mounted).finally(() => setTimeout(settleApp, APP_STARTUP_SETTLE_MS));
    }

    // API 6：上次运行时登记过 beforeMount 的插件先于页面加载，官方 app.mount('#app') 等它们加载完
    // （最多 REGISTER_TIMEOUT_MS）再挂载，插件借此改官方根组件和页面模板。新装或更新的插件刷新一次后生效。
    // API 10：有插件登记过 hooks 时，挂载前再改写官方 setup；排在各插件的 beforeMount 之后，它们看到的还是官方原文。
    function holdMount(runtimes, hooks) {
        const createApp = window.Vue?.createApp;
        if ((!runtimes.length && !hooks) || typeof createApp !== 'function') return;
        window.Vue.createApp = function (...args) {
            const app = createApp.apply(this, args);
            const mount = app.mount;
            app.mount = function (target, ...rest) {
                if (target !== '#app') return mount.call(this, target, ...rest);
                window.Vue.createApp = createApp;
                const finish = () => {
                    for (const runtime of runtimes) {
                        if (state.registeredIds.get(runtime.manifest?.id) !== runtime) continue;
                        try { runtime.manifest.beforeMount?.({ options: app._component, root: document.querySelector(target), ctx: runtime.ctx }); }
                        catch (error) { log(`module ${runtime.manifest.id} beforeMount failed`, error); }
                    }
                    if (hooks) installHooks(app._component);
                    return mount.call(app, target, ...rest);
                };
                if (!runtimes.length) return finish();
                const timeout = new Promise((resolve) => setTimeout(resolve, REGISTER_TIMEOUT_MS));
                state.mounted = Promise.race([Promise.allSettled(runtimes.map((runtime) => runtime.loading)), timeout]).then(finish);
            };
            return app;
        };
    }

    window.RPHubNavAdapter.registerEntry({
        id: 'workshop', label: '模块管理',
        attributes: { 'data-rph-workshop-sidebar-entry': 'manager', 'data-rph-workshop-manager-entry': '' },
        iconPaths: ['M8.5 3h7l1 3H20a1 1 0 011 1v12a2 2 0 01-2 2H5a2 2 0 01-2-2V7a1 1 0 011-1h3.5l1-3z', 'M8 12h8M12 8v8'],
        onClick: openManagementPanel, waitForClose: true
    });
    state.installations = readInstallations();
    state.safeMode = new URLSearchParams(location.search).get('rph_safe_mode') === '1';
    // 设置页「切到其他应用后继续生成」开着时，外壳自带的后台生成当内置模块加载：不进插件列表，挂载前就位。
    // 它已包含聊天防超时，这时跳过同名插件，免得两份都去改主聊天入口。
    const builtin = localStorage.getItem('rp_hub_sync_chat_background_v1') === '1' && typeof globalThis.RPH_CHAT_BACKGROUND_URL === 'string'
        ? [{ id: 'chat-background', url: globalThis.RPH_CHAT_BACKGROUND_URL, builtin: true, beforeMount: true, hooks: true }] : [];
    const enabled = [...builtin, ...state.installations.filter((entry) => entry.enabled && !(builtin.length && entry.id === 'chat-no-timeout'))];
    state.runtimeActive = !state.safeMode && enabled.length > 0;
    if (state.runtimeActive) {
        if (enabled.some((entry) => entry.hooks)) installUiTemplateHooks();
        applyEarlyStyles(enabled);
        for (const entry of enabled) createRuntime(entry);
        holdMount(enabled.filter((entry) => entry.beforeMount).map((entry) => state.runtimesByUrl.get(entry.url)),
            enabled.some((entry) => entry.hooks));
    }
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', startDomRuntime, { once: true });
    } else startDomRuntime();
})();
