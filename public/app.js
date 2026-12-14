'use strict';
const $ = id => document.getElementById(id);
const { annotate, reveal, esc } = HtmlDiff;
const WORKTREE = 'WORKTREE';
const KIND = { add: ['追加', 'c-add'], del: ['削除', 'c-del'], mod: ['変更', 'c-mod'] };
const ST_CLASS = { A: 'c-add', D: 'c-del' };

const S = {
  repos: [], repo: null,
  files: [], changed: {}, closed: new Set(),
  path: null, scope: 'file', refs: 'auto', log: null,
  a: null, b: null, picked: false,
  changes: [], cur: -1, seq: 0,
};

async function api(url) {
  const res = await fetch(url);
  const body = await res.json();
  if (!res.ok) throw new Error(body.error || res.statusText);
  return body;
}

// ---------- 版 ----------

const short = rev => rev === WORKTREE ? '' : rev.slice(0, 7);
const headSha = () => (S.log && S.log.head) || '';

function sideFromRow(row) {
  return { rev: row.rev, path: row.path || null, label: row.label };
}

function labelOf(rev) {
  if (rev === WORKTREE) return '作業ツリー';
  const c = S.log && S.log.commits.find(x => x.sha === rev);
  const head = rev === headSha() ? 'HEAD ' : '';
  return c ? `${head}${c.short} ${c.subject}` : `${head}${short(rev)}`;
}

const blobUrl = (rev, p) => `/blob/${S.repo.id}/${rev}/${p.split('/').map(encodeURIComponent).join('/')}`;
const sidePath = side => side.path || S.path;

// ---------- URL のハッシュに状態を残す ----------

function saveHash() {
  const q = new URLSearchParams();
  if (S.repo) q.set('repo', S.repo.id);
  if (S.path) q.set('path', S.path);
  if (S.picked && S.a) q.set('a', S.a.rev);
  if (S.picked && S.b) q.set('b', S.b.rev);
  if (S.scope !== 'file') q.set('scope', S.scope);
  if (S.refs !== 'auto') q.set('refs', S.refs);
  history.replaceState(null, '', '#' + q.toString());
}

// ---------- リポジトリー ----------

async function init() {
  const q = new URLSearchParams(location.hash.slice(1));
  const list = await loadRepos();
  S.scope = q.get('scope') || 'file';
  S.refs = q.get('refs') === 'all' ? 'all' : 'auto';
  // URL に残したリポジトリー、起動した場所のリポジトリーの順に開く
  const fromHash = q.get('repo') && await openPath(idToPath(q.get('repo')), true);
  if (fromHash) return selectRepo(fromHash, { path: q.get('path'), a: q.get('a'), b: q.get('b') });
  if (list.start) return selectRepo(list.start);
  showPicker(true);
}

function idToPath(id) {
  try {
    const bin = atob(id.replace(/-/g, '+').replace(/_/g, '/'));
    return new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0)));
  } catch { return ''; }
}

async function loadRepos() {
  const list = await api('/api/repos');
  S.recent = list.recent;
  S.scanned = list.scanned;
  S.parents = list.parents;
  renderRepos();
  return list;
}

// パスを開いて、最近開いたものに加える。失敗したら null
async function openPath(p, quiet) {
  if (!p) return null;
  try { return await api('/api/open?' + new URLSearchParams({ path: p })); }
  catch (e) { if (!quiet) $('pickerMsg').textContent = e.message; return null; }
}

function showPicker(on) {
  $('picker').hidden = !on;
  if (!on) return;
  $('repoFilter').value = '';
  $('pickerMsg').textContent = '';
  loadRepos();
  $('repoFilter').focus();
}

const looksLikePath = s => /^(\/|~|\.{1,2}\/)/.test(s);

