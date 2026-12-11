/* 音潮 MP3 下载器 —— background service worker (MV3)
 * 职责：拿登录态 -> 拉「我的创作」-> 枚举全部音源 -> 实测码率选最高 -> 下载。
 * 运行期通过 chrome.runtime.sendMessage({type:'progress'}) 把每一步推给弹窗，
 * 让操作者能看到「在干嘛」，而不是干等。 */
'use strict';

var API = 'https://app.yinchaoyongxian.com/api';
var SITE = 'https://web.yinchaoyongxian.com';

/* 下载任务 -> 歌曲 的映射，用于把 chrome.downloads 状态变化回推到对应行。 */
var downloadMeta = {};

/* ---------------- 小工具 ---------------- */

function chromePromise(fn, args) {
  return new Promise(function (resolve, reject) {
    var a = (args || []).concat([function (result) {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve(result);
    }]);
    fn.apply(null, a);
  });
}

/* 向弹窗广播一条进度；弹窗关闭时静默丢弃。 */
function emit(payload) {
  return chrome.runtime.sendMessage({ type: 'progress', payload: payload }).catch(function () {});
}

function sanitize(name) {
  return String(name || 'song').replace(/[\\/:*?"<>|]+/g, '_').trim().slice(0, 80) || 'song';
}

function parseUser(raw) {
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (e) { return null; }
}

function fmtSize(b) {
  if (!b && b !== 0) return '';
  if (b > 1048576) return (b / 1048576).toFixed(2) + ' MB';
  return Math.round(b / 1024) + ' KB';
}

/* ---------------- 登录态 ---------------- */

function readTokenFromPage(tabId) {
  return chrome.scripting.executeScript({
    target: { tabId: tabId },
    func: function () {
      return {
        token: localStorage.getItem('token') || '',
        user: localStorage.getItem('user') || ''
      };
    }
  }).then(function (frames) {
    var d = (frames && frames[0] && frames[0].result) || {};
    if (d.token) {
      return chrome.storage.local.set({
        yinchao_token: d.token,
        yinchao_user: d.user || '',
        yinchao_seen: Date.now()
      }).then(function () { return d; });
    }
    return d;
  });
}

function getToken() {
  return chrome.storage.local.get(['yinchao_token', 'yinchao_user']).then(function (s) {
    if (s.yinchao_token) {
      return { token: s.yinchao_token, user: s.yinchao_user };
    }
    return chrome.tabs.query({}).then(function (tabs) {
      var hit = tabs.filter(function (t) { return t.url && t.url.indexOf(SITE) === 0; });
      return hit.reduce(function (p, tab) {
        return p.then(function (acc) {
          if (acc) return acc;
          return readTokenFromPage(tab.id).then(function (d) {
            return d && d.token ? d : null;
          }).catch(function () { return null; });
        });
      }, Promise.resolve(null)).then(function (d) {
        return d || { token: '', user: '' };
      });
    });
  });
}

/* ---------------- 接口 ---------------- */

function apiFetch(path, token, options) {
  var opts = options || {};
  var headers = Object.assign({ 'Accept': '*/*' }, opts.headers || {});
  if (token) headers['Authorization'] = 'Bearer ' + token;
  return fetch(API + path, Object.assign({}, opts, { headers: headers }));
}

function listSongs(token) {
  var items = [];
  function page(offset) {
    return apiFetch('/v1/facesong/my_tasks?p=0&limit=20&offset=' + offset, token).then(function (r) {
      if (r.status === 401) {
        var e = new Error('登录已失效，请在音潮重新登录后再试');
        e.code = 401;
        throw e;
      }
      if (!r.ok) throw new Error('获取作品列表失败：HTTP ' + r.status);
      return r.json();
    }).then(function (d) {
      var batch = Array.isArray(d) ? d : (d && d.items) || [];
      items = items.concat(batch);
      if (batch.length < 20) return items;
      if (offset > 2000) return items;
      return page(offset + 20);
    });
  }
  return page(0);
}

function norm(it) {
  var u = it.user_basic || {};
  return {
    id: it.id,
    title: it.title || '未命名',
    status: it.status,
    duration: it.duration,
    model: it.song_model || '',
    audio_url: it.audio_url || '',
    cover_url: it.cover_url || '',
    finish_time: it.finish_time,
    author: u.display_name || ''
  };
}

/* ---------------- 音源枚举 ---------------- */

function candidateUrls(item) {
  var out = [];
  if (item.audio_url) out.push({ label: '播放源', url: item.audio_url });
  out.push({ label: 'MP3流', url: API + '/v1/facesong/stream/' + item.id });
  out.push({ label: 'WebM流', url: API + '/v1/facesong/stream/webm/' + item.id });
  return out;
}

function getDownloadFileUrl(item, token) {
  return apiFetch('/v1/facesong_app/download', token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ song_id: item.id, download_type: 'audio', task_id: '' })
  }).then(function (r) {
    if (!r.ok) return { ok: false, reason: 'HTTP ' + r.status };
    return r.json().then(function (d) {
      if (d && d.file_url) return { ok: true, url: d.file_url };
      return { ok: false, reason: (d && (d.message || d.detail)) || '无 file_url' };
    });
  }).catch(function (e) { return { ok: false, reason: String(e && e.message || e) }; });
}

