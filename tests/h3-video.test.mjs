import assert from 'node:assert/strict';
import worker from '../_worker.js';
import { MemoryBucket, installVideoService } from './h3-video.helpers.mjs';

// H3 视频的服务端（/__h3/…）：替页面去调视频服务、把成片存进 R2。这里用假的视频服务和内存里的存储桶走一遍：
// 口令和 Cookie、填接口地址和卡密、传参考图、下单、查进度、成片归档、按 Range 播放、片库、删除、分镜转发。

const site = 'https://rph.example';
const CARD = 'card-secret-123';
const PASSWORD = 'sync-secret';
const upstream = installVideoService(CARD, (url) => url.origin === 'https://chat.example'
    ? Response.json({ choices: [{ message: { content: '分镜' }, finish_reason: 'stop' }] }) : null);
const video = upstream.video;
upstream.job.prompt = '雨夜回头';
const ID = upstream.job.id;
const KEYS = 'rp-h3/jobs/' + ID + '/';
const bucket = new MemoryBucket();
const env = { RP_SYNC_R2: bucket, RP_SYNC_PASSWORD: PASSWORD };
const pending = [];
const ctx = { waitUntil: (promise) => pending.push(promise) };
let cookies = '';
async function call(path, { method = 'GET', body, headers = {}, auth = true, form } = {}) {
    const response = await worker.fetch(new Request(site + path, {
        method,
        headers: { ...(auth && cookies ? { cookie: cookies } : {}), ...(body ? { 'content-type': 'application/json' } : {}), ...(method === 'GET' ? {} : { origin: site }), ...headers },
        body: form || (body ? JSON.stringify(body) : undefined)
    }), env, ctx);
    for (const cookie of response.headers.getSetCookie()) {
        const [pair] = cookie.split(';');
        assert.match(cookie, /Path=\/__h3; HttpOnly; SameSite=Lax/, 'H3 cookies stay on /__h3 and are not readable from the page');
        cookies = [...cookies.split('; ').filter((item) => item && !item.startsWith(pair.split('=')[0] + '=')), ...(pair.endsWith('=') ? [] : [pair])].join('; ');
    }
    return response;
}
const api = (path, options) => call('/__h3/api' + path, options);
const data = async (response, status = 200) => {
    const text = await response.text();
    assert.equal(response.status, status, text);
    assert.ok(!text.includes(CARD) && !text.includes(PASSWORD), 'replies never contain the card or the site password');
    return text ? JSON.parse(text) : null;
};

// 口令：没带口令只能看状态；同步密码就是口令，换来的 Cookie 以后都认；别的站点不能替用户发写请求。
let status = await data(await api('/status'));
assert.deepEqual([status.authRequired, status.authenticated, status.cardConfigured, status.r2Enabled, status.baseUrl], [true, false, false, true, '']);
await data(await api('/library'), 401);
await data(await api('/auth', { method: 'POST', body: { passphrase: 'wrong' } }), 401);
await data(await api('/auth', { method: 'POST', body: { passphrase: PASSWORD }, headers: { origin: 'https://evil.example' } }), 403);
await data(await api('/auth', { method: 'POST', body: { passphrase: PASSWORD } }));
assert.match(cookies, /__h3_auth=v1\./);
status = await data(await api('/status'));
assert.equal(status.authenticated, true);
assert.equal((await api('/status', { auth: false, headers: { 'x-rp-sync-password': PASSWORD } }).then((r) => r.json())).authenticated, true, 'the sync password header works too');
console.log('PASS H3 needs the site password, hands out an HttpOnly cookie and refuses cross-site writes');

// 接口地址和卡密：现场向视频服务核对，通过了只记在这个浏览器的 Cookie 里；地址必须是公网 HTTPS，卡密不对要说清楚。
await data(await api('/config', { method: 'POST', body: { baseUrl: 'http://h3.example', cardCode: CARD } }), 400);
await data(await api('/config', { method: 'POST', body: { baseUrl: 'https://10.0.0.8', cardCode: CARD } }), 400);
assert.equal((await data(await api('/config', { method: 'POST', body: { baseUrl: 'https://h3.example', cardCode: 'expired' } }), 400)).error.code, 'invalid_card');
const saved = await data(await api('/config', { method: 'POST', body: { baseUrl: 'https://h3.example/api/v1/', cardCode: CARD } }));
assert.deepEqual([saved.cardConfigured, saved.cardSource, saved.baseUrl], [true, 'local', 'https://h3.example']);
assert.deepEqual(saved.presets.map((item) => [item.name, item.label, item.description]), [
    ['standard_portrait', '15 秒竖屏（768×1344）', '768P 竖屏 15 秒，适合手机全屏观看。'], ['plus_30', '30 秒横屏（1184×672）', '30 秒横屏多镜头短片。'],
    ['martial_arts', '武打动作', '上传主角图，写一段打斗需求']
], 'the usual four come first with fixed names; the rest use the name and note the service gives');
assert.equal(saved.presets[0].maxImages, 7);
assert.match(cookies, /__h3_card=/);
assert.match(cookies, /__h3_base=/);
console.log('PASS H3 checks the address and card against the video service before keeping them in cookies');

