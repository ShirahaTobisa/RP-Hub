// 用真的视频服务走一遍外壳的 H3 接口（不经过浏览器和 Cloudflare）：核对卡密、列出档位、下一张单、等出片、存片、按 Range 取。
// 跟上游更新之后，想确认真的服务还对得上时用。下单会扣一次卡密的次数。卡密只从环境变量读，不写进任何文件，也不打印。
// 用法：H3_BASE_URL=https://… H3_CARD_CODE=… node scripts/h3-video/real-order.mjs [--check] [--upload 图片路径] [--job 任务号] [--out 成片保存路径] [--prompt 提示词]
//   --check 只核对卡密和档位，不下单；--upload 只传一张参考图看能不能传上去，不下单；--job 接着查一张已经下过的单，不再下新的。
import fs from 'node:fs';
import worker from '../../_worker.js';
import { MemoryBucket } from '../../tests/h3-video.helpers.mjs';

const args = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] || '' : '');
const base = process.env.H3_BASE_URL;
const card = process.env.H3_CARD_CODE;
if (!base || !card) throw new Error('先设置环境变量 H3_BASE_URL 和 H3_CARD_CODE');

const hide = (text) => String(text).split(card).join('[卡密]');
const log = (...parts) => console.log(new Date().toTimeString().slice(0, 8),
    hide(parts.map((part) => (typeof part === 'string' ? part : JSON.stringify(part))).join(' ')));

// 记下外壳往外发了哪些请求（只记方法、主机、路径和状态，不记参数和头）。
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const response = await realFetch(input, init);
    log('  →', init.method || 'GET', url.host + url.pathname.replace(/[\w-]{24,}/g, '…'), response.status, response.headers.get('content-type') || '');
    return response;
};

const site = 'https://rph.example';
const bucket = new MemoryBucket();
const background = [];
const cookies = new Map();
async function call(path, { method = 'GET', body, form, headers = {} } = {}) {
    const response = await worker.fetch(new Request(site + path, {
        method,
        headers: {
            ...(cookies.size ? { cookie: [...cookies].map(([name, value]) => name + '=' + value).join('; ') } : {}),
            ...(body ? { 'content-type': 'application/json' } : {}), ...(method === 'GET' ? {} : { origin: site }), ...headers
        },
        body: form || (body ? JSON.stringify(body) : undefined)
    }), { RP_SYNC_R2: bucket }, { waitUntil: (promise) => background.push(promise) });
    for (const cookie of response.headers.getSetCookie()) {
        const [name, value] = cookie.split(';')[0].split(/=(.*)/s);
        if (value) cookies.set(name, value);
        else cookies.delete(name);
    }
    return response;
}
async function json(path, options) {
    const response = await call(path, options);
    const data = await response.json();
    if (!response.ok) throw new Error(hide(`${path} → HTTP ${response.status} ${JSON.stringify(data)}`));
    return data;
}

// 和插件里点「保存」走的是同一条路：现场向视频服务核对地址和卡密。
const saved = await json('/__h3/api/config', { method: 'POST', body: { baseUrl: base, cardCode: card } });
log('卡密有效，档位（' + saved.source + '）：');
for (const preset of saved.presets) {
    log('  ', preset.name, '｜', preset.label, '｜', preset.family, preset.inputKind, '｜参考图', preset.maxImages, '｜', preset.durations.join('/') + ' 秒', '｜', preset.available ? '可用' : '不可用');
}
if (args.includes('--check')) process.exit(0);
if (option('--upload')) {
    const form = new FormData();
    form.set('kind', 'image');
    form.set('file', new File([fs.readFileSync(option('--upload'))], 'reference.png', { type: 'image/png' }));
    log('参考图传上去了：', await json('/__h3/api/uploads', { method: 'POST', form }));
    process.exit(0);
}

let id = option('--job');
if (!id) {
    const usable = saved.presets.filter((preset) => preset.available && preset.family !== 'upscale' && preset.inputKind !== 'video' && preset.durations.includes(15));
    const preset = usable.find((item) => item.name.endsWith('_portrait')) || usable[0];
    if (!preset) throw new Error('没有可用的 15 秒档位');
    const prompt = option('--prompt') || '雨夜的街道，一个撑着透明雨伞的黑发女孩回头看向镜头，微微一笑。';
    const created = await json('/__h3/api/jobs', { method: 'POST', body: { preset: preset.name, prompt, images: [], seconds: 15, idempotencyKey: crypto.randomUUID(), characterName: '真单测试' } });
    id = created.job.id;
    log('已下单：任务号', id, '档位', preset.name, created.job);
}

const started = Date.now();
const seconds = (since) => Math.round((Date.now() - since) / 1000) + ' 秒';
let job;
for (;;) {
    job = (await json('/__h3/api/jobs/' + id)).job;
    log('进度：', job.status, job.progress || '', '（已等 ' + seconds(started) + '）');
    if (['done', 'failed', 'cancelled'].includes(job.status)) break;
    if (Date.now() - started > 40 * 60_000) throw new Error('等了 40 分钟还没出完，任务号 ' + id + '，之后可以用 --job 接着查');
    await new Promise((resolve) => setTimeout(resolve, 10_000));
}
if (job.status !== 'done') throw new Error('任务没成功：' + job.status + ' ' + job.error);
log('出完了：', job);

// 外壳查到「出完了」那一下就在后台开始存片；等它存完，再走一次「保存」确认没有报错。
const saving = Date.now();
await Promise.all(background.splice(0));
log('后台存片用时', seconds(saving));
const kept = await json('/__h3/api/jobs/' + id + '/persist', { method: 'POST', body: { characterName: '真单测试' } });
const video = bucket.records.get('rp-h3/jobs/' + id + '/video.mp4');
const meta = JSON.parse(new TextDecoder().decode(bucket.records.get('rp-h3/jobs/' + id + '/meta.json').bytes));
log('存下来的：', [...bucket.records.keys()].map((key) => key.split('/').pop() + ' ' + bucket.records.get(key).bytes.byteLength + ' 字节'));
log('成片类型', video.httpMetadata?.contentType, '｜文件头', new TextDecoder().decode(video.bytes.subarray(4, 12)), '｜记录', { ...meta, prompt: meta.prompt.slice(0, 40) }, '｜', kept.storage);
const part = await call('/__h3/media/' + id + '?kind=video', { headers: { range: 'bytes=0-1023' } });
log('按 Range 取前 1KB：', part.status, part.headers.get('content-range'));
const library = await json('/__h3/api/library');
log('片库：', library.totalCount, '条，共', library.totalVideoBytes, '字节');
if (option('--out')) {
    fs.writeFileSync(option('--out'), video.bytes);
    log('成片已另存到', option('--out'));
}