function renderRepos() {
  const f = $('repoFilter').value.trim(), fl = f.toLowerCase();
  const hit = r => !f || looksLikePath(f) ? !f : r.name.toLowerCase().includes(fl) || r.path.toLowerCase().includes(fl);
  const item = r => `<li data-path="${esc(r.path)}"><span>${esc(r.name)}</span><span class="p">${esc(r.path)}</span></li>`;
  const recent = (S.recent || []).filter(hit);
  const scanned = (S.scanned || []).filter(r => hit(r) && !recent.some(x => x.path === r.path));
  let h = '';
  if (recent.length) h += `<h2>最近開いたもの</h2><ul>${recent.map(item).join('')}</ul>`;
  if (scanned.length) h += `<h2>${esc((S.parents || []).join('、'))} の直下</h2><ul>${scanned.map(item).join('')}</ul>`;
  if (!h) h = `<p class="hint">${f ? (looksLikePath(f) ? 'Enter で、このパスのリポジトリーを開きます' : '一致するものはありません。パスを入れると開けます') : 'まだ開いたリポジトリーはありません'}</p>`;
  $('repoList').innerHTML = h;
  const first = $('repoList').querySelector('li');
  if (first && f) first.classList.add('cur');
}

async function pickRepo(p) {
  const repo = await openPath(p);
  if (repo) selectRepo(repo);
}

async function selectRepo(repo, init = {}) {
  S.repo = repo;
  S.closed = new Set();
  S.path = null; S.a = null; S.b = null; S.picked = false;
  $('repoBtn').textContent = repo.name;
  document.title = `HTML の差分 · ${repo.name}`;
  showPicker(false);
  clearDiff();
  if (init.a || init.b) {
    S.picked = true;
    if (init.a) S.a = { rev: init.a };
    if (init.b) S.b = { rev: init.b };
  }
  if (init.path) await selectFile(init.path);
  else { await loadLog(); await loadTree(); }
  saveHash();
}

// ---------- ファイルの木 ----------

async function loadTree() {
  const q = new URLSearchParams({ repo: S.repo.id });
  if (S.a && S.b) { q.set('a', S.a.rev); q.set('b', S.b.rev); }
  const t = await api('/api/tree?' + q);
  S.files = t.files; S.changed = t.changed;
  renderTree();
}

function renderTree() {
  const f = $('treeFilter').value.toLowerCase(), only = $('onlyChanged').checked;
  const files = S.files.filter(p => p.toLowerCase().includes(f) && (!only || S.changed[p]));
  const root = { dirs: new Map(), files: [] };
  for (const p of files) {
    const parts = p.split('/');
    let node = root;
    for (let i = 0; i < parts.length - 1; i++) {
      if (!node.dirs.has(parts[i])) node.dirs.set(parts[i], { dirs: new Map(), files: [] });
      node = node.dirs.get(parts[i]);
    }
    node.files.push(p);
  }
  const pad = d => `style="padding-left:${d * 14 + 6}px"`;
  const draw = (node, prefix, d) => {
    let h = '';
    for (const [name, sub] of [...node.dirs].sort((x, y) => x[0].localeCompare(y[0]))) {
      const dir = prefix + name;
      const closed = S.closed.has(dir) && !f;
      h += `<li class="dir${closed ? ' closed' : ''}"><div class="row" data-dir="${esc(dir)}" ${pad(d)}><span class="tw">${closed ? '▸' : '▾'}</span><span class="nm">${esc(name)}</span></div><ul>${draw(sub, dir + '/', d + 1)}</ul></li>`;
    }
    for (const p of node.files) {
      const st = S.changed[p];
      h += `<li class="file"><div class="row${p === S.path ? ' cur' : ''}" data-p="${esc(p)}" ${pad(d)} title="${esc(p)}"><span class="tw"></span><span class="nm">${esc(p.split('/').pop())}</span>${st ? `<span class="st ${ST_CLASS[st] || 'c-mod'}">${st}</span>` : ''}</div></li>`;
    }
    return h;
  };
  $('tree').innerHTML = files.length ? `<ul>${draw(root, '', 0)}</ul>` : `<div class="empty">${only ? '前と後の間で変わった HTML ファイルはありません' : 'HTML ファイルがありません'}</div>`;
}

