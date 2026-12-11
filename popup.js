/* 音潮 MP3 下载器 —— popup UI
 * 后台每做一步都会推 {type:'progress'}，这里实时渲染成日志与行内状态。 */
'use strict';

var $ = function (s) { return document.querySelector(s); };
var ITEMS = [];
var TASKS = {};   /* id -> {row, btn, status, total, done} */
var RUNNING = 0;

/* ---------------- 日志 ---------------- */

function now() {
  return new Date().toLocaleTimeString('zh-CN', { hour12: false });
}

function log(msg, cls) {
  var el = $('#log');
  var line = document.createElement('div');
  if (cls) line.className = cls;
  var t = document.createElement('span');
  t.className = 't';
  t.textContent = '[' + now() + '] ';
  line.appendChild(t);
  line.appendChild(document.createTextNode(msg));
  el.appendChild(line);
  el.scrollTop = el.scrollHeight;
}

function setRunning(on) {
  RUNNING += on ? 1 : -1;
  if (RUNNING < 0) RUNNING = 0;
  var r = $('#running');
  r.hidden = RUNNING === 0;
  $('#downloadAll').disabled = RUNNING > 0;
}

function setProgress(pct) {
  var box = $('#progress');
  if (pct == null) { box.hidden = true; $('#progressBar').style.width = '0'; return; }
  box.hidden = false;
  $('#progressBar').style.width = Math.max(0, Math.min(100, pct)) + '%';
}

/* ---------------- 行内状态 ---------------- */

function rowOf(id) { return TASKS[id] && TASKS[id].row; }

function setRowStatus(id, text, cls) {
  var t = TASKS[id];
  if (!t || !t.status) return;
  t.status.textContent = text || '';
  t.status.className = 'status ' + (cls || 'idle');
}

function setRowBusy(id, on) {
  var t = TASKS[id];
  if (!t) return;
  if (t.row) t.row.classList.toggle('busy', !!on);
  if (t.btn) {
    t.btn.disabled = !!on;
    if (on) t.btn.textContent = '分析中';
  }
}

/* ---------------- 进度渲染 ---------------- */

function handleProgress(p) {
  if (!p || !p.stage) return;
  var id = p.itemId;
  var title = p.title || (id && (TASKS[id] && TASKS[id].title)) || '';

  if (p.stage === 'probe') {
    var t = TASKS[id];
    if (t) { t.total = p.total || t.total; if (p.status === 'ok' || p.status === 'fail') t.done++; }
    if (p.status === 'run') {
      setRowStatus(id, '探测「' + p.label + '」… (' + (p.index + 1) + '/' + p.total + ')', '');
      log('  · 探测「' + p.label + '」… (' + (p.index + 1) + '/' + p.total + ')');
    } else if (p.status === 'ok') {
      var d = p.detail || {};
      var q = d.kbps ? d.kbps + 'kbps' : (d.lossless ? '无损' : '');
      var txt = '✔ ' + p.label + ' ' + q + ' ' + fmtSize(d.size);
      setRowStatus(id, txt, 'ok');
      log('  ' + txt, 'ok');
      if (t && t.total) setProgress((t.done / t.total) * 90);
    } else {
      setRowStatus(id, '✘ ' + p.label + ' ' + (p.reason || '不可用'), 'fail');
      log('  ✘ ' + p.label + ' ' + (p.reason || '不可用'), 'bad');
      if (t && t.total) setProgress((t.done / t.total) * 90);
    }
    return;
  }

  if (p.stage === 'choose') {
    if (p.best) {
      var q = p.best.kbps ? p.best.kbps + 'kbps' : (p.best.lossless ? '无损' : '');
      var txt = '选定「' + p.best.label + '」 ' + q + ' ' + fmtSize(p.best.size);
      setRowStatus(id, txt, 'ok');
      log(txt, 'ok');
    } else {
      setRowStatus(id, '没有可用音源', 'fail');
      log('✘ ' + title + ' 没有可用音源', 'bad');
    }
    return;
  }

  if (p.stage === 'download') {
    setRowStatus(id, '已提交下载 → ' + p.filename, '');
    log('↓ 已提交下载 ' + p.filename + '（用时 ' + p.elapsed + 'ms）', 'run');
    return;
  }

  if (p.stage === 'downloadState') {
    if (p.state === 'complete') {
      setRowStatus(id, '下载完成 ✔', 'ok');
      log('✔ 下载完成 ' + (p.filename || p.title), 'ok');
    } else {
      setRowStatus(id, '下载中断 ' + (p.error || ''), 'fail');
      log('✘ 下载中断 ' + (p.filename || p.title) + ' ' + (p.error || ''), 'bad');
    }
    return;
  }

  if (p.stage === 'error') {
    setRowStatus(id, '出错：' + p.error, 'fail');
    log('✘ ' + (p.title || title) + '：' + p.error, 'bad');
    return;
  }
}

chrome.runtime.onMessage.addListener(function (msg) {
  if (msg && msg.type === 'progress') handleProgress(msg.payload);
});

/* ---------------- 通用 ---------------- */

