import { chromium } from "playwright";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { app, workspace } from "../server.js";
const source = readFileSync("example.html", "utf8");
const db = workspace(":memory:", source);
const server = app(db, {
  owner: "owner",
  agent: "agent",
  reviewer: "reviewer",
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
  });
  const page = await browser.newPage({
    viewport: { width: 1360, height: 850 },
  });
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("http://127.0.0.1:" + server.address().port);
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).first().click();
  const login = async (token) => {
    await page.locator("#token").fill(token);
    await click("Continue");
    await page.locator("main").waitFor();
  };
  const doc = page.frameLocator("iframe");
  await login("agent");
  await click("Compare");
  await page
    .locator("#candidate")
    .fill(source.replace("early October", "late October"));
  await click("Compare versions");
  await page.getByText("1 text changes").waitFor();
  await click("Propose this edit");
  await page.getByText("1 open · 1 total").waitFor();
  assert.equal(await page.getByRole("button", { name: "Accept" }).count(), 0);
  await click("Sign out");
  await login("reviewer");
  await doc.locator("#birds").click();
  await page
    .getByPlaceholder("Add a comment or explain your change")
    .fill("Could we link to the nesting calendar here?");
  await click("Comment");
  await page.getByText("2 open · 2 total").waitFor();
  await click("Sign out");
  await login("owner");
  await doc.locator("#title").waitFor();
  await doc.locator("#route ins").waitFor();
  await page.mouse.move(0, 0);
  if (process.env.SCREENSHOT)
    await page.screenshot({ path: process.env.SCREENSHOT });
  await page.getByText("Reply", { exact: true }).first().click();
  await page
    .getByPlaceholder("Write a reply")
    .first()
    .fill("Yes, I will add it.");
  await click("Send reply");
  await page.getByText("Yes, I will add it.").waitFor();
  await click("Resolve");
  await page.getByText("1 open · 2 total").waitFor();
  await click("Accept");
  await doc.getByText(/late October/).waitFor();
  await click("History");
  await page.getByText(/owner · accept/).waitFor();
  await page.setViewportSize({ width: 390, height: 820 });
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
    true,
  );
  assert.deepEqual(errors, []);
  console.log("Browser review passed");
} finally {
  await browser?.close();
  server.close();
  db.close();
}