async function selectFile(p) {
  S.path = p;
  // 「前」の既定値は、このファイルの履歴から選ぶ
  if (!S.picked) S.scope = 'file';
  if (S.a) S.a.path = null;
  if (S.b) S.b.path = null;
  renderTree();
  await loadLog();
  if (!S.picked && S.log.commits.length) {
    // 最後にこのファイルを変えたコミットの、ひとつ前の版と比べる
    const prev = S.log.commits[1];
    S.a = prev ? { rev: prev.sha, path: prev.path, label: labelOf(prev.sha) } : null;
  }
  renderLog(); renderSides();
  await loadTree();
  saveHash();
  showDiff();
}

// ---------- 履歴 ----------

async function loadLog() {
  const byFile = S.path && S.scope === 'file';
  $('scopeFile').disabled = !S.path;
  toggle($('scopeFile'), byFile); toggle($('scopeAll'), !byFile);
  toggle($('refsAuto'), S.refs === 'auto'); toggle($('refsAll'), S.refs === 'all');
  const q = new URLSearchParams({ repo: S.repo.id, refs: S.refs });
  if (byFile) q.set('path', S.path);
  S.log = await api('/api/log?' + q);
  const head = headSha();
  for (const side of ['a', 'b']) {
    const s = S[side];
    if (!s) continue;
    if (s.rev === 'HEAD') s.rev = head || WORKTREE;
    const c = byFile && S.log.commits.find(x => x.sha === s.rev);
    if (c) s.path = c.path;
    // 今の履歴に無い版でも、選んだときの名前を残す
    if (!s.label || s.rev === WORKTREE || S.log.commits.some(x => x.sha === s.rev)) s.label = labelOf(s.rev);
  }
  if (!S.b) S.b = { rev: head || WORKTREE, label: head ? labelOf(head) : '作業ツリー' };
  renderLog();
  renderSides();
}

function logRows() {
  const head = headSha(), cs = S.log.commits;
  const rows = [{ rev: WORKTREE, title: '作業ツリー', meta: S.log.dirty ? '' : '未コミットの変更なし', tags: S.log.dirty ? [['dirty', '未コミットの変更あり']] : [], pseudo: true, label: '作業ツリー' }];
  if (head && (!cs.length || cs[0].sha !== head)) {
    rows.push({ rev: head, title: 'HEAD', meta: `${short(head)}・このファイルは、下のコミットから変わっていない`, tags: [], pseudo: true, label: labelOf(head) });
  }
  for (const c of cs) {
    rows.push({ rev: c.sha, sha: c.sha, parents: c.parents || [], refs: c.refs || [], path: c.path, title: c.subject, short: c.short, date: c.date, author: c.author, label: labelOf(c.sha),
      tags: c.path && c.path !== S.path ? [['', c.path.split('/').pop()]] : [] });
  }
  return rows;
}

// ---------- 履歴の線 ----------

// 行の高さ（42px）に、行の間の線（1px）を足した高さ
const ROW_H = 43, LANE_W = 12;
const LANE_COLORS = ['#4493f8', '#e5802b', '#a371f7', '#2da44e', '#db61a2', '#bf8700', '#1f9eb3'];
const laneColor = i => LANE_COLORS[i % LANE_COLORS.length];

