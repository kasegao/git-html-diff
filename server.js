'use strict';
// HTML の差分を見る Web アプリのサーバー。手元のリポジトリーだけを、127.0.0.1 で配る。

const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { promisify } = require('util');
const execFile = promisify(cp.execFile);

const HELP = `使い方: git html-diff [<リポジトリー>] [--dir <ディレクトリー>]... [--port <番号>] [--no-open]
       git html-diff export [<版> [<版>]] [-- <パス>...]   変更を1枚のページに書き出す（git html-diff export -h）
       git html-diff stop [--port <番号>]                 動いているサーバーを止める

  <リポジトリー>  最初に開くリポジトリー。省くと、今いるディレクトリーのリポジトリーを開く
  --dir <dir>     直下にあるリポジトリーを、選ぶ画面の候補に出す。何度でも指定できる
                  リポジトリーの外で起動して省くと、今いるフォルダーを使う
  --port <n>      待ち受けるポート（既定は 4380。使用中なら次の番号）
  --no-open       ブラウザーを開かない`;

const home = p => path.resolve(p.replace(/^~(?=$|\/)/, os.homedir()));
const opt = { start: null, parents: [], port: 4380, open: true };
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a === '-h' || a === '--help') { console.log(HELP); process.exit(0); }
  else if (a === '--dir') opt.parents.push(home(process.argv[++i]));
  else if (a === '--port') opt.port = +process.argv[++i];
  else if (a === '--no-open') opt.open = false;
  else if (a.startsWith('-') || opt.start) { console.error(`知らない引数です: ${a}`); process.exit(1); }
  else opt.start = home(a);
}

const PUBLIC = path.join(__dirname, 'public');
const WORKTREE = 'WORKTREE';
const isHtml = p => /\.html?$/i.test(p);
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8',
};

// ---------- リポジトリー ----------

const { RECENT, SERVERS, APP } = require('./state.js');
const RECENT_MAX = 20;

// 中身のない .git ディレクトリーもあるので、HEAD があるか、worktree の gitdir を指すかで見分ける
function isRepo(dir) {
  const g = path.join(dir, '.git');
  try {
    const st = fs.statSync(g);
    if (st.isDirectory()) return fs.existsSync(path.join(g, 'HEAD'));
    return fs.readFileSync(g, 'utf8').startsWith('gitdir:');
  } catch { return false; }
}

const repoAt = (dir, name) => ({ id: Buffer.from(dir).toString('base64url'), name: name || path.basename(dir), path: dir });

// 指定したパスを含むリポジトリーの最上位。リポジトリーでなければ null
async function toplevel(dir) {
  try {
    const { stdout } = await execFile('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8' });
    return stdout.trim() || null;
  } catch { return null; }
}

// 指定したフォルダーの直下にあるリポジトリーを集める
function scan() {
  const found = [];
  for (const dir of opt.parents) {
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      const sub = path.join(dir, e.name);
      if (e.isDirectory() && !e.name.startsWith('.') && isRepo(sub)) found.push(repoAt(sub));
    }
  }
  return found.sort((a, b) => a.name.localeCompare(b.name));
}

function readRecent() {
  try { return JSON.parse(fs.readFileSync(RECENT, 'utf8')).filter(p => typeof p === 'string' && isRepo(p)); } catch { return []; }
}

function remember(dir) {
  const list = [dir, ...readRecent().filter(p => p !== dir)].slice(0, RECENT_MAX);
  try {
    fs.mkdirSync(path.dirname(RECENT), { recursive: true });
    fs.writeFileSync(RECENT, JSON.stringify(list, null, 2) + '\n');
  } catch (e) { console.error(`最近開いたリポジトリーを残せませんでした: ${e.message}`); }
}

// id はリポジトリーの絶対パスを base64url にしたもの。URL に残した id は、サーバーを起動し直しても使える
function repoOf(id) {
  const dir = Buffer.from(id, 'base64url').toString();
  if (!path.isAbsolute(dir) || !isRepo(dir)) throw httpError(404, 'リポジトリーが見つかりません');
  return repoAt(dir);
}

