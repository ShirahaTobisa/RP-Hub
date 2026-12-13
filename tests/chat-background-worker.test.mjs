// 手动运行：node tests/chat-background-worker.test.mjs。启动本地 workerd 和模拟模型服务。
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, writeFile, copyFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { randomBytes } from 'node:crypto';

const directory = await mkdtemp(join(tmpdir(), 'rph-chat-workerd-'));
const workerFile = resolve('workers/chat-jobs/worker.js');
const wrangler = process.env.RPH_WRANGLER || resolve('node_modules/wrangler/bin/wrangler.js');
const token = randomBytes(32).toString('hex');
const requests = new Map();
let stoppedConnection = false, worker, sse, sseClosed = false;
const mock = createServer((req, res) => {
    const id = req.url.slice(1);
    requests.set(id, (requests.get(id) || 0) + 1);
    req.resume();
    if (id === 'big') { res.writeHead(200); res.end(Buffer.alloc(200000, 120)); return; }
    if (id === 'redirect') { res.writeHead(302, { location: `http://127.0.0.1:${mock.address().port}/big` }); res.end(); return; }
    if (id === 'bad') { res.writeHead(400, { 'content-type': 'application/json' }); res.end('{"error":"bad request"}'); return; }
    if (id === 'plain') {
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('data: [DONE]\n\nordinary text');
        return;
    }
    if (id === 'sse') {
        sse = res;
        res.on('close', () => { sseClosed = true; });
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
        res.write('data: {"text":"data: [DONE]"}\n\n: data: [DONE]\n\ndata: first\ndata: [DONE]\n\nevent: other\ndata: [DONE]\n\ndata: [DO');
        return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    let count = 0;
    const timer = setInterval(() => {
        res.write(`data: ${id}-${count++} 日本語\n\n`);
        if (id === 'done' && count === 3) { clearInterval(timer); res.end(); }
    }, 1000);
    res.on('close', () => { clearInterval(timer); if (id === 'stop' && !res.writableEnded) stoppedConnection = true; });
});
await new Promise(resolveListen => mock.listen(0, '127.0.0.1', resolveListen));
const mockPort = mock.address().port;
const probe = createServer();
await new Promise(resolveListen => probe.listen(0, '127.0.0.1', resolveListen));
const port = probe.address().port;
await new Promise(resolveClose => probe.close(resolveClose));
const base = `http://127.0.0.1:${port}`;
let logs = '';

async function startWorker() {
    worker = spawn(process.execPath, [wrangler, 'dev', '--local', '--ip', '127.0.0.1', '--port', String(port), '--inspector-port', '0', '--persist-to', join(directory, 'state'), '--config', join(directory, 'wrangler.toml')], { cwd: directory, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, BROWSER: 'none', NO_COLOR: '1', WRANGLER_SEND_METRICS: 'false', WRANGLER_REGISTRY_PATH: join(directory, 'registry'), WRANGLER_LOG_PATH: join(directory, 'wrangler.log') } });
    worker.stdout.on('data', data => { logs += data; });
    worker.stderr.on('data', data => { logs += data; });
    for (let n = 0; n < 100; n++) {
        if (worker.exitCode !== null) throw new Error(`workerd exited: ${logs}`);
        try { if ((await fetch(base + '/health')).ok) return; } catch {}
        await delay(200);
    }
    throw new Error(`workerd failed to start: ${logs}`);
}
async function stopWorker() {
    if (!worker || worker.exitCode !== null) return;
    const exited = new Promise(resolveExit => worker.once('exit', resolveExit));
    if (process.platform === 'win32') {
        try { execFileSync('taskkill', ['/pid', String(worker.pid), '/t', '/f'], { stdio: 'ignore' }); }
        catch { worker.kill(); }
    } else worker.kill('SIGTERM');
    await Promise.race([exited, delay(5000)]);
    worker = null;
}
async function call(id, method = 'GET', suffix = '', options) {
    const response = await fetch(`${base}/${id}${suffix}`, { method, headers: { 'x-rph-chat-token': token, 'content-type': 'application/json', connection: 'close', ...(options ? { 'x-rph-chat-request': encodeURIComponent(JSON.stringify({ url: options.url, headers: options.headers })) } : {}) }, ...(options ? { body: options.body } : {}) });
    const text = await response.text();
    let value;
    try { value = JSON.parse(text); } catch { throw new Error(`${method} ${id}${suffix}: ${response.status} ${text}\n${logs}`); }
    assert.ok(response.ok, `${method} ${id}${suffix}: ${response.status} ${JSON.stringify(value)}`);
    return value;
}
const options = id => ({ url: `http://127.0.0.1:${mockPort}/${id}`, headers: [['content-type', 'application/json']], body: '{}' });
async function waitFor(predicate, timeout = 10000) {
    const end = Date.now() + timeout;
    while (Date.now() < end) { const value = await predicate(); if (value) return value; await delay(200); }
    throw new Error('Timed out waiting for expected state');
}

