import assert from "node:assert/strict";

/** Measure hierarchy, not a theme colour or a particular indentation token. */
export async function checkToolRunIndentation(page) {
  const chat = page.locator(".chat-content");
  const fold = chat.locator("button[data-process-group]").first();
  await fold.waitFor();
  if (await fold.getAttribute("aria-expanded") !== "true") await fold.click();
  const run = chat.getByRole("button", { name: /^bash ×\d+$/ });
  await run.waitFor();
  const count = Number((await run.getAttribute("aria-label")).split("×")[1]);
  assert.ok(count > 1, "the fixture must exercise a merged run");
  const answer = chat.getByRole("heading", { name: "E2E compacted heading", exact: true });
  const left = () => answer.evaluate(el => el.getBoundingClientRect().left);
  const before = await left();
  if (await run.getAttribute("aria-expanded") !== "true") await run.click();
  await run.evaluate(el => el.scrollIntoView({ block: "start", behavior: "instant" }));
  const calls = chat.locator("[data-tool-call-id]");
  await calls.nth(count - 1).waitFor({ state: "attached" });
  const { header, members } = await run.evaluate(button => {
    const edges = el => {
      const { left, right } = el.getBoundingClientRect();
      return [Math.round(left), Math.round(right)];
    };
    return {
      header: edges(button.closest("[data-tool-state]")),
      members: [...button.closest(".chat-content").querySelectorAll("[data-tool-call-id]")].map(edges),
    };
  });
  assert.equal(members.length, count, "the header counts the calls it reveals");
  const [first] = members;
  assert.ok(first[0] > header[0], `calls start inside the header: ${first} vs ${header}`);
  assert.equal(first[1], header[1], "calls share the header's right edge");
  for (const edges of members) assert.deepEqual(edges, first, "every call aligns with its peers");
  assert.equal(await left(), before, "expanding the run must not indent the answer after it");
  console.log(`PASS: ${count} calls align inside their Bash run without moving the answer's left edge`);
}
