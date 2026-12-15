import assert from "node:assert/strict";
import { createJiti } from "jiti";

// Stored on the assistant message: exercise the session file's cumulative totals,
// not the much smaller live context reading returned by the agent.
export const toolbarUsage = {
  input: 123456789, output: 12345678, cacheRead: 987654321, cacheWrite: 23456789,
  totalTokens: 1146913577, cost: { total: 12345.6789 },
};

// WebKit gives even ellipsized text a full Range. Check that range against
// clipping ancestors as well as the panel, not just the size of its flex item.
async function checkNumbers(root, expected) {
  const readings = await root.evaluate((element) => {
    const result = [];
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      // React can put the number and its percent suffix in neighbouring text nodes.
      if (node.previousSibling?.nodeType === Node.TEXT_NODE) continue;
      const text = node.wholeText;
      const point = offset => {
        let part = node;
        while (offset > part.length) {
          offset -= part.length;
          part = part.nextSibling;
        }
        return [part, offset];
      };
      for (const match of text.matchAll(/\$?\d[\d,.]*[Mk%]?/g)) {
        const range = document.createRange();
        range.setStart(...point(match.index));
        range.setEnd(...point(match.index + match[0].length));
        const rect = range.getBoundingClientRect();
        let visible = rect.width > 0 && rect.height > 0;
        for (let parent = node.parentElement; parent && visible; parent = parent.parentElement) {
          const box = parent.getBoundingClientRect();
          const style = getComputedStyle(parent);
          if (style.visibility !== "visible" || style.opacity === "0") visible = false;
          if (parent === element || parent.matches(".session-stats-row, .session-stats-number") || style.overflowX !== "visible") {
            visible &&= rect.left >= box.left - 1 && rect.right <= box.right + 1;
          }
          if (parent === element || style.overflowY !== "visible") {
            visible &&= rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1;
          }
        }
        // A neighbouring column or overlay can also paint over either end.
        const y = rect.top + rect.height / 2;
        visible &&= [rect.left + 1, rect.right - 1].every(x => node.parentElement.contains(document.elementFromPoint(x, y)));
        result.push({ value: match[0], visible, left: rect.left, right: rect.right });
      }
    }
    return result;
  });
  for (const value of expected) {
    assert.ok(readings.some(item => item.value === value && item.visible),
      `Missing or clipped ${value}: ${JSON.stringify(readings)}`);
  }
}

