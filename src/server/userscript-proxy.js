// 油猴请求转发：复用视频服务的公网 HTTPS 检查和有上限的正文读取。
// 功能参考 MyRP v1.24.5（作者 chenyifeiai）。
async function handleUserscriptProxy(request, env, url) {
    if (request.method !== 'POST') return error('只接受 POST 请求', 405);
    if (!getSyncPassword(env)) return error('请先为站点配置同步密码', 403);
    if (!await isRequestAuthorized(request, env)) return error('请先登录站点同步', 401);
    if (request.headers.get('sec-fetch-site') === 'cross-site'
        || (request.headers.has('origin') && request.headers.get('origin') !== url.origin)) return error('请从当前站点操作', 403);
    let options, headers;
    try {
        options = JSON.parse(decodeURIComponent(request.headers.get('x-rph-proxy-request') || ''));
        headers = new Headers(options.headers || []);
    } catch (_) { return error('转发请求格式无效', 400); }
    const targetUrl = value => {
        const target = handleH3.validateExternalUrl(value);
        if (target.origin === url.origin) throw createHttpError('不能转发到本站', 400);
        return target;
    };
    let target = targetUrl(options.url), method = String(options.method || 'GET').toUpperCase();
    if (!['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'].includes(method)) return error('不支持这个请求方法', 400);
    for (const name of ['host', 'connection', 'content-length', 'transfer-encoding', 'upgrade', 'proxy-authorization']) headers.delete(name);
    if (!headers.has('content-type') && request.headers.has('content-type')) headers.set('content-type', request.headers.get('content-type'));
    let body = ['GET', 'HEAD'].includes(method) ? undefined : await handleH3.readProxyBody(request, 8 * 1024 * 1024);
    const signal = AbortSignal.timeout(30000);
    for (let redirects = 0; redirects <= 5; redirects++) {
        const upstream = await fetch(target.href, { method, headers, body, redirect: 'manual', signal });
        if ([301, 302, 303, 307, 308].includes(upstream.status) && upstream.headers.has('location')) {
            await upstream.body?.cancel();
            if (redirects === 5) throw createHttpError('转发地址重定向次数过多', 502);
            const next = targetUrl(new URL(upstream.headers.get('location'), target).href);
            if (next.origin !== target.origin) { headers.delete('authorization'); headers.delete('cookie'); }
            if ((upstream.status === 303 && method !== 'HEAD') || ([301, 302].includes(upstream.status) && method === 'POST')) {
                method = 'GET'; body = undefined; headers.delete('content-type');
            }
            target = next;
            continue;
        }
        const bytes = await handleH3.readProxyBody(upstream, 8 * 1024 * 1024);
        const details = { status: upstream.status, statusText: upstream.statusText, headers: [...upstream.headers], url: target.href };
        return new Response(bytes, { headers: { 'content-type': 'application/octet-stream', 'cache-control': 'no-store',
            'x-rph-proxy-response': encodeURIComponent(JSON.stringify(details)) } });
    }
}
