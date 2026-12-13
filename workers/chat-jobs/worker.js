import { DurableObject } from 'cloudflare:workers';

const MAX_BYTES = 8 * 1024 * 1024;
const PAGE_BYTES = 128 * 1024;
const LIFETIME = 24 * 60 * 60 * 1000;
const TIMEOUT = 30 * 60 * 1000;

function result(data, status = 200) {
    return Response.json(data, { status, headers: { 'cache-control': 'no-store' } });
}
async function tokenHash(token) {
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
    return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}
function base64(bytes) {
    let value = '';
    for (let i = 0; i < bytes.length; i += 0x8000) value += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(value);
}
async function readRequestBody(request) {
    const reader = request.body?.getReader();
    if (!reader) return '';
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const parts = [];
    let length = 0;
    try {
        for (;;) {
            const item = await reader.read();
            if (item.done) break;
            length += item.value.byteLength;
            if (length > MAX_BYTES) throw Object.assign(new Error('请求内容超过 8 MB'), { status: 413 });
            parts.push(decoder.decode(item.value, { stream: true }));
        }
        parts.push(decoder.decode());
        return parts.join('');
    } catch (e) {
        void reader.cancel().catch(() => {});
        throw e;
    } finally { reader.releaseLock(); }
}

// 只在 SSE 空行处分派事件。保留行首偏移，跨块的 CRLF 和长行都只扫描一次。
function sseEndDetector() {
    const decoder = new TextDecoder();
    let start = 0, done, event = '';
    return (bytes, from, end) => {
        for (let i = from; i < end; i++) {
            if (bytes[i] !== 10 && bytes[i] !== 13) continue;
            if (bytes[i] === 10 && bytes[i - 1] === 13) { start = i + 1; continue; }
            if (i === start) {
                if (done && (!event || event === 'message')) return true;
                done = undefined;
                event = '';
            } else {
                const line = decoder.decode(bytes.subarray(start, i));
                // 多个 data 字段会合并成一条多行消息，不能仅凭其中一行结束。
                if (line === 'data' || line.startsWith('data:')) done = done === undefined && line.slice(5).trim() === '[DONE]';
                if (line === 'event' || line.startsWith('event:')) event = line.slice(6).trim();
            }
            start = i + 1;
        }
        return false;
    };
}