// 版は、コミットの SHA か HEAD か作業ツリーだけを受け付ける（git のオプションとして読まれないように）
function checkRev(rev) {
  if (rev === WORKTREE || rev === 'HEAD' || /^[0-9a-f]{4,40}$/i.test(rev)) return rev;
  throw httpError(400, `版の指定が正しくありません: ${rev}`);
}

function checkPath(root, p) {
  const abs = path.resolve(root, p);
  const rel = path.relative(root, abs);
  if (!p || p.startsWith('-') || !rel || rel.startsWith('..') || path.isAbsolute(rel) || rel.split(path.sep)[0] === '.git') throw httpError(400, 'パスの指定が正しくありません');
  return abs;
}

async function git(root, args, encoding = 'utf8') {
  const { stdout } = await execFile('git', ['-c', 'core.quotePath=false', ...args], { cwd: root, encoding, maxBuffer: 1 << 30 });
  return stdout;
}

function httpError(status, message) { return Object.assign(new Error(message), { status }); }

// ---------- API ----------

async function apiTree(r, q) {
  const root = r.path;
  const list = await git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']);
  const files = new Set(list.split('\0').filter(isHtml));
  const changed = {};
  if (q.a) {
    const a = checkRev(q.a), b = checkRev(q.b || 'HEAD');
    if (a !== WORKTREE) {
      const args = ['diff', '--name-status', '-z', '-M', '--no-ext-diff', a];
      if (b !== WORKTREE) args.push(b);
      const tok = (await git(root, args)).split('\0');
      for (let i = 0; i < tok.length - 1;) {
        const st = tok[i++];
        if (/^[RC]/.test(st)) { const o = tok[i++], n = tok[i++]; if (isHtml(n)) { changed[n] = 'R'; files.add(n); } if (isHtml(o) && st[0] === 'R') { changed[o] = 'D'; files.add(o); } }
        else { const p = tok[i++]; if (isHtml(p)) { changed[p] = st[0]; files.add(p); } }
      }
    }
  }
  return { files: [...files].sort(), changed };
}

async function apiLog(r, q) {
  const root = r.path;
  const args = ['log', '--format=%x1e%H%x1f%h%x1f%an%x1f%ad%x1f%s', '--date=format:%Y-%m-%d %H:%M', '-n', String(Math.min(+q.limit || 300, 2000))];
  let file = null;
  if (q.path) { file = q.path; checkPath(root, file); args.push('--follow', '--name-only', '--', file); }
  let out = '';
  try { out = await git(root, args); } catch (e) { if (!/does not have any commits/.test(e.stderr || '')) throw e; }
  const commits = out.split('\x1e').filter(Boolean).map(rec => {
    const [head, ...rest] = rec.split('\n');
    const [sha, short, author, date, subject] = head.split('\x1f');
    const p = rest.map(s => s.trim()).filter(Boolean)[0];
    return { sha, short, author, date, subject, path: file ? (p || file) : undefined };
  });
  const st = await git(root, ['status', '--porcelain', '-z', '--untracked-files=all', '--', ...(file ? [file] : [])]);
  const head = await git(root, ['rev-parse', '--verify', '--quiet', 'HEAD']).catch(() => '');
  return { commits, dirty: st.length > 0, head: head.trim() };
}

async function blob(r, rev, p) {
  const root = r.path;
  const abs = checkPath(root, p);
  if (rev === WORKTREE) {
    try { return fs.readFileSync(abs); } catch { return null; }
  }
  try { return await git(root, ['show', `${rev}:${path.relative(root, abs).split(path.sep).join('/')}`], 'buffer'); } catch { return null; }
}

// ---------- HTTP ----------

function send(res, status, body, type, extra = {}) {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', ...extra });
  res.end(body);
}

