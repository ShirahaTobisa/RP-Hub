    // 油猴脚本兼容功能参考 MyRP v1.24.5（作者 chenyifeiai）。
    function userScriptMetadata(code) {
        const header = String(code).match(/(?:^|\n)\s*\/\/\s*==UserScript==\s*\r?\n([\s\S]*?)^\s*\/\/\s*==\/UserScript==\s*$/m);
        if (!header) return null;
        const metadata = {};
        for (const line of header[1].split(/\r?\n/)) {
            const match = line.match(/^\s*\/\/\s*@([\w-]+)\s+(.+?)\s*$/);
            if (!match) continue;
            if (match[1] === 'require') (metadata.require ||= []).push(match[2]);
            else if (!(match[1] in metadata)) metadata[match[1]] = match[2];
        }
        return metadata;
    }

    async function prepareUserScriptSource(code) {
        const metadata = userScriptMetadata(code);
        if (!metadata?.require?.length) return code;
        const header = String(code).match(/(?:^|\n)\s*\/\/\s*==UserScript==\s*\r?\n[\s\S]*?^\s*\/\/\s*==\/UserScript==\s*$/m)[0];
        const dependencies = [];
        for (const url of metadata.require) {
            try {
                if (new URL(url).protocol !== 'https:') throw new Error('仅支持 HTTPS');
                const response = await fetch(url, { credentials: 'omit' });
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                dependencies.push(await response.text());
            } catch (error) {
                throw new Error(`依赖下载失败：${url}（${error.message}）`);
            }
        }
        return [header, ...dependencies, code].join('\n;\n');
    }

    function updateUserScriptEntry(entry, code) {
        const metadata = userScriptMetadata(code);
        if (!metadata) return;
        if (!entry.userscript) entry.id = 'us-' + crypto.randomUUID().replace(/-/g, '').slice(0, 29);
        entry.userscript = true;
        entry.name = metadata.name || entry.name || '油猴脚本';
        entry.version = metadata.version || '1.0';
        entry.runAt = ['document-start', 'document-end'].includes(metadata['run-at']) ? metadata['run-at'] : 'document-idle';
        entry.beforeMount = entry.runAt === 'document-start';
        entry.hooks = false;
    }

    function domReady() {
        return document.readyState === 'loading'
            ? new Promise(resolve => document.addEventListener('DOMContentLoaded', resolve, { once: true }))
            : Promise.resolve();
    }

    let proxyLoginHinted = false;

    function userScriptRequest(details) {
        const controller = new AbortController();
        let finished = false;
        let timer;
        const finish = (type, result) => {
            if (finished) return;
            finished = true;
            clearTimeout(timer);
            try { details['on' + type]?.(result); }
            finally { details.onloadend?.(result); }
        };
        const abort = (type) => {
            if (finished) return;
            controller.abort();
            finish(type, { readyState: 4, status: 0 });
        };
        if (Number(details.timeout) > 0) timer = setTimeout(() => abort('timeout'), Number(details.timeout));
        const method = String(details.method || 'GET').toUpperCase();
        const body = method === 'GET' || method === 'HEAD' ? undefined : details.data;
        Promise.resolve().then(() => fetch(details.url, {
            method, headers: details.headers, signal: controller.signal,
            body,
            credentials: details.anonymous ? 'omit' : 'same-origin'
        }).then(response => ({ response }), async error => {
            if (controller.signal.aborted) throw error;
            const response = await fetch('/api/rp-userscript-proxy', {
                method: 'POST', signal: controller.signal, credentials: 'same-origin', body,
                headers: {
                    'x-rp-sync-password': localStorage.getItem('rp_hub_sync_password_v1') || '',
                    'x-rph-proxy-request': encodeURIComponent(JSON.stringify({
                        url: String(details.url), method, headers: [...new Headers(details.headers)]
                    }))
                }
            });
            const header = response.headers.get('x-rph-proxy-response');
            if (!header) {
                const result = await response.json();
                // 没登录云同步时转发不了。脚本自己不一定会说，这里提示一次。
                if (response.status === 401 && !proxyLoginHinted) {
                    proxyLoginHinted = true;
                    showToast('脚本访问其他网站失败：请先登录云同步');
                }
                throw new Error(result.error || '站点转发失败');
            }
            return { response, meta: JSON.parse(decodeURIComponent(header)) };
        })).then(async ({ response, meta }) => {
            const bytes = await response.arrayBuffer();
            const responseText = new TextDecoder().decode(bytes);
            const headers = meta ? new Headers(meta.headers) : response.headers;
            let value = responseText;
            if (details.responseType === 'arraybuffer') value = bytes;
            else if (details.responseType === 'blob') value = new Blob([bytes], { type: headers.get('content-type') || '' });
            else if (details.responseType === 'json') {
                try { value = JSON.parse(responseText); } catch (_) { value = null; }
            }
            return { readyState: 4, status: meta ? meta.status : response.status, statusText: meta ? meta.statusText : response.statusText,
                responseHeaders: Array.from(headers, ([key, val]) => `${key}: ${val}`).join('\r\n'),
                finalUrl: meta ? meta.url : response.url, responseText, response: value };
        }).then(result => finish('load', result), error => finish('error', { readyState: 4, status: 0, error: String(error) }));
        return { abort: () => abort('abort') };
    }

    function userScriptManifest(entry, code) {
        const metadata = userScriptMetadata(code) || {};
        return {
            id: entry.id, name: entry.name, version: entry.version, requiresApi: 1,
            beforeMount: entry.runAt === 'document-start' ? () => {} : null,
            init(ctx) {
                const prefix = 'gm:';
                const fullPrefix = `rph_mod_${entry.id}::${prefix}`;
                const get = (key, fallback) => {
                    const value = ctx.storage.get(prefix + String(key));
                    if (value === null) return fallback;
                    try { return JSON.parse(value); } catch (_) { return fallback; }
                };
                const set = (key, value) => ctx.storage.set(prefix + String(key), JSON.stringify(value));
                const remove = key => ctx.storage.remove(prefix + String(key));
                const list = () => {
                    const keys = [];
                    for (let i = 0; i < localStorage.length; i++) {
                        const key = localStorage.key(i);
                        if (key?.startsWith(fullPrefix)) keys.push(key.slice(fullPrefix.length));
                    }
                    return keys;
                };
                const addStyle = css => {
                    ctx.ui.addStyle(css);
                    const styles = document.querySelectorAll(`style[data-rph-workshop-style="${entry.id}"]`);
                    return styles[styles.length - 1];
                };
                const info = { scriptHandler: 'RP-Hub', version: LOADER_VERSION,
                    script: { name: entry.name, version: entry.version, ...metadata } };
                const run = new Function('GM_getValue', 'GM_setValue', 'GM_deleteValue', 'GM_listValues',
                    'GM_addStyle', 'GM_xmlhttpRequest', 'GM_info', 'unsafeWindow', code);
                run(get, set, remove, list, addStyle, userScriptRequest, info, window);
            }
        };
    }
