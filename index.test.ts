import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import plugin from "./index.ts";

const { Processor } = plugin;

interface Str {
  type: string;
  value: string;
  range: [number, number];
  loc: {
    start: { line: number; column: number };
    end: { line: number; column: number };
  };
}

interface Ast {
  type: string;
  range: [number, number];
  loc: Str["loc"];
  children: Array<{ type: string; range: [number, number]; children: Str[] }>;
}

function preProcess(text: string, keys?: string[]): Ast {
  const p = new Processor({ files: [{ keys: keys ?? [], markdown: false }] });
  return p.processor(".yaml").preProcess(text) as unknown as Ast;
}

function items(text: string, keys?: string[]): Str[] {
  return preProcess(text, keys).children.flatMap((p) => p.children.filter((c) => c.type === "Str"));
}

function values(text: string, keys?: string[]): string[] {
  return items(text, keys).map((s) => s.value);
}

test("availableExtensions は .yaml / .yml", () => {
  assert.deepEqual(new Processor().availableExtensions(), [".yaml", ".yml"]);
});

test("extensions を足すと availableExtensions に加わり、重複は除かれる", () => {
  assert.deepEqual(new Processor({ extensions: [] }).availableExtensions(), [".yaml", ".yml"]);
  assert.deepEqual(new Processor({ extensions: [".json"] }).availableExtensions(), [
    ".yaml",
    ".yml",
    ".json",
  ]);
  assert.deepEqual(
    new Processor({ extensions: [".yaml", ".json", ".json"] }).availableExtensions(),
    [".yaml", ".yml", ".json"],
  );
});

for (const [name, value] of [
  ["配列でない", ".json"],
  ["要素が文字列でない", [1]],
  ["ドットで始まらない", ["json"]],
  ["ドットだけ", ["."]],
  ["空文字列", [""]],
] as const) {
  test(`extensions が不正ならエラーにする: ${name}`, () => {
    assert.throws(() => new Processor({ extensions: value as unknown as string[] }), /extensions/);
  });
}

test("extensions で足した .json の文書を quoted: true で抽出できる", () => {
  const p = new Processor({
    extensions: [".json"],
    files: [{ keys: ["description"], markdown: false, quoted: true }],
  });
  const ast = p.processor(".json").preProcess('{"description": "説明です"}') as unknown as Ast;
  assert.deepEqual(
    ast.children.flatMap((c) => c.children.map((s) => s.value)),
    ["説明です"],
  );
});

test("キー未指定なら何も抽出しない", () => {
  assert.deepEqual(values("description: hello\n"), []);
  assert.deepEqual(values("description: hello\n", []), []);
});

test("ドット無しキーは任意の深さに再帰マッチする", () => {
  const text = "description: top\nnested:\n  description: deep\n";
  assert.deepEqual(values(text, ["description"]), ["top", "deep"]);
});

test("ドット付きパスは完全一致のみ", () => {
  const text = "a:\n  b: x\n  c: y\nb: z\n";
  assert.deepEqual(values(text, ["a.b"]), ["x"]);
});

test("* は任意のキー 1 段にマッチする", () => {
  const text = "foo:\n  description: a\nbar:\n  description: b\n";
  assert.deepEqual(values(text, ["*.description"]), ["a", "b"]);
});

test("[].key は配列要素内のキーにマッチする", () => {
  const text = "list:\n  - name: a\n  - name: b\n";
  assert.deepEqual(values(text, ["list[].name"]), ["a", "b"]);
});

test("key[] は配列の要素のスカラにマッチする", () => {
  const text = "steps:\n  - ブラウザを開く\n  - ログイン画面が表示されることを確認する\n";
  assert.deepEqual(values(text, ["steps[]"]), [
    "ブラウザを開く",
    "ログイン画面が表示されることを確認する",
  ]);
});

test("ドット無しの key[] は任意の深さの配列の要素に再帰マッチする", () => {
  const text = "steps:\n  - a\nnested:\n  steps:\n    - b\n";
  assert.deepEqual(values(text, ["steps[]"]), ["a", "b"]);
});

test("ドット付きの a.b[] はルートからの完全一致のみ", () => {
  const text = "a:\n  b:\n    - x\nb:\n  - y\n";
  assert.deepEqual(values(text, ["a.b[]"]), ["x"]);
});

test("先頭がドットの .steps[] はルート直下の配列の要素だけにマッチする", () => {
  const text = "steps:\n  - a\nnested:\n  steps:\n    - b\n";
  assert.deepEqual(values(text, [".steps[]"]), ["a"]);
});

test("* を含む scenarios.*.steps[] は map の深い位置の配列の要素にマッチする", () => {
  const text =
    "scenarios:\n  login:\n    steps:\n      - a\n      - b\n  logout:\n    steps:\n      - c\n";
  assert.deepEqual(values(text, ["scenarios.*.steps[]"]), ["a", "b", "c"]);
});

test("key[] は要素がスカラのものだけに当たり、map の要素の中には当たらない", () => {
  const text = "list:\n  - name: a\n  - b\n";
  assert.deepEqual(values(text, ["list[]"]), ["b"]);
  assert.deepEqual(values(text, ["list[].name"]), ["a"]);
});

test("key だけでは配列の要素に当たらない", () => {
  assert.deepEqual(values("steps:\n  - a\n", ["steps"]), []);
});

test("配列の要素の block scalar も行ごとの Str に分割する", () => {
  const text = "steps:\n  - |-\n    line one\n    line two\n";
  const strs = items(text, ["steps[]"]);
  assert.deepEqual(
    strs.map((s) => s.value),
    ["line one", "line two"],
  );
  for (const s of strs) {
    assert.equal(text.slice(s.range[0], s.range[1]), s.value);
  }
});

test("配列の要素の loc は 0 始まりの列を持つ", () => {
  const loc = items("steps:\n  - hello\n", ["steps[]"])[0].loc;
  assert.deepEqual(loc.start, { line: 2, column: 4 });
  assert.deepEqual(loc.end, { line: 2, column: 9 });
});

test("配列の quoted scalar の要素は除外する", () => {
  assert.deepEqual(values('steps:\n  - "a"\n  - b\n', ["steps[]"]), ["b"]);
});

test("マッチしないキーは空", () => {
  assert.deepEqual(values("title: hello\n", ["description"]), []);
});

test("plain scalar は range が value と一致する(fix 安全の不変条件)", () => {
  const text = "description: hello world\n";
  const it = items(text, ["description"])[0];
  assert.deepEqual(it.value, "hello world");
  assert.deepEqual(text.slice(it.range[0], it.range[1]), it.value);
});

test("block scalar (|-) は行ごとの Str に分割し、インデントを含めない", () => {
  const text = "description: |-\n  line one\n  line two\n";
  const kids = preProcess(text, ["description"]).children[0].children;
  assert.deepEqual(
    kids.map((k) => [k.type, k.value]),
    [
      ["Str", "line one"],
      ["Break", "\n"],
      ["Str", "line two"],
    ],
  );
  for (const k of kids.filter((n) => n.type === "Str")) {
    assert.equal(text.slice(k.range[0], k.range[1]), k.value);
  }
});

test("Break の range は改行とインデントを覆う", () => {
  const text = "description: |-\n  line one\n  line two\n";
  const kids = preProcess(text, ["description"]).children[0].children;
  assert.deepEqual(kids[1].range, [kids[0].range[1], kids[2].range[0]]);
  assert.equal(text.slice(kids[1].range[0], kids[1].range[1]), "\n  ");
});

