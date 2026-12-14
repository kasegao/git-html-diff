'use strict';
// 設定や実行中のサーバーの記録を置く場所。server.js と stop.js が使う
const os = require('os');
const path = require('path');

const CONFIG = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'git-html-diff');

module.exports = {
  RECENT: path.join(CONFIG, 'recent.json'),
  // 動いているサーバーごとに、<ポート>.json を1つ置く
  SERVERS: path.join(CONFIG, 'servers'),
  APP: 'git-html-diff',
};
