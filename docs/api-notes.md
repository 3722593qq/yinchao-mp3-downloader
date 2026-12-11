# 音潮 Web 端接口研究笔记（学习用）

> 本文仅记录对公开前端代码的逆向观察，用于理解站点工作原理，供学习参考。
> 请合法合规使用，勿用于违反平台条款或他人权益的用途。

## 1. 站点形态

- 前端：Next.js（App Router），静态 chunk 位于 `/_next/static/chunks/**`。
- 页面：`/studio/create-music`（创作中心）、`/studio/my-music`（我的创作）、`/studio/song-detail/{id}`。
- 前端通过一个 axios 实例统一调用 API。

## 2. API 基础信息

| 项 | 值 |
|---|---|
| API base | `https://app.yinchaoyongxian.com/api` |
| 鉴权 | `Authorization: Bearer <localStorage.token>` |
| 跨域 | 对 `Origin: https://web.yinchaoyongxian.com` 返回 `Access-Control-Allow-Origin` 与 `Access-Control-Allow-Headers: ...Authorization`，允许携带 Bearer |
| 未鉴权响应 | `{"detail":"Not authenticated"}`（401）；token 无效为 `{"detail":"bad token"}`（401） |

## 3. 接口清单（从前端 chunk 中提取）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/v1/facesong/my_tasks?p=0&limit=20&offset=N` | 我的创作列表，返回 `{count, offset, limit, items:[...]}` |
| GET | `/v1/facesong/task_detail/{task_id}` | 任务/歌曲详情 |
| POST | `/v1/facesong_app/download` | 下载，body `{song_id, download_type:"audio", task_id:""}` → `{status, file_url}` |
| GET | `/v1/facesong/stream/{id}` | MP3 音频流 |
| GET | `/v1/facesong/stream/webm/{id}` | WebM 音频流 |
| GET | `/v1/facesong_app/models` | 可用模型列表（v4.5 / v4.0 / v3.5） |
| POST | `/v1/facesong/release_task` | `{song_id, is_released}` 发布/取消发布 |
| DELETE | `/v1/facesong/task/{id}` | 删除任务 |
| POST | `/v1/facesong/retry_task` | 重试失败任务 |
| GET | `/v1/user/get_profile` | 当前用户 |
| POST | `/v1/user/phone_login` | `{phone, client}` 发送验证码 |
| POST | `/v1/user/phone_login_verify` | `{phone, code, client}` → `{token, is_new}` |
| GET | `/v1/credit/get_credit` / `credit_detail` / `credit_history` | 积分 |
| GET | `/v1/sku/user_membership_info` | 会员信息 |

## 4. 歌曲对象字段

`my_tasks` 返回的 `items[]` 中每首歌包含：

```
id, title, duration, status, song_model, audio_url, cover_url,
finish_time, is_released, like_status, topics, user_basic.display_name, user_basic.avatar
```

- `status`：`pending` / `running` / `streaming` / `done` / `fail`
- `audio_url`：CDN 直链（`https://cdn.yinchaoyongxian.com/ai/facesong/mp3/<hash>.mp3`）
- `song_model`：`v4.5` / `v4.0` / `v3.5` 等

## 5. 播放器取源逻辑（源码还原）

```js
// 未完成（streaming）时用 webm 实时流
if (status === 'streaming') audioUrl = `${API}/v1/facesong/stream/webm/${id}`;
// 已完成（done）时用 audio_url（CDN 母带）
```

即：**完成态作品用 `audio_url` 母带**，这也是本扩展的首选源。

## 6. 下载门控的实测结论

- **UI 层**：`vipInfo.status !== 'active'` 时，点击下载会跳转会员页并提示「开通会员后下载音频」，不调用下载接口。
- **服务端**：即使携带有效 token 直接调用 `/v1/facesong_app/download`，仍返回
  `{"error_code":"general","message":"开通会员后下载音频"}`。
- **结论**：下载接口为 VIP 专属；但**播放母带 `audio_url` 不受门控**，且实测为 320kbps MP3，
  是平台最高交付音质（CDN 上不存在 wav/flac 等更高级位产物）。

## 7. 音质实测方法（本扩展采用）

- MP3：解析帧头（sync 0xFFE、版本、Layer III、码率索引）直接读真实码率。
- 其他容器：用 `文件大小 × 8 / 时长` 估算有效码率。
- 排序：无损（flac/wav/alac/pcm）> 码率 > 体积。

## 8. 法律与合规提醒

- 请仅访问你本人有权访问的数据。
- 不要绕过或破坏平台的访问控制、不要实施批量抓取。
- 本笔记仅作技术学习，使用者自行承担全部使用责任。
