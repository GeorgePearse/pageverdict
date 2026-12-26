const $ = (s) => document.querySelector(s);
const frame = $("iframe"),
  panel = $("#panel");
let token =
  sessionStorage.getItem("token") ||
  (document.documentElement.dataset.demo === "true" ? "owner" : "");
let data,
  selected,
  tab = "Review",
  alertTimer;
function el(tag, text, cls) {
  const e = document.createElement(tag);
  if (text != null) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}
function warn(e) {
  const a = $("[role=alert]");
  a.hidden = false;
  a.textContent = e.message;
  clearTimeout(alertTimer);
  alertTimer = setTimeout(() => (a.hidden = true), 6500);
}
function button(text, f, cls) {
  const e = el("button", text, cls);
  e.onclick = async () => {
    e.disabled = true;
    try {
      await f();
    } catch (e) {
      warn(e);
    } finally {
      e.disabled = false;
    }
  };
  return e;
}
async function api(action, args = {}) {
  const r = await fetch("/api/" + action, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ version: data?.version, ...args }),
  });
  const result = await r.json();
  if (!r.ok) throw new Error(result.error);
  return result;
}
function redline(t) {
  const d = el("blockquote");
  for (const [tag, text] of t.parts) d.append(el(tag, text));
  return d;
}
async function update(action, body) {
  await api(action, body);
  tab = "Review";
  selected = null;
  await refresh();
}
const pageCSS =
  "body{max-width:700px;padding:6% 8%;margin:auto;color:#1a3235;font:18px/1.65 Georgia,serif}h1{font-size:clamp(32px,5vw,54px);letter-spacing:-1.6px;line-height:1.1;margin:.45em 0}h2{font-size:26px;margin:1.3em 0 .3em}table{border-collapse:collapse;width:100%;font:15px system-ui}td,th{text-align:left;border-bottom:1px solid #dae2de;padding:12px 4px}[data-block]{cursor:pointer;white-space:pre-wrap;overflow-wrap:anywhere}[data-block]:hover,[data-picked]{outline:2px solid #69bea9;outline-offset:4px;background-color:#effaf6}[data-open]{box-shadow:-4px 0 #e2ad45;padding-left:10px}ins{margin-left:.25em;background:#ccf1de;color:#155545}del{background:#ffdcdc;color:#903535}";