test("Break.value は改行のみで、raw はインデントを保つ", () => {
  const two = "description: |-\n  a\n  b\n";
  const b1 = preProcess(two, ["description"]).children[0].children[1] as Str & { raw: string };
  assert.equal(b1.value, "\n");
  assert.equal(b1.raw, "\n  ");
  const blank = "description: |\n  a\n\n  b\n";
  const b2 = preProcess(blank, ["description"]).children[0].children[1] as Str & { raw: string };
  assert.equal(b2.value, "\n\n");
  assert.equal(b2.raw, "\n\n  ");
});

test("CRLF: 行末の \\r と空行を Str に含めない", () => {
  const text = "description: |-\r\n  a\r\n\r\n  b\r\n";
  const strs = items(text, ["description"]);
  assert.deepEqual(
    strs.map((k) => k.value),
    ["a", "b"],
  );
  for (const k of strs) {
    assert.equal(text.slice(k.range[0], k.range[1]), k.value);
    assert.ok(!k.value.includes("\r"));
  }
  const breaks = preProcess(text, ["description"]).children[0].children as unknown as Array<
    Str & { raw: string }
  >;
  const brk = breaks.filter((k) => k.type === "Break");
  assert.equal(brk.length, 1);
  assert.equal(brk[0].value, "\n\n");
  assert.ok(!brk[0].value.includes("\r"));
  assert.equal(brk[0].raw, text.slice(brk[0].range[0], brk[0].range[1]));
  assert.ok(brk[0].raw.startsWith("\r\n"));
});

test("Paragraph の range は最初の子の開始から最後の子の終端まで", () => {
  const text = "description: |-\n  line one\n  line two\n";
  const p = preProcess(text, ["description"]).children[0];
  assert.deepEqual(p.range, [p.children[0].range[0], p.children[2].range[1]]);
});

const blockCases: Array<[string, string, string[]]> = [
  ["空行を含む", "description: |\n  a\n\n  b\n", ["a", "b"]],
  ["|+", "description: |+\n  a\n  b\n\n", ["a", "b"]],
  ["> (folded)", "description: >\n  a\n  b\n", ["a", "b"]],
  ["|2 (indentation indicator)", "- description: |2\n    a\n    b\n  other: x\n", ["a", "b"]],
  ["深いインデントの行", "description: |\n  a\n    b\n", ["a", "b"]],
];

for (const [name, text, expected] of blockCases) {
  test(`block scalar ${name}: 全 Str で range が value と一致し先頭空白を含まない`, () => {
    const kids = preProcess(text, ["description"]).children[0].children;
    const strs = kids.filter((k) => k.type === "Str");
    assert.deepEqual(
      strs.map((k) => k.value),
      expected,
    );
    for (const k of strs) {
      assert.equal(text.slice(k.range[0], k.range[1]), k.value);
      assert.equal(k.value, k.value.trimStart());
    }
  });
}

test("YAML のパースエラーがあっても preProcess は例外を投げない", () => {
  const text = "description: hello\nfoo: [unclosed\n  bar: |-\n   x\n: :\n";
  assert.doesNotThrow(() => preProcess(text, ["description"]));
});

test("quoted scalar は安全のため除外する", () => {
  assert.deepEqual(values('description: "hello"\n', ["description"]), []);
});

function quotedPreProcess(text: string, keys: string[], markdown = false): Ast {
  const p = new Processor({ files: [{ keys, markdown, quoted: true }] });
  return p.processor(".yaml").preProcess(text) as unknown as Ast;
}

function quotedItems(text: string, keys: string[]): Str[] {
  return quotedPreProcess(text, keys).children.flatMap((p) =>
    p.children.filter((c) => c.type === "Str"),
  );
}

test("quoted: true で plain と quoted の両方の値を抽出する", () => {
  const text =
    'first:\n  action: ボタンをクリックする\nsecond:\n  action: "`保存` ボタンをクリックする"\n';
  assert.deepEqual(
    quotedItems(text, ["action"]).map((s) => s.value),
    ["ボタンをクリックする", "`保存` ボタンをクリックする"],
  );
});

test("quoted: true の Str は引用符の内側を range に持つ", () => {
  for (const text of ['description: "hello world"\n', "description: 'hello world'\n"]) {
    const it = quotedItems(text, ["description"])[0];
    assert.equal(it.value, "hello world");
    assert.equal(text.slice(it.range[0], it.range[1]), it.value);
    assert.deepEqual(it.loc.start, { line: 1, column: 14 });
    assert.deepEqual(it.loc.end, { line: 1, column: 25 });
  }
});

for (const [name, text] of [
  ["複数行の折り返し", 'description: "a\n  b"\n'],
  ["行末の \\ による継続", 'description: "a\\\n  b"\n'],
  ["空文字列", 'description: ""\n'],
  ["エスケープだけの値", 'description: "\\n\\t"\n'],
  ["不正なエスケープ", 'description: "a\\qb"\n'],
  ["不正な \\u", 'description: "a\\u12b"\n'],
  ["\\x", 'description: "a\\x41b"\n'],
  ["\\U", 'description: "a\\U0001F600b"\n'],
  ["\\0", 'description: "a\\0b"\n'],
  ["\\a", 'description: "a\\ab"\n'],
  ["\\e", 'description: "a\\eb"\n'],
  ["\\v", 'description: "a\\vb"\n'],
  ["\\N", 'description: "a\\Nb"\n'],
  ["\\_", 'description: "a\\_b"\n'],
  ["\\L", 'description: "a\\Lb"\n'],
  ["\\P", 'description: "a\\Pb"\n'],
  ["\\ (空白)", 'description: "a\\ b"\n'],
  ["\\ (タブ)", 'description: "a\\\tb"\n'],
  ["一重引用符の ''", "description: 'it''s ok'\n"],
  ["一重引用符の先頭と末尾の ''", "description: '''a'''\n"],
  ["閉じ引用符の欠け", 'description: "abc\n'],
] as const) {
  test(`quoted: true でも対応を作れない quoted scalar は例外を出さず除外する: ${name}`, () => {
    assert.deepEqual(quotedItems(text, ["description"]), []);
  });
}

test("quoted: false (既定) ではエスケープ付きの quoted scalar も抽出しない", () => {
  const p = new Processor({ files: [{ keys: ["description"], markdown: false }] });
  const ast = p.processor(".yaml").preProcess('description: "a\\"b"\n') as unknown as Ast;
  assert.deepEqual(ast.children, []);
});

test("quoted: true と markdown: true でも、エスケープを含む quoted scalar を抽出する", () => {
  const ast = quotedPreProcess('description: "a\\"b"\n', ["description"], true);
  assert.equal(ast.children.length, 1);
});

test("quoted: true と markdown: true では、一重引用符の '' を含む値を抽出しない", () => {
  assert.deepEqual(quotedPreProcess("description: 'it''s'\n", ["description"], true).children, []);
});

interface Child {
  type: string;
  value: string;
  raw: string;
  range: [number, number];
  loc: Str["loc"];
}

function quotedKids(text: string): Child[] {
  const ast = quotedPreProcess(text, ["description"]);
  return ast.children.flatMap((p) => p.children as unknown as Child[]);
}

// 全ての Str で源文との対応が取れ、子の value をつなぐと yaml が解いた値に等しい。
function assertQuotedInvariants(text: string): Child[] {
  const kids = quotedKids(text);
  for (const k of kids) {
    assert.equal(text.slice(k.range[0], k.range[1]), k.raw);
    if (k.type === "Str") {
      assert.equal(k.raw, k.value);
    }
  }
  assert.equal(
    kids.map((k) => k.value).join(""),
    (parseYaml(text) as { description: string }).description,
  );
  return kids;
}

const escapes: [string, string][] = [
  ["b", "\b"],
  ["t", "\t"],
  ["n", "\n"],
  ["f", "\f"],
  ["r", "\r"],
  ['"', '"'],
  ["/", "/"],
  ["\\", "\\"],
  ["u3042", "あ"],
];

