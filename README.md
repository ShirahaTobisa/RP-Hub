# RP-Hub 测试版

基于 [STA1N156/RP-Hub](https://github.com/STA1N156/RP-Hub) 的衍生版本。本仓库独立建立，不是 GitHub fork，提交历史与上游无关；上游页面以“底稿 + 在线更新”的方式使用，本仓库的代码集中在外壳 `_worker.js` 和覆盖层 `DB/`：R2 云同步、图片生成与管理、插件工坊、测试版自更新。更新分发端在独立仓库 [RP-Hub-Update-Mirror](https://github.com/ShirahaTobisa/RP-Hub-Update-Mirror)。

日期版本的部署包使用分发端收录的最新正式上游作为底稿（`2026.11.16` 为 **2.0.6**）；仓库保留 1.9.8 底稿供旧版兼容检查。站点在「云同步 → 程序更新」拉取上游新版本后，由 R2 中的页面覆盖底稿。测试版本身按日期发版，见下方[测试版发版与一键更新](#测试版发版与一键更新)。当前状态见 [docs/CURRENT-STATE.md](docs/CURRENT-STATE.md)。

**第一次部署和开启一键更新，见 [安装与更新](docs/INSTALL.md)。**

## 目录

| 路径 | 用途 |
| --- | --- |
| `src/` | 测试版自有模块源码；同步、生图、工坊、服务端及共用组件按职责拆分 |
| `_worker.js`、`DB/` | 同步、图片、工坊、导航适配、在线更新 |
| `index.html`、`assets/`、`character/`、`novel/` | 上游 1.9.8 页面底稿（`assets/js/app.js` 已打补丁） |
| `mirror/README.md` | 更新分发端独立仓库指引 |
| `scripts/`、`tests/` | 打包、辅助工具与测试 |
| `examples/` | 工坊插件示例 |
| `docs/` | 当前状态与开发说明 |

## 本地检查与打包

已验证环境：Windows、PowerShell、Node.js 22.22.2。ZIP 打包脚本使用 Windows PowerShell。

```powershell
npm ci
npm run build:modules
npm test
npm run test:package
npm run build
```

主站生成 `dist/`，ZIP 输出到 `release/`。发布主站时使用 `dist/` 或主站 ZIP；不要上传整个源码目录。分发端在其独立仓库中测试和打包。

修改自有模块时编辑 `src/`，运行 `npm run build:modules` 合并回原文件名，并一同提交源码与生成文件。`npm test` 会检查两者一致；没有增加浏览器加载步骤。柳贯一第三方插件继续保留在原目录。

`userscripts/` 是给官方 RPH 页面用的油猴版（目前只有角色语音），同样由 `npm run build:modules` 生成：脚本头 + 测试版的提示条、导航入口和样式 + `src/userscript/sdk.js`（替插件提供 ctx 的小外壳）+ 插件本身。插件改了版本号，脚本头的 `@version` 也要跟着改。

浏览器测试和历史测试的依赖见 [开发与测试](docs/DEVELOPMENT.md)。GitHub Actions 运行核心检查和主站打包检查，不包含自动部署。

## 测试版发版与一键更新

1. 推送日期标签（同一天第二版起加序号），标签说明就是更新说明：
   ```powershell
   git tag -a 2026.10.10 -m "更新说明"
   git push origin 2026.10.10
   ```
2. GitHub Actions 运行测试、打包，创建带部署包 `RP-Hub-<版本>.zip` 和发布包 `rph-bundle-<版本>.json` 的 Release。
3. 分发端每小时 7 分、37 分同步（也可在分发端后台「立即同步」）。
4. 站点在「云同步 → 测试版更新」选择版本：
   - 设置了 `CF_API_TOKEN` 的站点点「立即更新」，Worker 把发布包部署到自己所在的 Pages 项目，约半分钟生效，可「回退上一版」。
   - 其他站点点「下载部署包」，手动上传到 Cloudflare Pages。

一键更新需要的站点设置：

| 名称 | 类型 | 内容 |
| --- | --- | --- |
| `CF_API_TOKEN` | 密钥 | Cloudflare API 令牌，权限和分发站一键部署页相同：帐户下的“Cloudflare Pages → 编辑”“Workers 脚本 → 编辑”（安装和更新[后台生成](docs/INSTALL.md#后台生成)服务，不需要管理员）“帐户设置 → 读取”“Workers R2 存储 → 编辑”；帐户资源只选站点所在帐户 |
| `CF_ACCOUNT_ID` | 变量 | 站点所在帐户的 ID；令牌有“帐户设置 → 读取”权限时不用设 |

## 部署与数据

普通用户按 [安装与更新](docs/INSTALL.md) 在 Cloudflare 后台操作即可。下面是用 wrangler 部署时的说明：主站沿用 `wrangler.toml` 中的 Pages/R2 配置。新建站点时替换其中的项目名和 bucket 名，R2 binding 保持 `RP_SYNC_R2`；同步密码通过 Cloudflare 的 secret `RP_SYNC_PASSWORD` 设置。镜像服务的独立配置见 [mirror/README.md](mirror/README.md)。

已有云端快照可以直接拉取，**无需先上传**。拉取会用云端内容恢复当前浏览器数据；升级站点包时应继续使用原来的 R2 bucket 和同步设置。

本仓库包含 v4 分块同步，并保留旧 v3 快照读取。插件文件、启用状态及插件数据可以随快照恢复。插件可在[分发端投稿页](https://update.rph.mornye.uk/workshop/submit)投稿，审核上架后各站点在「模块管理 → 工坊」安装；接口说明见 [工坊开发指南](WORKSHOP-MOD-GUIDE.md)。

以下插件可通过「模块管理」导入；已有皮肤插件使用「更新文件」，保留原设置：

| 插件文件 | 功能 |
| --- | --- |
| [chat-no-timeout.js](DB/modules/chat-no-timeout.js) | 聊天防超时：取消主聊天前端等待响应的超时，保留手动停止；首次导入需刷新两次，停用后刷新恢复。服务端主动断开仍会结束请求。功能参考柳贯一增强（作者苏萝萝） |
| [input-protection.js](DB/modules/input-protection.js) | 发送内容保护：手动开启后，在本轮用户原话中插入不可见分隔符，保留聊天记录和世界书原文 |
| [image-presence.js](DB/modules/image-presence.js) | 生图主角出镜：在生图设置中选择自然出镜、遮脸背影或第一视角 |
| [composer-toggle.js](DB/modules/composer-toggle.js) | 隐藏输入栏：聊天页顶栏加一个按钮，收起或显示输入栏 |
| [image-prompt-edit.js](DB/modules/image-prompt-edit.js) | 自动生图世界书编辑：世界书里「自动生图」改过的内容会保留，不再变回默认 |
| [local-jquery.js](DB/modules/local-jquery.js) | 本地 jQuery：状态栏和角色卡界面共用插件内置的 jQuery 3.7.1，免去这项外网加载 |
| [chat-state.js](DB/modules/chat-state.js) | 聊天完整导入导出：聊天文件带上各分支的记忆和状态栏数值，支持 MyRP 同格式文件和原有聊天文件 |
| [library-tools.js](DB/modules/library-tools.js) | 世界书、预设、正则搜索；设置页的个人、接口、数据、全部页签 |
| [story-director.js](DB/modules/story-director.js) | 按角色与分支保存草稿；场景备忘与插入深度；下一轮导演小纸条；长按发送切换叙事节奏 |
| [reading-tools.js](DB/modules/reading-tools.js) | 当前分支完整聊天搜索、展开旧楼层并定位；文字和整楼收藏；返回聊天滚底、图片预览与保存、前台游玩时长 |
| [variable-tools.js](DB/modules/variable-tools.js) | 状态栏变量加固：修复输出格式、转换明确类型，兼容外层包装和平铺字段、合并重复输出，跳过错误字段；重算本轮变量，保留 300 条历史，模板支持条件显示 |
| [reply-versions.js](DB/modules/reply-versions.js) | 重抽多版本：每条 AI 回复各留最多 12 版，最新回复可切换正文与本轮变量；删掉后续消息仍可切换前一条，删消息同步删除其备选，未生成新回复时恢复原版 |
| [skins.js](DB/modules/skins.js) | 十套布局，分别调整角色卡、聊天气泡、输入区和底栏外观，适配手机、电脑与日夜主题；字号、字体、整体缩放和按角色设置夜间卡片适配，沿用原有皮肤配色与导航入口 |

这些功能使用已有插件接口，不增加官方页面补丁，也不改变上游更新与测试版更新流程。场景备忘、小纸条只改发往模型的请求，不写进聊天记录；草稿、备忘和手记使用插件存储并参与云同步。布局和色图皮肤分别选择；夜间卡片适配处理可访问的卡片内容，跨站 iframe 保持原样。

功能参考 MyRP v1.24.5（作者 chenyifeiai）。

「运行日志」可预览、下载或手动发送问题报告。基础使用统计默认开启，可在此关闭；按 Cloudflare 账户去重，不上传原始账户 ID、令牌或聊天内容。具体范围见 [使用统计与问题报告](docs/FEEDBACK.md)。

## 本地资料与来源

旧规格、审阅记录保存在本机 `archive/docs/`；历史发布包、浏览器证据、生成目录及本地密钥均不提交。父目录中的旧版本保留为历史测试基线，完整位置见本机父目录的 `PROJECT-INDEX.md`。

共享页面补丁说明见 [PATCHES.md](PATCHES.md)，模块职责见 [DB/README.md](DB/README.md)。旧重建工具依赖本机历史目录，日常打包请使用 `npm run build`。

保留上游 [CC BY-NC 4.0 许可证](LICENSE) 及原有署名。`DB/modules/` 中的插件源文件不进部署包；其中柳贯一插件是用户提供版本的适配代码，已获授权，保留原来源信息。