const server = http.createServer(async (req, res) => {
  try {
    // ほかのサイトが名前解決を差し替えて、このサーバーを読むことを防ぐ
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host || '')) return send(res, 403, 'Forbidden', 'text/plain');
    const url = new URL(req.url, 'http://localhost');
    const q = Object.fromEntries(url.searchParams);
    const p = decodeURIComponent(url.pathname);

    if (p === '/api/whoami') return send(res, 200, JSON.stringify({ app: APP, pid: process.pid }), TYPES['.json']);
    if (p === '/api/repos') {
      return send(res, 200, JSON.stringify({ start: startRepo, recent: readRecent().map(d => repoAt(d)), parents: opt.parents, scanned: scan() }), TYPES['.json']);
    }
    // パスを受け取って開く。リポジトリーの中のディレクトリーなら、その最上位を開く
    if (p === '/api/open') {
      const dir = q.path ? await toplevel(home(q.path)) : null;
      if (!dir) throw httpError(404, `git のリポジトリーではありません: ${q.path || ''}`);
      remember(dir);
      return send(res, 200, JSON.stringify(repoAt(dir)), TYPES['.json']);
    }
    if (p === '/api/tree') return send(res, 200, JSON.stringify(await apiTree(repoOf(q.repo), q)), TYPES['.json']);
    if (p === '/api/log') return send(res, 200, JSON.stringify(await apiLog(repoOf(q.repo), q)), TYPES['.json']);

    // /blob/<リポジトリー>/<版>/<パス>：文書の中の相対パスも、同じ版のファイルを読む
    const m = p.match(/^\/blob\/([^/]+)\/([^/]+)\/(.+)$/);
    if (m) {
      const r = repoOf(m[1]), rev = checkRev(m[2]);
      const body = await blob(r, rev, m[3]);
      if (!body) return send(res, 404, 'この版にはファイルがありません', 'text/plain; charset=utf-8');
      // 同じコミットの中身は変わらないので、ブラウザーに残してよい
      const cache = /^[0-9a-f]{40}$/i.test(rev) ? { 'Cache-Control': 'private, max-age=86400, immutable' } : {};
      return send(res, 200, body, TYPES[path.extname(m[3]).toLowerCase()] || 'application/octet-stream', cache);
    }

    const file = p === '/' ? 'index.html' : p.slice(1);
    const abs = path.resolve(PUBLIC, file);
    if (!abs.startsWith(PUBLIC + path.sep) || !fs.existsSync(abs)) return send(res, 404, 'Not Found', 'text/plain');
    return send(res, 200, fs.readFileSync(abs), TYPES[path.extname(abs)] || 'application/octet-stream');
  } catch (e) {
    send(res, e.status || 500, JSON.stringify({ error: (e.stderr || e.message || '').toString().trim() }), TYPES['.json']);
  }
});

// 動いている間だけ記録を置き、git html-diff stop が見つけられるようにする
function record(port, url) {
  const file = path.join(SERVERS, `${port}.json`);
  try {
    fs.mkdirSync(SERVERS, { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ pid: process.pid, port, url, repo: startRepo && startRepo.path }) + '\n');
  } catch (e) { console.error(`サーバーの記録を残せませんでした: ${e.message}`); return; }
  const clean = () => { try { fs.rmSync(file, { force: true }); } catch { /* 消せなくても、stop が後で片付ける */ } };
  process.on('exit', clean);
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => process.exit(0));
}

// 使用中のポートなら、次の番号を試す。起動したときの処理は、実際に待ち受けたポートで1度だけ行う
function listen(port) {
  let tries = 20;
  server.on('error', e => {
    if (e.code === 'EADDRINUSE' && tries-- > 0) return server.listen(++port, '127.0.0.1');
    console.error(e.message); process.exit(1);
  });
  server.once('listening', () => {
    const { port } = server.address();
    const url = `http://127.0.0.1:${port}/`;
    console.log(`git-html-diff: ${url}${startRepo ? `（${startRepo.path}）` : ''}`);
    record(port, url);
    if (opt.open) {
      const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open';
      cp.spawn(opener, [url], { detached: true, stdio: 'ignore' }).unref();
    }
  });
  server.listen(port, '127.0.0.1');
}

let startRepo = null;
(async () => {
  // npm start で起動したときは、npm を呼んだディレクトリーを今いる場所とみなす
  const dir = await toplevel(opt.start || process.env.INIT_CWD || process.cwd());
  if (opt.start && !dir) { console.error(`git のリポジトリーではありません: ${opt.start}`); process.exit(1); }
  if (dir) { startRepo = repoAt(dir); remember(dir); }
  // リポジトリーの外で起動し、--dir もなければ、今いるフォルダーの直下から候補を探す
  else if (!opt.parents.length) opt.parents.push(path.resolve(process.env.INIT_CWD || process.cwd()));
  listen(opt.port);
})();