for (const [esc, ch] of escapes) {
  test(`二重引用符のエスケープ \\${esc} は Break になり、前後の Str の位置が源文に対応する`, () => {
    const text = `description: "前\\${esc}あと"\n`;
    const kids = assertQuotedInvariants(text);
    assert.deepEqual(
      kids.map((k) => [k.type, k.value]),
      [
        ["Str", "前"],
        ["Break", ch],
        ["Str", "あと"],
      ],
    );
    assert.equal(kids[1].raw, `\\${esc}`);
    for (const k of kids.filter((c) => c.type === "Str")) {
      for (let i = 0; i < k.value.length; i++) {
        assert.equal(text[k.range[0] + i], k.value[i]);
      }
    }
    assert.deepEqual(kids[2].loc.start, { line: 1, column: 14 + 1 + 1 + esc.length });
  });
}

test("一重引用符の中のバックスラッシュはエスケープではなく、そのまま Str に残る", () => {
  const kids = assertQuotedInvariants("description: 'a\\nb'\n");
  assert.deepEqual(
    kids.map((k) => [k.type, k.value]),
    [["Str", "a\\nb"]],
  );
});

test("一重引用符で '' を含まない値は Str 1 つで、内側全体を range に持つ", () => {
  const text = "description: 'a \"b\" c'\n";
  const kids = assertQuotedInvariants(text);
  assert.deepEqual(
    kids.map((k) => [k.type, k.value, k.range]),
    [["Str", 'a "b" c', [14, 21]]],
  );
});

test("先頭と末尾のエスケープは Paragraph の内側で Break になり、Paragraph は引用符の内側全体を覆う", () => {
  const text = 'description: "\\"quoted\\""\n';
  const ast = quotedPreProcess(text, ["description"]);
  assert.equal(ast.children.length, 1);
  const kids = assertQuotedInvariants(text);
  assert.deepEqual(
    kids.map((k) => [k.type, k.value, k.raw]),
    [
      ["Break", '"', '\\"'],
      ["Str", "quoted", "quoted"],
      ["Break", '"', '\\"'],
    ],
  );
  const inner = text.indexOf('\\"');
  assert.deepEqual(ast.children[0].range, [inner, text.lastIndexOf('"')]);
});

test("末尾が \\u3002 の値は Str と Break になり、Paragraph は内側全体を覆う", () => {
  const text = 'description: "です\\u3002"\n';
  const ast = quotedPreProcess(text, ["description"]);
  const kids = assertQuotedInvariants(text);
  assert.deepEqual(
    kids.map((k) => [k.type, k.value, k.raw]),
    [
      ["Str", "です", "です"],
      ["Break", "。", "\\u3002"],
    ],
  );
  assert.deepEqual(ast.children[0].range, [14, text.lastIndexOf('"')]);
});

test("先頭が \\u300c の値は先頭が Break になる", () => {
  const text = 'description: "\\u300c引用\\u300dです"\n';
  const ast = quotedPreProcess(text, ["description"]);
  const kids = assertQuotedInvariants(text);
  assert.deepEqual(
    kids.map((k) => [k.type, k.value]),
    [
      ["Break", "\u300c"],
      ["Str", "引用"],
      ["Break", "\u300d"],
      ["Str", "です"],
    ],
  );
  assert.deepEqual(ast.children[0].range, [14, text.lastIndexOf('"')]);
});

test("両端がエスケープの値は両端が Break になる", () => {
  const text = 'description: "\\tabc\\t"\n';
  const ast = quotedPreProcess(text, ["description"]);
  const kids = assertQuotedInvariants(text);
  assert.deepEqual(
    kids.map((k) => [k.type, k.value, k.raw]),
    [
      ["Break", "\t", "\\t"],
      ["Str", "abc", "abc"],
      ["Break", "\t", "\\t"],
    ],
  );
  assert.deepEqual(ast.children[0].range, [14, text.lastIndexOf('"')]);
});

for (const [esc, ch] of escapes) {
  test(`端にある二重引用符のエスケープ \\${esc} も Break になり、子の value の連結が値に等しい`, () => {
    const text = `description: "\\${esc}あ\\${esc}"\n`;
    const kids = assertQuotedInvariants(text);
    assert.deepEqual(
      kids.map((k) => [k.type, k.value]),
      [
        ["Break", ch],
        ["Str", "あ"],
        ["Break", ch],
      ],
    );
  });
}

test("連続するエスケープは 1 つの Break にまとまり、value は担う文字の連結になる", () => {
  const text = 'description: "a\\n\\nb"\n';
  const kids = assertQuotedInvariants(text);
  assert.deepEqual(
    kids.map((k) => [k.type, k.value, k.raw]),
    [
      ["Str", "a", "a"],
      ["Break", "\n\n", "\\n\\n"],
      ["Str", "b", "b"],
    ],
  );
});

test("サロゲート対の絵文字は 1 つの Str に残り、\\ud83d\\ude00 は 1 つの Break になる", () => {
  const direct = 'description: "a😀b"\n';
  const k1 = assertQuotedInvariants(direct);
  assert.deepEqual(
    k1.map((k) => [k.type, k.value]),
    [["Str", "a😀b"]],
  );
  const escaped = 'description: "a\\ud83d\\ude00b"\n';
  const k2 = assertQuotedInvariants(escaped);
  assert.deepEqual(
    k2.map((k) => [k.type, k.value, k.raw]),
    [
      ["Str", "a", "a"],
      ["Break", "😀", "\\ud83d\\ude00"],
      ["Str", "b", "b"],
    ],
  );
  assert.deepEqual(k2[2].loc.start, { line: 1, column: 14 + 1 + 12 });
});

test("JSON.stringify が出すエスケープは、制御文字・U+2028 を含めても抽出できて値が一致する", () => {
  const text = `description: ${JSON.stringify("a\u0001b\u007fc\u2028d")}\n`;
  const kids = assertQuotedInvariants(text);
  assert.deepEqual(
    kids.map((k) => [k.type, k.value]),
    [
      ["Str", "a"],
      ["Break", "\u0001"],
      ["Str", "b\u007fc\u2028d"],
    ],
  );
});

test("JSON.stringify で作った文書を markdown: false で読むと、子の value の連結が元の文字列に等しい", () => {
  const description = '段落1。\n\n「引用」と "quote" と \\ と\tタブ';
  const text = JSON.stringify({ description }, null, 2);
  const p = new Processor({
    extensions: [".json"],
    files: [{ keys: ["description"], markdown: false, quoted: true }],
  });
  const ast = p.processor(".json").preProcess(text) as unknown as Ast;
  assert.equal(ast.children.length, 1);
  const kids = ast.children[0].children as unknown as Child[];
  assert.equal(kids.map((k) => k.value).join(""), description);
  for (const k of kids) {
    assert.equal(text.slice(k.range[0], k.range[1]), k.raw);
  }
});

test("エスケープ後の Str の loc は後続の行でも正しい列を指す", () => {
  const text = 'x: 1\ndescription: "あ\\"い"\n';
  const kids = assertQuotedInvariants(text);
  assert.deepEqual(kids[2].loc.start, { line: 2, column: 17 });
  assert.deepEqual(kids[2].loc.end, { line: 2, column: 18 });
});

