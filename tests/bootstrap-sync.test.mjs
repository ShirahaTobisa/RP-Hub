import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(here, '..', 'DB', 'bootstrap.js'), 'utf8');

// 同步数据总量不设上限（用户早就去掉过，别再加回来）；只限单条记录和分片数量。
assert.doesNotMatch(source, /maxSnapshotBytes|本地数据太大|服务器数据太大/);
assert.doesNotMatch(fs.readFileSync(path.join(here, '..', '_worker.js'), 'utf8'), /MAX_TOTAL_BYTES|本地数据太大/);
assert.match(source, /maxRecordBytes:\s*127 \* 1024 \* 1024/);
assert.match(source, /warnRecordBytes:\s*32 \* 1024 \* 1024/);
assert.match(source, /chunkSize:\s*2 \* 1024 \* 1024/);
assert.match(source, /uploadPartConcurrency:\s*6/);
assert.match(source, /downloadPartConcurrency:\s*3/);
assert.match(source, /jsonDownloadPartChunks:\s*8/);
assert.match(source, /const SNAPSHOT_FORMAT = 'rp-sync-jsonl-v1'/);
// 版本 6 = 分块压缩上传（浏览器不支持压缩时仍用 4）；拉取 4 和 6 都认。
assert.match(source, /const RAW_SCHEMA_VERSION = 4;/);
assert.match(source, /const GZIP_SCHEMA_VERSION = 6;/);
assert.match(source, /const SNAPSHOT_SCHEMA_VERSION = typeof CompressionStream === 'function' \? GZIP_SCHEMA_VERSION : RAW_SCHEMA_VERSION;/);
assert.match(source, /const LEGACY_SNAPSHOT_FORMAT = 'rp-sync-json-v3'/);
assert.match(source, /const CHUNKER_PROFILE = 'rph-jsonl-cdc-fnv1a-v1'/);
assert.match(source, /record\?\.key !== 'rp_hub_characters'/);
assert.match(source, /rp_hub_character_\$\{uuid\}/);
assert.match(source, /rp_hub_character_index/);
assert.match(source, /crypto\.randomUUID\(\)/);
assert.doesNotMatch(source, /Math\.random\(\)/);
assert.match(source, /event\.preventDefault\(\)/);
assert.match(source, /tx\.onabort = \(\) => reject\(firstError/);
assert.match(source, /RPH_R2_FLUSH_PERSISTENCE !== 'function'/);
assert.doesNotMatch(source, /manualSave\(\)/);
assert.match(source, /RPHubCharStore\.assertPushAllowed\(\)/);
assert.match(source, /读取本地数据库 \$\{dbName\} 失败。/);
assert.doesNotMatch(source, /console\.warn\('\[RP Sync\] Failed to read IndexedDB:/);
assert.match(source, /const expectedRoot = observed\.rootEtag/);
assert.match(source, /if \(!accepted\) return '已取消上传。'/);
assert.match(source, /expectedVersion: uploadSession\.previousVersion/);
assert.doesNotMatch(source, /status === 409 \|\| status === 429/);
assert.match(source, /action: 'app-update-check'/);
assert.match(source, /action: 'app-update-apply'/);
assert.match(source, /action: 'app-update-rollback'/);
assert.match(source, /data-action="app-update-version-button"/);
assert.match(source, /data-action="app-update-check"/);
assert.match(source, /data-action="app-update-apply"/);
assert.match(source, /data-action="app-update-rollback"/);

const pullBody = source.slice(source.indexOf('async function performPullSync()'), source.indexOf('async function performPushSync('));
assert.doesNotMatch(pullBody, /flushAppState|RPH_R2_FLUSH_PERSISTENCE|assertPushAllowed/);
assert.match(pullBody, /location\.reload\(\)/);

const pushBody = source.slice(source.indexOf('async function performPushSync('), source.indexOf('function attachEvents()'));
assert.ok(pushBody.indexOf('RPHubCharStore.assertPushAllowed()') < pushBody.indexOf('flushAppState()'),
    'push must reject an unpatched app before flushing it');
assert.match(source, /async function\* iterateSnapshotUnits\(bounds = \{\}\)/);
assert.match(source, /class SnapshotChunkWriter/);
assert.match(source, /async function\* iterateSnapshotChunks\(stats, profile = 'cdc', bounds = \{\}\)/);
assert.match(source, /async function buildSnapshotPlan\(mode = 'full'\)/);
assert.match(source, /scanAllChunks\('fixed', localEntries\)/);
// 快速上传：写库的记账挂在 IndexedDB 原型上，布局和改过的键都只存本机、不进同步
assert.match(source, /IDBObjectStore\.prototype, 'put'/);
assert.match(source, /const DIRTY_PREFIX = 'rp_hub_sync_dirty_v1:'/);
assert.match(source, /const LAYOUT_DB = 'RPHubSyncState'/);
assert.match(source, /!key\.startsWith\('rp_hub_sync_'\)/);
assert.match(source, /buildStreamSnapshotChecksumSource\(snapshot\)/);
assert.match(source, /chunkManifest\.map\(\(chunk\) => \[String\(chunk\.checksum\)\.toLowerCase\(\), Number\(chunk\.length\)\]\)/);
assert.match(source, /action: 'upload-create'/);
assert.match(source, /action: 'upload-complete'/);
assert.match(source, /action: 'pull-manifest'/);
assert.match(source, /action: 'pull-json-part'/);
assert.doesNotMatch(source, /action: 'upload-check'|action: 'pull-part'/);
assert.match(source, /class StreamSnapshotValidator/);
assert.match(source, /class StreamSnapshotRestorer/);
assert.match(source, /openDownloadStagingDb\(\)/);
assert.match(source, /downloadSnapshotToStaging\(remote, chunkManifest, stagingDb, /);
assert.match(source, /else await clearDownloadStagingStore\(stagingDb\)/);
assert.match(source, /retainedChunkKeys\(chunkManifest, verified, CONFIG.downloadCacheBytes\)/);
assert.match(source, /remote\.snapshotFormat === 'rp-sync-jsonl-v2' \|\| Number\(remote\.schemaVersion\) === 5/);
assert.match(source, /downloadLegacyRemoteSnapshot\(remote\)/);
assert.doesNotMatch(source, /buildSnapshotFromData|buildStableSnapshot|RPHubSyncLargeValues/);
assert.match(source, /snapshotEncoder\.encode\(serialized\)\.byteLength/);
assert.match(source, /角色卡 ID 重复/);

const restoreBody = source.slice(
    source.indexOf('async function restoreStreamSnapshot('),
    source.indexOf('function buildSyncHeaders(')
);
assert.ok(restoreBody.indexOf('new StreamSnapshotValidator') < restoreBody.indexOf('onRestoreStart()'),
    'v4 restore writes can start before the first validation pass');
assert.ok(restoreBody.includes("postSync({ action: 'status' })")
    && restoreBody.indexOf("postSync({ action: 'status' })") < restoreBody.indexOf('onRestoreStart()'),
    'v4 restore starts before manifest re-confirmation');

console.log('bootstrap sync focused assertions passed');
