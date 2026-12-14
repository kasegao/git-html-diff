'use strict';
// git html-diff stop：起動したサーバーを止める。

const fs = require('fs');
const path = require('path');
const http = require('http');
const { SERVERS, APP } = require('./state.js');

const HELP = `使い方: git html-diff stop [--port <番号>]

  動いているサーバーを止める。--port を付けると、そのポートのサーバーだけを止める`;

const args = process.argv.slice(3);
let only = null;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '-h' || args[i] === '--help') { console.log(HELP); process.exit(0); }
  else if (args[i] === '--port') only = +args[++i];
  else { console.error(`知らない引数です: ${args[i]}`); process.exit(1); }
}

const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// そのポートで答えるのが、記録と同じプロセス番号の git-html-diff かを確かめる
function whoami(port) {
  return new Promise(resolve => {
    const req = http.get({ host: '127.0.0.1', port, path: '/api/whoami', timeout: 1500 }, res => {
      let body = '';
      res.on('data', c => { body += c; });
      res.on('end', () => { try { resolve(JSON.parse(body)); } catch { resolve(null); } });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
  });
}

async function main() {
  let files = [];
  try { files = fs.readdirSync(SERVERS).filter(f => f.endsWith('.json')); } catch { /* まだ1度も起動していない */ }
  let stopped = 0;
  for (const f of files) {
    const file = path.join(SERVERS, f);
    let rec;
    try { rec = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { fs.rmSync(file, { force: true }); continue; }
    if (only && rec.port !== only) continue;
    const me = await whoami(rec.port);
    // 記録だけが残っているもの（強制終了したときなど）は、記録を消すだけにする
    if (!me || me.app !== APP || me.pid !== rec.pid || !alive(rec.pid)) { fs.rmSync(file, { force: true }); continue; }
    process.kill(rec.pid, 'SIGTERM');
    for (let i = 0; i < 30 && alive(rec.pid); i++) await sleep(100);
    if (alive(rec.pid)) { console.error(`止まりませんでした: ${rec.url}（プロセス ${rec.pid}）`); continue; }
    fs.rmSync(file, { force: true });
    console.log(`止めました: ${rec.url}${rec.repo ? `（${rec.repo}）` : ''}`);
    stopped++;
  }
  if (!stopped) console.log(only ? `ポート ${only} で動いているサーバーはありません` : '動いているサーバーはありません');
}

main();