test("エスケープ付きの quoted scalar の fix は、エスケープにも内側の Str にも掛かるものを外す", () => {
  const text = 'a: plain\nb: "x\\"yz"\n';
  const p = new Processor({ files: [{ keys: ["a", "b"], markdown: false, quoted: true }] });
  const { preProcess, postProcess } = p.processor(".yaml");
  preProcess(text, "a.yaml");
  const q = text.indexOf("x");
  const messages = [
    { message: "plain", fix: { range: [3, 8], text: "x" } },
    { message: "escape", fix: { range: [q + 1, q + 3], text: "" } },
    { message: "after escape", fix: { range: [q + 3, q + 5], text: "" } },
    { message: "before escape", fix: { range: [q, q + 1], text: "" } },
  ];
  const result = postProcess(messages, "a.yaml") as { messages: Array<Record<string, unknown>> };
  assert.deepEqual(
    result.messages.map((m) => [m.message, "fix" in m]),
    [
      ["plain", true],
      ["escape", false],
      ["after escape", false],
      ["before escape", false],
    ],
  );
});

test("quoted: true と markdown: true の組み合わせで inline code と Str の位置が源文に対応する", () => {
  const text = 'second:\n  action: "`保存` ボタンをクリックする"\n';
  const ast = quotedPreProcess(text, ["action"], true);
  const para = ast.children[0];
  assert.equal(para.type, "Paragraph");
  const code = para.children.find((c) => c.type === "Code")!;
  assert.equal(text.slice(code.range[0], code.range[1]), "`保存`");
  const str = para.children.find((c) => c.type === "Str")!;
  assert.equal(text.slice(str.range[0], str.range[1]), " ボタンをクリックする");
  assert.equal(str.loc.start.line, 2);
  assert.equal(str.loc.start.column, 15);
});

test("postProcess は quoted scalar に掛かる fix だけを外す", () => {
  const text = 'a: plain\nb: "quoted"\n';
  const p = new Processor({ files: [{ keys: ["a", "b"], markdown: false, quoted: true }] });
  const { preProcess, postProcess } = p.processor(".yaml");
  preProcess(text, "a.yaml");
  const q = text.indexOf("quoted");
  const messages = [
    { message: "plain", fix: { range: [3, 8], text: "x" } },
    { message: "inside", fix: { range: [q, q + 6], text: 'x"' } },
    { message: "insert at inner start", fix: { range: [q, q], text: "x" } },
    { message: "insert at inner end", fix: { range: [q + 6, q + 6], text: "x" } },
    { message: "no fix" },
  ];
  const result = postProcess(messages, "a.yaml") as { messages: Array<Record<string, unknown>> };
  assert.deepEqual(
    result.messages.map((m) => [m.message, "fix" in m]),
    [
      ["plain", true],
      ["inside", false],
      ["insert at inner start", false],
      ["insert at inner end", false],
      ["no fix", false],
    ],
  );
});

test("quoted: true で配列の quoted scalar の要素も抽出し、その要素への fix を外す", () => {
  const text = 'steps:\n  - ボタンをクリックする\n  - "`保存` ボタンをクリックする"\n';
  assert.deepEqual(
    quotedItems(text, ["steps[]"]).map((s) => s.value),
    ["ボタンをクリックする", "`保存` ボタンをクリックする"],
  );
  const p = new Processor({ files: [{ keys: ["steps[]"], markdown: false, quoted: true }] });
  p.processor(".yaml").preProcess(text, "a.yaml");
  const plain = text.indexOf("クリック");
  const quoted = text.lastIndexOf("クリック");
  const messages = [
    { message: "plain", fix: { range: [plain, plain + 4], text: "押下" } },
    { message: "quoted", fix: { range: [quoted, quoted + 4], text: "押下" } },
  ];
  const result = p.processor(".yaml").postProcess(messages, "a.yaml") as {
    messages: Array<Record<string, unknown>>;
  };
  assert.deepEqual(
    result.messages.map((m) => [m.message, "fix" in m]),
    [
      ["plain", true],
      ["quoted", false],
    ],
  );
});

test("preProcess と postProcess を別々の processor() から取り出しても fix を外す (textlint の lint の経路)", () => {
  const text = 'b: "quoted"\n';
  const p = new Processor({ files: [{ keys: ["b"], markdown: false, quoted: true }] });
  p.processor(".yaml").preProcess(text, "a.yaml");
  const messages = [{ message: "m", fix: { range: [4, 10], text: "x" } }];
  const result = p.processor(".yaml").postProcess(messages, "a.yaml") as {
    messages: Array<Record<string, unknown>>;
  };
  assert.equal("fix" in result.messages[0], false);
});

test("quoted scalar の区間はファイルごとに分けて持つ", () => {
  const p = new Processor({ files: [{ keys: ["b"], markdown: false, quoted: true }] });
  p.processor(".yaml").preProcess('b: "quoted"\n', "a.yaml");
  p.processor(".yaml").preProcess("b: plain_text\n", "b.yaml");
  const messages = [{ message: "m", fix: { range: [4, 10], text: "x" } }];
  const a = p.processor(".yaml").postProcess(messages, "a.yaml") as {
    messages: Array<Record<string, unknown>>;
  };
  const b = p.processor(".yaml").postProcess(messages, "b.yaml") as {
    messages: Array<Record<string, unknown>>;
  };
  assert.equal("fix" in a.messages[0], false);
  assert.equal("fix" in b.messages[0], true);
});

test("quoted 未指定なら postProcess は fix を外さない", () => {
  const text = 'b: "quoted"\n';
  const p = new Processor({ files: [{ keys: ["b"], markdown: false }] });
  const { preProcess, postProcess } = p.processor(".yaml");
  preProcess(text, "a.yaml");
  const messages = [{ message: "m", fix: { range: [4, 10], text: "x" } }];
  const result = postProcess(messages, "a.yaml") as { messages: Array<Record<string, unknown>> };
  assert.equal("fix" in result.messages[0], true);
});

test("loc は 1 始まりの行と 0 始まりの列を持つ", () => {
  const text = "a: x\ndescription: hello\n";
  const loc = items(text, ["description"])[0].loc;
  assert.deepEqual(loc.start, { line: 2, column: 13 });
  assert.deepEqual(loc.end, { line: 2, column: 18 });
});

test("1 行目の値の loc も 0 始まりの列を持つ", () => {
  const loc = items("description: hello\n", ["description"])[0].loc;
  assert.deepEqual(loc.start, { line: 1, column: 13 });
  assert.deepEqual(loc.end, { line: 1, column: 18 });
});

test("block scalar の loc も 0 始まりの列を持つ", () => {
  const strs = items("description: |-\n  line one\n  line two\n", ["description"]);
  assert.deepEqual(strs[0].loc.start, { line: 2, column: 2 });
  assert.deepEqual(strs[0].loc.end, { line: 2, column: 10 });
  assert.deepEqual(strs[1].loc.start, { line: 3, column: 2 });
  assert.deepEqual(strs[1].loc.end, { line: 3, column: 10 });
});

test("AST ルート Document の loc は列 0 から始まる", () => {
  const ast = preProcess("description: hi\n", ["description"]);
  assert.deepEqual(ast.loc.start, { line: 1, column: 0 });
});

test("loc.column は 0 始まり", () => {
  const ast = preProcess("description: hello\n", ["description"]);
  assert.equal(items("description: hello\n", ["description"])[0].loc.start.column, 13);
  assert.equal(ast.loc.start.line, 1);
  assert.equal(ast.loc.start.column, 0);
});

test("AST ルートは Document、子は Paragraph > Str", () => {
  const ast = preProcess("description: hi\n", ["description"]);
  assert.deepEqual(ast.type, "Document");
  assert.deepEqual(ast.children[0].type, "Paragraph");
  assert.deepEqual(ast.children[0].children[0].type, "Str");
});

// ---- markdown: true ----

interface MdNode {
  type: string;
  value?: string;
  raw: string;
  range: [number, number];
  children?: MdNode[];
}