function send(msg) {
  return new Promise(function (resolve) { chrome.runtime.sendMessage(msg, resolve); });
}

function fmtDur(d) {
  if (!d && d !== 0) return '--:--';
  var m = Math.floor(d / 60), s = Math.floor(d % 60);
  return m + ':' + String(s).padStart(2, '0');
}

function fmtSize(b) {
  if (!b && b !== 0) return '';
  if (b > 1048576) return (b / 1048576).toFixed(2) + ' MB';
  return Math.round(b / 1024) + ' KB';
}

/* ---------------- 登录态 ---------------- */

function renderLogin(st) {
  var el = $('#login');
  if (st.ok && st.token) {
    var name = '账号';
    if (st.user) name = st.user.name || st.user.phone || ('id ' + st.user.id);
    el.textContent = '已登录：' + name;
    el.className = 'login ok';
  } else {
    el.textContent = '未检测到登录态：请先打开并登录 web.yinchaoyongxian.com';
    el.className = 'login bad';
  }
}

/* ---------------- 列表 ---------------- */

function renderList() {
  var box = $('#list');
  TASKS = {};
  if (!ITEMS.length) {
    box.innerHTML = '<div class="empty">账号下没有作品</div>';
    return;
  }
  box.innerHTML = '';
  ITEMS.forEach(function (it) {
    var row = document.createElement('div');
    row.className = 'row';
    row.setAttribute('data-id', it.id);

    var meta = document.createElement('div');
    meta.className = 'meta';
    var t = document.createElement('div');
    t.className = 'title';
    t.textContent = it.title;
    t.title = it.title;
    var sub = document.createElement('div');
    sub.className = 'sub';
    sub.textContent = [it.model || '-', fmtDur(it.duration), it.status, it.author || '']
      .filter(Boolean).join(' · ');
    var status = document.createElement('div');
    status.className = 'status idle';
    meta.appendChild(t);
    meta.appendChild(sub);
    meta.appendChild(status);

    var btn = document.createElement('button');
    btn.className = 'dl';
    btn.textContent = '下载';
    btn.addEventListener('click', function () { downloadItem(it); });

    row.appendChild(meta);
    row.appendChild(btn);
    box.appendChild(row);

    TASKS[it.id] = { row: row, btn: btn, status: status, title: it.title, total: 0, done: 0 };
  });
}

async function loadList() {
  var box = $('#list');
  box.innerHTML = '<div class="empty">拉取中…</div>';
  var res = await send({ action: 'list' });
  if (!res.ok) {
    box.innerHTML = '<div class="empty">' + (res.error || '拉取失败') + '</div>';
    log(res.error || '拉取失败', 'bad');
    return;
  }
  ITEMS = res.items || [];
  renderList();
  log('已拉取 ' + ITEMS.length + ' 首作品', 'ok');
}

/* ---------------- 下载 ---------------- */

async function downloadItem(item) {
  if (!TASKS[item.id]) return;
  setRunning(true);
  setRowBusy(item.id, true);
  setRowStatus(item.id, '开始分析音源…', '');
  log('▶ 分析音源：' + item.title, 'run');

  var res = await send({ action: 'download', item: item });

  setRowBusy(item.id, false);
  if (!res.ok) {
    setRowStatus(item.id, '失败：' + (res.error || ''), 'fail');
    log('✗ ' + item.title + '：' + (res.error || '失败'), 'bad');
    if (TASKS[item.id].btn) TASKS[item.id].btn.textContent = '重试';
    if (res.code === 401) renderLogin({ ok: true, token: '' });
  } else {
    var q = res.kbps ? res.kbps + 'kbps' : (res.lossless ? '无损' : '');
    setRowStatus(item.id, '已下载 ' + q + ' ' + fmtSize(res.size), 'ok');
    log('✔ ' + item.title + ' ← ' + res.label + ' ' + q + ' ' + fmtSize(res.size) +
        ' → ' + res.filename, 'ok');
    TASKS[item.id].row.classList.add('done');
    TASKS[item.id].btn.textContent = '已下载';
  }
  setProgress(null);
  setRunning(false);
}

async function downloadAll() {
  var pool = ITEMS.filter(function (i) { return i.status === 'done'; });
  if (!pool.length) pool = ITEMS;
  if (!pool.length) { log('没有可下载的作品', 'bad'); return; }

  log('开始下载 ' + pool.length + ' 首（自动选最高音质）', 'run');
  for (var i = 0; i < pool.length; i++) {
    log('[' + (i + 1) + '/' + pool.length + '] ' + pool[i].title);
    await downloadItem(pool[i]);
  }
  log('全部完成', 'ok');
}

/* ---------------- 启动 ---------------- */

document.addEventListener('DOMContentLoaded', function () {
  $('#refresh').addEventListener('click', loadList);
  $('#downloadAll').addEventListener('click', downloadAll);
  $('#openSite').addEventListener('click', function () { send({ action: 'openSite' }); });
  $('#clearLog').addEventListener('click', function () { $('#log').innerHTML = ''; });

  send({ action: 'status' }).then(function (st) {
    renderLogin(st);
    if (st.ok && st.token) return loadList();
  });
});
