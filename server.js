import { DatabaseSync } from "node:sqlite";
import { createServer } from "node:http";
import { readFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { apply, check, compare, patch, read, redline } from "./html.js";
const file = (name) => readFileSync(new URL(name, import.meta.url), "utf8");
const message = (t) => typeof t === "string" && t.trim() && t.length <= 4000;

export function workspace(path, initial) {
  const db = new DatabaseSync(path);
  db.exec(
    "CREATE TABLE IF NOT EXISTS snapshots (revision INTEGER PRIMARY KEY, state TEXT NOT NULL)",
  );
  const latest = db.prepare(
    "SELECT state FROM snapshots ORDER BY revision DESC LIMIT 1",
  );
  const save = db.prepare("INSERT INTO snapshots(state) VALUES (?)");
  if (!latest.get()) {
    check(read(initial).rows.length, "No reviewable text blocks");
    save.run(
      JSON.stringify({ html: initial, version: 1, threads: [], history: [] }),
    );
  }
  function inspect(s) {
    const { rows, preview } = read(s.html);
    return {
      ...s,
      rows,
      preview,
      threads: s.threads.map((t) => ({
        ...t,
        parts: t.after ? redline(t.before, t.after) : [],
      })),
    };
  }
  function run(action, b, role) {
    const s = JSON.parse(latest.get().state);
    if (action === "state") return { ...inspect(s), role };
    if (action === "version") {
      const v = db
        .prepare(
          "SELECT state FROM snapshots WHERE json_extract(state,'$.version')=? ORDER BY revision DESC LIMIT 1",
        )
        .get(b.version);
      check(v, "Unknown version");
      return { html: JSON.parse(v.state).html, version: b.version };
    }
    check(
      b.version === s.version,
      "Version changed. Reload before continuing.",
    );
    if (action === "compare") {
      const result = compare(s.html, b.html, b.hints);
      for (const change of result.changes)
        change.parts = redline(change.before, change.after);
      return { ...result, preview: read(b.html).preview };
    }
    const time = new Date().toISOString();
    const rows = read(s.html).rows;
    let t = s.threads.find((t) => t.id === b.id);
    if (action === "comment" || action === "suggest") {
      const row = rows.find((r) => r.key === b.key);
      check(row, "Unknown block");
      check(message(b.body), "Add a comment or rationale (1–4000 characters)");
      if (action === "suggest") patch(s.html, row, b.after);
      t = {
        id: s.threads.length + 1,
        key: row.key,
        before: row.text,
        after: action === "suggest" ? b.after : null,
        via: b.via === "assisted" ? "assisted" : "direct",
        version: s.version,
        role,
        status: "open",
        messages: [{ time, role, body: b.body }],
      };
      s.threads.push(t);
    } else {
      check(t && t.status === "open", "Thread missing or closed");
      if (action === "reply") {
        check(message(b.body), "Empty or oversized reply");
        t.messages.push({ time, role, body: b.body });
      } else {
        check(role === "owner", "Only owners can decide");
        check(
          t.after
            ? ["accept", "reject"].includes(action)
            : action === "resolve",
          "Invalid decision",
        );
        if (action === "accept") {
          const row = rows.find((r) => r.key === t.key);
          check(row && row.text === t.before, "Stale suggestion");
          const next = apply(s.html, [patch(s.html, row, t.after)]);
          const result = read(next).rows;
          check(
            result.length === rows.length &&
              rows.every(
                (r, i) =>
                  result[i].key === r.key &&
                  result[i].text === (r.key === t.key ? t.after : r.text),
              ),
            "Cannot preserve source structure",
          );
          s.html = next;
          s.version++;
          for (const other of s.threads)
            if (
              other !== t &&
              other.key === t.key &&
              other.after &&
              other.status === "open"
            )
              other.status = "stale";
        }
        t.status = {
          accept: "accepted",
          reject: "rejected",
          resolve: "resolved",
        }[action];
      }
    }
    s.history.push({
      version: s.version,
      id: t.id,
      key: t.key,
      role,
      action,
      time,
    });
    save.run(JSON.stringify(s));
    return { id: t.id, version: s.version };
  }
  return { run, close: () => db.close() };
}

export function app(store, keys, demo = false) {
  const assets = {
    "/": ["text/html", file("public/index.html")],
    "/app.js": ["text/javascript", file("public/app.js")],
    "/style.css": ["text/css", file("public/style.css")],
  };
  return createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; frame-src 'self'; frame-ancestors 'none'; connect-src 'self'; base-uri 'none'; form-action 'none'",
    );
    function json(code, value) {
      res.writeHead(code, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    }
    if (req.url === "/health") return json(200, { ok: true });
    if (req.method === "GET" && Object.hasOwn(assets, req.url)) {
      const [mime, text] = assets[req.url];
      res.writeHead(200, { "Content-Type": mime + "; charset=utf-8" });
      return res.end(
        text.replace('data-demo="false"', 'data-demo="' + demo + '"'),
      );
    }
    if (req.method !== "POST" || !req.url.startsWith("/api/"))
      return json(404, { error: "Not found" });
    const role = Object.keys(keys).find(
      (k) => req.headers.authorization === "Bearer " + keys[k],
    );
    if (!role) return json(401, { error: "Enter a valid access token" });
    try {
      let size = 0;
      const chunks = [];
      for await (const c of req) {
        size += c.length;
        check(size <= 5000000, "Request too large");
        chunks.push(c);
      }
      const body = JSON.parse(Buffer.concat(chunks).toString());
      json(200, store.run(req.url.slice(5), body, role));
    } catch (e) {
      json(400, {
        error: e instanceof SyntaxError ? "Invalid JSON" : e.message,
      });
    }
  });
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const demo = process.argv.includes("--demo");
  const keys = Object.fromEntries(
    ["owner", "reviewer", "agent"].map((r) => [
      r,
      demo ? r : process.env[r.toUpperCase() + "_TOKEN"],
    ]),
  );
  check(
    new Set(Object.values(keys)).size === 3 &&
      Object.values(keys).every((v) => v && (demo || v.length >= 32)),
    "Set three distinct tokens, 32+ characters each",
  );
  const data = process.env.DATA_DIR || "data";
  if (!demo) mkdirSync(data, { recursive: true });
  const store = workspace(
    demo ? ":memory:" : data + "/review.sqlite",
    !demo && process.env.PAGE_FILE
      ? readFileSync(process.env.PAGE_FILE, "utf8")
      : file("example.html"),
  );
  const host = demo ? "127.0.0.1" : process.env.HOST || "127.0.0.1";
  const port = Number(process.env.PORT || 3000);
  if (demo) {
    store.run(
      "suggest",
      {
        version: 1,
        key: "id:route",
        after: "The coastal path opens in April and closes in late October.",
        body: "The ranger team extended the season by three weeks. Can we use the new dates?",
      },
      "agent",
    );
    store.run(
      "comment",
      {
        version: 1,
        key: "id:birds",
        body: "Could we link to the nesting calendar here?",
      },
      "reviewer",
    );
  }
  app(store, keys, demo).listen(port, host, () =>
    console.log("Pageverdict listening on http://" + host + ":" + port),
  );
}
