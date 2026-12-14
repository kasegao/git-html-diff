# git-html-diff

HTML の資料の変更を、ブラウザーで描画した結果どうしで比べる。script で本文を描く資料も、描画した後の文字で比べる。Node.js だけで動き、依存するパッケージはない。

## 入れ方

Node.js 16 以降が要る。

このディレクトリーで、PATH の通ったディレクトリーに `git-html-diff` へのリンクを張る。`git-html-diff` は同じディレクトリーのファイルを読むので、コピーではなくリンクにする。

```sh
mkdir -p ~/.local/bin
ln -s "$PWD/git-html-diff" ~/.local/bin/git-html-diff
```

`~/.local/bin` に PATH が通っていなければ、シェルの設定に足す（zsh の例）。

```sh
echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc
exec zsh
```

git は、PATH にある `git-<名前>` のプログラムを `git <名前>` で呼べる。次のコマンドで使い方が出れば、入っている。

```sh
git html-diff -h
```

外すときは、リンクを消す。最近開いたリポジトリーの記録も要らなければ、`~/.config/git-html-diff` を消す。

```sh
rm ~/.local/bin/git-html-diff
```

## Web アプリ

```sh
cd <見たいリポジトリー>
git html-diff                              # 今いるリポジトリーを開く
git html-diff ~/work/foo                   # 指定したリポジトリーを開く
git html-diff --dir ~/work                 # 直下のリポジトリーも、選ぶ画面の候補に出す
```

`http://127.0.0.1:4380/` がブラウザーで開く。使用中なら、次の番号のポートを使う。

サーバーは、起動した端末で Ctrl+C を押すと止まる。バックグラウンドで動かしているときや、別の端末からは、次のコマンドで止める。

```sh
git html-diff stop              # 動いているサーバーを全部止める
git html-diff stop --port 4381  # そのポートのサーバーだけを止める
```

リポジトリーを選ぶ画面には、最近開いたもの（`~/.config/git-html-diff/recent.json`）と、`--dir` の直下にあるものが並ぶ。リポジトリーの外で起動して `--dir` を省くと、今いるフォルダーを `--dir` として扱う。`/` か `~` で始まるパスを入れて Enter を押すと、そのパスのリポジトリーを開く。リポジトリーの中のディレクトリーを入れた場合も、最上位を開く。

1. 左上のファイルの一覧から、HTML ファイルを選ぶ。「後」は HEAD、「前」はそのファイルを最後に変えたコミットのひとつ前になる。
2. 左下の履歴で、行の「前」「後」を押して版を選び直す。行のほかの場所を押すと「前」になる。いちばん上の「作業ツリー」は、まだコミットしていない内容である。

- 履歴は「このファイル」と「すべて」を切り替えられる。「このファイル」では、名前を変えたファイルも前の名前でたどる。
- 「前」と「後」を選ぶと、その間で変わったファイルに印が付く。「変わったものだけ」で、そのファイルだけを出せる。
- 左右のスクロールは揃う。変更箇所は `j` と `k` で移り、「一覧」で一覧を開ける。`r` で読み込み直す。
- 「左右に並べる」を切ると、変更後の文書に削除も重ねて見せる。
- 選んだリポジトリー、ファイル、版は URL に残る。

## git html-diff export

変更のある `.html` を1枚のページに書き出して開く。サーバーを立てずに、ページを人に渡したいときに使う。

```sh
git html-diff export                 # HEAD と作業ツリー
git html-diff export main...HEAD     # 分岐点と HEAD（PR と同じ範囲）
git html-diff export A B             # A と B
git html-diff export --staged        # HEAD とステージ済みの内容
```

## 比べ方

ブロック要素ごとに続く文字をひとまとまりにして、まとまりの列を比べる。書き換えたまとまりは、`Intl.Segmenter` で語に分けて比べる。CSS やタグだけの変更は出ない。

差分の計算は `public/engine.js` にあり、Web アプリと `git html-diff export` が共有する。