// 参考图：页面把图交给站点，站点转交视频服务（先要上传地址，再传，再确认）；让站点自己去抓的图片地址不能指向内网。
const form = new FormData();
form.set('kind', 'image');
form.set('file', new File([new Uint8Array([9, 9, 9, 9, 9])], 'ref.png', { type: 'image/png' }));
assert.equal((await data(await api('/uploads', { method: 'POST', form }))).ref, 'ref-1');
assert.deepEqual(upstream.calls.filter((item) => /uploads|store\.example/.test(item.url)).map((item) => item.method + ' ' + new URL(item.url).pathname),
    ['POST /api/v1/uploads/presign', 'PUT /put/up-1', 'POST /api/v1/uploads/commit']);
await data(await api('/uploads', { method: 'POST', body: { kind: 'image', imageUrl: 'https://192.168.1.2/a.png' } }), 400);
await data(await api('/uploads', { method: 'POST', body: { kind: 'image', imageUrl: site + '/api/rp-image?x=1' } }), 400);
console.log('PASS H3 passes reference images on and will not fetch private or same-site addresses itself');

// 下单：带防重复标识，角色名记在 R2 里，等成片归档时写进片库。
const created = await data(await api('/jobs', { method: 'POST', body: { preset: 'standard_portrait', prompt: '雨夜回头', images: ['ref-1'], idempotencyKey: 'draft-1', characterName: '夕' } }));
assert.deepEqual([created.job.id, created.job.status, created.characterName], [ID, 'pending', '夕']);
const order = upstream.calls.find((item) => item.method === 'POST' && item.url.endsWith('/api/v1/jobs'));
assert.deepEqual([order.key, order.body], ['draft-1', { preset: 'standard_portrait', prompt: '雨夜回头', images: ['ref-1'] }]);
await data(await api('/jobs', { method: 'POST', body: { prompt: '没选档位' } }), 400);
await Promise.all(pending.splice(0));
assert.ok(bucket.records.has(KEYS + 'ctx.json'));

// 查进度：没出完只回进度；出完后站点在后台把成片和封面拉进 R2，之后视频服务把任务清掉也照样能看。
assert.equal((await data(await api('/jobs/' + ID))).storage, 'upstream');
assert.equal(pending.length, 0, 'nothing is archived while the job is still running');
Object.assign(upstream.job, { status: 'done', has_video: true, has_poster: true, created_at: '2026-11-29T10:00:00Z' });
const done = await data(await api('/jobs/' + ID));
assert.deepEqual([done.persisted, done.videoUrl], [false, '/__h3/media/' + ID + '?kind=video']);
await Promise.all(pending.splice(0));
assert.deepEqual([...bucket.records.keys()].filter((key) => key.startsWith('rp-h3/')).sort(),
    ['ctx.json', 'meta.json', 'poster.webp', 'video.mp4'].map((name) => KEYS + name));
assert.deepEqual(bucket.records.get(KEYS + 'video.mp4').bytes, video);
upstream.gone = true;
const archived = await data(await api('/jobs/' + ID));
assert.deepEqual([archived.storage, archived.persisted, archived.characterName, archived.job.status], ['r2', true, '夕', 'done']);
console.log('PASS H3 orders a video, then keeps the finished clip in R2 after the service forgets the job');

// 播放：视频标签带不了口令，靠 Cookie；从 R2 按 Range 发，拖进度条不用整段重下。
assert.equal((await call('/__h3/media/' + ID + '?kind=video', { auth: false })).status, 401);
const whole = await call('/__h3/media/' + ID + '?kind=video');
assert.deepEqual([whole.status, whole.headers.get('content-type'), whole.headers.get('accept-ranges'), whole.headers.get('content-length')], [200, 'video/mp4', 'bytes', '16']);
const part = await call('/__h3/media/' + ID + '?kind=video', { headers: { range: 'bytes=4-7' } });
assert.deepEqual([part.status, part.headers.get('content-range'), await part.text()], [206, 'bytes 4-7/16', '4567']);
assert.equal((await call('/__h3/media/' + ID + '?kind=video', { headers: { range: 'bytes=99-' } })).status, 416);
assert.equal((await call('/__h3/media/' + ID + '?kind=video&download=1')).headers.get('content-disposition'), 'attachment; filename="rph-h3-' + ID + '.mp4"');
assert.equal((await call('/__h3/media/' + ID + '?kind=poster')).headers.get('content-type'), 'image/webp');
console.log('PASS H3 plays archived clips from R2 with range requests, behind the cookie');