export class ChatJob extends DurableObject {
    constructor(ctx, env) {
        super(ctx, env);
        this.sql = ctx.storage.sql;
        this.sql.exec('CREATE TABLE IF NOT EXISTS job (id INTEGER PRIMARY KEY, token TEXT NOT NULL, state TEXT NOT NULL, status INTEGER NOT NULL, content_type TEXT NOT NULL, error TEXT NOT NULL)');
        this.sql.exec('CREATE TABLE IF NOT EXISTS parts (offset INTEGER PRIMARY KEY, data BLOB NOT NULL)');
        this.bytes = new Uint8Array(0);
        this.length = 0;
        for (const part of this.sql.exec('SELECT offset, data FROM parts ORDER BY offset')) {
            const data = new Uint8Array(part.data);
            if (part.offset !== this.length || this.length + data.length > MAX_BYTES) throw new Error('回复数据校验失败');
            this.ensureCapacity(this.length + data.length);
            this.bytes.set(data, this.length);
            this.length += data.length;
        }
        this.saved = this.length;
        this.job = [...this.sql.exec('SELECT token, state, status, content_type, error FROM job WHERE id = 1')][0] || null;
        this.savedMetadata = this.job ? this.metadata() : '';
        if (this.job?.state === 'running') {
            this.job.state = 'interrupted';
            this.job.error = '后台生成已中断，请重新生成';
            this.persist();
        }
    }
    ensureCapacity(required) {
        if (required <= this.bytes.length) return;
        let capacity = Math.max(64 * 1024, this.bytes.length);
        while (capacity < required) capacity = Math.min(MAX_BYTES, capacity * 2);
        const bytes = new Uint8Array(capacity);
        bytes.set(this.bytes.subarray(0, this.length));
        this.bytes = bytes;
    }
    metadata() {
        const job = this.job;
        return JSON.stringify([job.token, job.state, job.status, job.content_type, job.error]);
    }
    persist() {
        const job = this.job;
        const metadata = this.metadata();
        if (this.saved === this.length && this.savedMetadata === metadata) return;
        if (this.needsTables) {
            this.sql.exec('CREATE TABLE IF NOT EXISTS job (id INTEGER PRIMARY KEY, token TEXT NOT NULL, state TEXT NOT NULL, status INTEGER NOT NULL, content_type TEXT NOT NULL, error TEXT NOT NULL)');
            this.sql.exec('CREATE TABLE IF NOT EXISTS parts (offset INTEGER PRIMARY KEY, data BLOB NOT NULL)');
            this.needsTables = false;
        }
        this.ctx.storage.transactionSync(() => {
            for (let i = this.saved; i < this.length; i += PAGE_BYTES) {
                this.sql.exec('INSERT INTO parts (offset, data) VALUES (?, ?)', i, this.bytes.slice(i, Math.min(i + PAGE_BYTES, this.length)));
            }
            if (this.savedMetadata !== metadata) this.sql.exec('INSERT OR REPLACE INTO job VALUES (1, ?, ?, ?, ?, ?)', job.token, job.state, job.status, job.content_type, job.error);
        });
        this.saved = this.length;
        this.savedMetadata = metadata;
    }
    async fetch(request) {
        const token = request.headers.get('x-rph-chat-token') || '';
        if (!/^[0-9a-f]{64}$/i.test(token)) return result({ ok: false, error: '后台任务已失效，请重新发送' }, 401);
        const hash = await tokenHash(token);
        const url = new URL(request.url);
        if (this.job && hash !== this.job.token) return result({ ok: false, error: '后台任务已失效，请重新发送' }, 401);
        if (request.method === 'POST' && url.pathname === '/') {
            if (this.job) {
                // 已判重，直接丢弃转发中的字节，不拼接或解码。提前 cancel 会让转发端在回包后继续读流。
                await request.body?.pipeTo(new WritableStream()).catch(() => {});
                return result({ ok: true, state: this.job.state }, 202);
            }
            let options;
            try {
                options = JSON.parse(decodeURIComponent(request.headers.get('x-rph-chat-request') || ''));
                options.body = await readRequestBody(request);
            } catch (e) { return result({ ok: false, error: e.status === 413 ? e.message : '任务请求格式无效' }, e.status === 413 ? 413 : 400); }
            // 读取请求正文时可能有其他启动或停止请求先到。
            if (this.job) return hash === this.job.token ? result({ ok: true, state: this.job.state }, 202) : result({ ok: false, error: '后台任务已失效，请重新发送' }, 401);
            this.job = { token: hash, state: 'running', status: 0, content_type: '', error: '' };
            this.persist();
            this.abort = new AbortController();
            try { await this.ctx.storage.setAlarm(Date.now() + LIFETIME); }
            catch (e) { this.job.state = 'failed'; this.job.error = '后台任务创建失败'; this.persist(); throw e; }
            if (this.job.state !== 'running') return result({ ok: true, state: this.job.state }, 202);
            this.ctx.waitUntil(this.run(options));
            return result({ ok: true, state: 'running' }, 202);
        }
        if (request.method === 'POST' && url.pathname === '/stop') {
            if (!this.job) {
                this.job = { token: hash, state: 'stopped', status: 0, content_type: '', error: '' };
                this.persist();
                await this.ctx.storage.setAlarm(Date.now() + LIFETIME);
                return result({ ok: true, state: 'stopped' });
            }
            if (this.job.state === 'running') {
                this.job.state = 'stopped';
                this.abort?.abort();
                this.persist();
            }
            return result({ ok: true, state: this.job.state });
        }
        if (!this.job) return result({ ok: false, error: '任务不存在' }, 404);
        if (request.method === 'GET' && url.pathname === '/') {
            const raw = url.searchParams.get('offset') || '0';
            if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) return result({ ok: false, error: '回复数据校验失败' }, 400);
            const offset = Number(raw), nextOffset = Math.min(this.length, offset + PAGE_BYTES);
            if (offset > this.length) {
                if (this.job.state !== 'interrupted') return result({ ok: false, error: '回复数据校验失败' }, 400);
                return result({ ok: true, state: 'interrupted', status: this.job.status,
                    headers: this.job.content_type ? [['content-type', this.job.content_type]] : [],
                    offset, nextOffset: offset, hasMore: false, data: '', error: this.job.error });
            }
            return result({ ok: true, state: this.job.state, status: this.job.status,
                headers: this.job.content_type ? [['content-type', this.job.content_type]] : [],
                offset, nextOffset, hasMore: nextOffset < this.length, data: base64(this.bytes.subarray(offset, nextOffset)), ...(this.job.error ? { error: this.job.error } : {}) });
        }
        return result({ ok: false, error: '请求方法无效' }, 405);
    }
    async run(options) {
        let timer, deadline, failure = '';
        try {
            const flush = () => {
                try {
                    if (this.job.state !== 'running') return;
                    this.persist();
                    timer = setTimeout(flush, 5000);
                }
                catch (e) { failure = '保存回复失败'; this.abort.abort(); }
            };
            timer = setTimeout(flush, 5000);
            deadline = setTimeout(() => { failure = '后台生成超过 30 分钟，已停止'; this.abort.abort(); }, TIMEOUT);
            let response;
            try {
                // Workers 不支持 redirect: 'error'；手动接收并拒绝 3xx，不能跟随到未校验地址。
                response = await fetch(options.url, { method: 'POST', headers: options.headers, body: options.body, redirect: 'manual', signal: this.abort.signal });
            } catch (e) {
                if (!failure && this.job.state === 'running') failure = `连接 API 失败：${e.message}`;
                throw e;
            }
            if (response.status >= 300 && response.status < 400) {
                await response.body?.cancel();
                throw new Error('API 地址返回了重定向，请填写最终地址');
            }
            if (this.job.state !== 'running') { await response.body?.cancel(); return; }
            this.job.status = response.status;
            this.job.content_type = response.headers.get('content-type') || '';
            const ended = response.ok && /^text\/event-stream\s*(?:;|$)/i.test(this.job.content_type) ? sseEndDetector() : null;
            const reader = response.body?.getReader();
            if (reader) {
                try {
                    for (;;) {
                        const part = await reader.read();
                        if (this.job.state !== 'running') break;
                        if (part.done) break;
                        if (this.length + part.value.byteLength > MAX_BYTES) {
                            failure = '回复超过 8 MB，已停止';
                            this.abort.abort();
                            break;
                        }
                        this.ensureCapacity(this.length + part.value.byteLength);
                        this.bytes.set(part.value, this.length);
                        this.length += part.value.byteLength;
                        if (ended?.(this.bytes, this.length - part.value.byteLength, this.length)) {
                            void reader.cancel().catch(() => {});
                            break;
                        }
                    }
                } finally { reader.releaseLock(); }
            }
            if (this.job.state === 'running') this.job.state = failure ? 'failed' : 'done';
        } catch (e) {
            if (this.job.state === 'running') {
                this.job.state = 'failed';
                failure ||= `后台生成失败：${e.message}`;
            }
        } finally {
            clearTimeout(timer);
            clearTimeout(deadline);
            if (this.job.state === 'failed') this.job.error = failure || '后台生成失败';
            this.persist();
            this.abort = null;
        }
    }
    async alarm() {
        this.abort?.abort();
        await this.ctx.storage.deleteAll();
        this.job = null;
        this.bytes = new Uint8Array(0);
        this.length = this.saved = 0;
        this.savedMetadata = '';
        this.needsTables = true;
    }
}

export default { fetch() { return new Response('Not found', { status: 404 }); } };