function mdAst(text: string, keys: string[] = ["description"]): MdNode {
  const p = new Processor({ files: [{ keys, markdown: true }] });
  return p.processor(".yaml").preProcess(text) as unknown as MdNode;
}

function collectNodes(node: MdNode, type: string): MdNode[] {
  return [
    ...(node.type === type ? [node] : []),
    ...(node.children ?? []).flatMap((c) => collectNodes(c, type)),
  ];
}

function slice(text: string, n: MdNode): string {
  return text.slice(n.range[0], n.range[1]);
}

function assertStrInvariants(text: string, ast: MdNode): void {
  for (const s of collectNodes(ast, "Str")) {
    const value = s.value ?? "";
    assert.equal(slice(text, s), value);
    assert.equal(s.raw, value);
    // 行頭 (その行の先頭から Str までがインデントと引用の ">" だけ) の Str は、
    // 先頭に空白も ">" も持たない。inline code 直後の空白は Str に残る。
    // range[0] === 0 では lastIndexOf に負数を渡さないよう、行頭として明示的に扱う。
    const lineHeadStart = s.range[0] === 0 ? 0 : text.lastIndexOf("\n", s.range[0] - 1) + 1;
    const head = text.slice(lineHeadStart, s.range[0]);
    if (/^[ \t>]*$/.test(head)) {
      assert.match(value, /^[^ \t>]/);
    }
    assert.ok(!value.includes("\r"));
    assert.ok(value.length > 0);
  }
}

test("markdown 未指定は markdown: true と同じ AST", () => {
  const text = "description: |-\n  a `b`\n  c\n";
  const base = new Processor({ files: [{ keys: ["description"] }] })
    .processor(".yaml")
    .preProcess(text);
  const on = new Processor({ files: [{ keys: ["description"], markdown: true }] })
    .processor(".yaml")
    .preProcess(text);
  assert.deepEqual(base, on);
  assert.equal(collectNodes(base as unknown as MdNode, "Code").length, 1);
});

test("markdown: false は inline code を分けず、バッククォートを含む 1 つの Str になる", () => {
  const text = "description: 注文は `GET /orders/{id}` で取得する。\n";
  const ast = new Processor({ files: [{ keys: ["description"], markdown: false }] })
    .processor(".yaml")
    .preProcess(text) as unknown as MdNode;
  const strs = collectNodes(ast, "Str");
  assert.equal(strs.length, 1);
  assert.equal(strs[0].value, "注文は `GET /orders/{id}` で取得する。");
  assert.equal(collectNodes(ast, "Code").length, 0);
});

test("markdown: インライン code は Str / Code / Str に分かれ、range が源文と一致する", () => {
  const text = "description: 注文は `GET /orders/{id}` で取得する。\n";
  const ast = mdAst(text);
  const para = ast.children![0];
  assert.equal(para.type, "Paragraph");
  const kids = para.children!.filter((c) => c.type !== "Break");
  assert.deepEqual(
    kids.map((k) => k.type),
    ["Str", "Code", "Str"],
  );
  assert.equal(slice(text, kids[0]), "注文は ");
  assert.equal(slice(text, kids[1]), "`GET /orders/{id}`");
  assert.equal(kids[1].value, "GET /orders/{id}");
  assert.equal(slice(text, kids[2]), " で取得する。");
  assertStrInvariants(text, ast);
});

test("markdown: block scalar 内の fenced code と blockquote", () => {
  const text =
    "description: |\n  本文。\n\n  ```http\n  GET /orders/{id}\n  ```\n\n  > GET /orders/{id}\n";
  const ast = mdAst(text);
  const cb = collectNodes(ast, "CodeBlock")[0];
  assert.equal(cb.value, "GET /orders/{id}");
  assert.equal(slice(text, cb), "```http\n  GET /orders/{id}\n  ```");
  const bq = collectNodes(ast, "BlockQuote")[0];
  const str = collectNodes(bq, "Str")[0];
  assert.equal(slice(text, str), "GET /orders/{id}");
  assert.equal(str.value, "GET /orders/{id}");
  assertStrInvariants(text, ast);
});

test("markdown: 複数行 paragraph は行ごとの Str と Break(value は改行のみ)になる", () => {
  const text = "description: |-\n  one\n  two\n  three\n";
  const para = mdAst(text).children![0];
  assert.deepEqual(
    para.children!.map((c) => [c.type, c.value]),
    [
      ["Str", "one"],
      ["Break", "\n"],
      ["Str", "two"],
      ["Break", "\n"],
      ["Str", "three"],
    ],
  );
  assertStrInvariants(text, mdAst(text));
});

test("markdown: plain scalar の offset と loc", () => {
  const text = "a: x\ndescription: hello `c`\n";
  const ast = mdAst(text);
  const strs = collectNodes(ast, "Str");
  assert.equal(strs[0].range[0], text.indexOf("hello"));
  assert.equal(slice(text, collectNodes(ast, "Code")[0]), "`c`");
  assert.equal(
    (strs[0] as unknown as { loc: Str["loc"] }).loc.start.column,
    "description: ".length,
  );
});

test("markdown: 1. foo は List になる", () => {
  const text = "description: |-\n  1. foo\n  2. bar\n";
  const ast = mdAst(text);
  assert.equal(collectNodes(ast, "List").length, 1);
  assert.deepEqual(
    collectNodes(ast, "Str").map((s) => s.value),
    ["foo", "bar"],
  );
  assertStrInvariants(text, ast);
});

test("markdown: |2 (indentation indicator) でも対応する", () => {
  const text = "- description: |2\n    a `b`\n     indented\n  other: x\n";
  const ast = mdAst(text);
  assert.equal(slice(text, collectNodes(ast, "Code")[0]), "`b`");
  assertStrInvariants(text, ast);
  assert.deepEqual(
    collectNodes(ast, "Str").map((s) => s.value),
    ["a ", "indented"],
  );
});

test("markdown: CRLF の block scalar", () => {
  const text = "description: |-\r\n  a `b`\r\n  c\r\n\r\n  d\r\n";
  const ast = mdAst(text);
  assert.equal(slice(text, collectNodes(ast, "Code")[0]), "`b`");
  assert.deepEqual(
    collectNodes(ast, "Str").map((s) => s.value),
    ["a ", "c", "d"],
  );
  assertStrInvariants(text, ast);
});

test("markdown: inline code 直後の Str は先頭の空白を残す", () => {
  const text = "description: 注文は `GET` で取得する。\n";
  const ast = mdAst(text);
  const strs = collectNodes(ast, "Str");
  assert.deepEqual(
    strs.map((s) => s.value),
    ["注文は ", " で取得する。"],
  );
  for (const s of strs) {
    assert.equal(slice(text, s), s.value);
  }
});

test("markdown: 複数行 blockquote の継続行で '> ' を Str に含めない", () => {
  const text = "description: |-\n  > a\n  > b\n  > c\n";
  const ast = mdAst(text);
  const strs = collectNodes(ast, "Str");
  assert.deepEqual(
    strs.map((s) => s.value),
    ["a", "b", "c"],
  );
  for (const s of strs) {
    assert.equal(slice(text, s), s.value);
  }
});

test("markdown: list 内の blockquote の継続行でも '> ' を Str に含めない", () => {
  const text = "description: |-\n  - a\n    > b\n    > c\n";
  const ast = mdAst(text);
  const strs = collectNodes(ast, "Str");
  assert.deepEqual(
    strs.map((s) => s.value),
    ["a", "b", "c"],
  );
  for (const s of strs) {
    assert.equal(slice(text, s), s.value);
  }
});

test("markdown: header コメントの数字を indentation indicator と誤認しない", () => {
  const text = "description: | # see 9\n  para\n\n      code\n";
  const ast = mdAst(text);
  const cb = collectNodes(ast, "CodeBlock");
  assert.equal(cb.length, 1);
  assert.equal(cb[0].value, "code");
});