try {
    await copyFile(workerFile, join(directory, 'worker.js'));
    // 此入口只存在于临时测试目录：只有显式 TEST_LOCAL 才允许本地 HTTP。
    await writeFile(join(directory, 'entry.js'), `import { ChatJob } from './worker.js'; export { ChatJob }; export default { async fetch(req, env) { const u = new URL(req.url); if (u.pathname === '/health') return new Response('ok'); if (env.TEST_LOCAL !== 'true') return new Response('disabled', {status:403}); const m = u.pathname.match(/^\\/([a-z]+)(\\/stop)?$/); if (!m) return new Response('bad', {status:404}); const stub = env.RP_CHAT_JOBS.get(env.RP_CHAT_JOBS.idFromName(m[1])); return stub.fetch('https://job' + (m[2] || '/') + u.search, req); } };`);
    await writeFile(join(directory, 'wrangler.toml'), `name = "rph-chat-test"\nmain = "entry.js"\ncompatibility_date = "2026-07-15"\ncompatibility_flags = ["durable_object_io_tasks_prevent_eviction"]\n[vars]\nTEST_LOCAL = "true"\n[[durable_objects.bindings]]\nname = "RP_CHAT_JOBS"\nclass_name = "ChatJob"\n[[migrations]]\ntag = "v1"\nnew_sqlite_classes = ["ChatJob"]\n`);
    await startWorker();
    assert.equal((await call('early', 'POST', '/stop')).state, 'stopped');
    assert.equal((await call('early', 'POST', '', options('early'))).state, 'stopped');
    assert.equal(requests.get('early'), undefined);
    await Promise.all([call('main', 'POST', '', options('main')), call('main', 'POST', '', options('main'))]);
    // 重复请求的正文不应被解码。跨块转发时也要完整返回已有任务，避免后续请求丢失连接。
    for (const length of [1, 65537, 1]) {
        assert.equal((await call('main', 'POST', '', { ...options('main'), body: Buffer.alloc(length, 0xff) })).state, 'running');
    }
    assert.equal((await fetch(base + '/main', { method: 'POST', headers: { 'x-rph-chat-token': randomBytes(32).toString('hex') } })).status, 401);
    await call('stop', 'POST', '', options('stop'));
    try { await waitFor(() => requests.get('stop')); }
    catch (e) { throw new Error(`${e.message}: ${JSON.stringify(await call('stop'))}\n${logs}`); }
    await call('stop', 'POST', '/stop');
    await waitFor(() => stoppedConnection);
    await call('sse', 'POST', '', options('sse'));
    const readSseUntil = suffix => waitFor(async () => {
        const job = await call('sse');
        return Buffer.from(job.data, 'base64').toString().endsWith(suffix) && job;
    });
    assert.equal((await readSseUntil('[DO')).state, 'running');
    sse.write('NE]\r');
    assert.equal((await readSseUntil('[DONE]\r')).state, 'running');
    // 不再轮询，也不让上游发 EOF。只靠 Worker 识别跨块空行并主动断开连接。
    sse.write('\n\r\n');
    await waitFor(() => sseClosed);
    assert.equal((await call('sse')).state, 'done');
    await call('plain', 'POST', '', options('plain'));
    const plain = await waitFor(async () => { const item = await call('plain'); return item.state === 'done' && item; });
    assert.equal(Buffer.from(plain.data, 'base64').toString(), 'data: [DONE]\n\nordinary text');
    console.log('PASS workerd skips repeated bodies and recognizes only complete SSE end events across chunks without a polling page');
    await delay(32000);
    let snapshot = await call('main');
    assert.equal(snapshot.state, 'running');
    assert.ok(snapshot.nextOffset > 0);
    const prefix = Buffer.from(snapshot.data, 'base64');
    const tail = await call('main', 'GET', `?offset=${prefix.length}`);
    const actual = Buffer.concat([prefix, Buffer.from(tail.data, 'base64')]);
    const chunks = actual.toString('utf8').match(/data: main-\d+ 日本語\n\n/g) || [];
    assert.ok(chunks.length >= 30);
    assert.equal(actual.toString('utf8'), chunks.map((_, i) => `data: main-${i} 日本語\n\n`).join(''));
    assert.equal(requests.get('main'), 1);
    assert.doesNotMatch(logs, /Can't read from request stream after response has been sent/);
    await call('big', 'POST', '', options('big'));
    const firstPage = await waitFor(async () => { const item = await call('big'); return item.state === 'done' && item; });
    assert.equal(firstPage.nextOffset, 128 * 1024);
    assert.equal(firstPage.hasMore, true);
    const secondPage = await call('big', 'GET', `?offset=${firstPage.nextOffset}`);
    assert.equal(secondPage.hasMore, false);
    assert.ok(Buffer.concat([Buffer.from(firstPage.data, 'base64'), Buffer.from(secondPage.data, 'base64')]).equals(Buffer.alloc(200000, 120)));
    await call('bad', 'POST', '', options('bad'));
    const bad = await waitFor(async () => { const item = await call('bad'); return item.state === 'done' && item; });
    assert.equal(bad.status, 400);
    assert.equal(Buffer.from(bad.data, 'base64').toString(), '{"error":"bad request"}');
    await call('redirect', 'POST', '', options('redirect'));
    const redirect = await waitFor(async () => { const item = await call('redirect'); return item.state === 'failed' && item; });
    assert.match(redirect.error, /重定向/);
    assert.equal(requests.get('big'), 1);
    await call('ahead', 'POST', '', options('ahead'));
    const seen = await waitFor(async () => { const item = await call('ahead'); return item.nextOffset > 0 && item; });
    await stopWorker();
    await startWorker();
    const ahead = await call('ahead', 'GET', `?offset=${seen.nextOffset}`);
    assert.equal(ahead.state, 'interrupted');
    assert.equal(ahead.nextOffset, seen.nextOffset);
    assert.equal(ahead.data, '');
    assert.equal(ahead.hasMore, false);
    assert.equal(ahead.error, '后台生成已中断，请重新生成');
    assert.equal(requests.get('ahead'), 1);
    assert.equal((await call('sse')).state, 'done');
    const restoredBig = await call('big');
    const restoredTail = await call('big', 'GET', `?offset=${restoredBig.nextOffset}`);
    assert.ok(Buffer.concat([Buffer.from(restoredBig.data, 'base64'), Buffer.from(restoredTail.data, 'base64')]).equals(Buffer.alloc(200000, 120)));
    snapshot = await call('main');
    assert.equal(snapshot.state, 'interrupted');
    assert.ok(snapshot.nextOffset > 0);
    const expected = Buffer.from(Array.from({ length: 100 }, (_, i) => `data: main-${i} 日本語\n\n`).join(''));
    assert.ok(expected.subarray(0, snapshot.nextOffset).equals(Buffer.from(snapshot.data, 'base64')));
    await call('main', 'POST', '', options('main'));
    assert.equal(requests.get('main'), 1);
    await call('done', 'POST', '', options('done'));
    const completed = await waitFor(async () => { const item = await call('done'); return item.state === 'done' && item; });
    assert.equal(Buffer.from(completed.data, 'base64').toString('utf8'), Array.from({ length: 3 }, (_, i) => `data: done-${i} 日本語\n\n`).join(''));
    await stopWorker();
    await startWorker();
    assert.equal((await call('done')).state, 'done');
    assert.equal(requests.get('done'), 1);
    console.log('workerd: 32 秒断线续读、并发启动、停止连接、重启后的中断与完成状态通过');
} finally {
    await stopWorker();
    mock.closeAllConnections();
    await new Promise(resolveClose => mock.close(resolveClose));
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
