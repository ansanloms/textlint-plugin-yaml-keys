# textlint-plugin-yaml-keys

YAML の指定したキーの値を抽出し、textlint のルール
(`textlint-rule-preset-ja-technical-writing` など) を YAML の値に適用できるように
する textlint プラグイン。

npm には publish せず、GitHub のタグを git 依存で参照する。

## 仕組み

textlint の `Processor` プラグインとして動作する。`preProcess` で YAML をパースし、
指定キーにマッチするスカラ値を `Str` ノードとして持つ AST
を組み立てる。既定では値を Markdown として解釈した AST (`Document > Paragraph > Str` など) になり、`markdown: false` の場合は
`Document > Paragraph > Str` だけの AST になる。これにより textlint の各ルールが YAML の値テキストに対して働く。既定ではインラインコード、コードブロック、Html などの Markdown の要素はチェック対象から外れる (`markdown` オプションの節を参照)。

対応拡張子は `.yaml` / `.yml`。`extensions` オプションで足せる (`extensions` オプションの節を参照)。

## `files` オプション

ファイルのパスごとに、抽出するキーと Markdown の扱いを切り替える。`files` は要素の配列で、各要素は `include`・`exclude`・`keys`・`markdown`・`quoted` を持てる。既定は `[]` で、どのファイルでも抽出しない。

| フィールド | 既定    | 説明                                                             |
| ---------- | ------- | ---------------------------------------------------------------- |
| `include`  | 全件    | 対象にするパスの glob の配列。省略するとすべてのファイルに当たる |
| `exclude`  | `[]`    | 対象から外すパスの glob の配列                                   |
| `keys`     | `[]`    | 抽出する YAML キー (`keys` オプションの節を参照)                 |
| `markdown` | `true`  | 値を Markdown として解釈するか (`markdown` オプションの節を参照) |
| `quoted`   | `false` | quoted scalar も抽出するか (`quoted` オプションの節を参照)       |

- ファイルは、`files` の先頭から見て最初に当たった要素 1 つだけで処理する。複数の要素に当たっても、後ろの要素は使わない。
- 要素が当たる条件は、`include` が無いか、`include` のいずれかに一致し、かつ `exclude` のどれにも一致しないこと。
- どの要素にも当たらないファイルは、抽出 0 件になる。
- `include: []` の要素は、どのファイルにも当たらない。
- glob は `minimatch` で照合する。パスは cwd (textlint を実行したディレクトリ) からの相対パスに直し、区切りを `/` にして照合する。cwd の外のファイルは通常 `../` で始まるパスになる (Windows で別ドライブにあるファイルは絶対パスのまま)。
- パターンは cwd からの相対パス全体と照合する。スラッシュを含まないパターン (`openapi.yaml`・`*.yaml`) は cwd 直下にしか一致しない。下位のディレクトリも対象にするなら `**/openapi.yaml` のように `**/` を付ける。
- 基準は設定ファイルの位置ではなく、textlint を実行したときの cwd である。サブディレクトリから実行すると、同じ設定でも一致するファイルが変わる。
- パターン先頭の `./` は無視する。
- パターンの区切りは `/` で書く。Windows でも `\` は区切りとして扱わない (`.\api\*.yaml` はどのファイルにも一致しない)。
- ファイルのパスが渡されないとき (textlint の API をファイルパス無しで呼んだ場合)、`include` を持つ要素は当たらない。`include` を持たない要素は `exclude` を評価せずに当たる。
- `.github` のようなドット始まりのディレクトリにも `**` が一致する。
- 先頭の `!` は否定として働かない。除外は `exclude` に書く。

```js
module.exports = {
  plugins: {
    "@ansanloms/textlint-plugin-yaml-keys": {
      files: [
        { include: [".github/workflows/**"], keys: ["jobs.*.name"] },
        { exclude: ["vendor/**"], keys: ["description", "summary"] },
      ],
    },
  },
};
```

### 0.2.0 からの移行

トップレベルの `keys` と `markdown` は廃止した。書いているとエラーになる。`files` の要素に移す。

```js
// 0.2.0
{ keys: ["description"], markdown: false }

