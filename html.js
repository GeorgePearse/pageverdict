import { parse } from "parse5";
import { diffWordsWithSpace, diffLines } from "diff";
const blocks = new Set(
  "h1 h2 h3 h4 h5 h6 p li td th figcaption blockquote pre dt dd caption summary div address".split(
    " ",
  ),
);
const skip = new Set(
  "script style template iframe object noscript textarea title svg math canvas".split(
    " ",
  ),
);
const attr = (node, name) => node.attrs?.find((a) => a.name === name)?.value;
const escape = (s) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
export function check(ok, msg) {
  if (!ok) throw new Error(msg);
}
const norm = (t) => t.replace(/\s+/g, " ").trim();
export function read(html) {
  check(
    typeof html === "string" && html.length <= 2000000,
    "Expected HTML up to two million characters",
  );
  const root = parse(html, { sourceCodeLocationInfo: true });
  const rows = [],
    byNode = new Map(),
    ids = new Set();
  function visit(n, depth) {
    check(depth < 128, "Page nesting too deep");
    if (skip.has(n.tagName)) return [];
    if (n.nodeName === "#text") return [n];
    const before = rows.length,
      nodes = (n.childNodes || []).flatMap((child) => visit(child, depth + 1));
    if (rows.length === before && blocks.has(n.tagName) && nodes.length) {
      const text = nodes.map((c) => c.value).join("");
      if (!norm(text)) return nodes;
      const id = attr(n, "data-review-id") || attr(n, "id");
      const key = id ? "id:" + id : "b" + rows.length;
      check(!ids.has(key), "Duplicate review ID: " + key);
      ids.add(key);
      const row = {
        key,
        tag: n.tagName,
        text,
        editable:
          nodes.every((c) => !!c.sourceCodeLocation) && text.length <= 12000,
      };
      rows.push(row);
      byNode.set(n, row);
      Object.defineProperty(row, "nodes", { value: nodes });
    }
    return nodes;
  }
  visit(
    root.childNodes
      .find((n) => n.tagName === "html")
      .childNodes.find((n) => n.tagName === "body"),
    0,
  );
  check(rows.length <= 5000, "Split this page into smaller documents");
  // Reconstruct a static preview. Never serve uploaded source as executable HTML.
  const permitted = new Set(
    "article main section aside header footer nav figure div span p b i em strong u small s mark del ins sup sub code pre kbd h1 h2 h3 h4 h5 h6 blockquote ul ol li dl dd dt table caption thead tbody tfoot tr td th figcaption br hr address summary time a label".split(
      " ",
    ),
  );
  function render(n) {
    if (n.nodeName === "#text") return escape(n.value);
    if (skip.has(n.tagName)) return "";
    if (n.tagName === "img")
      return "<span>[Image: " + escape(attr(n, "alt") || "") + "]</span>";
    const inside = (n.childNodes || []).map(render).join("");
    if (!permitted.has(n.tagName)) return inside;
    const block = byNode.get(n);
    const attrs = ["class", "id", "style", "colspan", "rowspan", "dir"]
      .filter((k) => attr(n, k))
      .map((k) => " " + k + '="' + escape(attr(n, k)) + '"')
      .join("");
    return (
      "<" +
      n.tagName +
      attrs +
      (block ? ' data-block="' + escape(block.key) + '"' : "") +
      ">" +
      inside +
      "</" +
      n.tagName +
      ">"
    );
  }
  return { rows, preview: render(root) };
}
// Only touch the one text node containing the entire change. A cross-tag
// replacement has no unique formatting interpretation and needs source review.
export function patch(html, row, next) {
  check(
    row?.editable &&
      typeof next === "string" &&
      next.length <= 12000 &&
      norm(next) &&
      next !== row.text,
    "Expected a different nonempty text replacement",
  );
  const old = row.text;
  let left = 0,
    right = 0;
  while (old[left] === next[left] && left < old.length) left++;
  while (
    right < Math.min(old.length, next.length) - left &&
    old[old.length - 1 - right] === next[next.length - 1 - right]
  )
    right++;
  let pos = 0;
  for (const node of row.nodes) {
    const end = pos + node.value.length;
    if (left >= pos && old.length - right <= end) {
      const { startOffset: a, endOffset: b } = node.sourceCodeLocation;
      const value = next.slice(pos, next.length - (old.length - end));
      return { a, b, value: escape(value) };
    }
    pos = end;
  }
  throw new Error("Edit crosses inline formatting. Split the edit.");
}
export function apply(html, edits) {
  let limit = html.length;
  for (const { a, b, value } of [...edits].sort((x, y) => y.a - x.a)) {
    check(b <= limit, "Overlapping changes");
    html = html.slice(0, a) + value + html.slice(b);
    limit = a;
  }
  return html;
}
export function compare(html, candidate, hints = []) {
  const a = read(html),
    b = read(candidate);
  const old = new Map(a.rows.map((r) => [r.key, r])),
    fresh = new Map(b.rows.map((r) => [r.key, r]));
  const pairs = [],
    changes = [],
    edits = [],
    unpatchable = [];
  function pair(x, y, via) {
    check(x && y && x.tag === y.tag, "Invalid or reused alignment");
    old.delete(x.key);
    fresh.delete(y.key);
    pairs.push({ from: x.key, to: y.key, via });
    if (x.text === y.text) return;
    try {
      edits.push(patch(html, x, y.text));
    } catch {
      unpatchable.push(x.key);
      return;
    }
    changes.push({ key: x.key, before: x.text, after: y.text, via });
  }
  for (const x of old.values()) {
    const y = fresh.get(x.key);
    if (x.key.startsWith("id:") && x.tag === y?.tag) pair(x, y, "id");
  }
  // An identical unique block can move. Do not align by array index.
  function unique(map) {
    const out = new Map();
    for (const r of map.values()) {
      const key = r.tag + ":" + r.text;
      out.set(key, out.has(key) ? null : r);
    }
    return out;
  }
  const targets = unique(fresh);
  for (const [key, x] of unique(old))
    if (x && targets.get(key)) pair(x, targets.get(key), "exact");
  // A single rewritten unkeyed block between the same two matched boundaries.
  // Require shared vocabulary as well. Do not guess within a run of edits.
  const at = new Map(b.rows.map((r, i) => [r.key, i]));
  const anchors = new Map(pairs.map((p) => [p.from, at.get(p.to)]));
  for (const [i, x] of a.rows.entries()) {
    if (!old.has(x.key) || x.key.startsWith("id:")) continue;
    const left = i === 0 ? -1 : anchors.get(a.rows[i - 1].key);
    const right =
      i === a.rows.length - 1 ? b.rows.length : anchors.get(a.rows[i + 1].key);
    if (right !== left + 2) continue;
    const y = b.rows[left + 1];
    if (!y || !fresh.has(y.key) || x.tag !== y.tag || y.key.startsWith("id:"))
      continue;
    const tokens = (text) =>
      new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []);
    const u = tokens(x.text),
      v = tokens(y.text);
    const common = [...u].filter((w) => v.has(w)).length;
    if (common >= 3 && common >= 0.7 * Math.max(u.size, v.size))
      pair(x, y, "context");
  }
  check(Array.isArray(hints), "Expected alignment array");
  for (const h of hints) pair(old.get(h.from), fresh.get(h.to), "assisted");
  // Preserve source-level evidence even for styles, attributes, and scripts
  // that the constrained static preview intentionally omits.
  const residual = apply(html, edits);
  const sourceDiff =
    residual === candidate
      ? []
      : (
          diffLines(residual, candidate, { maxEditLength: 400 }) || [
            { value: residual, removed: true },
            { value: candidate, added: true },
          ]
        )
          .filter((x) => x.added || x.removed)
          .map((x) => [x.added ? "ins" : "del", x.value]);
  const unmatched = { base: [...old.values()], candidate: [...fresh.values()] };
  return {
    changes,
    pairs,
    unmatched,
    unpatchable,
    sourceReviewRequired: residual !== candidate,
    sourceDiff,
  };
}
export function redline(before, after) {
  return (
    diffWordsWithSpace(before, after, { maxEditLength: 600 }) || [
      { value: before, removed: true },
      { value: after, added: true },
    ]
  ).map((x) => [x.added ? "ins" : x.removed ? "del" : "span", x.value]);
}
