async function handleApi(request, env, url, ctx) {
    const action = url.searchParams.get('action');
    if (action !== 'upload-part' && action !== 'fork-export-pack') return handleJsonApi(request, env, ctx);
    if (request.method !== 'POST') return error('Method not allowed.', 405);
    if (!await isRequestAuthorized(request, env)) return error('同步密码错误', 401, { authRequired: true });
    const handler = action === 'upload-part' ? handleUploadPart : handleForkExportPack;
    return handler(request, getBucket(env), url);
}

const APP_ASSET_PATH = /^assets\/(?:js\/[\w.-]+\.js|css\/[\w.-]+\.css)$/;
const IMMUTABLE_ASSET_CACHE = 'public, max-age=31536000, immutable';

async function appAssetVersion(path, checksum) {
    if (!/^[a-f0-9]{64}$/.test(checksum || '')) return '';
    // ui-components.js 在返回时才去掉倒计时。替换规则变了，即使 R2 原文件没变也要换地址。
    if (path === UPDATE_NOTICE_SCRIPT_PATH) {
        checksum = await sha256Text([checksum, UPDATE_NOTICE_COUNTDOWN_PATTERN, UPDATE_NOTICE_COUNTDOWN_REPLACEMENT].join('\n'));
    }
    return checksum.slice(0, 16);
}

async function matchesAppAsset(release, path, version) {
    if (!Array.isArray(release?.files)) return false;
    const file = release.files.find(file => file?.path === path);
    return file && version === await appAssetVersion(path, file.checksum);
}

async function versionAppHtml(html, current) {
    const files = current
        ? (Array.isArray(current.files) ? current.files : [])
        : Object.entries(BUNDLED_APP_ASSET_HASHES).map(([path, checksum]) => ({ path, checksum }));
    const versions = {};
    const scripts = {};
    for (const file of files) {
        if (!APP_ASSET_PATH.test(file?.path)) continue;
        const version = await appAssetVersion(file.path, file.checksum);
        if (!version) continue;
        versions[file.path] = version;
        if (file.path.startsWith('assets/js/')) scripts[file.path.slice('assets/js/'.length, -3)] = version;
    }
    // 1.9.8 逐个写入路径和时间戳，2.0.6 共用 stamp、按名字循环加载 JS。缺校验码时保留原地址。
    const direct = /((?:src|href)=")(assets\/(?:js|css)\/[\w.-]+\.(?:js|css))(?:\?v='\s*\+\s*(?:stamp|Date\.now\(\)|new Date\(\)\.getTime\(\))\s*\+\s*')?(?=")/g;
    html = html.replace(direct, (original, prefix, path) => versions[path] ? `${prefix}${path}?v=${versions[path]}` : original);
    if (!Object.keys(scripts).length) return html;
    return html.replace(/src="assets\/js\/'\s*\+\s*name\s*\+\s*'\.js\?v='\s*\+\s*stamp\s*\+\s*'"/g,
        () => `src="assets/js/' + name + '.js?v=' + (${JSON.stringify(scripts)}[name] || stamp) + '"`);
}

// 地址可能来自切换版本前打开的首页。只给实际内容与地址相符的完整响应长期缓存。
async function verifyAppAsset(request, response, path, version) {
    const bytes = await response.arrayBuffer();
    const actual = (await appAssetVersion(path, await sha256Bytes(bytes))).slice(0, version.length);
    const headers = new Headers(response.headers);
    headers.delete('etag');
    headers.delete('last-modified');
    headers.delete('content-length');
    headers.set('cache-control', version === actual ? IMMUTABLE_ASSET_CACHE : 'no-store');
    if (version === actual) {
        const etag = `"${version}"`;
        headers.set('etag', etag);
        if (request.headers.get('if-none-match') === etag) {
            return new Response(null, { status: 304, headers });
        }
    }
    return new Response(bytes, { headers });
}