/* ---------------- 音质实测 ---------------- */

var MP3_BR_MPEG1_L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
var MP3_BR_MPEG2_L3 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];

function mp3Bitrate(blob) {
  return blob.slice(0, 65536).arrayBuffer().then(function (buf) {
    var v = new DataView(buf);
    var n = buf.byteLength;
    for (var i = 0; i + 4 <= n; i++) {
      if (v.getUint8(i) !== 0xFF) continue;
      var b1 = v.getUint8(i + 1);
      if ((b1 & 0xE0) !== 0xE0) continue;
      var version = (b1 >> 3) & 0x03;
      var layer = (b1 >> 1) & 0x03;
      if (layer !== 1) continue;
      var b2 = v.getUint8(i + 2);
      var idx = (b2 >> 4) & 0x0F;
      if (idx === 0 || idx === 15) continue;
      var br = (version === 3) ? MP3_BR_MPEG1_L3[idx] : MP3_BR_MPEG2_L3[idx];
      if (br) return br * 1000;
    }
    return 0;
  }).catch(function () { return 0; });
}

function extFrom(url, type) {
  var m = (url || '').match(/\.(mp3|webm|flac|wav|m4a|ogg|opus)(?:\?|#|$)/i);
  if (m) return '.' + m[1].toLowerCase();
  if (/mpeg|mp3/.test(type || '')) return '.mp3';
  if (/flac/.test(type || '')) return '.flac';
  if (/wav|x-wav/.test(type || '')) return '.wav';
  if (/webm/.test(type || '')) return '.webm';
  if (/ogg|opus/.test(type || '')) return '.ogg';
  return '.bin';
}

function probeUrl(url, duration) {
  return fetch(url, { credentials: 'omit' }).then(function (r) {
    if (!r.ok) return { ok: false, reason: 'HTTP ' + r.status };
    return r.blob().then(function (blob) {
      if (blob.size < 1024) return { ok: false, reason: '内容过小' };
      var type = blob.type || '';
      var lossless = /flac|wav|x-wav|alac|pcm_/.test(type) || /\.(flac|wav)$/i.test(url);
      var ext = extFrom(url, type);
      return mp3Bitrate(blob).then(function (br) {
        var kbps = 0;
        if (br) kbps = Math.round(br / 1000);
        else if (duration && duration > 0) kbps = Math.round(blob.size * 8 / duration / 1000);
        return {
          ok: true, url: url, size: blob.size, type: type, ext: ext,
          lossless: lossless, bitrate: br || 0, kbps: kbps
        };
      });
    });
  }).catch(function (e) { return { ok: false, reason: String(e && e.message || e) }; });
}

function scoreOf(p) {
  if (!p) return -11;
  if (p.lossless) return 1e9 + p.size;
  if (p.kbps) return p.kbps;
  return p.size / 1000000;
}

/* 枚举 + 实测，逐步回调 onProgress。 */
function analyzeItem(item, token, onProgress) {
  var cands = candidateUrls(item);
  return getDownloadFileUrl(item, token).then(function (dl) {
    if (dl.ok) {
      cands.push({ label: '下载接口', url: dl.url });
    } else if (onProgress) {
      // 下载接口多半是 VIP 门控，明确告诉用户原因，而不是静默消失。
      onProgress({ stage: 'probe', label: '下载接口', status: 'fail', reason: dl.reason });
    }
    var total = cands.length;
    var done = 0;
    return cands.reduce(function (p, c) {
      return p.then(function (acc) {
        if (onProgress) onProgress({ stage: 'probe', index: done, total: total, label: c.label, status: 'run' });
        return probeUrl(c.url, item.duration).then(function (r) {
          done++;
          if (r && r.ok) {
            r.label = c.label;
            acc.push(r);
            if (onProgress) onProgress({
              stage: 'probe', index: done - 1, total: total, label: c.label,
              status: 'ok', detail: {
                size: r.size, kbps: r.kbps, ext: r.ext, type: r.type, lossless: r.lossless
              }
            });
          } else if (onProgress) {
            onProgress({
              stage: 'probe', index: done - 1, total: total, label: c.label,
              status: 'fail', reason: (r && r.reason) || '不可用'
            });
          }
          return acc;
        });
      });
    }, Promise.resolve([]));
  }).then(function (probed) {
    probed.sort(function (a, b) { return scoreOf(b) - scoreOf(a); });
    var best = probed[0] || null;
    if (onProgress) {
      onProgress({
        stage: 'choose', best: best ? {
          label: best.label, size: best.size, kbps: best.kbps,
          ext: best.ext, lossless: best.lossless
        } : null
      });
    }
    return { probed: probed, best: best };
  });
}

/* ---------------- 下载 ---------------- */

function downloadOne(item, token, onProgress) {
  var started = Date.now();
  return analyzeItem(item, token, onProgress).then(function (res) {
    if (!res.best) throw new Error('该歌曲没有任何可用音源');
    var best = res.best;
    var filename = '音潮/' + sanitize(item.title) + best.ext;
    return chromePromise(chrome.downloads.download, [{
      url: best.url,
      filename: filename,
      conflictAction: 'uniquify',
      saveAs: false
    }]).then(function (downloadId) {
      downloadMeta[downloadId] = { itemId: item.id, title: item.title, filename: filename };
      if (onProgress) {
        onProgress({
          stage: 'download', downloadId: downloadId, filename: filename,
          elapsed: Date.now() - started
        });
      }
      return {
        ok: true,
        filename: filename,
        downloadId: downloadId,
        label: best.label,
        ext: best.ext,
        size: best.size,
        kbps: best.kbps,
        lossless: best.lossless,
        probed: res.probed.map(function (p) {
          return { label: p.label, size: p.size, type: p.type, ext: p.ext, kbps: p.kbps, lossless: p.lossless, url: p.url };
        })
      };
    });
  });
}

/* 下载状态变化 -> 回推弹窗（完成 / 失败）。 */
chrome.downloads.onChanged.addListener(function (delta) {
  var meta = downloadMeta[delta.id];
  if (!meta) return;
  if (delta.state && (delta.state.current === 'complete' || delta.state.current === 'interrupted')) {
    emit({
      stage: 'downloadState', downloadId: delta.id, itemId: meta.itemId,
      title: meta.title, filename: meta.filename,
      state: delta.state.current,
      error: delta.error ? (delta.error.current || '') : ''
    });
  }
});

/* ---------------- 消息入口 ---------------- */

chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  (function () {
    if (!msg || !msg.action) throw new Error('非法请求');

    if (msg.action === 'status') {
      return getToken().then(function (t) {
        sendResponse({ ok: true, token: t.token, user: parseUser(t.user) });
      });
    }

    if (msg.action === 'list') {
      return getToken().then(function (t) {
        if (!t.token) throw new Error('未检测到登录态：请先打开并登录 web.yinchaoyongxian.com');
        return listSongs(t.token).then(function (raw) {
          sendResponse({ ok: true, items: raw.map(norm) });
        });
      });
    }

    if (msg.action === 'analyze') {
      return getToken().then(function (t) {
        if (!t.token) throw new Error('未检测到登录态');
        var itemId = msg.item.id;
        return analyzeItem(msg.item, t.token, function (p) {
          p.itemId = itemId; p.title = msg.item.title;
          return emit(p);
        }).then(function (res) {
          sendResponse({
            ok: true,
            best: res.best,
            probed: res.probed.map(function (p) {
              return { label: p.label, size: p.size, type: p.type, ext: p.ext, kbps: p.kbps, lossless: p.lossless, url: p.url };
            })
          });
        });
      });
    }

    if (msg.action === 'download') {
      return getToken().then(function (t) {
        if (!t.token) throw new Error('未检测到登录态');
        var itemId = msg.item.id;
        return downloadOne(msg.item, t.token, function (p) {
          p.itemId = itemId; p.title = msg.item.title;
          return emit(p);
        }).then(function (r) {
          sendResponse(r);
        }).catch(function (e) {
          emit({ stage: 'error', itemId: itemId, title: msg.item.title, error: e.message });
          throw e;
        });
      });
    }

    if (msg.action === 'openSite') {
      return chrome.tabs.create({ url: SITE + '/studio/my-music' }).then(function () {
        sendResponse({ ok: true });
      });
    }

    throw new Error('未知动作：' + msg.action);
  })().catch(function (e) {
    sendResponse({ ok: false, error: e.message, code: e.code || 0 });
  });
  return true;
});
