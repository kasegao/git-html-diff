'use strict';
// git html-diff export：git diff と同じように版を指定し、変更のある .html を1枚の確認用ページにまとめて開く。

const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { pathToFileURL } = require('url');

const HELP = `使い方: git html-diff export [オプション] [<版> [<版>]] [-- <パス>...]

  git html-diff export                 HEAD と作業ツリーを比べる
  git html-diff export main            main と作業ツリーを比べる
  git html-diff export main...HEAD     分岐点と HEAD を比べる（PR と同じ範囲）
  git html-diff export A B / A..B      A と B を比べる
  git html-diff export --staged        HEAD とステージ済みの内容を比べる

オプション:
  --staged, --cached   作業ツリーの代わりに、ステージ済みの内容と比べる
  -o, --out <file>     確認用ページの書き出し先（既定は一時ディレクトリー）
  --no-open            書き出すだけで、ブラウザーでは開かない
  -h, --help           この説明を表示する`;

function die(msg) {
  process.stderr.write(`git html-diff export: ${msg}\n`);
  process.exit(1);
}

function git(args) {
  try {
    return cp.execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    die((e.stderr || e.message).toString().trim());
  }
}

function parseArgs(argv) {
  const o = { revs: [], paths: [], staged: false, out: null, open: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { o.paths = argv.slice(i + 1); break; }
    if (a === '-h' || a === '--help') { process.stdout.write(HELP + '\n'); process.exit(0); }
    if (a === '--staged' || a === '--cached') o.staged = true;
    else if (a === '--no-open') o.open = false;
    else if (a === '-o' || a === '--out') { o.out = argv[++i]; if (!o.out) die(`${a} には書き出し先が要ります`); }
    else if (a.startsWith('-')) die(`知らないオプションです: ${a}`);
    else o.revs.push(a);
  }
  if (o.revs.length > 2) die('版は2つまでです');
  return o;
}

function commitSide(rev, label) {
  const sha = git(['rev-parse', '--verify', '--quiet', `${rev}^{commit}`]).trim();
  if (!sha) die(`版が見つかりません: ${rev}`);
  return { kind: 'commit', sha, label: label || sha.startsWith(rev) ? `${label || ''}${label ? ' ' : ''}${sha.slice(0, 7)}` : `${rev} (${sha.slice(0, 7)})` };
}

function resolveSides(o) {
  const after = o.staged ? { kind: 'index', label: 'ステージ済み' } : { kind: 'worktree', label: '作業ツリー' };
  const [r0, r1] = o.revs;
  if (o.revs.length === 2) return [commitSide(r0), commitSide(r1)];
  if (r0 && r0.includes('...')) {
    const [a, b] = r0.split('...').map(s => s || 'HEAD');
    const base = git(['merge-base', a, b]).trim();
    return [commitSide(base, `${a} と ${b} の分岐点`), commitSide(b)];
  }
  if (r0 && r0.includes('..')) {
    const [a, b] = r0.split('..').map(s => s || 'HEAD');
    return [commitSide(a), commitSide(b)];
  }
  return [commitSide(r0 || 'HEAD'), after];
}

function changedFiles(before, after, paths) {
  const args = ['diff', '--name-status', '-z', '-M', '--no-ext-diff', '--no-color'];
  if (after.kind === 'index') args.push('--cached');
  args.push(before.sha);
  if (after.kind === 'commit') args.push(after.sha);
  args.push('--', ...paths);
  const tok = git(args).split('\0');
  const files = [];
  for (let i = 0; i < tok.length - 1;) {
    const status = tok[i++];
    let oldPath, newPath;
    if (/^[RC]/.test(status)) { oldPath = tok[i++]; newPath = tok[i++]; } else { oldPath = newPath = tok[i++]; }
    if (!/\.html?$/i.test(newPath)) continue;
    files.push({ status: status[0], oldPath, newPath });
  }
  return files;
}

function read(side, root, p) {
  if (side.kind === 'worktree') return fs.readFileSync(path.join(root, p), 'utf8');
  return git(['show', side.kind === 'index' ? `:${p}` : `${side.sha}:${p}`]);
}

function main() {
  const o = parseArgs(process.argv.slice(3));
  const root = git(['rev-parse', '--show-toplevel']).trim();
  const [before, after] = resolveSides(o);
  const files = changedFiles(before, after, o.paths).map(f => ({
    ...f,
    old: f.status === 'A' ? '' : read(before, root, f.oldPath),
    new: f.status === 'D' ? '' : read(after, root, f.newPath),
    // 画像や CSS の相対パスは、作業ツリーのファイルを指す
    base: pathToFileURL(path.join(root, path.dirname(f.newPath))).href + '/',
  }));
  if (files.length === 0) { process.stdout.write('HTML ファイルの変更はありません\n'); return; }

  const data = { repo: path.basename(root), oldLabel: before.label, newLabel: after.label, files };
  const json = JSON.stringify(data).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  const tpl = fs.readFileSync(path.join(__dirname, 'viewer.html'), 'utf8');
  const engine = fs.readFileSync(path.join(__dirname, 'public', 'engine.js'), 'utf8');
  const page = tpl.replace('/*__ENGINE__*/', () => engine).replace('/*__DATA__*/', () => json);

  // 同じ指定で何度実行しても同じファイルに書くので、開いたままのタブは再読み込みで最新になる
  const key = crypto.createHash('sha1').update(JSON.stringify([root, o.revs, o.paths, o.staged])).digest('hex').slice(0, 8);
  const out = o.out ? path.resolve(o.out) : path.join(os.tmpdir(), 'git-html-diff', `${data.repo}-${key}.html`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, page);
  process.stdout.write(`${files.length} 件の HTML ファイル: ${out}\n`);

  if (o.open) {
    const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open';
    cp.spawn(opener, [out], { detached: true, stdio: 'ignore' }).unref();
  }
}

main();