test("markdown: Image は alt と url を保つ", () => {
  const text = "description: 図 ![代替](http://example.com/a.png) です\n";
  const img = collectNodes(mdAst(text), "Image")[0] as MdNode & { alt?: string; url?: string };
  assert.equal(img.alt, "代替");
  assert.equal(img.url, "http://example.com/a.png");
  assert.equal(slice(text, img), "![代替](http://example.com/a.png)");
});

const lineStartCases: Array<[string, string, string[]]> = [
  ["引用の継続行に複数の空白", "description: |-\n  > a\n  >   b\n", ["a", "b"]],
  ["入れ子の引用", "description: |-\n  >> a\n  >>  b\n", ["a", "b"]],
  ["引用内のリスト", "description: |-\n  > - a\n  >   b\n", ["a", "b"]],
  ["空白 2 つの hard break の次の字下げ行", "description: |-\n  a  \n     b\n", ["a", "b"]],
  ["backslash の hard break の次の字下げ行", "description: |-\n  a\\\n     b\n", ["a", "b"]],
];

for (const [name, text, expected] of lineStartCases) {
  test(`markdown: ${name}で行頭の空白と ">" を Str に含めない`, () => {
    const ast = mdAst(text);
    assert.deepEqual(
      collectNodes(ast, "Str").map((s) => s.value),
      expected,
    );
    assertStrInvariants(text, ast);
  });
}

// ---- 重複マッチ (#32) と複数ドキュメント (#33) ----

test("同じパスに複数の keys パターンが当たっても 1 件だけ収集する", () => {
  const text = "a:\n  description: x\n";
  assert.deepEqual(values(text, ["description", "a.description"]), ["x"]);
  assert.equal(preProcess(text, ["description", "a.description"]).children.length, 1);
});

test("markdown: true でも重複マッチで Document の子が重複しない", () => {
  const text = "a:\n  description: x\n";
  const ast = mdAst(text, ["description", "a.description"]);
  assert.equal(ast.children?.length, 1);
  assert.deepEqual(
    collectNodes(ast, "Str").map((s) => s.value),
    ["x"],
  );
});

test("複数ドキュメントの全てから抽出する", () => {
  assert.deepEqual(values("description: a\n---\ndescription: b", ["description"]), ["a", "b"]);
});

test("2 つ目のドキュメントの plain scalar は全体基準の range と行番号を持つ", () => {
  const text = "description: a\n---\ndescription: b\n";
  const it = items(text, ["description"])[1];
  assert.equal(it.value, "b");
  assert.equal(text.slice(it.range[0], it.range[1]), "b");
  assert.equal(it.loc.start.line, 3);
});

test("2 つ目のドキュメントの block scalar は全体基準の range と行番号を持つ", () => {
  const text = "description: a\n---\ndescription: |-\n  line one\n  line two\n";
  const kids = preProcess(text, ["description"]).children[1].children.filter(
    (c) => c.type === "Str",
  );
  assert.deepEqual(
    kids.map((s) => s.value),
    ["line one", "line two"],
  );
  for (const s of kids) {
    assert.equal(text.slice(s.range[0], s.range[1]), s.value);
  }
  assert.deepEqual(
    kids.map((s) => s.loc.start.line),
    [4, 5],
  );
});

test("空入力とコメントだけの入力は例外を投げず 0 件", () => {
  assert.deepEqual(values("", ["description"]), []);
  assert.deepEqual(values("# only comment\n", ["description"]), []);
});

test("markdown: true で 2 つ目のドキュメントの block scalar も全体基準の range と行番号を持つ", () => {
  const text = "description: first\n---\ndescription: |-\n  - item\n  - other\n";
  const ast = mdAst(text);
  const strs = collectNodes(ast, "Str");
  assert.deepEqual(
    strs.map((s) => s.value),
    ["first", "item", "other"],
  );
  assertStrInvariants(text, ast);
  const second = strs.filter((s) => s.value !== "first") as unknown as Array<{
    value: string;
    loc: { start: { line: number } };
  }>;
  assert.deepEqual(
    second.map((s) => s.loc.start.line),
    [4, 5],
  );
});

test("contents が null のドキュメントを含む入力は例外を投げず 0 件", () => {
  assert.deepEqual(values("---\n", ["description"]), []);
  assert.deepEqual(values("---\n---\n", ["description"]), []);
});

test("空ドキュメントの後のドキュメントからも抽出する", () => {
  assert.deepEqual(values("---\n---\ndescription: a\n", ["description"]), ["a"]);
});

// ---- quoted: true と markdown: true ----

// quoted の値の Str は、値の文字が源文にそのまま現れる区間なので、行頭の ">" や空白も値の内容として含む。
// Str 以外の node は raw が源文の切り出しで、子は親の range の内側に順に並ぶ。
function assertQuotedMdInvariants(text: string, node: MdNode): void {
  assert.equal(node.raw, text.slice(node.range[0], node.range[1]));
  if (node.type === "Break") {
    // エスケープと、改行の直後の行頭の空白・">" 以外 (markdown の記号) を巻き込まない。
    assert.match(node.raw, /^(?:\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4})|[ \t>])+$/);
  }
  if (node.type === "Str") {
    const value = node.value ?? "";
    assert.ok(value.length > 0);
    for (let i = 0; i < value.length; i++) {
      assert.equal(text[node.range[0] + i], value[i]);
    }
  }
  let pos = node.range[0];
  for (const c of node.children ?? []) {
    assert.ok(pos <= c.range[0] && c.range[0] <= c.range[1] && c.range[1] <= node.range[1]);
    pos = c.range[1];
    assertQuotedMdInvariants(text, c);
  }
}

function quotedMd(text: string, keys: string[] = ["description"]): MdNode {
  const p = new Processor({ files: [{ keys, quoted: true }] });
  const ast = p.processor(".yaml").preProcess(text) as unknown as MdNode;
  assertQuotedMdInvariants(text, ast);
  return ast;
}

const strValuesOf = (ast: MdNode): string[] => collectNodes(ast, "Str").map((s) => s.value ?? "");

test("quoted markdown: \\n\\n は段落の区切りになり、2 つ目の段落の位置が源文を指す", () => {
  const text = 'description: "段落1。\\n\\n段落2。"\n';
  const ast = quotedMd(text);
  const paras = collectNodes(ast, "Paragraph");
  assert.deepEqual(
    paras.map((p) => slice(text, p)),
    ["段落1。", "段落2。"],
  );
  const second = paras[1] as MdNode & { loc: Str["loc"] };
  const col = text.indexOf("段落2");
  assert.deepEqual(second.loc.start, { line: 1, column: col });
  assert.deepEqual(second.loc.end, { line: 1, column: col + 4 });
  const str = collectNodes(paras[1], "Str")[0] as MdNode & { loc: Str["loc"] };
  assert.deepEqual(str.loc.start, { line: 1, column: text.indexOf("段落2") });
});

test("quoted markdown: 箇条書きは List と ListItem になる", () => {
  const text = 'description: "説明:\\n\\n- 項目1\\n- 項目2"\n';
  const ast = quotedMd(text);
  assert.equal(collectNodes(ast, "List").length, 1);
  assert.equal(collectNodes(ast, "ListItem").length, 2);
  assert.deepEqual(strValuesOf(ast), ["説明:", "項目1", "項目2"]);
});

test("quoted markdown: inline code は源文のまま raw に持ち、value は解いた値", () => {
  const text = 'description: "`a\\"b` を使う"\n';
  const ast = quotedMd(text);
  const code = collectNodes(ast, "Code")[0];
  assert.equal(code.raw, '`a\\"b`');
  assert.equal(code.value, 'a"b');
  assert.deepEqual(strValuesOf(ast), [" を使う"]);
});

