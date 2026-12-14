import { parse as parseMarkdown } from "@textlint/markdown-to-ast";
import { Minimatch } from "minimatch";
import path from "node:path";
import { isMap, isScalar, isSeq, LineCounter, parseAllDocuments } from "yaml";
// 先頭の `./` は照合するパスに現れないので、取り除いてから渡す。
const compilePatterns = (patterns) => patterns.map((p) => new Minimatch(p.replace(/^(\.\/)+/, ""), { dot: true, nonegate: true, nocomment: true }));
// textlint の loc.column は 0 始まり。yaml の linePos().col は 1 始まりなので 1 引く (issue #9)。
const createLoc = (lineCounter, start, end) => {
    const s = lineCounter.linePos(start);
    const e = lineCounter.linePos(end);
    return {
        start: { line: s.line, column: s.col - 1 },
        end: { line: e.line, column: e.col - 1 },
    };
};
const createStr = (start, end, lineCounter, source) => {
    const raw = source.slice(start, end);
    return {
        type: "Str",
        value: raw,
        raw,
        range: [start, end],
        loc: createLoc(lineCounter, start, end),
    };
};
// 行頭の空白・タブと引用の ">"。markdown では継続行のこれを Str に含めない。
const lineHead = /^(?:[ \t]*>)*[ \t]*/;
// offset が行頭 (その行の先頭から offset までが空白・タブ・">" だけ) かどうか。
const atLineStart = (source, offset) => {
    if (offset === 0) {
        return true;
    }
    const lineHead = source.slice(source.lastIndexOf("\n", offset - 1) + 1, offset);
    return /^[ \t>]*$/.test(lineHead);
};
// 源文の [start, end) を行ごとの Str に分割する。
// 各 Str の range は行頭の空白・タブと行末の "\r" を除いた区間で、空行は捨てる。
// - 行頭の空白: range に含めると、jtf-style 等の fix が行頭の空白を消して yaml を壊す。
// - markdown 有効時 (markdown = true) は、行頭で始まる区間だけ行頭の空白と引用の ">" を除く。
//   対象は Str 内の改行の直後で始まる行 (継続行) と、源文上で行頭から区間の開始までが
//   空白・タブ・">" だけの先頭区間 (hard break の次の行など)。
//   継続行の ">" は Str の range に含まれて返るため、除かないと fix が引用を壊す。
//   行の途中で始まる先頭区間 (inline code の直後など) は、前後の語との間の空白を
//   Str に残すためそのまま採る。
// - 行末の "\r": CRLF の行終端なので含めない。含めると行末への fix が \r と \n の間に入り、
//   行構造を壊す。空行判定でも空白として扱う。
const createLineStrs = (start, end, lineCounter, source, markdown) => {
    const strs = [];
    let lineStart = start;
    let first = true;
    for (const line of source.slice(start, end).split("\n")) {
        let lineEnd = line.length;
        while (lineEnd > 0 && line[lineEnd - 1] === "\r") {
            lineEnd--;
        }
        let lead = 0;
        if (!markdown) {
            while (lead < lineEnd && (line[lead] === " " || line[lead] === "\t")) {
                lead++;
            }
        }
        else if (!first || atLineStart(source, start)) {
            lead = lineHead.exec(line.slice(0, lineEnd))[0].length;
        }
        first = false;
        if (lead < lineEnd) {
            strs.push(createStr(lineStart + lead, lineStart + lineEnd, lineCounter, source));
        }
        lineStart += line.length + 1;
    }
    return strs;
};
// 隣り合う子の間に隙間があれば Break で埋める。
// sentence-splitter は Paragraph.raw を Paragraph.range[0] から走査し、
// いずれの子の range にも覆われない offset で走査を打ち切る。
// そのため行間 (改行 + インデント) を Break で覆い、後続の行が検査から落ちないようにする。
// md.gapValue があれば、Break の value は隙間が担う値の部分文字列にする (quoted のエスケープ用)。
// quoted では range (node の始まりと本文の終わり) の両端と、子が無い node の中身も、エスケープの連続だけを Break にする。
// markdown の記号 (`*` 等) は覆わない。
const fillGaps = (children, lineCounter, source, md, range) => {
    const out = [];
    const pushBreak = (s, e) => {
        const raw = source.slice(s, e);
        out.push({
            type: "Break",
            // textlint-util-to-string は node.value を文字列化に使うため、value は改行だけにする。
            // インデント等を含めると sentence-length 等が文字数に数えてしまう。
            // 位置計算に使われる raw / range は源文のまま保つ。
            // gapValue がある (quoted) ときは、隙間が値の一部 (デコード後の文字) を担うのでそれを使う。
            value: md.gapValue ? md.gapValue(s, e) : raw.replace(/[^\n]/g, ""),
            raw,
            range: [s, e],
            loc: createLoc(lineCounter, s, e),
        });
    };
    const pushEscapes = (s, e) => {
        for (const [from, to] of md.escapes?.(s, e) ?? []) {
            pushBreak(from, to);
        }
    };
    // range は quoted のときだけ渡る。escapes の無い非 quoted では使われない。
    const [first, last] = range ?? [0, 0];
    pushEscapes(first, children.length > 0 ? children[0].range[0] : last);
    children.forEach((child, i) => {
        if (i > 0 && children[i - 1].range[1] < child.range[0]) {
            pushBreak(children[i - 1].range[1], child.range[0]);
        }
        out.push(child);
    });
    if (children.length > 0) {
        pushEscapes(children[children.length - 1].range[1], last);
    }
    return out;
};
const parseKeyPath = (pathStr) => {
    const recursive = !pathStr.includes(".");
    const segments = [];
    for (const raw of pathStr.split(".")) {
        let part = raw;
        let arrayItem = false;
        if (part.endsWith("[]")) {
            arrayItem = true;
            part = part.slice(0, -2);
        }
        if (part === "*") {
            segments.push({ type: "anyKey" });
        }
        else if (part.length > 0) {
            segments.push({ type: "key", name: part });
        }
        if (arrayItem) {
            segments.push({ type: "arrayItem" });
        }
    }
    return { segments, recursive, pathString: pathStr };
};
const matchesAt = (matcher, currentPath) => {
    // ドット無しの指定は、パスの末尾と照合する。`name` は末尾がそのキー、
    // `name[]` は末尾がそのキーの配列の要素であるパスに当たる。
    if (matcher.recursive) {
        const [seg, item, ...rest] = matcher.segments;
        if (!seg || seg.type !== "key" || rest.length > 0) {
            return false;
        }
        if (!item) {
            return currentPath.length > 0 && currentPath[currentPath.length - 1] === seg.name;
        }
        return (item.type === "arrayItem" &&
            currentPath.length > 1 &&
            currentPath[currentPath.length - 2] === seg.name &&
            currentPath[currentPath.length - 1] === "[]");
    }
    if (currentPath.length !== matcher.segments.length) {
        return false;
    }
    for (let i = 0; i < matcher.segments.length; i++) {
        const seg = matcher.segments[i];
        const cur = currentPath[i];
        if (seg.type === "anyKey") {
            if (cur === "[]") {
                return false;
            }
            continue;
        }
        if (seg.type === "arrayItem") {
            if (cur !== "[]") {
                return false;
            }
            continue;
        }
        if (seg.type === "key" && cur !== seg.name) {
            return false;
        }
    }
    return true;
};
// block scalar の本体からインデントを除いたテキストと、源文への対応表を作る。
// インデント幅は、header に indentation indicator があれば親のインデント + その数字、
// 無ければ最初の空でない行の先頭空白数。行ごとに min(インデント幅, その行の先頭空白数) を除く。
// 行末の "\r" は行終端なので text に含めない。
const createBlockMarkdownSource = (srcToken, bodyStart, body) => {
    const lines = body.split("\n").map((l) => l.replace(/\r+$/, ""));
    // コメント (`| # see 9`) の数字を拾わないよう、header token だけから読む。
    const header = srcToken.props
        .filter((p) => p.type === "block-scalar-header")
        .map((p) => p.source)
        .join("");
    const indicator = /[1-9]/.exec(header.replace(/^[|>]/, ""));
    let indent;
    if (indicator) {
        indent = (srcToken.indent ?? 0) + Number(indicator[0]);
    }
    else {
        const first = lines.find((l) => l.trim().length > 0) ?? "";
        indent = first.length - first.trimStart().length;
    }
    const dStart = [];
    const oStart = [];
    const out = [];
    let d = 0;
    let o = bodyStart;
    const raws = body.split("\n");
    lines.forEach((line, i) => {
        let c = 0;
        while (c < indent && line[c] === " ") {
            c++;
        }
        const content = line.slice(c);
        dStart.push(d);
        oStart.push(o + c);
        out.push(content);
        d += content.length + 1;
        o += raws[i].length + 1;
    });
    const map = (x) => {
        for (let k = dStart.length - 1; k >= 0; k--) {
            if (x >= dStart[k]) {
                return oStart[k] + (x - dStart[k]);
            }
        }
        return bodyStart;
    };
    // 終端 offset は、行の境界で次の行の先頭へ飛ばないよう直前の文字から写す。
    const mapEnd = (x) => (x > 0 ? map(x - 1) + 1 : map(0));
    return { text: out.join("\n"), map, mapEnd };
};
// 源文の [start, end) と verbatim の各区間の共通部分を Str にする。
// 値の文字が源文にそのまま現れる区間なので、行頭の ">" や空白も値の内容として Str に含める。
// ただし、デコード後の改行の直後で始まる区間は、block scalar の継続行と同じく
// 行頭の空白と引用の ">" を除く。残さないと、fix がそれらを巻き込んで引用や字下げを壊す。
const createVerbatimStrs = (start, end, verbatim, lineCounter, source) => verbatim.flatMap((v) => {
    const from = Math.max(v.start, start);
    const to = Math.min(v.end, end);
    const lead = v.atLineHead && from === v.start ? lineHead.exec(source.slice(from, to))[0].length : 0;
    return from + lead < to ? [createStr(from + lead, to, lineCounter, source)] : [];
});
// 本文の後ろに宛先・タイトルを持つ node。
const hasTarget = new Set(["Link", "LinkReference", "Image", "ImageReference"]);
// markdown-to-ast の node を、源文上の range / loc を持つ node へ変換する。
// Str は、block scalar では行ごと (先頭空白と行末 \r を除く) に、quoted では verbatim の区間ごとに分割する。
const convertMarkdownNode = (node, md, lineCounter, source) => {
    const start = md.map(node.range[0]);
    const end = md.mapEnd(node.range[1]);
    if (node.type === "Str") {
        return md.verbatim
            ? createVerbatimStrs(start, end, md.verbatim, lineCounter, source)
            : createLineStrs(start, end, lineCounter, source, true);
    }
    const converted = {
        type: node.type,
        raw: source.slice(start, end),
        range: [start, end],
        loc: createLoc(lineCounter, start, end),
    };
    if (node.children) {
        const kids = node.children.flatMap((c) => convertMarkdownNode(c, md, lineCounter, source));
        // リンクは本文の後ろに宛先・タイトルが続くので、末端の Break は本文 (最後の子の終わりまで) に限る。
        // 宛先・タイトルの中のエスケープは、リンクの文字ではない。
        const last = node.children[node.children.length - 1];
        const bodyEnd = hasTarget.has(node.type) ? (last ? md.mapEnd(last.range[1]) : start) : end;
        converted.children = fillGaps(kids, lineCounter, source, md, [start, bodyEnd]);
    }
    // Str 以外は markdown-to-ast の属性 (depth / url / alt / lang 等) をそのまま引き継ぐ。
    // 位置系 (range / loc / raw / position) は源文基準で作り直すので除く。
    // value は Code / CodeBlock / Html のような末端 node のものだけ残す。
    for (const [key, val] of Object.entries(node)) {
        if (["type", "raw", "range", "loc", "position", "children"].includes(key)) {
            continue;
        }
        if (key === "value" && node.children) {
            continue;
        }
        converted[key] = val;
    }
    return [converted];
};
const jsonEscapes = {
    '"': '"',
    "\\": "\\",
    "/": "/",
    b: "\b",
    f: "\f",
    n: "\n",
    r: "\r",
    t: "\t",
};
// 二重引用符の内側 (源文上の offset から始まる 1 行) を区間に分ける。
// 扱うのは JSON の文字列が使うエスケープだけで、それ以外 (\x・\U・\0 等) は抽出しない。
// yaml の独自エスケープまで解くと、yaml との対応表を自前で抱えることになるため。
const decodeQuoted = (inner, offset) => {
    const token = /([^\\\r\n]+)|\\(["\\/bfnrt])|\\u([0-9a-fA-F]{4})/y;
    const segments = [];
    while (token.lastIndex < inner.length) {
        const from = token.lastIndex;
        const m = token.exec(inner);
        if (!m) {
            return undefined;
        }
        const verbatim = m[1] !== undefined;
        const value = verbatim ? m[1] : (jsonEscapes[m[2]] ?? String.fromCharCode(parseInt(m[3], 16)));
        segments.push({ start: offset + from, end: offset + token.lastIndex, value, verbatim });
    }
    return segments;
};
// 区間の列から、markdown オプション用の対応表と、Str にする区間 (verbatim) を作る。
// map / mapEnd は、デコード後の位置を含む区間を引いて源文の位置へ写す。
// エスケープの途中の位置は返さない (map は区間の始点、mapEnd は終点)。
const createQuotedMarkdownSource = (segments, innerStart, innerEnd) => {
    const text = segments.map((s) => s.value).join("");
    // 各区間のデコード後の開始位置。
    let decoded = 0;
    const decodedStarts = segments.map((s) => {
        const at = decoded;
        decoded += s.value.length;
        return at;
    });
    // 直前の改行から、ここまでが空白・タブ・">" だけか。
    let atLineHead = false;
    const indexAt = (d) => decodedStarts.findLastIndex((s) => s <= d);
    const map = (d) => {
        if (d >= text.length) {
            return innerEnd;
        }
        const i = indexAt(d);
        return segments[i].verbatim ? segments[i].start + d - decodedStarts[i] : segments[i].start;
    };
    const mapEnd = (d) => {
        if (d === 0) {
            return map(0);
        }
        const i = indexAt(d - 1);
        return segments[i].verbatim ? segments[i].start + d - decodedStarts[i] : segments[i].end;
    };
    // 源文の [s, e) に収まるエスケープの区間。
    const inRange = (s, e) => segments.filter((seg) => !seg.verbatim && seg.start >= s && seg.end <= e);
    return {
        text,
        map,
        mapEnd,
        verbatim: segments.flatMap((seg) => {
            const range = { start: seg.start, end: seg.end, atLineHead };
            if (/^[\n\r]$/.test(seg.value)) {
                atLineHead = true;
            }
            else {
                atLineHead &&= /^[ \t>]*$/.test(seg.value);
            }
            return seg.verbatim ? [range] : [];
        }),
        // markdown の記号 (verbatim) だけの隙間は、block scalar と同じく value を空にする。
        gapValue: (s, e) => inRange(s, e)
            .map((seg) => seg.value)
            .join(""),
        escapes: (s, e) => inRange(s, e).reduce((runs, seg) => {
            const last = runs[runs.length - 1];
            if (last && last[1] === seg.start) {
                last[1] = seg.end;
            }
            else {
                runs.push([seg.start, seg.end]);
            }
            return runs;
        }, []),
        inner: [innerStart, innerEnd],
    };
};
// 型が quoted で、range の両端が引用符であれば、次の 2 つだけを Str 群と対応表にする。
// - 内側が値と一致する 1 行の値 (一重・二重引用符とも)
// - 二重引用符で、JSON のエスケープだけを含む 1 行の値
// デコード結果が yaml の値と一致しない・Str が 0 個になるものは抽出しない。
const collectQuoted = (valueNode, ctx) => {
    const { source, lineCounter } = ctx;
    const quote = valueNode.type === "QUOTE_DOUBLE" ? '"' : "'";
    const start = valueNode.range[0] + 1;
    const end = valueNode.range[1] - 1;
    if (end <= start ||
        source[valueNode.range[0]] !== quote ||
        source[valueNode.range[1] - 1] !== quote) {
        return undefined;
    }
    const inner = source.slice(start, end);
    let segments;
    // 二重引用符でバックスラッシュが値に残るのは不正なエスケープだけなので、これも除く。
    const unsafe = quote === '"' ? /[\r\n\\]/ : /[\r\n]/;
    if (inner === valueNode.value && !unsafe.test(inner)) {
        segments = [{ start, end, value: inner, verbatim: true }];
    }
    else if (quote === '"') {
        segments = decodeQuoted(inner, start);
    }
    if (!segments || segments.map((s) => s.value).join("") !== valueNode.value) {
        return undefined;
    }
    const md = createQuotedMarkdownSource(segments, start, end);
    const strs = md.verbatim.map((v) => createStr(v.start, v.end, lineCounter, source));
    if (strs.length === 0) {
        return undefined;
    }
    ctx.quotedRanges.push([start, end]);
    return { strs, md };
};
// 指定キーに当たった値 (mapping の値または配列の要素) が文字列の scalar なら、Str 群として収集する。
const collectScalar = (valueNode, ctx) => {
    const { lineCounter, collected, source } = ctx;
    if (!(isScalar(valueNode) && typeof valueNode.value === "string" && valueNode.range)) {
        return;
    }
    // textlint の report index と fix の絶対 range は、Str.range[0] + 相対 index を
    // 源文全体に対して解決して得られる (node.value / raw は位置計算に使われない)。
    // ルールは getSource(node) = 源文.slice(range) を読むため、
    // 全ての Str で source.slice(range) === value が成り立つ必要がある。
    // 成り立たないと、置換が源文上の誤位置にマップされ yaml 構造を壊す。
    // - plain scalar: range と value が一致するのでそのまま採用。
    // - block scalar (|- など): srcToken から本体の offset と本体 source を取り、
    //   行ごとに Str へ分割する。各 Str の range は行頭のインデントを除いた区間とする。
    //   インデントを range に含めると、jtf-style 等の fix が行頭の空白を消して
    //   yaml を壊すため。末尾改行は block scalar の closing として構文上の意味を
    //   持つため value/range から除外し、fix の対象外にする。
    // - quoted scalar: range が引用符を含むため value と一致しない。quoted オプションが
    //   有効なときに限り、引用符の内側を解いて (decodeQuoted)、値の文字が源文にそのまま
    //   現れる区間だけを Str にする。JSON のエスケープは Break になる。fix は postProcess で外す。
    // - その他の不一致ケース: 除外。
    let strs = [];
    let md = null;
    const sourceSlice = source.slice(valueNode.range[0], valueNode.range[1]);
    const quotedItem = ctx.quoted && (valueNode.type === "QUOTE_DOUBLE" || valueNode.type === "QUOTE_SINGLE")
        ? collectQuoted({ type: valueNode.type, value: valueNode.value, range: valueNode.range }, ctx)
        : undefined;
    if (quotedItem) {
        ({ strs, md } = quotedItem);
    }
    else if (sourceSlice === valueNode.value) {
        const offset = valueNode.range[0];
        strs.push(createStr(offset, valueNode.range[1], lineCounter, source));
        md = {
            text: valueNode.value,
            map: (d) => offset + d,
            mapEnd: (d) => offset + d,
        };
    }
    else {
        const srcToken = valueNode.srcToken;
        if (srcToken &&
            srcToken.type === "block-scalar" &&
            Array.isArray(srcToken.props) &&
            srcToken.props.length > 0 &&
            typeof srcToken.source === "string") {
            const lastProp = srcToken.props[srcToken.props.length - 1];
            const bodyStart = lastProp.offset + lastProp.source.length;
            let body = srcToken.source;
            while (body.endsWith("\n") || body.endsWith("\r")) {
                body = body.slice(0, -1);
            }
            strs = createLineStrs(bodyStart, bodyStart + body.length, lineCounter, source, false);
            md = createBlockMarkdownSource(srcToken, bodyStart, body);
        }
    }
    if (strs.length > 0 && md) {
        collected.push({ strs, md });
    }
};
const walk = (node, currentPath, ctx) => {
    const { matchers } = ctx;
    if (!node) {
        return;
    }
    if (isMap(node)) {
        for (const pair of node.items) {
            const keyNode = pair.key;
            const keyName = keyNode && keyNode.value !== undefined
                ? String(keyNode.value)
                : keyNode && typeof keyNode.toString === "function"
                    ? keyNode.toString()
                    : "";
            const valueNode = pair.value;
            const newPath = [...currentPath, keyName];
            // 複数の matcher が同じパスに当たっても、値は 1 回だけ収集する。
            if (matchers.some((m) => matchesAt(m, newPath))) {
                collectScalar(valueNode, ctx);
            }
            if (valueNode) {
                walk(valueNode, newPath, ctx);
            }
        }
    }
    else if (isSeq(node)) {
        for (const item of node.items) {
            const itemPath = [...currentPath, "[]"];
            // 要素がスカラなら、`steps[]` のように配列の要素を指す指定に当たるときに収集する。
            if (matchers.some((m) => matchesAt(m, itemPath))) {
                collectScalar(item, ctx);
            }
            walk(item, itemPath, ctx);
        }
    }
};
class YamlKeysProcessor {
    entries;
    extensions;
    // ファイルごとの、直近の preProcess で抽出した quoted scalar の内側の区間。
    // textlint の lint では preProcess と postProcess を別々の processor() 呼び出しから取り出すため、
    // processor() のクロージャではなくインスタンスに持つ。複数のファイルを並行して処理するので
    // filePath をキーにする。--fix では fix を適用するたびに preProcess をやり直すので、
    // 常に postProcess が受け取る messages の元になった解析結果を指す。
    quotedRanges = new Map();
    constructor(options = {}) {
        const legacy = options;
        for (const name of ["keys", "markdown"]) {
            if (name in legacy) {
                throw new Error(`トップレベルの \`${name}\` オプションは廃止された。\`files: [{ ${name}: ... }]\` の形で指定すること。`);
            }
        }
        const extensions = options.extensions ?? [];
        // textlint は endsWith で plugin を選ぶので、"." の無い値は別の拡張子 (`.geojson` 等) にも当たる。
        if (!Array.isArray(extensions) ||
            !extensions.every((e) => typeof e === "string" && e.startsWith(".") && e.length >= 2)) {
            throw new Error('`extensions` オプションは、`.` で始まる 2 文字以上の文字列の配列で指定すること (例: `[".json"]`)。');
        }
        this.extensions = extensions;
        this.entries = (options.files ?? []).map((entry) => ({
            include: entry.include ? compilePatterns(entry.include) : undefined,
            exclude: compilePatterns(entry.exclude ?? []),
            matchers: (entry.keys ?? []).map(parseKeyPath),
            markdown: entry.markdown ?? true,
            quoted: entry.quoted ?? false,
        }));
    }
    availableExtensions() {
        return [...new Set([".yaml", ".yml", ...this.extensions])];
    }
    // 先頭から見て最初に当たった要素を返す。filePath が無いときは include を持たない要素だけが当たる。
    selectEntry(filePath) {
        const relative = filePath === undefined
            ? undefined
            : path.relative(process.cwd(), path.resolve(filePath)).split(path.sep).join("/");
        return this.entries.find((entry) => {
            if (entry.include) {
                if (relative === undefined || !entry.include.some((mm) => mm.match(relative))) {
                    return false;
                }
            }
            return relative === undefined || !entry.exclude.some((mm) => mm.match(relative));
        });
    }
    processor(_ext) {
        return {
            preProcess: (text, filePath) => {
                const entry = this.selectEntry(filePath);
                const matchers = entry?.matchers ?? [];
                const markdown = entry?.markdown ?? true;
                const lineCounter = new LineCounter();
                // `---` 区切りの複数ドキュメントを全て検査する。LineCounter と collected は共有する。
                const docs = parseAllDocuments(text, {
                    lineCounter,
                    keepSourceTokens: true,
                });
                const ctx = {
                    matchers,
                    lineCounter,
                    source: text,
                    quoted: entry?.quoted ?? false,
                    collected: [],
                    quotedRanges: [],
                };
                for (const doc of docs) {
                    if (doc.contents) {
                        walk(doc.contents, [], ctx);
                    }
                }
                const collected = ctx.collected;
                this.quotedRanges.set(filePath, ctx.quotedRanges);
                // markdown: true では scalar の値を markdown として解釈し、得た node 群を
                // そのまま Document の子にする (scalar ごとの Paragraph で包まない)。
                const children = markdown
                    ? collected.flatMap(({ md }) => parseMarkdown(md.text).children.flatMap((c) => convertMarkdownNode(c, md, lineCounter, text)))
                    : collected.map(({ strs, md }) => {
                        const kids = fillGaps(strs, lineCounter, text, md, md.inner);
                        const range = [kids[0].range[0], kids[kids.length - 1].range[1]];
                        return {
                            type: "Paragraph",
                            children: kids,
                            raw: text.slice(range[0], range[1]),
                            range,
                            loc: createLoc(lineCounter, range[0], range[1]),
                        };
                    });
                const document = {
                    type: "Document",
                    children,
                    raw: text,
                    range: [0, text.length],
                    loc: createLoc(lineCounter, 0, text.length),
                };
                return document;
            },
            // quoted scalar に掛かる fix は外す。置換文字列に引用符やバックスラッシュが入ると yaml を壊すため。
            // 指摘そのものは残す。挿入 (幅 0) が引用符の内側の端に来る場合も外す。
            postProcess: (messages, filePath) => {
                const quotedRanges = this.quotedRanges.get(filePath) ?? [];
                return {
                    messages: messages.map((message) => {
                        const fix = message.fix;
                        if (!fix ||
                            !quotedRanges.some(([start, end]) => fix.range[0] <= end && fix.range[1] >= start)) {
                            return message;
                        }
                        const { fix: _fix, ...rest } = message;
                        return rest;
                    }),
                    filePath: filePath ?? "<yaml>",
                };
            },
        };
    }
}
export default {
    Processor: YamlKeysProcessor,
};
