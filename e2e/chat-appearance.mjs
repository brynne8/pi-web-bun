import assert from "node:assert/strict";
import { checkFontPreferences } from "./font-preferences.mjs";

function appearanceControls(page) {
  const openSettings = async () => {
    const showSidebar = page.getByRole("button", { name: "Show sidebar", exact: true });
    if (await showSidebar.isVisible()) await showSidebar.click();
    await page.getByRole("button", { name: "Settings", exact: true }).click();
  };
  const closeSettings = async () => {
    await page.keyboard.press("Escape");
    await page.getByRole("dialog", { name: "Settings", exact: true }).waitFor({ state: "hidden" });
  };
  const width = page.getByRole("slider", { name: "Chat content width", exact: true });
  const fontSize = page.getByRole("slider", { name: "Chat & terminal font size", exact: true });
  const font = (locator) => locator.evaluate((el) => getComputedStyle(el).fontSize);
  return { openSettings, closeSettings, width, fontSize, font };
}

// Desktop RICH is already loaded. Keep painted bubble sampling in checkChatAppearance only.
export async function checkCoreAppearance(page) {
  const { openSettings, closeSettings, fontSize, font } = appearanceControls(page);
  const message = page.locator(".markdown-user-message");
  await openSettings();
  assert.equal(await fontSize.inputValue(), "14");
  await fontSize.press("End");
  await closeSettings();
  assert.equal(await font(message), "24px");
  await page.reload({ waitUntil: "domcontentloaded" });
  assert.equal(await font(message), "24px", "Chat font size must survive refresh");
  await openSettings();
  assert.equal(await fontSize.inputValue(), "24");
  await page.getByRole("button", { name: "Reset chat & terminal font size", exact: true }).click();
  await closeSettings();
  assert.equal(await font(message), "14px");
  assert.equal(await page.evaluate(() => localStorage.getItem("pi-chat-content-font-size")), "14");
}

export async function checkChatAppearanceReset(page) {
  const { openSettings, width, fontSize } = appearanceControls(page);
  const resetWidth = page.getByRole("button", { name: "Reset chat content width", exact: true });
  const resetFontSize = page.getByRole("button", { name: "Reset chat & terminal font size", exact: true });
  await width.press("End");
  await fontSize.press("End");
  await resetWidth.click();
  assert.equal(await width.inputValue(), "820");
  assert.equal(await fontSize.inputValue(), "24", "Resetting width must preserve font size");
  await width.press("End");
  await resetFontSize.click();
  assert.equal(await fontSize.inputValue(), "14");
  assert.equal(await width.inputValue(), "2000", "Resetting font size must preserve width");
  await resetWidth.click();
  assert.deepEqual(await page.evaluate(() => ({
    width: localStorage.getItem("pi-chat-content-width"),
    fontSize: localStorage.getItem("pi-chat-content-font-size"),
    appliedWidth: document.documentElement.style.getPropertyValue("--chat-content-max-width"),
    appliedFontSize: document.documentElement.style.getPropertyValue("--chat-content-font-size"),
  })), { width: "820", fontSize: "14", appliedWidth: "820px", appliedFontSize: "14px" });
  // Never `networkidle`: with a session selected the page keeps its event stream open and polls
  // /api/agent/running every 2.5 s (hooks/useAgentSession.ts, components/SessionSidebar.tsx), so
  // the network going quiet is a fact about the runner's load and not about anything this check
  // reads. Wait for the document, then for the app the check goes on to act on.
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator(".chat-input-textarea").waitFor();
  await openSettings();
  assert.equal(await width.inputValue(), "820");
  assert.equal(await fontSize.inputValue(), "14");
  assert.equal(await resetWidth.isDisabled(), true);
  assert.equal(await resetFontSize.isDisabled(), true);
}

// The rich fixture has a short prompt. Exercise wrapping without replacing its Markdown nodes.
async function bubbleWidthShare(bubble) {
  const layout = await bubble.evaluate((el) => {
    const extra = document.createTextNode(" A longer message should wrap naturally.".repeat(8));
    el.querySelector(".markdown-user-message p").append(extra);
    const row = el.closest(".chat-user-turn");
    // Keep the desktop reading-length cap from masking a missing phone override.
    const previous = row.style.maxWidth;
    row.style.maxWidth = "320px";
    try {
      const turn = row.getBoundingClientRect();
      const box = el.getBoundingClientRect();
      return {
        share: box.width / turn.width,
        fits: box.left >= 0 && box.right <= innerWidth && el.scrollWidth <= el.clientWidth + 1,
      };
    } finally {
      row.style.maxWidth = previous;
      extra.remove();
    }
  });
  assert.ok(layout.fits && layout.share > 0 && layout.share < 1, `Bubble must wrap with a gutter: ${JSON.stringify(layout)}`);
  return layout.share;
}