test("quoted markdown: 段落内の改行は Str / Break / Str になる", () => {
  const text = 'description: "a\\nb"\n';
  const ast = quotedMd(text);
  const para = collectNodes(ast, "Paragraph")[0];
  assert.deepEqual(
    para.children!.map((c) => [c.type, c.value, c.raw]),
    [
      ["Str", "a", "a"],
      ["Break", "\n", "\\n"],
      ["Str", "b", "b"],
    ],
  );
});

test("quoted markdown: fenced code block は CodeBlock になり Str を持たない", () => {
  const text = 'description: "```\\ncode\\n```"\n';
  const ast = quotedMd(text);
  const block = collectNodes(ast, "CodeBlock");
  assert.equal(block.length, 1);
  assert.equal(block[0].value, "code");
  assert.deepEqual(strValuesOf(ast), []);
});

for (const [name, text, decoded] of [
  ["段落の先頭がエスケープ", 'description: "\\"引用\\" です"\n', '"引用" です'],
  ["段落の末尾がエスケープ", 'description: "です。\\""\n', 'です。"'],
  ["段落全体がエスケープで挟まれる", 'description: "\\"a\\"\\n\\n\\"b\\""\n', '"a"\n\n"b"'],
] as const) {
  test(`quoted markdown: ${name}でも、段落の子の value の連結が解いた値に等しい`, () => {
    const ast = quotedMd(text);
    const paras = collectNodes(ast, "Paragraph");
    const joined = paras.map((p) => p.children!.map((c) => c.value).join("")).join("\n\n");
    assert.equal(joined, decoded);
    assert.equal(decoded, (parseYaml(text) as { description: string }).description);
  });
}

test("quoted markdown: エスケープの無い値の '>' は markdown の解釈どおり引用になる", () => {
  const text = 'description: "> 引用"\n';
  const ast = quotedMd(text);
  assert.equal(collectNodes(ast, "BlockQuote").length, 1);
  assert.deepEqual(strValuesOf(ast), ["引用"]);
});

test("quoted markdown: 改行の直後の '>' も markdown の解釈どおり", () => {
  const text = 'description: "a\\n> b"\n';
  const ast = quotedMd(text);
  assert.equal(collectNodes(ast, "BlockQuote").length, 1);
  assert.deepEqual(strValuesOf(ast), ["a", "b"]);
});

const childrenOf = (node: MdNode): Array<[string, string | undefined, string]> =>
  node.children!.map((c) => [c.type, c.value, c.raw]);

for (const [name, text, expected] of [
  ["引用の継続行の '>'", 'description: "> a\\n> b"\n', ["a", "b"]],
  ["リストの継続行の字下げ", 'description: "- a\\n  b"\n', ["a", "b"]],
  ["段落内の改行", 'description: "a\\nb"\n', ["a", "b"]],
  ["改行の直後の引用", 'description: "a\\n> b"\n', ["a", "b"]],
  ["\\r の直後の字下げ", 'description: "- a\\r  b"\n', ["a", "b"]],
  ["改行と本文の間に挟まる \\t の後ろの空白", 'description: "a\\n\\t b"\n', ["a", "b"]],
  ["リストの継続行で挟まる \\t の後ろの字下げ", 'description: "- a\\n\\t  b"\n', ["a", "b"]],
  ["改行の後ろが空白でないエスケープなら、その後ろ", 'description: "a\\n\\"b"\n', ["a", "b"]],
  [
    "改行の後ろが空白でないエスケープなら、その後ろの空白",
    'description: "a\\n\\" b"\n',
    ["a", " b"],
  ],
] as const) {
  test(`quoted markdown: ${name}は Str に入らない`, () => {
    assert.deepEqual(strValuesOf(quotedMd(text)), expected);
  });
}

test("quoted markdown: 継続行の '>' は改行のエスケープと 1 つの Break になる", () => {
  const text = 'description: "> a\\n> b"\n';
  const para = collectNodes(quotedMd(text), "Paragraph")[0];
  assert.deepEqual(childrenOf(para), [
    ["Str", "a", "a"],
    ["Break", "\n", "\\n> "],
    ["Str", "b", "b"],
  ]);
});

test("quoted markdown: 改行と本文の間のエスケープと除いた行頭は、子の間の 1 つの Break に入る", () => {
  const text = 'description: "a\\n\\t b"\n';
  const para = collectNodes(quotedMd(text), "Paragraph")[0];
  assert.deepEqual(childrenOf(para), [
    ["Str", "a", "a"],
    ["Break", "\n\t", "\\n\\t "],
    ["Str", "b", "b"],
  ]);
});

test("quoted markdown: リンクの宛先・タイトルの中のエスケープは Link の子に入らない", () => {
  const text = 'description: "see [a](http://x \\"title\\") ok"\n';
  const ast = quotedMd(text);
  const link = collectNodes(ast, "Link")[0];
  assert.deepEqual(childrenOf(link), [["Str", "a", "a"]]);
  const para = collectNodes(ast, "Paragraph")[0];
  assert.deepEqual(
    para.children!.map((c) => c.type),
    ["Str", "Link", "Str"],
  );
  // 隣り合う子の間に穴が無い。
  para.children!.forEach((c, i) => {
    if (i > 0) {
      assert.equal(para.children![i - 1].range[1], c.range[0]);
    }
  });
});

test("quoted markdown: 本文が全部エスケープのリンクは Break を子に持ち、宛先・タイトルは覆わない", () => {
  const link = collectNodes(quotedMd('description: "[\\"](http://x \\"t\\")"\n'), "Link")[0];
  assert.deepEqual(childrenOf(link), [["Break", '"', '\\"']]);
  const empty = collectNodes(quotedMd('description: "x [](http://x \\"t\\")"\n'), "Link")[0];
  assert.deepEqual(empty.children ?? [], []);
});

test("quoted markdown: Image の宛先・タイトルのエスケープは子を作らない", () => {
  const ast = quotedMd('description: "![\\"a\\"](http://x \\"t\\")"\n');
  const image = collectNodes(ast, "Image")[0];
  assert.deepEqual(image.children ?? [], []);
});

test("quoted markdown: 中身が全部エスケープの node も Break を子に持つ", () => {
  const emphasis = collectNodes(quotedMd('description: "x *\\"* y"\n'), "Emphasis")[0];
  assert.deepEqual(childrenOf(emphasis), [["Break", '"', '\\"']]);
  const text = 'description: "a\\n\\n\\"\\""\n';
  const paras = collectNodes(quotedMd(text), "Paragraph");
  assert.deepEqual(childrenOf(paras[1]), [["Break", '""', '\\"\\"']]);
  assert.equal(paras[1].children!.map((c) => c.value).join(""), '""');
});

test("quoted markdown: node の端の Break はエスケープだけを覆い、markdown の記号を巻き込まない", () => {
  const link = collectNodes(quotedMd('description: "[\\"a\\"](http://x)"\n'), "Link")[0];
  assert.deepEqual(childrenOf(link), [
    ["Break", '"', '\\"'],
    ["Str", "a", "a"],
    ["Break", '"', '\\"'],
  ]);
  const strong = collectNodes(quotedMd('description: "**\\"a\\"**"\n'), "Strong")[0];
  assert.deepEqual(childrenOf(strong), [
    ["Break", '"', '\\"'],
    ["Str", "a", "a"],
    ["Break", '"', '\\"'],
  ]);
  const text = 'description: "#\\tTitle"\n';
  const header = collectNodes(quotedMd(text), "Header")[0];
  assert.deepEqual(childrenOf(header), [
    ["Break", "\t", "\\t"],
    ["Str", "Title", "Title"],
  ]);
  const br = header.children![0];
  assert.deepEqual(br.range, [text.indexOf("\\t"), text.indexOf("\\t") + 2]);
});

