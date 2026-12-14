// 描画した2つの HTML 文書を比べて、変更後（と変更前）の文書に印を入れる。
// git html-diff の Web アプリと export の両方が使う。
(function () {
'use strict';
const SVGNS = 'http://www.w3.org/2000/svg';
const SKIP = new Set(['script', 'style', 'template', 'noscript', 'button', 'select', 'textarea', 'title']);
const norm = s => s.replace(/\s+/g, ' ').trim();

// 差分を取ったときに文書へ入れる印の見た目
const MARK_CSS = `
ins.hd-ins{background:rgba(46,160,67,.30);color:inherit;text-decoration:none;border-radius:2px;box-shadow:0 1px 0 rgba(26,127,55,.8)}
del.hd-del{background:rgba(248,81,73,.22);color:inherit;text-decoration:line-through;text-decoration-color:rgba(207,34,46,.85);border-radius:2px}
mark.hd-gone{background:rgba(248,81,73,.28);color:inherit;border-radius:2px;box-shadow:0 1px 0 rgba(207,34,46,.8)}
.hd-add:not(text){background-image:linear-gradient(rgba(46,160,67,.15),rgba(46,160,67,.15))!important;outline:1px solid rgba(46,160,67,.55);outline-offset:1px}
.hd-rm:not(text){background-image:linear-gradient(rgba(248,81,73,.13),rgba(248,81,73,.13))!important;outline:1px dashed rgba(207,34,46,.6);outline-offset:1px}
.hd-rm.hd-clone,.hd-rm.hd-clone *{text-decoration:line-through;text-decoration-color:rgba(207,34,46,.7)}
text.hd-add{fill:#1a7f37!important;font-weight:700}
text.hd-rm{fill:#cf222e!important;font-weight:700}
text.hd-mod{fill:#9a6700!important;font-weight:700}
li.hd-clone{counter-increment:list-item 0}
html.hd-hide-del .hd-clone,html.hd-hide-del del.hd-del{display:none!important}
@keyframes hdflash{0%{outline:3px solid #e3b341;outline-offset:3px}70%{outline:3px solid #e3b341;outline-offset:3px}100%{outline:3px solid transparent;outline-offset:3px}}
.hd-flash{animation:hdflash 1.8s ease-out}
`;

// ---------- 差分の計算 ----------

// Myers の O(ND) 差分。戻り値は [種類, a の位置, b の位置] の列で、種類は 0=同じ 1=削除 2=追加
function myers(a, b) {
  const n = a.length, m = b.length;
  if (!n) return b.map((_, j) => [2, -1, j]);
  if (!m) return a.map((_, i) => [1, i, -1]);
  const max = n + m, off = max + 1, v = new Int32Array(2 * max + 3), trace = [];
  let D = -1;
  for (let d = 0; d <= max && D < 0; d++) {
    trace.push(v.slice(off - d - 1, off + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = (k === -d || (k !== d && v[off + k - 1] < v[off + k + 1])) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) { x++; y++; }
      v[off + k] = x;
      if (x >= n && y >= m) { D = d; break; }
    }
  }
  const ops = [];
  let x = n, y = m;
  for (let d = D; d > 0; d--) {
    const t = trace[d], get = k => t[k + d + 1], k = x - y;
    const pk = (k === -d || (k !== d && get(k - 1) < get(k + 1))) ? k + 1 : k - 1;
    const px = get(pk), py = px - pk;
    while (x > px && y > py) { ops.push([0, --x, --y]); }
    if (x === px) ops.push([2, -1, --y]); else ops.push([1, --x, -1]);
  }
  while (x > 0) ops.push([0, --x, --y]);
  return ops.reverse();
}

// 先頭と末尾の一致を除いてから Myers にかける
function diff(a, b) {
  let p = 0, s = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  const out = [];
  for (let i = 0; i < p; i++) out.push([0, i, i]);
  for (const [t, i, j] of myers(a.slice(p, a.length - s), b.slice(p, b.length - s))) out.push([t, i < 0 ? -1 : i + p, j < 0 ? -1 : j + p]);
  for (let i = 0; i < s; i++) out.push([0, a.length - s + i, b.length - s + i]);
  return out;
}

function sim(a, b) {
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const bg = new Map();
  for (let i = 0; i < a.length - 1; i++) { const g = a.substr(i, 2); bg.set(g, (bg.get(g) || 0) + 1); }
  let hit = 0;
  for (let i = 0; i < b.length - 1; i++) { const g = b.substr(i, 2), c = bg.get(g); if (c) { hit++; bg.set(g, c - 1); } }
  return 2 * hit / (a.length + b.length - 2);
}

// 削除と追加が並んだ部分で、書き換えにあたる組を、順序を保って選ぶ
function pairUp(dels, adds, A, B) {
  if (!dels.length || !adds.length) return [];
  if (dels.length === adds.length && dels.every((d, k) => A[d].el.tagName === B[adds[k]].el.tagName)) return dels.map((d, k) => [d, adds[k]]);
  const n = dels.length, m = adds.length;
  if (n * m > 60000) return [];
  const S = (i, j) => { const s = sim(A[dels[i]].key, B[adds[j]].key); return s >= 0.3 ? s : -1; };
  const dp = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) {
    const s = S(i - 1, j - 1);
    dp[i][j] = Math.max(dp[i - 1][j], dp[i][j - 1], s > 0 ? dp[i - 1][j - 1] + s : -1);
  }
  const pairs = [];
  for (let i = n, j = m; i > 0 && j > 0;) {
    if (dp[i][j] === dp[i - 1][j]) i--;
    else if (dp[i][j] === dp[i][j - 1]) j--;
    else { pairs.push([dels[i - 1], adds[j - 1]]); i--; j--; }
  }
  return pairs.reverse();
}

// ---------- 描画した文書から文字のまとまりを集める ----------

// ブロック要素ごとに、その中で続いている文字をひとまとまり（unit）にする
function extract(doc) {
  const win = doc.defaultView, units = [];
  const inline = el => {
    if (el.namespaceURI === SVGNS) return el.localName === 'tspan' || el.localName === 'textPath' || el.localName === 'a' && !!el.closest('text');
    const d = win.getComputedStyle(el).display;
    return d.startsWith('inline') || d === 'contents' || d === 'ruby';
  };
  const visit = block => {
    let run = null;
    const flush = () => {
      if (!run) return;
      const text = run.map(n => n.data).join(''), key = norm(text);
      if (key) units.push({ el: block, nodes: run, text, key });
      run = null;
    };
    const walk = node => {
      for (const c of node.childNodes) {
        if (c.nodeType === 3) (run || (run = [])).push(c);
        else if (c.nodeType === 1 && !SKIP.has(c.localName)) {
          if (inline(c)) walk(c); else { flush(); visit(c); }
        }
      }
    };
    walk(block);
    flush();
  };
  if (doc.body) visit(doc.body);
  return units;
}

// ある状態の unit だけで中身ができている、いちばん外側の要素
function outerAll(units, st, want, root) {
  const total = new Map(), hit = new Map();
  units.forEach((u, i) => {
    for (let e = u.el; e && e !== root; e = e.parentElement) {
      total.set(e, (total.get(e) || 0) + 1);
      if (st[i] === want) hit.set(e, (hit.get(e) || 0) + 1);
    }
  });
  return el => {
    if (el === root || hit.get(el) !== total.get(el)) return null;
    let x = el;
    while (x.parentElement && x.parentElement !== root && hit.get(x.parentElement) === total.get(x.parentElement)) x = x.parentElement;
    return x;
  };
}

// ---------- 文書に印を入れる ----------

function segs(text) {
  if (typeof Intl.Segmenter === 'function') {
    return [...new Intl.Segmenter('ja', { granularity: 'word' }).segment(text)].map(s => ({ t: s.segment, i: s.index }));
  }
  return [...text].reduce((a, t) => { a.push({ t, i: a.length ? a[a.length - 1].i + a[a.length - 1].t.length : 0 }); return a; }, []);
}

// 書き換えた unit の中で、どの文字が消えてどの文字が増えたか
function inlineGroups(ta, tb) {
  const sa = segs(ta), sb = segs(tb), key = s => /^\s+$/.test(s.t) ? ' ' : s.t;
  const ops = diff(sa.map(key), sb.map(key));
  const groups = [];
  let g = null, same = 0;
  const posA = i => i < sa.length ? sa[i].i : ta.length, posB = j => j < sb.length ? sb[j].i : tb.length;
  let ia = 0, ib = 0;
  for (const [t, i, j] of ops) {
    if (t === 0) {
      if (g) { groups.push(g); g = null; }
      if (key(sa[i]) !== ' ') same += sa[i].t.length;
      ia = i + 1; ib = j + 1;
      continue;
    }
    if (!g) g = { a0: posA(ia), a1: posA(ia), b0: posB(ib), b1: posB(ib) };
    if (t === 1) { g.a1 = posA(i + 1); ia = i + 1; } else { g.b1 = posB(j + 1); ib = j + 1; }
  }
  if (g) groups.push(g);
  const real = groups.filter(x => norm(ta.slice(x.a0, x.a1)) || norm(tb.slice(x.b0, x.b1)));
  const size = Math.max(ta.replace(/\s/g, '').length, tb.replace(/\s/g, '').length) || 1;
  // ほとんど書き換えたときは、細かく混ぜずに全体を差し替えた形で見せる
  if (same / size < 0.35) return [{ a0: 0, a1: ta.length, b0: 0, b1: tb.length, whole: true }];
  return real;
}

// unit の文字列上の位置を指定して、範囲を要素で包む・位置に要素を差し込む。
// 後ろから処理すると、分割しても手前の位置がずれない
function applyMarks(nodes, marks) {
  const start = [];
  let acc = 0;
  for (const n of nodes) { start.push(acc); acc += n.data.length; }
  const outer = n => { while (n.parentNode && n.parentNode.dataset && n.parentNode.dataset.hdWrap) n = n.parentNode; return n; };
  marks.sort((x, y) => (y.pos - x.pos) || (x.wrap ? -1 : 1));
  for (const mk of marks) {
    if (mk.wrap) {
      for (let k = nodes.length - 1; k >= 0; k--) {
        const node = nodes[k], ns = start[k], a = Math.max(mk.pos, ns), b = Math.min(mk.end, ns + node.data.length);
        if (a >= b) continue;
        if (b - ns < node.data.length) node.splitText(b - ns);
        const mid = a > ns ? node.splitText(a - ns) : node;
        const w = mk.make();
        w.dataset.hdWrap = '1';
        mid.parentNode.insertBefore(w, mid);
        w.appendChild(mid);
      }
    } else {
      const el = mk.make();
      let k = nodes.findIndex((n, i) => mk.pos > start[i] && mk.pos <= start[i] + n.data.length);
      if (k < 0) { const f = outer(nodes[0]); f.parentNode.insertBefore(el, f); continue; }
      const node = nodes[k], off = mk.pos - start[k];
      if (off < node.data.length) node.splitText(off);
      const after = outer(node);
      after.parentNode.insertBefore(el, after.nextSibling);
    }
  }
}

function addStyle(doc) {
  if (doc.getElementById('hd-style')) return;
  const s = doc.createElement('style');
  s.id = 'hd-style';
  s.textContent = MARK_CSS;
  (doc.head || doc.documentElement).appendChild(s);
}

const isSvg = el => el.namespaceURI === SVGNS;
const snip = (s, n = 90) => { s = norm(s); return s.length > n ? s.slice(0, n) + '…' : s; };
const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const tag = (t, s) => norm(s) ? `<${t}>${esc(snip(s, 50))}</${t}>` : '';
const depth = el => { let d = 0; for (; el; el = el.parentElement) d++; return d; };
const up = (el, n) => { for (; el && n > 0; n--) el = el.parentElement; return el; };

function annotate(docA, docB) {
  addStyle(docA); addStyle(docB);
  const A = extract(docA), B = extract(docB);
  const ops = diff(A.map(u => u.key), B.map(u => u.key));
  const stA = new Array(A.length).fill('del'), stB = new Array(B.length).fill('add');
  const mapA = new Array(A.length).fill(-1), mapB = new Array(B.length).fill(-1);
  let dels = [], adds = [];
  const settle = () => {
    for (const [i, j] of pairUp(dels, adds, A, B)) { stA[i] = stB[j] = 'mod'; mapA[i] = j; mapB[j] = i; }
    dels = []; adds = [];
  };
  for (const [t, i, j] of ops) {
    if (t === 0) { settle(); stA[i] = stB[j] = 'eq'; mapA[i] = j; mapB[j] = i; }
    else if (t === 1) dels.push(i); else adds.push(j);
  }
  settle();

  const changes = [];

  // 削除：変更前の要素を写して、変更後の同じ位置に差し込む
  const topA = outerAll(A, stA, 'del', docA.body), doneA = new Set(), lastAfter = new Map();
  A.forEach((u, i) => {
    if (stA[i] !== 'del') return;
    const x = topA(u.el);
    if (x && doneA.has(x)) return;
    if (x) doneA.add(x);
    const src = x || u.el;
    const first = x ? A.findIndex(w => x.contains(w.el)) : i;
    let last = first;
    while (x && last + 1 < A.length && x.contains(A[last + 1].el)) last++;
    let pa = first - 1; while (pa >= 0 && mapA[pa] < 0) pa--;
    let na = last + 1; while (na < A.length && mapA[na] < 0) na++;
    if (x) x.classList.add('hd-rm');
    if (!x) applyMarks(u.nodes, [{ wrap: true, pos: 0, end: u.text.length, make: () => Object.assign(docA.createElement('mark'), { className: 'hd-gone' }) }]);
    const text = x ? x.textContent : u.text;
    const entry = { kind: 'del', a: src, text: snip(text) };
    changes.push(entry);
    if (isSvg(src)) { entry.b = pa >= 0 ? B[mapA[pa]].el : na < A.length ? B[mapA[na]].el : null; return; }

    // 前後の同じ要素を手掛かりに、変更後の文書で入れる位置を決める
    let placed = null;
    if (x) {
      const parent = x.parentElement;
      const fit = (k, where) => {
        if (k < 0 || k >= A.length || A[k].el === parent || !parent.contains(A[k].el)) return false;
        let pA = A[k].el; while (pA.parentElement !== parent) pA = pA.parentElement;
        const pB = up(B[mapA[k]].el, depth(A[k].el) - depth(pA));
        if (!pB || pB.tagName !== pA.tagName || !pB.parentElement || pB.parentElement.tagName !== parent.tagName) return false;
        const clone = docB.importNode(x, true);
        clone.removeAttribute('id'); clone.querySelectorAll('[id]').forEach(e => e.removeAttribute('id'));
        clone.classList.add('hd-clone');
        if (where === 'after') { const ref = lastAfter.get(pB) || pB; ref.after(clone); lastAfter.set(pB, clone); }
        else pB.before(clone);
        placed = clone;
        return true;
      };
      fit(pa, 'after') || fit(na, 'before');
    }
    if (!placed) {
      // 入れる位置が決まらないときは、前後の文の中に取り消し線で差し込む
      const k = pa >= 0 ? pa : na < A.length ? na : -1;
      if (k < 0) return;
      const ub = B[mapA[k]];
      const del = docB.createElement('del');
      del.className = 'hd-del hd-clone';
      del.textContent = (k === pa ? ' ' : '') + norm(text) + (k === pa ? '' : ' ');
      applyMarks(ub.nodes, [{ pos: k === pa ? ub.text.length : 0, make: () => del }]);
      placed = del;
    }
    entry.b = placed;
  });

  // 書き換え：変更後には消えた文字（取り消し線）と増えた文字を、変更前には消えた文字を示す
  A.forEach((ua, i) => {
    if (stA[i] !== 'mod') return;
    const ub = B[mapA[i]];
    if (isSvg(ua.el) || isSvg(ub.el)) {
      ub.el.classList.add('hd-mod'); ua.el.classList.add('hd-mod');
      changes.push({ kind: 'mod', b: ub.el, a: ua.el, html: `<del>${esc(snip(ua.text, 40))}</del><ins>${esc(snip(ub.text, 40))}</ins>` });
      return;
    }
    const groups = inlineGroups(ua.text, ub.text);
    if (!groups.length) return;
    const mb = [], ma = [];
    for (const g of groups) {
      const gone = ua.text.slice(g.a0, g.a1);
      if (norm(gone)) {
        mb.push({ pos: g.b0, make: () => Object.assign(docB.createElement('del'), { className: 'hd-del', textContent: g.whole ? norm(gone) + ' ' : gone }) });
        ma.push({ wrap: true, pos: g.a0, end: g.a1, make: () => Object.assign(docA.createElement('mark'), { className: 'hd-gone' }) });
      }
      if (g.b1 > g.b0) mb.push({ wrap: true, pos: g.b0, end: g.b1, make: () => Object.assign(docB.createElement('ins'), { className: 'hd-ins' }) });
    }
    applyMarks(ub.nodes, mb);
    applyMarks(ua.nodes, ma);
    const g = groups[0];
    const ctx = g.whole ? '' : ub.text.slice(Math.max(0, g.b0 - 14), g.b0);
    changes.push({
      kind: 'mod', b: ub.el, a: ua.el,
      html: `<span class="ctx">${esc(norm(ctx) ? '…' + norm(ctx) : '')}</span>${tag('del', ua.text.slice(g.a0, g.a1))}${tag('ins', ub.text.slice(g.b0, g.b1))}` + (groups.length > 1 ? ` <span class="ctx">ほか ${groups.length - 1} か所</span>` : ''),
    });
  });

  // 追加：追加した unit だけでできている外側の要素に印を付ける
  const topB = outerAll(B, stB, 'add', docB.body), doneB = new Set();
  B.forEach((u, j) => {
    if (stB[j] !== 'add') return;
    const x = topB(u.el);
    if (x) {
      if (doneB.has(x)) return;
      doneB.add(x);
      x.classList.add('hd-add');
      changes.push({ kind: 'add', b: x, a: nearA(j), text: snip(x.textContent) });
    } else {
      applyMarks(u.nodes, [{ wrap: true, pos: 0, end: u.text.length, make: () => Object.assign(docB.createElement('ins'), { className: 'hd-ins' }) }]);
      changes.push({ kind: 'add', b: u.nodes[0].parentNode, a: nearA(j), text: snip(u.text) });
    }
  });

  function nearA(j) {
    let k = j - 1; while (k >= 0 && mapB[k] < 0) k--;
    if (k >= 0) return A[mapB[k]].el;
    k = j + 1; while (k < B.length && mapB[k] < 0) k++;
    return k < B.length ? A[mapB[k]].el : null;
  }

  const order = (p, q) => !p || !q || p === q ? 0 : (p.compareDocumentPosition(q) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
  changes.sort((x, y) => order(x.b, y.b) || order(x.a, y.a));
  // 左右のスクロールを揃えるために、対応する要素の組を文書の順に返す
  changes.pairs = [];
  A.forEach((u, i) => { if (mapA[i] >= 0) changes.pairs.push([u.el, B[mapA[i]].el]); });
  return changes;
}

function reveal(el) {
  if (!el || !el.isConnected) return;
  for (let d = el.closest && el.closest('details:not([open])'); d; d = d.parentElement && d.parentElement.closest('details:not([open])')) d.open = true;
  const target = el.nodeType === 1 ? el : el.parentElement;
  target.scrollIntoView({ block: 'center', behavior: 'smooth' });
  target.classList.remove('hd-flash');
  void target.getBoundingClientRect();
  target.classList.add('hd-flash');
  setTimeout(() => target.classList.remove('hd-flash'), 1900);
}

window.HtmlDiff = { annotate, reveal, esc, norm, snip };
})();
