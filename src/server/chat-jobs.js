// 后台生成任务：站点只转交请求，模型凭据和正文不写入持久存储。
async function handleChatJobs(request, env, url) {
    const path = url.pathname.slice('/api/rp-chat-jobs'.length);
    if (!path || path === '/') {
        if (request.method !== 'GET') return error('只接受 GET 请求', 405);
        if (request.headers.has('x-rp-sync-password') && (!getSyncPassword(env) || !await isRequestAuthorized(request, env))) return error('同步密码错误', 401);
        return json({ ok: true, available: Boolean(env?.RP_CHAT_JOBS) });
    }
    if (!getSyncPassword(env)) return error('请先为站点配置同步密码', 403);
    if (!await isRequestAuthorized(request, env)) return error('同步密码错误', 401);
    if (request.headers.get('sec-fetch-site') === 'cross-site'
        || (request.headers.has('origin') && request.headers.get('origin') !== url.origin)) return error('请从当前站点操作', 403);
    const match = path.match(/^\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(\/stop)?$/i);
    if (!match) return error('任务地址无效', 404);
    const token = request.headers.get('x-rph-chat-token') || '';
    if (!/^[0-9a-f]{64}$/i.test(token)) return error('后台任务已失效，请重新发送', 401);
    if (!env?.RP_CHAT_JOBS) return error('站点未安装后台生成服务', 503);
    const method = request.method;
    if (match[2] ? method !== 'POST' : !['GET', 'POST'].includes(method)) return error('请求方法无效', 405);
    let body, metadata;
    if (method === 'POST' && !match[2]) {
        let options, headers;
        try {
            const raw = request.headers.get('x-rph-chat-request') || '';
            if (raw.length > 16384) return error('请求内容过长', 413);
            options = JSON.parse(decodeURIComponent(raw));
            headers = new Headers(options.headers);
        } catch (_) { return error('任务请求格式无效', 400); }
        if (Number(request.headers.get('content-length')) > 8 * 1024 * 1024) return error('请求内容超过 8 MB', 413);
        let target;
        try { target = handleH3.validateExternalUrl(options.url); } catch (_) { return error('API 地址必须是公网 HTTPS 地址', 400); }
        if (target.origin === url.origin) return error('不能请求本站', 400);
        const allowed = new Set(['authorization', 'content-type', 'accept', 'x-api-key', 'x-goog-api-key', 'api-key', 'anthropic-version', 'anthropic-beta', 'openai-organization', 'openai-project']);
        for (const name of [...headers.keys()]) if (!allowed.has(name)) headers.delete(name);
        metadata = encodeURIComponent(JSON.stringify({ url: target.href, headers: [...headers] }));
        body = request.body;
    }
    const id = env.RP_CHAT_JOBS.idFromName(`${url.origin}|${match[1].toLowerCase()}`);
    const target = new URL(match[2] ? '/stop' : '/', 'https://chat-job.internal');
    if (method === 'GET') target.search = url.search;
    return env.RP_CHAT_JOBS.get(id).fetch(target.href, { method, headers: { 'x-rph-chat-token': token, ...(metadata ? { 'x-rph-chat-request': metadata } : {}) }, body, duplex: 'half' });
}
