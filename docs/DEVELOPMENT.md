# 开发与测试

使用 Node.js 22.22.2 和 Windows PowerShell。先执行 `npm ci` 安装锁定的开发依赖。

## 日常命令

| 命令 | 范围 |
| --- | --- |
| `npm test` | 当前主线的 17 个独立测试脚本：图片编辑与归属、权限、同步约束、同步分块压缩、离线转换、测试版自更新、公告可跳过、静态文件缓存、生图设置与存储清理、Nai2API 插件、魔改版云端数据的读取和转换 |
| `npm run test:package` | 主站打包内容、资源版本、ZIP 完整性 |
| `npm run test:browser` | 工坊 API、插件云同步、图片编辑的浏览器测试 |
| `npm run build` | 生成主站 dist 和 ZIP |
| `npm run test:all` | 全量测试：上面三组，加上其余浏览器测试、打包后的 dist 检查和下面两个 wrangler 端到端测试；一项失败不停，最后列出失败的项。发版前跑一次 |

首次运行浏览器测试前：

```powershell
npx playwright install chromium
npm run test:browser
```

浏览器默认使用 Playwright 下载的 Chromium，可用 `CHROME_PATH` 指定浏览器路径。插件 API、插件云同步和图片编辑测试默认使用分发端已收录的最新上游页面，上游发新版本、分发端收录后自动跟上，不用改代码；设置 `RPH_UPSTREAM_DIR` 指向其他上游版本的源码目录（如准备好的 1.9.5，或本地上游仓库），可检查测试版在其他版本上的兼容性。测试在临时浏览器环境中使用模拟数据，不连接生产站点。

浏览器测试准备脚本从分发端下载最新正式版本的页面，按分发端清单逐个核对 SHA-256，放在 `evidence/sync-195/upstream/latest/`（版本记在 `.fixture.json`，没变就跳过，分发端连不上时沿用上次的版本）；另从上游下载固定 commit 的 1.9.5 作旧版对照。`RPH_MIRROR_BASE` 可改分发端地址。页面依赖上游的公开 CDN 脚本，运行时需联网。旧图片匹配记录使用 `tests/fixtures/image-edit-legacy.json`，来自隔离测试的模拟数据。

## B 组插件

`npm run test:b-group` 在真实上游页面中检查列表搜索和设置分页、跨卡/分支草稿、导演提示与长按发送、完整聊天搜索和手记、图片工具，以及皮肤的字体、夜间卡片和十套布局。测试使用模拟角色与请求，不调用付费生成接口。`RPH_UPSTREAM_DIR` 可选择其他上游版本；默认使用最新正式上游。原有 `skins.runner.mjs`、`navigation.runner.mjs` 继续检查原皮肤功能和导航共存。

## 快速上传

`node tests/sync-fast-upload.runner.mjs` 端到端检查「快速上传」：第一次完整上传并记下分片布局；改几条记录（改、加、删、追加一条跨好几个分片的大聊天、本机设置）后快速上传只重做并只传改过的分片，云端的记录数和总字节数和完整扫描一样，别的设备拉下来和本机一样；没改动时直接说已是同一份；拉取过、改动太多或没有布局时自动完整上传；上传途中写入的内容留到下次；开始往服务器传以后面板能关、悬浮条显示进度；传到一半断网后重开页面能续传，已传成功的分片不再传。需要先 `npm run build` 和全局安装的 wrangler。改动同步上传、分片生成或写入记账的代码后跑一次。

## 魔改版迁移

`node tests/fork-migration.runner.mjs` 端到端检查魔改版（cy-2-u/rp）和测试版互相换：用魔改版自己的同步代码把数据传进本地 R2，再在同一个网址、同一个存储桶换成测试版导入，检查本机预设保留、旧生图记录转换和第一次上传前的提醒；然后反过来，测试版把云端数据转成魔改版的格式，由魔改版自己的恢复页读回来，再换回测试版。需要先 `npm run build`，以及全局安装的 wrangler；魔改版代码按固定提交从 GitHub 下载并核对 SHA-256，存在 `evidence/fork-site/`（第一次运行要联网）。改动同步、导入或生图记录的代码后跑一次。

## 性能基准

`node tests/perf-streaming.runner.mjs [--tokens 400] [--interval 25] [--runs 3]` 在真实页面上模拟 AI 逐字输出，分三组比较：只有角色分键存储的原版页面、加载全部覆盖层、再装上「输入转 advice」插件。输出页面打开到聊天记录显示的时间、脚本和主线程耗时、长任务、生图扫描次数、各 MutationObserver 回调的调用次数和耗时，以及按脚本文件汇总的 CPU 采样。它不是通过/失败测试，改动可能影响性能时前后各跑一次对比。

## 历史资料