// 片库、存储空间、删除：删掉的留一个标记，迟到的归档写不回来。
const library = await data(await api('/library?character=' + encodeURIComponent('夕')));
assert.deepEqual([library.totalCount, library.totalVideoBytes, library.items.map((item) => item.h3JobId), library.characters], [1, 16, [ID], ['夕']]);
assert.equal((await data(await api('/library?character=other'))).items.length, 0);
const report = await (await call('/image/api/storage', { auth: false, headers: { 'x-rp-sync-password': PASSWORD } })).json();
assert.deepEqual(report.categories.find((item) => item.id === 'videos'), { id: 'videos', label: '视频', bytes: report.categories.find((item) => item.id === 'videos').bytes, count: 4, human: report.categories.find((item) => item.id === 'videos').human });
await data(await api('/jobs/batch-delete', { method: 'POST', body: { ids: Array.from({ length: 13 }, (_, index) => index + 1) } }), 400);
upstream.gone = false;
assert.equal((await data(await api('/jobs/' + ID, { method: 'DELETE' }))).deleted, true);
assert.deepEqual([...bucket.records.keys()].filter((key) => key.startsWith('rp-h3/')), [KEYS + 'deleted']);
assert.equal((await data(await api('/library'))).totalCount, 0);
await data(await api('/jobs/' + ID), 404);
assert.equal((await call('/__h3/media/' + ID + '?kind=video')).status, 404);
console.log('PASS H3 lists the library by character, counts videos in the storage report and deletes for good');

// 封面连续失败时，已经存好的视频立刻进片库。上游过期后仍可读，恢复后只补封面。
const serviceFetch = globalThis.fetch;
let posterFailures = 0;
globalThis.fetch = async (input, init) => {
    if (new URL(input).pathname.endsWith('/poster')) {
        posterFailures++;
        return new Response(null, { status: 503 });
    }
    return serviceFetch(input, init);
};
const posterJob = upstream.job.id = 'poster503';
const posterKeys = 'rp-h3/jobs/' + posterJob + '/';
const posterPath = '/jobs/' + posterJob;
await data(await api(posterPath));
await Promise.all(pending.splice(0));
assert.equal(posterFailures, 2, 'a transient poster failure gets one background retry');
const noPoster = (await data(await api('/library'))).items[0];
assert.deepEqual([noPoster.h3JobId, noPoster.hasPoster, noPoster.posterKey], [posterJob, false, null]);
const savedVideo = bucket.records.get(posterKeys + 'video.mp4');
assert.deepEqual(savedVideo.bytes, video);
upstream.gone = true;
assert.equal((await data(await api(posterPath))).persisted, true);
assert.equal((await call('/__h3/media/' + posterJob + '?kind=video')).status, 200);
globalThis.fetch = serviceFetch;
const originalDate = Date.UTC(2026, 9, 1);
bucket.records.get(posterKeys + 'meta.json').uploaded = new Date(originalDate);
const persist = () => api(posterPath + '/persist', { method: 'POST', body: {} });
assert.equal((await data(await persist())).persisted, true);
await Promise.all(pending.splice(0));
const repaired = (await data(await api('/library'))).items[0];
assert.deepEqual([repaired.hasPoster, repaired.posterKey, repaired.persistedAt], [true, posterKeys + 'poster.webp', noPoster.persistedAt]);
assert.equal(bucket.records.get(posterKeys + 'video.mp4'), savedVideo, 'poster repair must not rewrite the video');
assert.equal(bucket.records.get(posterKeys + 'meta.json').customMetadata.archivedAt, String(originalDate));
upstream.gone = false;
await data(await api(posterPath, { method: 'DELETE' }));