async function checkBubbleContrast(bubble, theme) {
  // Sample the actual WebKit paint, not --user-bg or a reconstruction of the gradient stops.
  await bubble.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
  await bubble.hover({ trial: true });
  const clip = await bubble.boundingBox();
  assert.ok(clip && clip.y >= 0 && clip.y + clip.height <= bubble.page().viewportSize().height, "Bubble must be in view");
  const png = await bubble.page().screenshot({ clip, style: ".chat-user-bubble > * { visibility: hidden !important; }" });
  const { background, samples } = await bubble.evaluate(async (el, data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(image, 0, 0);
    ctx.fillStyle = getComputedStyle(el.querySelector(".markdown-user-message p")).color;
    const luminance = ([r, g, b]) => {
      const linear = (c) => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      return 0.2126 * linear(r / 255) + 0.7152 * linear(g / 255) + 0.0722 * linear(b / 255);
    };
    const samples = [0.15, 0.5, 0.85].map((position) => {
      const x = Math.floor(position * canvas.width);
      const y = Math.floor(position * canvas.height);
      const pixel = () => [...ctx.getImageData(x, y, 1, 1).data];
      const color = pixel();
      if (color[3] !== 255) throw new Error("Bubble screenshot must include its painted background");
      ctx.fillRect(x, y, 1, 1); // Composite even translucent ink on this part of the bubble.
      const a = luminance(color) + 0.05;
      const b = luminance(pixel()) + 0.05;
      return { position, color, ratio: Math.max(a, b) / Math.min(a, b) };
    });
    return { background: getComputedStyle(el).backgroundImage, samples };
  }, png.toString("base64"));
  assert.match(background, /^linear-gradient\(/, theme);
  assert.notDeepEqual(samples[0].color, samples.at(-1).color, `${theme}: gradient must vary across the bubble`);
  for (const { position, ratio } of samples) {
    assert.ok(ratio >= 4.5, `${theme}: bubble text contrast at ${position * 100}% is ${ratio.toFixed(2)}:1`);
  }
}

export async function checkChatAppearance(page) {
  await page.setViewportSize({ width: 2560, height: 1100 });
  const textarea = page.locator(".chat-input-textarea");
  const { openSettings, closeSettings, width, fontSize, font } = appearanceControls(page);
  const fittedHeight = async (shrinkBelow = null) => {
    // ResizeObserver refits width changes. A stale, too-tall box also fits the draft.
    await page.waitForFunction((shrinkBelow) => {
      const input = document.querySelector(".chat-input-textarea");
      if (!input || (shrinkBelow !== null && input.clientHeight >= shrinkBelow)) return false;
      const cap = parseFloat(getComputedStyle(input).maxHeight);
      return input.scrollHeight <= input.clientHeight + 1 || input.clientHeight >= cap - 1;
    }, shrinkBelow);
    return textarea.evaluate((el) => el.clientHeight);
  };

  const bubble = page.locator(".chat-user-bubble");
  const desktopShare = await bubbleWidthShare(bubble);
  // A view transition can still be painting the previous palette after the DOM switches.
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const name of ["Light", "Dark", "Mist", "Pine", "System"]) {
    await openSettings();
    await page.getByRole("radio", { name, exact: true }).locator("..").click();
    await closeSettings();
    if (name === "System") break;
    const theme = name.toLowerCase();
    await page.locator(`html[data-theme="${theme}"]:not(.theme-switching)`).waitFor();
    if (theme === "light" || theme === "dark") {
      await checkBubbleContrast(bubble, theme);
    } else {
      const fill = await bubble.evaluate((el) => {
        const probe = document.createElement("span");
        probe.style.backgroundColor = "var(--user-bg)";
        document.body.append(probe);
        const expected = getComputedStyle(probe).backgroundColor;
        probe.remove();
        const style = getComputedStyle(el);
        return { expected, color: style.backgroundColor, image: style.backgroundImage };
      });
      assert.equal(fill.image, "none", `${theme} keeps its own solid bubble`);
      assert.equal(fill.color, fill.expected, `${theme} bubble uses its palette's --user-bg`);
    }
  }
  await page.emulateMedia({ reducedMotion: null });

  await openSettings();
  assert.equal(await width.inputValue(), "820");
  assert.equal(await fontSize.inputValue(), "14");
  await width.press("End");
  await closeSettings();
  const draft = "Existing drafts resize when the available width or the reading font changes. ".repeat(6);
  await textarea.fill(draft);
  const wideHeight = await fittedHeight();
  await openSettings();
  await width.press("Home");
  await closeSettings();
  const narrowHeight = await fittedHeight();
  assert.ok(narrowHeight > wideHeight, "Narrowing must grow the draft without another keystroke");

  await openSettings();
  await fontSize.press("End");
  await closeSettings();
  assert.ok(await fittedHeight() > narrowHeight, "Increasing the font must grow the draft");
  await openSettings();
  await width.press("End");
  await fontSize.press("Home");
  for (let i = 12; i < 18; i++) await fontSize.press("ArrowRight");
  await closeSettings();
  assert.equal(await textarea.inputValue(), draft);
  assert.ok(await fittedHeight(narrowHeight) < narrowHeight, "Widening must shrink the existing draft");
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator(".markdown-code-block pre").waitFor();
  assert.equal(await font(textarea), "18px");
  assert.equal(await font(page.locator(".markdown-user-message")), "18px");
  assert.equal(await font(page.locator(".markdown-code-block pre")), "16.5px");

  await openSettings();
  assert.equal(await width.inputValue(), "2000");
  assert.equal(await fontSize.inputValue(), "18");
  await checkChatAppearanceReset(page);
  await checkFontPreferences(page);
  for (const viewport of [{ width: 1280, height: 600 }, { width: 320, height: 568 }]) {
    await page.setViewportSize(viewport);
    await page.locator(".settings-general").evaluate((el) => { el.scrollTop = el.scrollHeight; });
    assert.equal(await page.locator(".settings-language-options button:last-child").evaluate((el) => {
      const rect = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
    }), true, "Every language option must remain reachable in a short settings panel");
  }
  await fontSize.press("Home");
  await closeSettings();
  assert.equal(await font(textarea), "16px", "Mobile inputs retain the focus-zoom minimum");
  assert.ok(await bubbleWidthShare(bubble) > desktopShare, "Phone bubbles should use more of the available row");
  await textarea.fill("A mobile draft wraps and resizes within the available space.");
  await fittedHeight();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  console.log("PASS: chat appearance persistence, typography, draft resizing, and short settings panels");
}
