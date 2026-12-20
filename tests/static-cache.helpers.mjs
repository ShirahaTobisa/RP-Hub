import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';

// Node 没有 HTMLRewriter。资产版本在注入覆盖层前写入，保留传给重写器的正文即可。
globalThis.HTMLRewriter ??= class { on() { return this; } transform(response) { return response; } };

// 执行上游的两个加载脚本，按浏览器实际得到的顺序读取地址。
export function loaderUrls(html) {
    let tags = '';
    for (const [, code] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
        if (!code.includes('document.write(')) continue;
        vm.runInNewContext(code, { document: { write(value) { tags += value; } } }, { timeout: 1000 });
    }
    return Array.from(tags.matchAll(/(?:src|href)="(assets\/[^"]+)"/g), match => match[1]);
}

export async function checkBundledAssets(dist) {
    const { default: worker } = await import(pathToFileURL(path.join(dist, '_worker.js')).href);
    let gets = 0;
    const env = {
        RP_SYNC_R2: { async get() { gets++; return null; }, put() {}, list() {}, delete() {} },
        ASSETS: { async fetch(request) {
            assert.equal(request.headers.has('if-none-match'), false);
            const file = new URL(request.url).pathname.slice(1) || 'index.html';
            return new Response(fs.readFileSync(path.join(dist, file)), {
                headers: { 'content-type': file === 'index.html' ? 'text/html' : 'text/plain', etag: '"original"' }
            });
        } }
    };
    const get = file => worker.fetch(new Request('https://worker.test/' + file, { headers: { 'if-none-match': '"original"' } }), env);
    const home = await get('');
    assert.equal(home.headers.get('cache-control'), 'no-store');
    assert.equal(home.headers.has('etag'), false);
    const html = await home.text();
    const urls = loaderUrls(html);
    const baseline = loaderUrls(fs.readFileSync(path.join(dist, 'index.html'), 'utf8'));
    const names = list => list.map(url => url.split('?')[0]);
    assert.ok(urls.length >= 10);
    assert.deepEqual(names(urls), names(baseline));
    assert.deepEqual(loaderUrls(await (await get('index.html')).text()), urls);
    gets = 0;
    for (const url of [...urls, html.match(/src="(assets\/js\/theme\.js[^"]*)"/)[1]]) {
        assert.match(url, /\?v=[a-f0-9]{16}$/);
        const response = await get(url);
        assert.equal(response.status, 200);
        assert.match(response.headers.get('cache-control'), /max-age=31536000, immutable/, url);
        const text = await response.text();
        if (url.startsWith('assets/js/ui-components.js?')) assert.doesNotMatch(text, /countdownEndsAt = Date\.now\(\) \+ /);
        else assert.equal(text, fs.readFileSync(path.join(dist, url.split('?')[0]), 'utf8'));
    }
    assert.equal(gets, 0, 'content-addressed bundled files must skip R2');
    console.log('PASS stable URLs for ' + urls.length + ' dynamically loaded assets and theme.js, zero R2 reads for these files');
}