// 移行後
{ files: [{ keys: ["description"], markdown: false }] }
```

## `extensions` オプション

トップレベルのオプション。`.yaml` / `.yml` に加えて、このプラグインが扱う拡張子を足す。既定は `[]`。JSON は YAML の部分集合なので、`.json` を足せば JSON の値も検査できる。

- 各要素は `.` で始まる 2 文字以上の文字列にする。違反するとエラーになる。理由: textlint は拡張子を `endsWith` で照合するので、`"json"` を許すと `.geojson` にも当たる。
- JSON の文字列はすべて引用符付きなので、`files` の要素に `quoted: true` が要る。
- 他の plugin が扱う拡張子と重ねない。`.md` を足すと、textlint 標準の Markdown 処理と競合する。
- `files` の `include` を付けないと、足した拡張子のファイルすべて (`package.json` など) に要素が当たる。拡張子ごとに `include` で分ける。

```js
module.exports = {
  plugins: {
    "@ansanloms/textlint-plugin-yaml-keys": {
      extensions: [".json"],
      files: [
        { include: ["**/*.{yaml,yml}"], keys: ["description"] },
        { include: ["docs/**/*.json"], keys: ["description"], quoted: true },
      ],
    },
  },
};
```

## `keys` オプション

`files` の要素のフィールド。抽出対象の YAML キーを文字列の配列で指定する。

| 記法           | 説明                     | 例              |
| -------------- | ------------------------ | --------------- |
| ドット無しキー | 任意の深さに再帰マッチ   | `description`   |
| ドット付きパス | ルートからの完全一致のみ | `a.b`           |
| `*`            | 任意のキー 1 段にマッチ  | `*.description` |
| `[]`           | 配列要素にマッチ         | `list[].name`   |

- `[]` で終わる指定 (`steps[]`) は、配列の要素のスカラそのものに当たる。
  - ドットを含まない `steps[]` は、任意の深さの `steps` の配列の要素に再帰マッチする。
  - ドットを含む `a.steps[]`・`scenarios.*.steps[]` はルートからの完全一致のみ。ルート直下だけを指すには `.steps[]` と書く。
- `steps` だけでは配列の要素に当たらない。配列の要素を抽出するには `steps[]` と書く。
- 要素が map の場合、`list[]` はその中の値に当たらない。中の値は `list[].name` のように指定する。
- 入れ子の配列 (`matrix[][]`) には対応していない。

```yaml
steps:
  - ブラウザを開く
  - ログイン画面が表示されることを確認する
```

```js
module.exports = {
  plugins: {
    "@ansanloms/textlint-plugin-yaml-keys": {
      files: [{ keys: ["steps[]"] }],
    },
  },
};
```

### 抽出対象のスカラ

- plain scalar / block scalar (`|-` など): 抽出する。
  - block scalar は行ごとに別の Str ノードへ分割する。Str にインデントと
    末尾改行は含めない。textlint の fix が行頭の空白を消して YAML を壊さない
    ようにするため。
- quoted scalar (`"..."`・`'...'`): 既定では除外する。`quoted: true` で抽出する (`quoted` オプションの節を参照)。

## `markdown` オプション

`files` の要素のフィールド。既定は `true` で、抽出した値を Markdown として解釈して AST を組み立てる。`false` にすると値をプレーンテキストとして扱い、行ごとの Str だけを組み立てる。

- インラインコードとコードブロックは、`.md` と同じくチェック対象から外れる。ルールが `--fix` でコードの中身を書き換えることもない。
- コードの前後のスペースを見るルール (`ja-space-around-code` など) が適用される。
- `1. foo` のような値はリストとして解釈される。引用 (`>`) やリストのマーカーは Str に含めない。
- block scalar のインデントは除いて解釈する。Str の range は源文上の位置を指す。
- Markdown のパースには `@textlint/markdown-to-ast` を使う。版は textlint の版に合わせる。

プレーンテキストの値を Markdown として読むと、`<...>` は Html、`1. ` で始まる行は List、`*` や `_` は強調として解釈される。これらの部分はチェック対象から外れる。この解釈で値が書き換わることはない。抽出するキーの中にこうした値がある場合は `markdown: false` を指定する。このオプションは同じ要素の `keys` に指定した全てのキーに一括で適用され、キーごとには切り替えられない。

```js
module.exports = {
  plugins: {
    "@ansanloms/textlint-plugin-yaml-keys": {
      files: [{ keys: ["description"] }],
    },
  },
};
```

プレーンテキストとして扱う場合:

```js
module.exports = {
  plugins: {
    "@ansanloms/textlint-plugin-yaml-keys": {
      files: [{ keys: ["description"], markdown: false }],
    },
  },
};
```

## `quoted` オプション

`files` の要素のフィールド。既定は `false` で、quoted scalar (`"..."`・`'...'`) を抽出しない。`true` にすると、値がインラインコードや記号で始まるため引用符で囲んだ値も検査の対象になる。

```yaml
first:
  action: ボタンをクリックする
second:
  action: "`保存` ボタンをクリックする"
