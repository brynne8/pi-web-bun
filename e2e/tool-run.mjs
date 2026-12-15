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
  const checkCommand = async () => {
    const style = await calls.first().locator(".shell-command").evaluate(command => {
      const label = command.closest(".chat-content").querySelector(".tool-call-name");
      const marker = el => {
        const s = getComputedStyle(el, "::before");
        return [s.content, s.width, s.height, s.backgroundColor, s.marginRight];
      };
      const [first, second] = command.querySelectorAll(".shell-executable");
      const executable = getComputedStyle(first);
      return {
        marker: marker(command), reference: marker(label), color: executable.color,
        first: marker(first), second: marker(second), secondColor: getComputedStyle(second).color,
        text: getComputedStyle(label).color, weight: executable.fontWeight,
      };
    });
    assert.equal(style.marker[0], '""', "the command starts with the tool status square");
    assert.deepEqual(style.marker, style.reference);
    assert.equal(style.first[0], "none", "the first command already has the card marker");
    assert.deepEqual(style.second, style.reference, "the next pipeline command gets its own square");
    assert.equal(style.secondColor, style.text);
    assert.equal(style.color, style.text, "the executable uses the same foreground as tool names");
    assert.ok(Number(style.weight) >= 600, "the executable stays bold");
  };
  await checkCommand();
  const [first] = members;
  assert.ok(first[0] > header[0], `calls start inside the header: ${first} vs ${header}`);
  assert.equal(first[1], header[1], "calls share the header's right edge");
  for (const edges of members) assert.deepEqual(edges, first, "every call aligns with its peers");
  assert.equal(await left(), before, "expanding the run must not indent the answer after it");
  const command = calls.first().locator("button:has(.shell-command)");
  await command.click();
  assert.equal(await command.getAttribute("aria-expanded"), "true");
  await checkCommand();
  await command.click();
  console.log(`PASS: ${count} calls align inside their Bash run without moving the answer's left edge`);
}
