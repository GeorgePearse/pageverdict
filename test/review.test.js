import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createServer } from "node:http";
import { workspace, app } from "../server.js";
import { read, patch, apply, compare } from "../html.js";
const original = '<h1 id="title">Field notes</h1><p id="intro">Open in May</p>';
const candidate = original.replace("May", "June");
test("stable IDs produce exact, independently reviewable edits", () => {
  const d = compare(original, candidate);
  assert.equal(d.sourceReviewRequired, false);
  assert.deepEqual(d.changes, [
    {
      key: "id:intro",
      before: "Open in May",
      after: "Open in June",
      via: "id",
    },
  ]);
  assert.equal(
    compare(original, candidate.replace("<p ", '<p class="new" '))
      .sourceReviewRequired,
    true,
  );
});
test("an isolated unkeyed edit can be aligned from context, unlike an unrelated replacement", () => {
  const d = compare(
    "<p>The gate opens in April.</p>",
    "<p>The gate opens in May.</p>",
  );
  assert.equal(d.changes[0].via, "context");
  assert.equal(
    compare("<p>The gate opens in April.</p>", "<p>A different place</p>")
      .changes.length,
    0,
  );
});
test("moves and ambiguous repeats never produce invented edits", () => {
  const d = compare("<p>A</p><p>B</p><p>B</p>", "<p>B</p><p>B</p><p>A</p>");
  assert.equal(d.changes.length, 0);
  assert.equal(d.unmatched.base.length, 2);
  assert.equal(d.sourceReviewRequired, true);
  assert.throws(() => read('<p id="a">A</p><p id="a">B</p>'));
});
test("inline replacements keep markup and escape untrusted text", () => {
  const h = "<p>Open <em>today</em> at noon.</p>";
  const row = read(h).rows[0];
  assert.equal(
    apply(h, [patch(h, row, "Open <img> at noon.")]),
    "<p>Open <em>&lt;img&gt;</em> at noon.</p>",
  );
  assert.throws(() => patch(h, row, "Closed."));
  assert.doesNotMatch(
    read(
      '<script>evil()</script><p onclick="evil()">ok</p><iframe src="/"></iframe>',
    ).preview,
    /evil|script|iframe/,
  );
});
test("model alignment can only reference existing compatible blocks once", () => {
  const a = "<p>May</p>",
    b = "<p>June</p>";
  const pair = { from: "b0", to: "b0", after: "injected" };
  assert.equal(compare(a, b, [pair]).changes[0].after, "June");
  assert.throws(() => compare(a, b, [pair, pair]));
  assert.throws(() => compare(a, b, [{ ...pair, to: "fake" }]));
  assert.throws(() => compare(a, "<h1>June</h1>", [pair]));
});
test("owner decisions persist, supersede competing suggestions and preserve history", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pv-"));
  const path = join(dir, "db");
  const s = workspace(path, original);
  const propose = {
    version: 1,
    key: "id:intro",
    after: "Open in June",
    body: "new dates",
  };
  s.run("suggest", propose, "agent");
  s.run("suggest", { ...propose, after: "Closed" }, "reviewer");
  s.run("comment", { ...propose, key: "id:title" }, "reviewer");
  s.run("reply", { version: 1, id: 3, body: "Thanks" }, "agent");
  for (const role of ["agent", "reviewer"])
    assert.throws(() => s.run("accept", { version: 1, id: 1 }, role));
  s.run("accept", { version: 1, id: 1 }, "owner");
  assert.throws(() => s.run("accept", { version: 2, id: 2 }, "owner"));
  assert.throws(() => s.run("resolve", { version: 1, id: 3 }, "owner"));
  s.close();
  const db = workspace(path, "");
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true });
  });
  const view = db.run("state", {}, "reviewer");
  assert.equal(view.html, candidate);
  assert.equal(view.threads[1].status, "stale");
  assert.equal(view.threads[2].messages.length, 2);
  assert.equal(db.run("version", { version: 1 }, "owner").html, original);
  db.run("resolve", { version: 2, id: 3 }, "owner");
  db.run("suggest", { ...propose, version: 2, after: "Open in July" }, "agent");
  db.run("reject", { version: 2, id: 4 }, "owner");
  assert.equal(db.run("state", {}, "owner").html, candidate);
});
async function serve(server, t) {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  return "http://127.0.0.1:" + server.address().port;
}
test("API authenticates roles and rejects a forged owner", async (t) => {
  const db = workspace(":memory:", original);
  t.after(() => db.close());
  const url = await serve(app(db, { agent: "bot", owner: "real" }), t);
  const post = (name, token, b) =>
    fetch(url + "/api/" + name, {
      method: "POST",
      headers: { authorization: "Bearer " + token },
      body: JSON.stringify(b),
    });
  assert.equal((await post("state", "wrong", {})).status, 401);
  assert.equal(
    (
      await post("suggest", "bot", {
        version: 1,
        key: "id:title",
        body: "Why",
        after: "Hello",
      })
    ).status,
    200,
  );
  assert.equal(
    (await post("accept", "bot", { role: "owner", version: 1, id: 1 })).ok,
    false,
  );
  assert.equal(
    (await post("state", "real", {}).then((r) => r.json())).version,
    1,
  );
});
test("opt-in model CLI sends only unmatched blocks and never uses model text", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pv-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const a = join(dir, "a"),
    b = join(dir, "b");
  writeFileSync(a, "<p>private unchanged</p><p>Spring</p>");
  writeFileSync(b, "<p>private unchanged</p><p>Summer</p>");
  const image = join(dir, "input.png");
  writeFileSync(
    image,
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    ),
  );
  let seen = 0;
  const url = await serve(
    createServer(async (req, res) => {
      let s = "";
      for await (const c of req) s += c;
      assert.ok(!s.includes("private unchanged"));
      const content = JSON.parse(s).messages[1].content;
      if (seen++)
        assert.equal(content.filter((x) => x.type === "image_url").length, 2);
      else assert.equal(typeof content, "string");
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  pairs: [{ from: "b1", to: "b1", after: "fake" }],
                }),
              },
            },
          ],
        }),
      );
    }),
    t,
  );
  for (const files of [[], [image, image]]) {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ["cli.js", "diff", a, b, "--assist", ...files],
      { env: { ALIGN_MODEL: "test", ALIGN_URL: url } },
    );
    const result = JSON.parse(stdout);
    assert.equal(result.changes[0].after, "Summer");
    assert.equal(result.changes[0].via, "assisted");
  }
  assert.equal(seen, 2);
});