```

```js
module.exports = {
  plugins: {
    "@ansanloms/textlint-plugin-yaml-keys": {
      files: [{ keys: ["action"], quoted: true }],
    },
  },
};
```

- 抽出するのは 1 行に収まる quoted scalar である。値の文字が源文にそのまま現れる区間が Str になる。Str の range は引用符の内側のうち、その区間を覆う (エスケープの無い値では内側全体)。
- 二重引用符の値のうち、JSON の文字列が使うエスケープ (`\"`・`\\`・`\/`・`\b`・`\f`・`\n`・`\r`・`\t`・`\uXXXX` (16 進 4 桁)) だけを含むものも抽出する。エスケープは源文の区間を持つ Break になり、Break の value はエスケープを解いた文字、raw は源文のままである。`\uXXXX` は UTF-16 の 1 単位なので、サロゲートの対 (絵文字など) は 2 つ続けて書く。`quoted: true` で検査される値が増える。
- エスケープで書いた文字は Str に入らず Break になる。Str を見る rule には、エスケープの前後が別々の Str に見え、エスケープで書いた文字は見えない。たとえば `\u3002` で書いた句点は文の区切りにならない。
- 文字列化した文で検査する rule (文の長さ、読点の数など) は、エスケープで書いた文字も数える。ただし、エスケープで書いた文字そのものへの指摘の位置は当てにならない (同じ文の別の位置や文頭を指すことがある)。源文にそのまま書いた文字への指摘の位置は正確である。値の先頭、または句点などの文末の直後にあるエスケープは、どの文にも入らず、数えられない。
- 次の quoted scalar は、`quoted: true` でも抽出しない。
  - 上の 9 種以外のエスケープを含むもの (`\x41`・`\U0001F600`・`\0` など YAML 独自のもの)、不正なエスケープを含むもの
  - 一重引用符で `''` を含むもの
  - 複数行にまたがるもの (行の折り返し、行末の `\` による継続)
  - 空文字列と、源文にそのまま現れる文字が 1 つも無い値 (全体をエスケープで書いた値)
  - 閉じ引用符の無いもの
- quoted scalar の中の指摘は報告するが、`--fix` では書き換えない。置換する文字列に引用符やバックスラッシュが入ると YAML を壊すため、quoted scalar に掛かる fix は全て外す。
- `markdown` オプションと組み合わせられる。`markdown: true` (既定) では、エスケープを解いた値を Markdown として解釈する。`\n\n` は段落の区切りになり、`\n` の後ろの `- ` は箇条書き、`` ` `` で囲んだ部分は inline code になる。段落の区切りの `\n\n` は、最上位のブロックの間ではどの node にも入らず、`ListItem` などの中では Break の子になる。`markdown: false` では、エスケープを解いても Markdown として解釈せず、段落を割らない (値全体が 1 つの Paragraph)。値の先頭・末尾のエスケープも Break になる。`markdown: true` では、最上位の先頭・末尾のエスケープ (`"\n\nfoo"`・`"foo\n\n"`) はどの node にも入らず、先頭の `\t` は Markdown の字下げとして CodeBlock になる。強調やリンクの本文など node の中の端にあるエスケープは、その node の Break の子になる。リンクの宛先・タイトルと画像の中のエスケープは、Break にならず検査されない。

## 利用

インストール (タグ固定を推奨する):

```sh
npm install -D github:ansanloms/textlint-plugin-yaml-keys#0.5.0
```

`.textlintrc.js`:

```js
module.exports = {
  plugins: {
    "@ansanloms/textlint-plugin-yaml-keys": {
      files: [{ keys: ["description"] }],
    },
  },
  rules: {
    // 任意の textlint ルール
  },
};
```

> [!NOTE]
> 配布物は ESM。textlint v13 以降が ESM の plugin を読める。

## 開発

```sh
npm ci            # 依存のインストール
npm test          # テスト
npm run check     # 型チェック
npm run lint      # oxlint && oxfmt --check
npm run fix       # oxlint --fix && oxfmt
npm run clean     # dist/ を削除
npm run compile   # clean の後に tsc で dist/ を生成し直す
```

`dist/` は tsc の出力で、git にコミットして配布する。`index.ts` を変更したら
`npm run compile` を実行してコミットする。CI がコミット済みの `dist/` とソースの一致を
検査する。`yaml` は同梱していないため、その更新で `dist/` は変わらない。`typescript` の
更新では出力が変わることがあり、その Dependabot PR で dist の鮮度検査が落ちたら PR
ブランチで `npm run compile` を実行して `dist/` をコミットする。

依存は正確な版で固定し (`.npmrc` の `save-exact`)、更新は Dependabot の PR で取り込む。
`ignore-scripts` で install 時に依存の lifecycle script を実行しない (`npm run` の本体 script には影響しない)。`min-release-age` で公開から 7 日未満の版を新規に解決しない (lockfile に固定済みの版には効かない)。

Node 24 は開発環境の要件 (`.node-version`) で、配布物は素の ESM なので利用側に Node 24 を要求しない。依存の `minimatch` は Node 20 または 22 以上を要求する。

examples はこの package を依存に載せない。動かすにはルートで `npm ci` を実行し、
examples で `npm ci && npm install --no-save ..` を実行してこの repo を symlink
で入れる。`yaml` はルートの `node_modules` から解決する。後から examples で
`npm install` を実行すると symlink が消えるため、その後は `npm install --no-save ..`
を再度実行する。

`package.json` の scripts に `build` / `prepare` 等を置かない。npm は git 依存の
install 時にこれらがあると依存側でビルドを走らせるため。

### リリース手順

1. `npm version <version> --no-git-tag-version` で `package.json` と
   `package-lock.json` を更新し、`npm run compile` して全部コミットする。
2. 同じ値でタグを打って push する。GitHub Release は作らない。

## ライセンス

MIT