// 新しいコミットから順に、親を待つ列（lane）を割り当てる。各行に、入ってくる線・出ていく線・素通りする線を記録する
function layoutGraph(rows) {
  let lanes = [], width = 1;
  for (const r of rows) {
    if (!r.sha) { r.g = { pass: lanes.map((x, i) => x ? i : -1).filter(i => i >= 0) }; continue; }
    const before = lanes.slice();
    let col = before.indexOf(r.sha);
    if (col < 0) { col = lanes.indexOf(null); if (col < 0) { col = lanes.length; lanes.push(null); } }
    const incoming = [];
    before.forEach((x, i) => { if (x === r.sha) { incoming.push(i); lanes[i] = null; } });
    const pass = before.map((x, i) => x && x !== r.sha ? i : -1).filter(i => i >= 0);
    const outgoing = [];
    r.parents.forEach((p, k) => {
      let j = lanes.indexOf(p);
      if (j < 0) {
        if (k === 0 && lanes[col] === null) j = col;
        else { j = lanes.indexOf(null); if (j < 0) { j = lanes.length; lanes.push(null); } }
        lanes[j] = p;
      }
      outgoing.push(j);
    });
    while (lanes.length && lanes[lanes.length - 1] === null) lanes.pop();
    width = Math.max(width, before.length, lanes.length, col + 1);
    r.g = { col, incoming, outgoing, pass };
  }
  return width;
}

