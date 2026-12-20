import assert from 'node:assert/strict';
import { timingSafeEqual } from 'node:crypto';

// H3 视频的两个测试共用：Cloudflare 运行时才有的两样、内存里的存储桶、假的视频服务。
crypto.subtle.timingSafeEqual ??= (a, b) => timingSafeEqual(new Uint8Array(a), new Uint8Array(b));
globalThis.FixedLengthStream ??= class {
    constructor() { ({ readable: this.readable, writable: this.writable } = new TransformStream()); }
};

async function bytesOf(value) {
    if (value instanceof ReadableStream) return new Uint8Array(await new Response(value).arrayBuffer());
    if (typeof value === 'string') return new TextEncoder().encode(value);
    return new Uint8Array(value);
}

export class MemoryBucket {
    records = new Map();
    view(key, record, range) {
        if (!record) return null;
        const bytes = range ? record.bytes.subarray(range.offset, range.offset + range.length) : record.bytes;
        return {
            key, size: record.bytes.byteLength, etag: record.etag, httpEtag: '"' + record.etag + '"', uploaded: record.uploaded,
            httpMetadata: record.httpMetadata, customMetadata: record.customMetadata, body: new Blob([bytes]).stream(), text: async () => new TextDecoder().decode(bytes)
        };
    }
    async head(key) { const object = this.view(key, this.records.get(key)); if (object) delete object.body; return object; }
    async get(key, options = {}) {
        const record = this.records.get(key);
        if (record && options.onlyIf?.etagMatches && options.onlyIf.etagMatches !== record.etag) return this.head(key);
        return this.view(key, record, options.range);
    }
    async put(key, value, options = {}) {
        const bytes = await bytesOf(value);
        if (options.onlyIf?.etagDoesNotMatch === '*' && this.records.has(key)) return null;
        if (options.onlyIf?.etagMatches && this.records.get(key)?.etag !== options.onlyIf.etagMatches) return null;
        const record = { bytes, etag: crypto.randomUUID(), uploaded: new Date(), httpMetadata: options.httpMetadata, customMetadata: options.customMetadata };
        this.records.set(key, record);
        return this.view(key, record);
    }
    async delete(keys) { for (const key of [].concat(keys)) this.records.delete(key); }
    async list({ prefix = '', cursor, limit = 1000, include = [] } = {}) {
        const keys = [...this.records.keys()].filter((key) => key.startsWith(prefix) && (!cursor || key > cursor)).sort();
        const page = keys.slice(0, limit);
        return { objects: page.map((key) => ({ key, size: this.records.get(key).bytes.byteLength, uploaded: this.records.get(key).uploaded, customMetadata: include.includes('customMetadata') ? this.records.get(key).customMetadata : undefined })), truncated: keys.length > limit, cursor: keys.length > limit ? page.at(-1) : undefined };
    }
}

// 假的视频服务（https://h3.example，卡密对了才理）：档位、传参考图、下单、查进度、取成片（跳到另一个域名的存储）。任务号和真的一样是一串字母数字。
// 把它装成 Node 里的 fetch；别的地址交给 other(url, call)。
export function installVideoService(card, other = () => null) {
    const service = {
        calls: [], gone: false, video: new TextEncoder().encode('0123456789abcdef'),
        job: { id: 'jx7demo42abc', status: 'pending', preset: 'standard_portrait', prompt: '', width: 768, height: 1344, seconds: 15 }
    };
    globalThis.fetch = async (input, init = {}) => {
        const url = new URL(input instanceof Request ? input.url : input);
        const headers = new Headers(init.headers);
        const call = { method: init.method || 'GET', url: url.href, auth: headers.get('authorization') || '', range: headers.get('range') || '', key: headers.get('idempotency-key') || '' };
        if (typeof init.body === 'string') call.body = JSON.parse(init.body);
        service.calls.push(call);
        if (url.origin === 'https://store.example') return new Response(null, { status: call.method === 'PUT' ? 200 : 404 });
        if (url.origin === 'https://cdn.example') {
            assert.equal(call.auth, '', 'the card is never sent to the storage host the video redirects to');
            return new Response(service.video, { headers: { 'content-type': 'video/mp4', 'content-length': String(service.video.byteLength) } });
        }
        if (url.origin !== 'https://h3.example') {
            const reply = await other(url, call);
            assert.ok(reply, 'unexpected request ' + url.href);
            return reply;
        }
        if (call.auth !== 'Bearer ' + card) return Response.json({ error: 'bad card' }, { status: 401 });
        const path = url.pathname.replace('/api/v1', '').replace('/jobs/' + service.job.id, '/jobs/:id');
        if (path === '/presets') return Response.json({ presets: [
            { name: 'plus_30', family: 'recipe', max_images: 9, durations: [30], default_seconds: 30, width: 1184, height: 672, available: true },
            { name: 'standard_portrait', family: 'recipe', max_images: 7, durations: [15], default_seconds: 15, width: 768, height: 1344, available: true },
            { name: 'martial_arts', label: '武打动作', note: '上传主角图，写一段打斗需求', family: 'template', max_images: 9, durations: [8, 15], default_seconds: 8, available: true }
        ] });
        if (path === '/uploads/presign') return Response.json({ key: 'up-1', url: 'https://store.example/put/up-1' });
        if (path === '/uploads/commit') return Response.json({ item: { ref: 'ref-1', name: call.body.name, size: 5 } });
        if (path === '/jobs' && call.method === 'POST') return Response.json({ job: Object.assign(service.job, { prompt: call.body.prompt }) });
        if (path === '/jobs/:id' && call.method === 'GET') return service.gone ? new Response('{}', { status: 404 }) : Response.json({ job: service.job });
        if (path === '/jobs/:id' && call.method === 'DELETE') return new Response(null, { status: 204 });
        if (path === '/jobs/:id/video') return new Response(null, { status: 302, headers: { location: 'https://cdn.example/v/clip.mp4' } });
        if (path === '/jobs/:id/poster') return new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/webp', 'content-length': '3' } });
        return new Response('{}', { status: 404 });
    };
    return service;
}