function preview(html, interactive) {
  frame.onload = () => {
    const doc = frame.contentDocument;
    if (!interactive) return;
    for (const node of doc.querySelectorAll("[data-block]")) {
      const key = node.dataset.block;
      const open = data.threads.filter(
        (t) => t.key === key && t.status === "open",
      );
      if (open.length) node.dataset.open = "";
      const suggestions = open.filter((t) => t.after);
      if (suggestions.length === 1 && node.childElementCount === 0) {
        node.replaceChildren(
          ...suggestions[0].parts.map(([tag, text]) => el(tag, text)),
        );
      }
      node.tabIndex = 0;
      const choose = () => {
        tab = "Review";
        selected = key;
        render();
        panel.scrollTop = 0;
      };
      node.onclick = choose;
      node.onkeydown = (e) => {
        if (e.key === "Enter") choose();
      };
    }
    highlight();
  };
  frame.srcdoc =
    "<!doctype html><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'\"><style>" +
    pageCSS +
    "</style>" +
    html;
}
function highlight() {
  for (const n of frame.contentDocument?.querySelectorAll("[data-block]") || [])
    n.toggleAttribute("data-picked", n.dataset.block === selected);
}
function jump(key) {
  selected = key;
  tab = "Review";
  render();
  frame.contentDocument
    ?.querySelector("[data-picked]")
    ?.scrollIntoView({ block: "center" });
  panel.scrollTop = 0;
}
function compose(row) {
  const c = el("article", null, "focus");
  const line = el("div", null, "line");
  line.append(
    el("small", "Selected · " + row.key),
    button("Clear", () => {
      selected = null;
      render();
    }),
  );
  const area = el("textarea");
  area.placeholder = "Add a comment or explain your change";
  const edit = el("textarea");
  edit.value = row.text;
  edit.hidden = true;
  edit.setAttribute("aria-label", "Proposed replacement");
  const actions = el("div", null, "line");
  const post = button(
    "Comment",
    () =>
      update(edit.hidden ? "comment" : "suggest", {
        key: row.key,
        body: area.value,
        after: edit.value,
      }),
    "primary",
  );
  actions.append(post);
  if (row.editable)
    actions.append(
      button("Suggest edit", () => {
        edit.hidden = !edit.hidden;
        post.textContent = edit.hidden ? "Comment" : "Submit suggestion";
        if (!edit.hidden) edit.focus();
      }),
    );
  c.append(line, el("blockquote", row.text), edit, area, actions);
  panel.append(c);
}
function thread(t) {
  const c = el("article");
  const top = el("div", null, "line");
  top.append(
    el(
      "small",
      "#" +
        t.id +
        " · " +
        t.status +
        " · v" +
        t.version +
        (t.via === "assisted" ? " · assisted match" : ""),
    ),
    button("Locate", () => jump(t.key)),
  );
  c.append(top, t.after ? redline(t) : el("blockquote", t.before));
  for (const m of t.messages)
    c.append(
      el("small", m.role + " · " + new Date(m.time).toLocaleString()),
      el("p", m.body),
    );
  if (t.status === "open") {
    const line = el("div", null, "line");
    if (data.role === "owner")
      for (const action of t.after ? ["Accept", "Reject"] : ["Resolve"])
        line.append(
          button(
            action,
            () => update(action.toLowerCase(), { id: t.id }),
            action === "Reject" ? "" : "primary",
          ),
        );
    const reply = el("details"),
      body = el("textarea");
    body.placeholder = "Write a reply";
    reply.append(
      el("summary", "Reply"),
      body,
      button("Send reply", () =>
        update("reply", { id: t.id, body: body.value }),
      ),
    );
    c.append(line, reply);
  }
  panel.append(c);
}
function compare() {
  panel.append(
    el("h2", "Compare HTML"),
    el(
      "p",
      "Paste another version. Preview the candidate and propose individual text edits.",
    ),
  );
  const html = el("textarea");
  html.id = "candidate";
  html.placeholder = "<!doctype html>…";
  const hints = el("textarea");
  hints.placeholder = "Optional alignment JSON from the local diff CLI";
  const details = el("details");
  details.append(el("summary", "Use suggested block matches"), hints);
  const result = el("div");
  panel.append(
    html,
    details,
    button(
      "Compare versions",
      async () => {
        const input = JSON.parse(hints.value.trim() || "[]");
        const pairs = Array.isArray(input)
          ? input
          : input.pairs.filter((x) => x.via === "assisted");
        const r = await api("compare", { html: html.value, hints: pairs });
        result.replaceChildren();
        preview(r.preview, false);
        const controls = el("p", null, "line");
        controls.append(
          button("Original", () => preview(data.preview, false)),
          button("Candidate", () => preview(r.preview, false)),
        );
        result.append(controls, el("h2", r.changes.length + " text changes"));
        if (r.sourceReviewRequired)
          result.append(
            el(
              "p",
              "Source review needed. Text edits alone cannot reproduce this file. Inspect the source for structure, ordering, attributes or styling changes.",
            ),
          );
        if (r.sourceDiff.length) {
          const diff = el("details"),
            lines = el("pre");
          diff.append(el("summary", "Inspect remaining source changes"), lines);
          for (const [tag, text] of r.sourceDiff)
            lines.append(el(tag, (tag === "ins" ? "+ " : "− ") + text + "\n"));
          result.append(diff);
        }
        for (const c of r.changes) {
          const card = el("article");
          card.append(
            el("small", c.key + " · matched by " + c.via),
            redline(c),
            button(
              "Propose this edit",
              () =>
                update("suggest", {
                  key: c.key,
                  after: c.after,
                  via: c.via,
                  body: "From the HTML comparison",
                }),
              "primary",
            ),
          );
          result.append(card);
        }
        for (const [which, items] of Object.entries(r.unmatched))
          for (const item of items)
            result.append(
              el("small", "Unmatched · " + which + " · " + item.key),
              el("blockquote", item.text),
            );
        for (const key of r.unpatchable)
          result.append(el("p", "Needs manual source review · " + key));
      },
      "primary",
    ),
    result,
  );
}
let previous;
function render() {
  panel.replaceChildren();
  for (const b of document.querySelectorAll("[data-tab]"))
    b.classList.toggle("active", b.dataset.tab === tab);
  if (previous === "Compare" && tab !== "Compare") preview(data.preview, true);
  previous = tab;
  highlight();
  if (tab === "Compare") return compare();
  if (tab === "History") {
    for (const h of [...data.history].reverse()) {
      const c = el("article");
      c.append(
        el("small", new Date(h.time).toLocaleString()),
        el("p", h.role + " · " + h.action + " #" + h.id + " · v" + h.version),
      );
      const t = data.threads.find((t) => t.id === h.id);
      if (t.after && ["accept", "reject"].includes(h.action))
        c.append(redline(t));
      c.append(button("Download v" + h.version, () => download(h.version)));
      panel.append(c);
    }
    if (!data.history.length) panel.append(el("p", "No decisions yet."));
    return;
  }
  if (selected) compose(data.rows.find((r) => r.key === selected));
  const threads = data.threads.filter((t) => !selected || t.key === selected);
  panel.append(
    el(
      "p",
      threads.filter((t) => t.status === "open").length +
        " open · " +
        threads.length +
        " total",
    ),
  );
  for (const t of [...threads]
    .reverse()
    .sort((a, b) => Number(b.status === "open") - Number(a.status === "open")))
    thread(t);
}
async function download(version) {
  const { html } = await api("version", { version });
  const link = el("a");
  link.href = URL.createObjectURL(new Blob([html], { type: "text/plain" }));
  link.download = "page-v" + version + ".html";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 5000);
}
async function refresh() {
  data = await api("state");
  sessionStorage.setItem("token", token);
  $("#login").hidden = true;
  $("main").hidden = false;
  $("#role").textContent = data.role;
  $("#revision").textContent = "v" + data.version;
  preview(data.preview, true);
  render();
}
for (const b of document.querySelectorAll("[data-tab]"))
  b.onclick = () => {
    tab = b.dataset.tab;
    selected = null;
    render();
  };
$("#export").onclick = () => download(data.version).catch(warn);
$("#logout").onclick = () => {
  sessionStorage.setItem("token", "");
  token = "";
  data = null;
  selected = null;
  tab = "Review";
  $("main").hidden = true;
  $("#login").hidden = false;
  panel.replaceChildren();
  frame.srcdoc = "";
  $("#role").textContent = "";
  $("#revision").textContent = "";
};
$("#login").onsubmit = (e) => {
  e.preventDefault();
  token = $("#token").value;
  $("#token").value = "";
  refresh().catch(warn);
};
if (token)
  refresh().catch((e) => {
    $("#login").hidden = false;
    warn(e);
  });
else $("#login").hidden = false;
