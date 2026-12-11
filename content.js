/* 音潮 MP3 下载器 —— content script
 * 作用：在音潮站点页面内读取 localStorage 里的登录态，同步给扩展后台。
 * 后台不直接共享页面的 JS 世界，所以由本脚本代为读取。 */
(function () {
  'use strict';

  var KEY = 'yinchao_token';
  var USER = 'yinchao_user';

  function push() {
    try {
      var token = localStorage.getItem('token') || '';
      var user = localStorage.getItem('user') || '';
      chrome.storage.local.set({
        yinchao_token: token,
        yinchao_user: user,
        yinchao_seen: Date.now()
      });
    } catch (e) {
      /* 忽略：页面可能处于异常状态 */
    }
  }

  push();
  // 登录可能发生在页面加载之后，storage 事件又只在“其他上下文”触发，
  // 所以这里轮询兜底，保证后台拿到的是最新 token。
  setInterval(push, 2000);

  // 后台主动来取（例如弹窗刚打开时）。
  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (msg && msg.action === 'readToken') {
      push();
      sendResponse({
        token: localStorage.getItem('token') || '',
        user: localStorage.getItem('user') || ''
      });
    }
    return false;
  });
})();