async function serveStatic(request, env) {
    if (!env?.ASSETS || typeof env.ASSETS.fetch !== 'function') {
        throw new Error('Missing ASSETS binding. Pages Advanced Mode requires env.ASSETS.fetch(request).');
    }
    const url = new URL(request.url);
    const pathname = url.pathname;
    const staticPath = normalizeStaticPath(pathname);
    const home = shouldInject(pathname);
    const version = url.searchParams.get('v') || '';
    // 覆盖层沿用打包脚本的 12 位哈希。切换部署时，旧地址也必须核对当前实际返回的内容。
    const overlay = pathname.startsWith('/DB/') && /^[a-f0-9]{12}$/.test(version);
    const versioned = request.method === 'GET' && (overlay || (APP_ASSET_PATH.test(staticPath) && /^[a-f0-9]{16}$/.test(version)));
    const bundled = versioned && (overlay || version === await appAssetVersion(staticPath, BUNDLED_APP_ASSET_HASHES[staticPath]));
    let response = null;
    let activeHome = null;

    // 内置文件地址已和内容绑定，在线更新也可以复用相同内容，不必再读 R2 清单。
    if (!bundled && staticPath && isAllowedAppUpdatePath(staticPath)) {
        try {
            const bucket = getBucket(env);
            const manifest = await getAppliedAppUpdateManifest(bucket).catch(() => null);
            const current = getActiveManifestCurrent(manifest);
            if (current) {
                // 首页加载途中刚切换版本时，旧地址仍可从保留的上一版取到相同内容。
                const previous = versioned && getRollbackManifestPrevious(manifest);
                const usePrevious = previous && !await matchesAppAsset(current, staticPath, version)
                    && await matchesAppAsset(previous, staticPath, version);
                const slot = usePrevious ? getStoredAppUpdateSlot(previous, 'previous') : getStoredAppUpdateSlot(current, 'current');
                const object = await bucket.get(getStoredAppUpdateKey(slot, staticPath));
                if (object) {
                    // 首页要注入覆盖层，不缓存；其他文件带 ETag，浏览器复查时内容没变就只回 304，不再重传。
                    const etag = home || versioned ? '' : object.httpEtag || '';
                    if (home) activeHome = current;
                    if (etag && request.headers.get('if-none-match') === etag) {
                        await object.body?.cancel?.();
                        response = new Response(null, { status: 304, headers: { etag, 'cache-control': 'no-cache' } });
                    } else {
                        response = new Response(object.body, {
                            headers: {
                                'content-type': object.httpMetadata?.contentType || getContentType(staticPath),
                                'cache-control': etag ? 'no-cache' : 'no-store',
                                ...(etag ? { etag } : {})
                            }
                        });
                    }
                }
            }
        } catch (err) {
            console.warn('[RP App Update] Failed to read updated static file:', err);
        }
    }

    if (!response) {
        // 首页每次都要注入当前配置；带版本的资源要核对返回的原文。避免拿到旧缓存的 304。
        if (home || versioned) {
            const headers = new Headers(request.headers);
            for (const key of ['if-none-match', 'if-modified-since', 'range']) headers.delete(key);
            response = await env.ASSETS.fetch(new Request(request, { headers }));
        } else {
            response = await env.ASSETS.fetch(request);
        }
    }

    if (versioned && response.status === 200) response = await verifyAppAsset(request, response, staticPath, version);
    if (staticPath === UPDATE_NOTICE_SCRIPT_PATH && response.ok) return skipUpdateNoticeCountdown(response);
    const contentType = response.headers.get('content-type') || '';
    if (!home || !response.ok || !contentType.includes('text/html')) return response;
    const headers = new Headers(response.headers);
    for (const key of ['etag', 'last-modified', 'content-length']) headers.delete(key);
    headers.set('cache-control', 'no-store');
    const html = await versionAppHtml(await response.text(), activeHome);
    const appUpdateInfo = activeHome ? {
        tag: activeHome.upstreamTag || getStoredVersionRef(activeHome),
        appliedAt: Number(activeHome.appliedAt || 0)
    } : null;
    return new HTMLRewriter()
        .on('head', {
            element(element) {
                let mirrorBase = '';
                try { mirrorBase = getAppUpdateMirrorBase(env); } catch (_) { /* 地址配置无效时工坊不可用 */ }
                element.append(buildInjectedBootstrap(appUpdateInfo, mirrorBase, Boolean(mirrorBase && (env.CF_ACCOUNT_ID || env.CF_API_TOKEN))), { html: true });
            }
        })
        .on('button', updateNoticeButtonRewriter)
        .on('meta[name="rphub-presence-api"]', remotePingMetaRewriter)
        .on('meta[name="rphub-update-api"]', cloudBackupMetaRewriter)
        .transform(new Response(html, { headers }));
}

export default {
    async fetch(request, env, ctx) {
        const url = new URL(request.url);
        try {
            if (url.pathname === FEEDBACK_PATH) return await handleFeedback(request, env);
            if (url.pathname === IMAGE_API_PATH) return await handleImageRender(request, env);
            if (url.pathname === IMAGE_THUMB_API_PATH) return await handleImageThumbUpload(request, env);
            if (url.pathname === IMAGE_ADMIN_PATH || url.pathname.startsWith(IMAGE_ADMIN_PATH + '/')) {
                return await handleImageAdmin(request, env, url);
            }
            if (url.pathname === API_PATH) return await handleApi(request, env, url, ctx);
            if (url.pathname === '/api/rp-userscript-proxy') return await handleUserscriptProxy(request, env, url);
            if (url.pathname === '/api/rp-chat-jobs' || url.pathname.startsWith('/api/rp-chat-jobs/')) return await handleChatJobs(request, env, url);
            if (url.pathname === '/__h3' || url.pathname.startsWith('/__h3/')) return await handleH3(request, env, ctx, url);
        } catch (err) {
            return error(err instanceof Error ? err.message : 'Unexpected server error.', getErrorStatus(err));
        }
        return serveStatic(request, env);
    }
};