export async function checkToolbar(page, base, sessionId) {
  const jiti = createJiti(import.meta.url, { tsconfigPaths: true, tryNative: false });
  const { agentStatusUrl } = await jiti.import("../lib/agent-client.ts");
  const contextUsage = { tokens: 1073052, contextWindow: 1200000, percent: 89.421 };
  const systemPrompt = "Toolbar prompt line\n".repeat(180) + "Last prompt line";
  const tools = [{ name: "read", active: true, description: "Toolbar tool description. ".repeat(500) }];
  // On stream connection the live status refresh supersedes the initial session read.
  const state = { running: false, state: { contextUsage } };
  await page.route(`**/api/sessions/${sessionId}/state`, route => route.fulfill({ json: state }));
  await page.route(url => url.pathname + url.search === agentStatusUrl(sessionId), route => route.fulfill({ json: state }));
  await page.route(`**/api/agent/${sessionId}`, route => {
    if (route.request().method() !== "POST") return route.continue();
    const { type } = route.request().postDataJSON();
    if (type !== "get_state" && type !== "get_tools") return route.continue();
    return route.fulfill({ json: { success: true, data: type === "get_tools" ? tools : { systemPrompt, contextUsage } } });
  });

  await page.setViewportSize({ width: 2007, height: 1147 });
  await page.evaluate(() => {
    localStorage.setItem("pi-sidebar-width", "260");
    localStorage.setItem("pi-right-panel-width", "640");
    sessionStorage.setItem("pi-web:desktop-left", "open");
    sessionStorage.setItem("pi-web:desktop-right", "open");
  });
  await page.goto(`${base}/?session=${sessionId}`, { waitUntil: "domcontentloaded" });
  const heading = page.locator(".chat-heading");
  const more = heading.getByRole("button", { name: "More actions", exact: true });
  const usage = heading.locator(".chat-session-info");
  const menu = heading.locator('.chat-heading-popover[role="menu"]');
  const panel = heading.locator(".chat-top-panel");
  const close = panel.locator(".chat-top-panel-close");
  const stats = panel.locator(".session-info-popover");
  const composer = page.locator(".chat-input-textarea");
  const focus = target => target.and(page.locator(":focus")).waitFor();
  // The entrance animation translates the panel; measure after it settles.
  const settled = () => panel.evaluate(async el => { await Promise.all(el.getAnimations().map(a => a.finished)); });
  const positions = () => Promise.all([heading, more, usage, heading.locator(".chat-activity-toggle")].map(el => el.boundingBox()));
  await usage.getByText("89%", { exact: true }).waitFor();
  await page.evaluate(() => document.fonts.ready);
  await page.waitForFunction(() => document.querySelector("#session-sidebar").offsetWidth === 260
    && document.querySelector("#file-panel").offsetWidth === 640);
  const baseline = await positions();
  const stable = async () => assert.deepEqual(await positions(), baseline, "Opening overlays must not move the toolbar");
  const hidden = async () => {
    await menu.waitFor({ state: "hidden" });
    await panel.waitFor({ state: "hidden" });
    assert.equal(await usage.getAttribute("aria-expanded"), "false");
    assert.equal(await more.getAttribute("aria-expanded"), "false");
    await stable();
  };
  const openMenu = async () => {
    await more.click();
    await menu.waitFor();
    await panel.waitFor({ state: "hidden" });
    assert.equal(await more.getAttribute("aria-expanded"), "true");
    await stable();
  };
  const openTool = async name => {
    await openMenu();
    await menu.getByRole("menuitem", { name, exact: true }).click();
    await menu.waitFor({ state: "hidden" });
    await focus(close);
    await settled();
    const scroll = panel.locator(name === "System prompt" ? ".system-prompt-scroll" : ".tool-definition-scroll");
    await scroll.filter({ hasText: name === "System prompt" ? "Last prompt line" : "Toolbar tool description" }).waitFor();
    await stable();
    return scroll;
  };

  await more.press("Enter");
  await menu.getByRole("menuitem", { name: "Branches", exact: true }).waitFor();
  await focus(menu.getByRole("menuitem", { name: "System prompt", exact: true }));
  await page.keyboard.press("ArrowDown");
  await focus(menu.getByRole("menuitem", { name: "Tool definitions", exact: true }));
  await page.keyboard.press("Escape");
  await hidden();
  await focus(more);
  for (const name of ["System prompt", "Tool definitions"]) {
    await openTool(name);
    if (name === "System prompt") {
      const find = panel.getByRole("button", { name: "Find in prompt", exact: true });
      await find.click();
      const endFind = panel.locator("[data-end-prompt-find]");
      await endFind.waitFor();
      await page.keyboard.press("Escape");
      await endFind.waitFor({ state: "hidden" });
      await focus(find);
    }
    await page.keyboard.press("Escape");
    await hidden();
    await focus(more);

    const scroll = await openTool(name);
    const before = await close.boundingBox();
    assert.ok(await scroll.evaluate(el => {
      el.scrollTop = el.scrollHeight;
      return el.scrollTop > 0 && el.scrollHeight - el.clientHeight - el.scrollTop < 2;
    }), `${name} must scroll to the end`);
    assert.deepEqual(await close.boundingBox(), before, `${name} close stays pinned`);
    await close.click();
    await hidden();
    await focus(more);
  }

  await openMenu();
  await composer.click();
  await hidden();
  await focus(composer);
  await openTool("System prompt");
  await usage.click();
  await stats.waitFor();
  await panel.locator(".system-prompt-scroll").waitFor({ state: "hidden" });
  await stable();
  await openTool("Tool definitions");
  await composer.click();
  await hidden();
  await focus(composer);

  const inspectStats = async (width, right) => {
    await page.waitForFunction(({ width, right }) => document.querySelector("#file-panel").offsetWidth === right
      && document.querySelector(".chat-heading").offsetWidth === width - 260 - right, { width, right });
    await settled();
    const bar = await heading.boundingBox();
    const box = await panel.boundingBox();
    assert.equal(await usage.getAttribute("aria-expanded"), "true");
    assert.equal(bar.x, 260);
    assert.ok(Math.abs(box.x - bar.x) <= 1 && Math.abs(box.width - bar.width) <= 1
      && Math.abs(box.y - bar.y - bar.height) <= 1, `Panel follows chat at ${width}px, right ${right}px`);
    const [context, tokens, messages] = await stats.locator(".session-stats-grid > div").evaluateAll(columns =>
      columns.map(column => column.getBoundingClientRect().top));
    assert.equal(tokens, messages, "Cumulative usage and message counts stay side by side");
    assert.ok(bar.width >= 820 ? context === tokens : context < tokens, "Reflow follows the chat width, not the viewport");
    await checkNumbers(usage, ["1.07M", "1.2M", "89%"]);
    await checkNumbers(stats, ["1,073,052", "1,200,000", "89.4%", "126,948", "1,146,913,577",
      "$12,345.6789", "87.1%", "123,456,789", "12,345,678", "987,654,321", "23,456,789"]);
  };
  await usage.click();
  await stats.waitFor();
  await stable();
  await inspectStats(2007, 640);
  await page.keyboard.press("Escape");
  await hidden();
  await focus(usage);
  await usage.click();
  await stats.waitFor();
  const handle = page.locator('[data-resize-handle="right-panel"]');
  for (const right of [720, 1047]) {
    const grip = await handle.boundingBox();
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page.mouse.down();
    await page.mouse.move(2007 - right, grip.y + grip.height / 2, { steps: 5 });
    await page.mouse.up();
    await inspectStats(2007, right);
  }
  await page.setViewportSize({ width: 2560, height: 1147 });
  await inspectStats(2560, 1047);
  await close.click();
  await panel.waitFor({ state: "hidden" });
  await focus(usage);
  console.log("PASS: toolbar panel dismissal, focus, anchoring and visible usage readings");
}