`scripts/rebuild.mjs` 是历史重建工具，会读取兄弟目录；它不是当前主线的常规构建命令。日常使用 `npm run build` 即可。

## H3 视频（改编自上游）

工坊插件 `h3-video` 和外壳的 `/__h3` 接口改编自 [houssetkrier-collab/rp](https://github.com/houssetkrier-collab/rp)（CC BY-NC 4.0）。页面（插件）当前对应上游提交 `cfd741c`，服务端对应 `8969028e`。

- `src/DB/modules/h3-video/` 和 `src/server/videos/` 里，`head.js`、`tail.js` 是我们写的；`upstream.js` 由脚本从上游文件生成，不要直接改。
- 对上游的改动（接到加载器、插件存储、我们的图片框、任务号按字符串处理、界面文字）都写在 `scripts/h3-video/patches.mjs`。发给模型的内容要和上游一字不差：脚本里列了那些函数和句子，补丁碰到了会停下来。
- 上游更新后：克隆或更新上游仓库，运行 `node scripts/h3-video/port.mjs <上游目录>`，再 `npm run build:modules`。哪条补丁对不上脚本会停下来说明，照上游的新写法改那一条；然后把这里和两个 `head.js` 里记的上游提交改成新的。命令末尾加 `page` 或 `server` 可以只跟一边：插件走工坊更新，服务端要发新的测试版才生效。上游 `83eeb4d` 起服务端自己改了任务号、防重复扣次数、保存失败重试这些处理，跟服务端时 `serverPatches` 里大部分补丁可以删掉，`tests/h3-video.test.mjs` 也要跟着改。
- 测试：`tests/h3-video.test.mjs`（外壳接口，假的视频服务和内存存储桶）、`tests/h3-video.runner.mjs`（真页面，请求交给真的外壳代码）。
- 假服务对得上不等于真服务对得上（2026-11-29 就遇到过：视频服务把任务号从整数换成了字母数字串，上游代码下单后不认）。跟上游更新后用 `scripts/h3-video/real-order.mjs` 连真的视频服务走一遍：`--check` 核对卡密和档位、`--upload` 试传参考图都不扣次数，不带参数会下一张 15 秒的单（扣一次）。卡密从环境变量读，别写进文件。

## 维护约定

后台聊天（设置页「切到其他应用后继续生成」）的页面端在 `src/DB/chat-background.js`，生成 `DB/chat-background.js`，随外壳发布、地址由 `buildInjectedBootstrap` 注入；开关只记在本机 `rp_hub_sync_chat_background_v1`，界面在 `src/sync/panel.js`，开着时 `src/workshop/runtime.js` 把它当内置模块在挂载前加载（不进插件列表，并跳过工坊的聊天防超时插件，它已包含取消超时），关着时页面不加载它。Pages 入口在 `src/server/chat-jobs.js`，独立 Worker 源码在 `workers/chat-jobs/worker.js`。Pages 只做登录、目标地址和请求头校验，原样流转请求正文，避免在免费计划 10 ms CPU 内反复解析长上下文；Durable Object 有界读取正文、保持模型连接、批量保存结果。Worker 默认 HTTP 入口返回 404，只通过绑定访问任务。

`npm run test:chat-background` 使用本地 workerd 和真实 Chrome：分别检查后台断开 30 秒以上后的继续生成、停止与实例重启，以及网页冻结、断网、重载后的补收。模型由本机模拟，不使用真实密钥、不调用付费接口。它验证本地运行时和浏览器行为；手机系统切应用、Cloudflare 云上运行仍需要部署后验收。普通聊天防超时另跑 `node tests/chat-no-timeout.runner.mjs`。

- 主站运行代码主要在 `DB/`、`_worker.js`。共享的上游补丁（`assets/js/app.js`，2.0.4 起还有 `assets/js/cloud-backup.js`）统一写在 `DB/app-patches.mjs`；分发端在 [独立仓库](https://github.com/ShirahaTobisa/RP-Hub-Update-Mirror) 维护同版本的副本。
- `dist/` 为生成目录，修改源码后重新打包。
- 发版打包（GitHub 推日期标签时）带 `--upstream latest`：RPH 本体换成分发端最新收录的上游版本（文件原样，只给 `assets/js/app.js` 和 `assets/js/cloud-backup.js` 打补丁），外壳记的内置版本跟着换。仓库根目录的 RPH 文件只是本地测试用的底稿。上游新增了不认识的目录时打包会停下，确认是否部署后改 `scripts/package.mjs` 的 `UPSTREAM_ENTRIES`。
- 不提交生产数据、密钥、浏览器 profile、发布 ZIP 或测试证据。
- `.gitattributes` 保留文件原始字节，避免 Git 换行转换改变既有发布校验值。
- CI 使用 Windows，只运行核心测试及主站打包检查。浏览器测试和全量测试单独运行；CI 不持有部署密钥。