// 让删除恰好发生在封面写入中途。迟到的写入应清掉，删除标记必须保留。
const racingId = upstream.job.id = 'posterDelete';
const racingKeys = 'rp-h3/jobs/' + racingId + '/';
const normalPut = bucket.put.bind(bucket);
const entered = Promise.withResolvers();
const resume = Promise.withResolvers();
bucket.put = async (key, value, options) => {
    if (key === racingKeys + 'poster.webp') {
        entered.resolve();
        await resume.promise;
    }
    return normalPut(key, value, options);
};
assert.equal((await data(await api('/jobs/' + racingId + '/persist', { method: 'POST', body: {} }))).persisted, true);
await entered.promise;
assert.equal((await data(await api('/library'))).items[0].hasPoster, false);
await data(await api('/jobs/' + racingId, { method: 'DELETE' }));
resume.resolve();
await Promise.all(pending.splice(0));
assert.deepEqual([...bucket.records.keys()].filter((key) => key.startsWith(racingKeys)), [racingKeys + 'deleted']);
bucket.put = normalPut;
upstream.job.id = ID;
console.log('PASS H3 registers videos before poster work, retries independently and honors deletion during a poster write');

// 任务号是比不出先后的字母数字串：片库按存进来的时间从新到旧排，翻页从上一页最后一条接着往后；一次删多条也认它。
for (const [index, id] of ['jbbb', 'jaaa', 'jccc', 'jccd'].entries()) {
    await bucket.put('rp-h3/jobs/' + id + '/video.mp4', video, { httpMetadata: { contentType: 'video/mp4' } });
    await bucket.put('rp-h3/jobs/' + id + '/meta.json', JSON.stringify({ h3JobId: id, preset: 'standard', prompt: 'p', characterName: '夕', hasPoster: false }));
    bucket.records.get('rp-h3/jobs/' + id + '/meta.json').uploaded = new Date(Date.UTC(2026, 10, 20 + Math.min(index, 2)));
}
const firstPage = await data(await api('/library?limit=2'));
assert.deepEqual([firstPage.items.map((item) => item.h3JobId), firstPage.hasMore, firstPage.nextCursor], [['jccd', 'jccc'], true, Date.UTC(2026, 10, 22) + '.jccc']);
const secondPage = await data(await api('/library?limit=2&cursor=' + firstPage.nextCursor));
assert.deepEqual([secondPage.items.map((item) => item.h3JobId), secondPage.hasMore], [['jaaa', 'jbbb'], false]);
await data(await api('/jobs/jccc', { method: 'DELETE' }));
assert.deepEqual((await data(await api('/library?limit=2&cursor=' + firstPage.nextCursor))).items.map((item) => item.h3JobId), ['jaaa', 'jbbb'], 'deleting the last video on a page must not restart pagination');
assert.deepEqual((await data(await api('/jobs/batch-delete', { method: 'POST', body: { ids: ['jaaa', 'jccd'] } }))).deleted, ['jaaa', 'jccd']);
assert.deepEqual((await data(await api('/library'))).items.map((item) => item.h3JobId), ['jbbb']);
await data(await api('/jobs/batch-delete', { method: 'POST', body: { ids: ['../x'] } }), 400);
assert.equal((await api('/jobs/..%2Fx')).status, 404);
console.log('PASS H3 keeps text job ids, orders the library by archive time and pages after the last one shown');

// 分镜转发（聊天接口不让网页直接调用时用）：要口令，只能发往公网 HTTPS，不能指回本站。
const proxy = (endpoint, options) => api('/chat-proxy', { method: 'POST', body: { endpoint, apiKey: 'chat-key', payload: { model: 'm', messages: [] } }, ...options });
assert.equal((await proxy('https://chat.example/v1/chat/completions', { auth: false })).status, 401);
await data(await proxy(site + '/api/rp-sync'), 400);
await data(await proxy('https://127.0.0.1/v1/chat/completions'), 400);
assert.equal((await data(await proxy('https://chat.example/v1/chat/completions'))).choices[0].message.content, '分镜');
assert.deepEqual(upstream.calls.at(-1), { method: 'POST', url: 'https://chat.example/v1/chat/completions', auth: 'Bearer chat-key', range: '', key: '', body: { model: 'm', messages: [] } });
console.log('PASS H3 forwards storyboard requests only for signed-in users and only to public HTTPS hosts');

// 清掉自己填的地址和卡密后，回到没配置的状态；环境变量里的卡密不会发给用户自己填的别的地址。
assert.equal((await data(await api('/config', { method: 'DELETE' }))).cardConfigured, false);
assert.ok(!/__h3_card=|__h3_base=/.test(cookies));
env.H3_BASE_URL = 'https://h3.example';
env.H3_CARD_CODE = CARD;
assert.deepEqual(await data(await api('/status')).then((s) => [s.cardConfigured, s.cardSource]), [true, 'server']);
const before = upstream.calls.length;
await data(await api('/config', { method: 'POST', body: { baseUrl: 'https://other.example' } }), 400);
assert.equal(upstream.calls.length, before, 'the server-side card is not tried against an address the user typed');
console.log('PASS H3 falls back to the site-wide card and never sends it to a custom address');
