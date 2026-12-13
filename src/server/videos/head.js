// ---- H3 视频：替页面去调视频服务（它不让网页直接调用），成片存进站点的 R2（rp-h3/jobs/<任务号>/）。页面那一半是工坊插件「H3 视频」。 ----
// 改编自 houssetkrier-collab/rp（CC BY-NC 4.0）page/_worker.js 里的 H3 一段，上游提交 8969028e。
// 这个目录里 head.js、tail.js 是我们写的；upstream.js 由 scripts/h3-video/port.mjs 从上游取出并打补丁（补丁在 patches.mjs 的 serverPatches），不要直接改。
const handleH3 = (() => {
    // 视频服务的任务号现在是一串字母数字（早先是整数），一律当字符串；它会拼进请求地址和 R2 的键，只认这些字符。
    const h3JobId = (value) => (Number.isSafeInteger(value) && value > 0 ? String(value)
        : typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value) ? value : '');

    // 上游这段用到、定义在它别处的几个小工具。
    const encoder = new TextEncoder();
    const failure = (message, status = 400) => createHttpError(message, status);
    const hash = sha256Text;
    const background = (ctx, promise) => ctx.waitUntil(Promise.resolve(promise).catch(() => {}));
    const stateByEnv = new WeakMap();
    function state(env) {
        if (!stateByEnv.has(env)) stateByEnv.set(env, { h3Presets: new Map(), storage: null });
        return stateByEnv.get(env);
    }
    // 上游从 config.json 读默认接口地址，我们没有这个文件：默认地址只认环境变量 H3_BASE_URL，其余由用户在插件里自己填。
    const config = async () => null;
    async function read(message, limit, text = false) {
        const reader = message.body?.getReader();
        if (!reader) return text ? '' : new Uint8Array();
        const chunks = [];
        let size = 0;
        try {
            if (Number(message.headers?.get('content-length') ?? message.size) > limit) throw failure('正文超过大小上限。', 413);
            for (;;) {
                const item = await reader.read();
                if (item.done) break;
                size += item.value.byteLength;
                if (size > limit) throw failure('正文超过大小上限。', 413);
                chunks.push(item.value);
            }
            const bytes = new Uint8Array(size);
            let offset = 0;
            for (const part of chunks) { bytes.set(part, offset); offset += part.byteLength; }
            return text ? new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, '') : bytes;
        } catch (e) { void reader.cancel().catch(() => {}); throw e; }
        finally { reader.releaseLock(); }
    }
    async function readJson(message, limit = 1024 ** 2) {
        const text = await read(message, limit, true);
        try { return JSON.parse(text); } catch { throw failure('JSON 正文无效。'); }
    }
    async function pool(items, limit, fn) {
        let next = 0, error;
        const results = [];
        await Promise.all(Array.from({ length: Math.min(items.length, limit) }, async () => {
            while (next < items.length && !error) {
                const i = next++;
                try { results[i] = await fn(items[i]); } catch (e) { error ||= e; }
            }
        }));
        if (error) throw error;
        return results;
    }
    async function list(bucket, prefix, cursor, limit = 1000) {
        const page = await bucket.list({ prefix, cursor: cursor || undefined, limit, include: ['customMetadata'] });
        if (page.truncated && (!page.cursor || page.cursor === cursor)) throw failure('存储列表无法继续，请重试。', 503);
        return page;
    }