test("quoted markdown: JSON.stringify した OpenAPI の description と summary で源文との対応が保たれる", () => {
  const text = JSON.stringify(
    {
      paths: {
        "/a": {
          get: {
            summary: "取得する",
            description: '段落1。\n\n- 項目 `x`\n- "引用"\n\n段落2。',
          },
        },
      },
    },
    null,
    2,
  );
  const ast = quotedMd(text, ["summary", "description"]);
  assert.deepEqual(strValuesOf(ast), ["取得する", "段落1。", "項目 ", "引用", "段落2。"]);
});

test("quoted markdown: markdown の '\\\\' とエスケープが重なっても対応が保たれる", () => {
  for (const text of [
    'description: "\\\\*a\\\\*"\n',
    'description: "*a\\"*"\n',
    'description: "[a\\"](b)"\n',
    'description: "\\"*a*\\""\n',
    'description: "# \\"a\\""\n',
    'description: "a\\\\\\nb"\n',
  ]) {
    const ast = quotedMd(text);
    assert.ok(ast.children!.length > 0, text);
  }
});

test("quoted markdown: markdown: false は段落を割らない", () => {
  const text = 'description: "段落1。\\n\\n段落2。"\n';
  const p = new Processor({ files: [{ keys: ["description"], markdown: false, quoted: true }] });
  const ast = p.processor(".yaml").preProcess(text) as unknown as MdNode;
  assert.equal(collectNodes(ast, "Paragraph").length, 1);
});

test("quoted markdown: postProcess は quoted の値への fix を外し、plain の値への fix は残す", () => {
  const text = 'a: plain\ndescription: "段落1。\\n\\n段落2。"\n';
  const p = new Processor({ files: [{ keys: ["a", "description"], quoted: true }] });
  const { preProcess, postProcess } = p.processor(".yaml");
  preProcess(text, "a.yaml");
  const second = text.indexOf("段落2");
  const esc = text.indexOf("\\n");
  const messages = [
    { message: "plain", fix: { range: [3, 8], text: "x" } },
    { message: "second paragraph", fix: { range: [second, second + 2], text: "x" } },
    { message: "escape", fix: { range: [esc, esc + 2], text: "x" } },
  ];
  const result = postProcess(messages, "a.yaml") as { messages: Array<Record<string, unknown>> };
  assert.deepEqual(
    result.messages.map((m) => [m.message, "fix" in m]),
    [
      ["plain", true],
      ["second paragraph", false],
      ["escape", false],
    ],
  );
});

// files オプション

const abs = (rel: string): string => path.join(process.cwd(), rel);

interface DocLike {
  type: string;
  children: unknown[];
  raw: string;
}

function run(
  options: ConstructorParameters<typeof Processor>[0],
  text: string,
  filePath?: string,
): DocLike {
  return new Processor(options).processor(".yaml").preProcess(text, filePath) as DocLike;
}

function strValues(doc: DocLike): string[] {
  return collectNodes(doc as unknown as MdNode, "Str").map((s) => s.value ?? "");
}

test("トップレベルの keys は例外", () => {
  assert.throws(() => new Processor({ keys: ["description"] } as never), /keys/);
});

test("トップレベルの markdown は例外", () => {
  assert.throws(() => new Processor({ markdown: false } as never), /markdown/);
});

test("files 省略と files: [] は抽出 0 件", () => {
  const text = "description: a\n";
  assert.deepEqual(strValues(run({}, text, abs("a.yaml"))), []);
  assert.deepEqual(strValues(run({ files: [] }, text, abs("a.yaml"))), []);
});

test("include 省略の要素はどのパスにも当たる", () => {
  const options = { files: [{ keys: ["description"] }] };
  assert.deepEqual(strValues(run(options, "description: a\n", abs("x/y/z.yaml"))), ["a"]);
});

test("include に一致するパスは抽出し、一致しないパスは空の Document", () => {
  const options = { files: [{ include: ["api/**"], keys: ["description"] }] };
  const text = "description: a\n";
  assert.deepEqual(strValues(run(options, text, abs("api/a.yaml"))), ["a"]);
  const miss = run(options, text, abs("other/a.yaml"));
  assert.equal(miss.type, "Document");
  assert.deepEqual(miss.children, []);
  assert.equal(miss.raw, text);
});

test("dot: ドット始まりのディレクトリに ** が一致する", () => {
  const options = { files: [{ include: ["**/*.yml"], keys: ["description"] }] };
  assert.deepEqual(strValues(run(options, "description: a\n", abs(".github/workflows/ci.yml"))), [
    "a",
  ]);
});

test("exclude に一致するパスは後ろの要素に落ちる", () => {
  const options = {
    files: [{ exclude: ["vendor/**"], keys: ["description"] }, { keys: ["summary"] }],
  };
  const text = "description: a\nsummary: b\n";
  assert.deepEqual(strValues(run(options, text, abs("src/a.yaml"))), ["a"]);
  assert.deepEqual(strValues(run(options, text, abs("vendor/a.yaml"))), ["b"]);
});

test("2 つの要素に当たるパスは先の要素の keys だけで抽出する", () => {
  const options = {
    files: [{ keys: ["description"] }, { keys: ["summary"] }],
  };
  assert.deepEqual(strValues(run(options, "description: a\nsummary: b\n", abs("a.yaml"))), ["a"]);
});

test("要素ごとの markdown が効く", () => {
  const text = "description: a `b`\n";
  const off = run({ files: [{ keys: ["description"], markdown: false }] }, text, abs("a.yaml"));
  const on = run({ files: [{ keys: ["description"], markdown: true }] }, text, abs("a.yaml"));
  assert.notDeepEqual(off, on);
  assert.equal(collectNodes(off as unknown as MdNode, "Code").length, 0);
  assert.equal(collectNodes(on as unknown as MdNode, "Code").length, 1);
});

test("filePath が undefined: include 付きは当たらず、include 無しは当たる", () => {
  const text = "description: a\n";
  assert.deepEqual(
    strValues(run({ files: [{ include: ["**"], keys: ["description"] }] }, text)),
    [],
  );
  assert.deepEqual(strValues(run({ files: [{ exclude: ["**"], keys: ["description"] }] }, text)), [
    "a",
  ]);
});

test("相対パスの filePath は cwd 基準で照合される", () => {
  const options = { files: [{ include: ["api/*.yaml"], keys: ["description"] }] };
  assert.deepEqual(strValues(run(options, "description: a\n", "api/a.yaml")), ["a"]);
  assert.deepEqual(strValues(run(options, "description: a\n", "./api/a.yaml")), ["a"]);
});

test("パターン先頭の ./ は無視される", () => {
  const options = { files: [{ include: ["./api/*.yaml"], keys: ["description"] }] };
  assert.deepEqual(strValues(run(options, "description: a\n", abs("api/a.yaml"))), ["a"]);
});

test("include: [] はどのファイルにも当たらない", () => {
  const options = { files: [{ include: [], keys: ["description"] }] };
  assert.deepEqual(strValues(run(options, "description: a\n", abs("a.yaml"))), []);
});

test("先頭が ! のパターンは否定として働かない", () => {
  const options = { files: [{ include: ["!a.yaml"], keys: ["description"] }] };
  const text = "description: a\n";
  assert.deepEqual(strValues(run(options, text, abs("a.yaml"))), []);
  assert.deepEqual(strValues(run(options, text, abs("b.yaml"))), []);
  assert.deepEqual(strValues(run(options, text, abs("!a.yaml"))), ["a"]);
});