function graphSvg(r, width) {
  const W = width * LANE_W + 8, H = ROW_H, m = H / 2, x = i => 8 + i * LANE_W;
  let h = '';
  const line = (d, i) => { h += `<path d="${d}" stroke="${laneColor(i)}" stroke-width="2" fill="none"/>`; };
  for (const i of r.g.pass) line(`M${x(i)} 0V${H}`, i);
  if (r.sha) {
    const c = r.g.col, xc = x(c);
    for (const i of r.g.incoming) line(i === c ? `M${xc} 0V${m}` : `M${x(i)} 0C${x(i)} ${m * 0.7} ${xc} ${m * 0.3} ${xc} ${m}`, i);
    for (const j of r.g.outgoing) line(j === c ? `M${xc} ${m}V${H}` : `M${xc} ${m}C${xc} ${m + m * 0.7} ${x(j)} ${H - m * 0.7} ${x(j)} ${H}`, j);
    const head = r.refs.some(f => f.current && !f.inherited);
    h += head
      ? `<circle cx="${xc}" cy="${m}" r="4.5" fill="var(--panel)" stroke="${laneColor(c)}" stroke-width="2.5"/>`
      : `<circle cx="${xc}" cy="${m}" r="4" fill="${laneColor(c)}"/>`;
  }
  return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${h}</svg>`;
}

const REF_TITLE = { local: 'ローカルのブランチ', remote: 'リモートのブランチ', tag: 'タグ', head: 'HEAD（ブランチを指していない）' };
function refChip(f) {
  const tip = REF_TITLE[f.type] + (f.current ? '・今いる場所' : '') + (f.inherited ? '・このファイルは、この版から変わっていない' : '');
  return `<span class="ref ${f.type}${f.current ? ' cur' : ''}${f.inherited ? ' inh' : ''}" title="${esc(tip)}">${esc(f.name)}</span>`;
}

function renderLog() {
  const rows = logRows();
  S.rows = rows;
  const width = layoutGraph(rows);
  const gw = width * LANE_W + 8;
  const on = (side, r) => S[side] && S[side].rev === r.rev ? ' on' : '';
  $('log').innerHTML = `<table><colgroup><col class="cp"><col class="cp"><col style="width:${gw}px"><col></colgroup>${rows.map((r, i) => `<tr data-k="${i}" class="${r.pseudo ? 'pseudo' : ''}">
    <td class="pick a${on('a', r)}" title="変更前にする"><span>前</span></td>
    <td class="pick b${on('b', r)}" title="変更後にする"><span>後</span></td>
    <td class="graph">${graphSvg(r, width)}</td>
    <td class="msg"><div class="t"><span class="sub" title="${esc(r.title)}">${esc(r.title)}</span>${r.tags.map(([c, t]) => `<span class="tag ${c}">${esc(t)}</span>`).join('')}</div>
      <div class="m">${(r.refs || []).map(refChip).join('')}${r.short ? `<span class="mono">${r.short}</span><span>${esc(r.date)}</span><span>${esc(r.author)}</span>` : `<span>${esc(r.meta || '')}</span>`}</div></td>
  </tr>`).join('')}</table>${S.log.commits.length >= 300 ? '<div class="empty">新しい 300 件だけを出しています</div>' : ''}`;
}

function renderSides() {
  const put = (id, s) => { $(id).querySelector('.s').textContent = s ? s.label || labelOf(s.rev) : '–'; $(id).title = $(id).querySelector('.s').textContent; };
  put('sideA', S.a); put('sideB', S.b);
  $('labelA').textContent = '前：' + (S.a ? S.a.label || labelOf(S.a.rev) : '–');
  $('labelB').textContent = '後：' + (S.b ? S.b.label || labelOf(S.b.rev) : '–');
}

async function pick(side, row) {
  S[side] = sideFromRow(row);
  S.picked = true;
  renderLog(); renderSides();
  saveHash();
  showDiff();
  await loadTree();
}

// ---------- 差分 ----------

function clearDiff() {
  S.changes = []; S.cur = -1;
  $('placeholder').hidden = false;
  $('banner').classList.remove('show');
  renderChanges();
}

function load(frame, url) {
  return new Promise(res => {
    frame.onload = () => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(res, 150)));
    frame.src = url;
  });
}

async function exists(url) {
  try { return (await fetch(url, { method: 'HEAD' })).ok; } catch { return false; }
}

function say(msg) {
  $('banner').textContent = msg || '';
  $('banner').classList.toggle('show', !!msg);
}

async function showDiff() {
  if (!S.path || !S.b) return clearDiff();
  const seq = ++S.seq;
  $('placeholder').hidden = true;
  $('busy').classList.add('show');
  const ua = S.a && blobUrl(S.a.rev, sidePath(S.a)), ub = blobUrl(S.b.rev, sidePath(S.b));
  const [okA, okB] = await Promise.all([ua ? exists(ua) : false, exists(ub)]);
  if (seq !== S.seq) return;
  const blank = 'about:blank';
  const v = `?_=${seq}`;
  await Promise.all([load($('old'), okA ? ua + v : blank), load($('view'), okB ? ub + v : okA ? ua + v : blank)]);
  if (seq !== S.seq) return;

  const docA = $('old').contentDocument, docB = $('view').contentDocument;
  for (const d of [docA, docB]) if (d) d.addEventListener('keydown', onKey);
  let msg = '';
  let changes = [];
  if (!S.a) msg = '「前」の版を選ぶと、差分が出ます。今は「後」の版だけを表示しています。';
  else if (!okA && !okB) msg = 'どちらの版にも、このファイルはありません。';
  else if (!okA) msg = '「前」の版には、このファイルがありません。全体が追加にあたるので、印は付けていません。';
  else if (!okB) msg = '「後」の版には、このファイルがありません。「前」の版を表示しています。';
  else if (S.a.rev === S.b.rev && sidePath(S.a) === sidePath(S.b)) msg = '「前」と「後」が同じ版です。';
  else {
    try { changes = annotate(docA, docB); } catch (e) { console.error(e); msg = '差分の計算に失敗しました: ' + e.message; }
    if (!changes.length && !msg) msg = '表示される文字に違いはありません。CSS やタグだけの変更は、ここには出ません。';
  }
  applyHideDel();
  say(msg);
  S.changes = changes; S.cur = -1;
  S.pairs = scrollablePairs(changes.pairs || []);
  hookScroll();
  $('busy').classList.remove('show');
  renderChanges();
}

function renderChanges() {
  const cs = S.changes;
  const count = k => cs.filter(c => c.kind === k).length;
  $('counts').innerHTML = cs.length ? `<span class="c-add">追加 <b>${count('add')}</b></span><span class="c-del">削除 <b>${count('del')}</b></span><span class="c-mod">変更 <b>${count('mod')}</b></span>` : '';
  $('changeList').innerHTML = cs.map((c, i) => {
    const [label, cls] = KIND[c.kind];
    const body = c.html || (c.kind === 'del' ? `<del>${esc(c.text)}</del>` : esc(c.text));
    return `<li data-c="${i}" class="${i === S.cur ? 'cur' : ''}"><span class="tg ${cls}">${label}</span><span class="tx">${body}</span></li>`;
  }).join('') || '<li class="empty">変更はありません</li>';
  $('pos').textContent = cs.length ? `${S.cur < 0 ? '–' : S.cur + 1} / ${cs.length}` : '–';
  $('listBtn').textContent = cs.length ? `一覧 ${cs.length}` : '一覧';
}

// ---------- 左右のスクロールを揃える ----------

// 動かした側の、画面の上端にある要素を探し、反対側の対応する要素を同じ高さに合わせる
let quietUntil = 0;
const muteUntil = [0, 0];
function syncFrom(src) {
  if (!isSplit() || !S.pairs.length || performance.now() < quietUntil) return;
  const si = src === 'a' ? 0 : 1, ti = 1 - si;
  const tw = (ti === 0 ? $('old') : $('view')).contentWindow;
  if (!tw) return;
  let lo = 0, hi = S.pairs.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (S.pairs[mid][si].getBoundingClientRect().bottom > 0) hi = mid; else lo = mid + 1;
  }
  const [x, y] = [S.pairs[lo][si], S.pairs[lo][ti]];
  const d = y.getBoundingClientRect().top - x.getBoundingClientRect().top;
  if (Math.abs(d) < 1) return;
  muteUntil[ti] = performance.now() + 80;
  tw.scrollBy({ top: d, behavior: 'instant' });
}

// 画面に固定された見出しなどは、スクロールしても位置が変わらないので、手掛かりから外す
function scrollablePairs(pairs) {
  const memo = new Map();
  const pinned = el => {
    if (!el || el.nodeType !== 1) return false;
    if (memo.has(el)) return memo.get(el);
    const pos = el.ownerDocument.defaultView.getComputedStyle(el).position;
    const v = pos === 'fixed' || pos === 'sticky' || pinned(el.parentElement);
    memo.set(el, v);
    return v;
  };
  return pairs.filter(([a, b]) => !pinned(a) && !pinned(b));
}

function hookScroll() {
  [['a', $('old')], ['b', $('view')]].forEach(([side, frame], i) => {
    const w = frame.contentWindow;
    if (!w) return;
    w.onscroll = () => {
      if (performance.now() < muteUntil[i]) return;
      syncFrom(side);
    };
  });
}

function go(i) {
  quietUntil = performance.now() + 900;
  const cs = S.changes;
  if (!cs.length) return;
  S.cur = (i + cs.length) % cs.length;
  const c = cs[S.cur];
  const hidden = c.b && c.b.classList && c.b.classList.contains('hd-clone') && c.b.ownerDocument.documentElement.classList.contains('hd-hide-del');
  if (!hidden) reveal(c.b);
  if (isSplit() || hidden) reveal(c.a);
  renderChanges();
  const li = $('changeList').querySelector('li.cur');
  if (li) li.scrollIntoView({ block: 'nearest' });
}

// ---------- 操作 ----------

const isSplit = () => $('stage').classList.contains('split');
const pressed = btn => btn.getAttribute('aria-pressed') === 'true';
function toggle(btn, on) { btn.setAttribute('aria-pressed', on ? 'true' : 'false'); }

// 並べるときは、変更前の側で削除が分かるので、変更後の側には削除を入れない
function applyHideDel() {
  const doc = $('view').contentDocument;
  if (doc && doc.documentElement) doc.documentElement.classList.toggle('hd-hide-del', isSplit() || pressed($('hideDel')));
  $('hideDel').disabled = isSplit();
}

function onKey(e) {
  if (e.metaKey || e.ctrlKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable) return;
  if (e.key === 'j' || e.key === 'n') { go(S.cur + 1); e.preventDefault(); }
  else if (e.key === 'k' || e.key === 'p') { go(S.cur - 1); e.preventDefault(); }
  else if (e.key === 'r' && S.repo) { reloadAll(); e.preventDefault(); }
}

async function reloadAll() {
  await loadLog();
  await loadTree();
  showDiff();
}

$('repoBtn').onclick = () => showPicker($('picker').hidden);
$('repoFilter').oninput = () => { $('pickerMsg').textContent = ''; renderRepos(); };
$('repoFilter').onkeydown = e => {
  const f = $('repoFilter').value.trim();
  if (e.key === 'Enter') {
    const li = !looksLikePath(f) && $('repoList').querySelector('li[data-path]');
    if (li) li.click(); else if (f) pickRepo(f);
  }
  if (e.key === 'Escape' && S.repo) showPicker(false);
};
$('repoList').onclick = e => {
  const li = e.target.closest('li[data-path]');
  if (li) pickRepo(li.dataset.path);
};
$('tree').onclick = e => {
  const row = e.target.closest('.row');
  if (!row) return;
  if (row.dataset.dir) { const d = row.dataset.dir; S.closed.has(d) ? S.closed.delete(d) : S.closed.add(d); renderTree(); }
  else if (row.dataset.p !== S.path) selectFile(row.dataset.p);
};
$('treeFilter').oninput = renderTree;
$('onlyChanged').onchange = renderTree;
$('log').onclick = e => {
  const tr = e.target.closest('tr[data-k]');
  if (!tr) return;
  const row = S.rows[+tr.dataset.k];
  pick(e.target.closest('td.pick.b') ? 'b' : 'a', row);
};
$('scopeFile').onclick = () => { if (S.path && S.scope !== 'file') { S.scope = 'file'; saveHash(); loadLog(); } };
$('scopeAll').onclick = () => { if (S.scope !== 'all') { S.scope = 'all'; saveHash(); loadLog(); } };
$('refsAuto').onclick = () => { if (S.refs !== 'auto') { S.refs = 'auto'; saveHash(); loadLog(); } };
$('refsAll').onclick = () => { if (S.refs !== 'all') { S.refs = 'all'; saveHash(); loadLog(); } };
$('split').onclick = () => {
  const on = !isSplit();
  $('stage').classList.toggle('split', on);
  toggle($('split'), on);
  applyHideDel();
};
$('hideDel').onclick = () => { toggle($('hideDel'), !pressed($('hideDel'))); applyHideDel(); };
$('listBtn').onclick = () => { const on = !pressed($('listBtn')); toggle($('listBtn'), on); $('changes').classList.toggle('show', on); };
$('prev').onclick = () => go(S.cur - 1);
$('next').onclick = () => go(S.cur + 1);
$('changeList').onclick = e => { const li = e.target.closest('li[data-c]'); if (li) go(+li.dataset.c); };
document.addEventListener('keydown', onKey);

// 左の欄の幅と、ファイルと履歴の境目は、ドラッグで変えられる。値はブラウザーに残す
function grip(el, apply, key) {
  const saved = +localStorage.getItem(key);
  if (saved) apply(saved);
  el.onpointerdown = e => {
    e.preventDefault();
    document.body.classList.add('dragging');
    const move = ev => { const v = apply(null, ev); if (v) localStorage.setItem(key, v); };
    const stop = () => { document.body.classList.remove('dragging'); removeEventListener('pointermove', move); removeEventListener('pointerup', stop); };
    addEventListener('pointermove', move); addEventListener('pointerup', stop);
  };
}
grip($('gripV'), (v, ev) => {
  const w = Math.max(200, Math.min(innerWidth - 300, v || ev.clientX));
  $('aside').style.width = w + 'px';
  return w;
}, 'hd-aside-width');
grip($('gripH'), (v, ev) => {
  const top = $('aside').getBoundingClientRect().top;
  const h = Math.max(80, Math.min($('aside').clientHeight - 100, v || ev.clientY - top));
  $('treePane').style.height = h + 'px';
  return h;
}, 'hd-tree-height');
if (!localStorage.getItem('hd-aside-width')) $('aside').style.width = '340px';
if (!localStorage.getItem('hd-tree-height')) $('treePane').style.height = '45%';

init().catch(e => say('読み込みに失敗しました: ' + e.message));
