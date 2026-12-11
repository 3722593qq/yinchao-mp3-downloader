# 更新日志

本项目的版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [1.0.0] - 2026-12-11

首个可发布版本。

### 新增
- Manifest V3 扩展骨架：`background.js`（service worker）+ `content.js` + 弹窗。
- 读取音潮登录态：content script 读取 `localStorage.token` 并同步到 `chrome.storage.local`；
  后台在缓存缺失时向已打开的标签页注入读取。
- 作品列表：分页拉取 `/v1/facesong/my_tasks`，展示标题/模型/时长/状态/作者。
- 音源枚举与音质实测：
  - 播放源 `audio_url`、MP3 流、WebM 流、下载接口 `file_url`；
  - MP3 帧头解析真实码率；其余容器按 `体积/时长` 估算；
  - 排序：无损优先 → 码率 → 体积。
- 下载：`chrome.downloads`，落盘到 `音潮/` 子目录，冲突自动改名。
- 实时进度与运行日志：探测/选源/提交/完成/中断全程推送，含时间戳日志、进度条、行内状态。
- VIP 门控可见：下载接口失败原因会明确打印（如「开通会员后下载音频」），不再静默跳过。
- 发布准备：LICENSE、PRIVACY.md、`.gitignore`、`docs/` 学习笔记、`scripts/package.ps1` 打包脚本、`store-listing.md` 上架文案。

[1.0.0]: https://github.com/your-name/yinchao-mp3-downloader/releases/tag/v1.0.0
