import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

function sha256Bytes(bytes) {
    return createHash('sha256').update(bytes).digest('hex').toUpperCase();
}

function fileSha256(relativePath) {
    return sha256Bytes(fs.readFileSync(path.join(root, relativePath)));
}

function normalizedWorkerSegment(source, startMarker, endMarker) {
    const normalized = source.replaceAll('\r\n', '\n');
    const start = normalized.indexOf(startMarker);
    const end = normalized.indexOf(endMarker, start + startMarker.length);
    assert.ok(start >= 0, `worker marker missing: ${startMarker}`);
    assert.ok(end > start, `worker marker missing or reordered: ${endMarker}`);
    return normalized.slice(start, end);
}

const protectedFiles = new Map([
    ['assets/js/app.js', 'F7161759C64116E1B1EA86F9A97AF7680C4FF15B06FEAF8FCAC87D68792432FE'],
    ['scripts/rebuild.mjs', 'BFD59ECA2596E37C55583146FFB8CFE48656B9C4AF81E9ACA606B833C02302DC']
]);

for (const [relativePath, expectedHash] of protectedFiles) {
    assert.equal(fileSha256(relativePath), expectedHash, `${relativePath} changed from the mainline baseline`);
}

const workerSource = fs.readFileSync(path.join(root, '_worker.js'), 'utf8');
const workshopInjection = '<script src="/DB/module-loader.js?v=r2-workshop-1"></script>';
assert.equal(workerSource.split(workshopInjection).length - 1, 1, 'workshop loader injection must occur exactly once');
// Re-pin the reviewed sync GC, ranged downloads and rollback changes covered by
// sync-gzip, fork-migration and app-update-rollback. Other baseline checks stay fixed.
const stableWorkerSegments = [
    ['sync CAS/history/GC core', 'function getChunkLength', 'function buildRemoteInfo', '1204DBC19ECF6D549552E47ECE52A029B2ACAF4DD607AC4F5796E49F5F3A2339'],
    ['pull-json-part handler', 'async function handlePullJsonPart', 'async function handleUploadCreate', 'B6785B6FF99164996858AF9ECE106BA0A455D363CA1487BFF9F2B42AE8705318'],
    ['upload-part handler', 'async function handleUploadPart', 'async function handleUploadComplete', '2A8595FE8B1E36F8C24D67C300A169ECB722D572A4D729CC96910FE496A68EED'],
    ['app-update implementation', 'function buildGitHubHeaders', 'async function handleJsonApi', '2AA7D4452133D6DE82964894DA109823AA72AE4DC551F46F6E89812E4B046283']
];

for (const [label, startMarker, endMarker, expectedHash] of stableWorkerSegments) {
    const segment = normalizedWorkerSegment(workerSource, startMarker, endMarker);
    assert.equal(sha256Bytes(Buffer.from(segment, 'utf8')), expectedHash, `${label} changed outside the permitted v4 manifest surface`);
}

const bootstrapSource = fs.readFileSync(path.join(root, 'DB', 'bootstrap.js'), 'utf8');
const stableBootstrapUpdateSegments = [
    ['version rendering', 'function renderAppUpdateVersions', 'async function checkAppUpdate', 'BA415346FD6C556F436ABF55212AC1C146ED90000B17E572CBA9CE77FD9F505B'],
    ['update check', 'async function checkAppUpdate', 'async function applyAppUpdate', '28703EC74FC6077428B7F57B81A735A748096A9A499E9932A9F132661CF27245'],
    ['update apply', 'async function applyAppUpdate', 'async function rollbackAppUpdate', '16B6F8D494CEDB027FEA1A80EA7E814AB5B2E39BC1535227B1980D53AAF2FC6C'],
    ['update rollback', 'async function rollbackAppUpdate', 'async function submitSyncPassword', 'C6F99117A4D7783C882BD1C88596926519016962B9F2B65B51A1B743F4C908EB'],
    ['update modal wiring', 'function ensureModal', 'function rememberSyncFocus', '539CCE72BB85B19222DB298B6369EF325AFDE90B120B665C69A5CA6C481BA5C0']
];

for (const [label, startMarker, endMarker, expectedHash] of stableBootstrapUpdateSegments) {
    let segment = normalizedWorkerSegment(bootstrapSource, startMarker, endMarker);
    // Only the close-button lookup/binding changed for navigation focus handling; the hash also covers the title without its English line (2026-11-19).
    if (label === 'update modal wiring') segment = segment
        .replace("closeButton = modalRoot.querySelector('.rp-sync-modal__close');", "closeButton = modalRoot.querySelector('[data-action=\"close\"]');")
        .replace("        modalRoot.querySelector('.rp-sync-modal__backdrop').addEventListener", "        modalRoot.querySelector('.rp-sync-modal__close').addEventListener('click', closeModal);\n        modalRoot.querySelector('.rp-sync-modal__backdrop').addEventListener");
    assert.equal(sha256Bytes(Buffer.from(segment, 'utf8')), expectedHash, `client app-update ${label} changed from mainline`);
}

assert.doesNotMatch(workerSource, /body\.action === ['"]pull-part['"]/);
assert.doesNotMatch(workerSource, /\bbaseVersion\b/);
assert.match(workerSource, /const IMAGE_API_PATH = ['"]\/api\/rp-image['"]/);
assert.match(workerSource, /const IMAGE_THUMB_API_PATH = ['"]\/api\/rp-image-thumb['"]/);
assert.match(workerSource, /const IMAGE_ADMIN_PATH = ['"]\/image['"]/);
assert.match(workerSource, /function parseImageObjectKey\(key\)/);
assert.match(workerSource, /function createImageKey\(characterName, checksum\)/);
for (const action of ['app-update-versions', 'app-update-check', 'app-update-apply', 'app-update-rollback']) {
    assert.ok(workerSource.includes("'" + action + "': () => handleAppUpdate"), `${action} route is missing`);
}

console.log('mainline v4 protected-file and stable-worker invariants passed');
