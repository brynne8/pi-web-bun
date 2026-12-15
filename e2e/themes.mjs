// Run against an existing dev server: npm run test:e2e:themes
// (E2E_BASE_URL overrides the default http://127.0.0.1:30141)
import assert from "node:assert/strict";
import { launchBrowser, newTestContext, noteBrowserError } from "./browser.mjs";
import { DARK_THEMES, THEME_OPTIONS } from "../lib/theme.ts";
import { enLocale } from "../lib/i18n/messages/en.ts";

const base = process.env.E2E_BASE_URL || "http://127.0.0.1:30141";
const themes = THEME_OPTIONS.map(({ id }) => id);
const labels = THEME_OPTIONS.map(({ label }) => enLocale.messages[label]);
const refreshTheme = new Map([[1440, "contrast-dark"], [390, "mist"], [320, "pine"]]);
const browser = await launchBrowser();

function contrast(a, b) {
  const luminance = (rgb) => {
    const [red, green, blue] = rgb.map((part) => {
      const value = part / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return red * 0.2126 + green * 0.7152 + blue * 0.0722;
  };
  const values = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (values[0] + 0.05) / (values[1] + 0.05);
}

const lowContrast = new Set();
const SURFACES = ["bg", "bg-panel", "bg-hover", "bg-selected", "user-bg", "assistant-bg", "tool-bg"];
// Two floors, because there are two kinds of text. Body copy and the accent that carries links
// hold WCAG AA's 4.5. `--text-muted` and `--text-dim` are the de-emphasised tier — a timestamp,
// a directory name, a metadata line — drawn to read as present but not as the message, so they
// hold 3.0, the floor WCAG sets for large text and for a UI mark. This is the promise the
// palettes are built to; it is not AA for small text, which is why it is written down here.
const CONTRAST_FLOORS = { text: 4.5, accent: 4.5, "text-muted": 3, "text-dim": 3 };

async function checkPalette(page, theme) {
  const colors = await page.locator("html").evaluate((root, keys) => {
    const style = getComputedStyle(root);
    // Let WebKit resolve CSS colours and composite translucent hover fills on the page.
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext("2d");
    const paint = key => {
      const color = style.getPropertyValue(`--${key}`).trim();
      if (!CSS.supports("color", color)) throw new Error(`Invalid --${key}: ${color}`);
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
    };
    return Object.fromEntries(keys.map(key => {
      ctx.clearRect(0, 0, 1, 1);
      paint("bg");
      paint(key);
      const [r, g, b, alpha] = ctx.getImageData(0, 0, 1, 1).data;
      if (alpha !== 255) throw new Error(`No opaque surface under --${key}`);
      return [key, [r, g, b]];
    }));
  }, [...SURFACES, ...Object.keys(CONTRAST_FLOORS), "accent-hover", "accent-contrast"]);
  // Collected, not asserted one pair at a time: a manual run has to say where the whole
  // palette stands, not stop at the first pair that misses its floor.
  for (const [foreground, floor] of Object.entries(CONTRAST_FLOORS)) {
    for (const background of SURFACES) {
      const ratio = contrast(colors[foreground], colors[background]);
      if (ratio < floor) lowContrast.add(`${theme}: ${foreground} on ${background} is ${ratio.toFixed(2)}, under ${floor}`);
    }
  }
  for (const background of ["accent", "accent-hover"]) {
    const ratio = contrast(colors["accent-contrast"], colors[background]);
    if (ratio < CONTRAST_FLOORS.text) lowContrast.add(`${theme}: button text on ${background} is ${ratio.toFixed(2)}, under ${CONTRAST_FLOORS.text}`);
  }
}

try {
  for (const [width, representative] of refreshTheme) {
    const context = await newTestContext(browser, { viewport: { width, height: 900 }, locale: "en-US", colorScheme: "light", reducedMotion: "reduce" });
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    const errors = [];
    page.on("pageerror", (error) => noteBrowserError(errors, error.message));
    // Keep the check independent of the user's session catalogue.
    await page.route(/\/api\/sessions(?:\?.*)?$/, (route) => route.fulfill({ json: { sessions: [] } }));
    await page.goto(base);
    await page.getByText("No sessions found", { exact: true }).waitFor({ state: "attached" });
    // The dialog mounts after the click answers, so a count taken next measures its absence, and
    // a phone opens it on its section list rather than on a section. The pair is located by
    // class, not by a label: both are translated, and this runs in three languages.
    const openSettings = async (settingsLabel = "Settings", sidebarLabel = "Show sidebar") => {
      const sidebar = page.getByRole("button", { name: sidebarLabel, exact: true });
      if (width <= 640) await sidebar.waitFor();
      if (await sidebar.isVisible()) await sidebar.click();
      await page.getByRole("button", { name: settingsLabel, exact: true }).click();
      const dialog = page.getByRole("dialog");
      await dialog.waitFor({ state: "visible" });
      // General carries both the appearance group and the language list. A phone opens Settings on
      // its own section list, with the desktop tab list present but hidden, and mounts a section's
      // pane only once it is entered; General is the first entry in both lists, in every language.
      const general = page.locator(".settings-theme-options");
      if (!(await general.isVisible())) {
        const home = page.locator(".settings-phone-home button");
        if (await home.first().isVisible()) await home.first().click();
        else await page.locator(".settings-section-tabs .settings-section-tab").first().click();
      }
      await general.waitFor({ state: "visible" });
    };
    const expectTheme = async (theme) => {
      await page.waitForFunction((value) => document.documentElement.dataset.theme === value, theme);
      assert.equal(await page.locator("html").evaluate((root) => root.classList.contains("dark")), DARK_THEMES.includes(theme));
      assert.equal(await page.locator("html").evaluate((root) => getComputedStyle(root).colorScheme), DARK_THEMES.includes(theme) ? "dark" : "light");
    };
    await openSettings();
    assert.equal(await page.locator(".settings-theme-option .settings-theme-swatch").count(), themes.length,
      "Each theme option draws a swatch of its own palette");
    // Every swatch is visible together. Switch through all palettes on desktop only.
    for (const [index, theme] of themes.entries()) {
      if (width !== 1440 && theme !== representative) continue;
      const radio = page.getByRole("radio", { name: labels[index], exact: true });
      await radio.locator("..").click();
      await expectTheme(theme === "auto" ? "light" : theme);
      assert.equal(await radio.isChecked(), true);
      assert.equal(await page.getByRole("radiogroup", { name: "Appearance" }).getByRole("radio", { checked: true }).count(), 1, "Exactly one theme is selected");
      // An absent key is the default, and choosing the default again writes nothing, so the
      // stored preference is read as the app reads it: `null` means System.
      assert.equal(await page.evaluate(() => localStorage.getItem("pi-theme") ?? "auto"), theme);
      // System resolves to Light here, not a separate palette.
      if (width === 1440 && theme !== "auto") await checkPalette(page, theme);
      if (theme !== representative) continue;
      assert.equal(await page.locator(".settings-theme-options").evaluate((group) => {
        const box = group.getBoundingClientRect();
        return [...group.querySelectorAll(".settings-theme-name")].every((name) => {
          const fill = name.parentElement;
          return name.scrollWidth <= name.clientWidth && name.scrollHeight <= name.clientHeight && fill.getBoundingClientRect().right <= box.right && getComputedStyle(fill).backgroundColor !== "rgba(0, 0, 0, 0)";
        }) && box.right <= document.documentElement.clientWidth;
      }), true, `Theme names must fit their swatches at ${width}px`);
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.getByText("No sessions found", { exact: true }).waitFor({ state: "attached" });
      await expectTheme(theme);
      await openSettings();
      await expectTheme(theme); // Opening the panel must not switch themes.
      assert.equal(await radio.isChecked(), true, "Selection must survive refresh");
    }
    await page.getByRole("radio", { name: "System", exact: true }).locator("..").click();
    await page.emulateMedia({ colorScheme: "dark" });
    await expectTheme("dark");
    await page.getByRole("radio", { name: "Pine", exact: true }).locator("..").click();
    await page.emulateMedia({ colorScheme: "light" });
    await expectTheme("pine");
    const rose = page.getByRole("radio", { name: "Rose", exact: true });
    await rose.focus();
    await rose.press("ArrowRight");
    await expectTheme("dark");
    assert.equal(await page.getByRole("radio", { name: "Dark", exact: true }).isChecked(), true);
    await page.keyboard.press("Escape");
    await page.reload();
    await expectTheme("dark");
    await page.getByText("No sessions found", { exact: true }).waitFor({ state: "attached" });
    if (width === 1440) {
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await openSettings();
      await page.getByRole("radio", { name: "Dark", exact: true }).locator("..").click();
      await page.keyboard.press("Escape");
      await expectTheme("dark");
      // No wait for "no animation is running": the app keeps animations of its own, so that
      // predicate is a 30 s timeout on a page that is working. The reload below starts from a
      // clean paint anyway, which is what the colours are read from.
      await page.reload();
      // What is left of the motion check is that the choice survives a reload with the view
      // transition enabled; that the fork's dark ink is tinted rather than neutral gray is its
      // design layer's business, not this suite's.
      await expectTheme("dark");
    }
    // Language switching on the live selector in Settings. The interface's own labels are
    // listed because they change with the language; a language's name is the same in all
    // of them, so the options are addressed by their own names.
    const byLocale = {
      en: { settings: "Settings", showSidebar: "Show sidebar", empty: "No sessions found" },
      "zh-CN": { settings: "设置", showSidebar: "显示侧边栏", empty: "未找到会话" },
      "zh-TW": { settings: "設定", showSidebar: "顯示側邊欄", empty: "找不到工作階段" },
    };
    let locale = "en";
    for (const [option, next] of [["简体中文", "zh-CN"], ["繁體中文", "zh-TW"], ["English", "en"]]) {
      await openSettings(byLocale[locale].settings, byLocale[locale].showSidebar);
      // An option's accessible name carries its code too ("简体中文 zh-CN"), so match the
      // name a language uses for itself, within the language group.
      const choice = page.locator(".settings-language-options").getByRole("radio", { name: option });
      await choice.click();
      await page.waitForFunction((value) => document.documentElement.lang === value, next);
      assert.equal(await choice.getAttribute("aria-checked"), "true", "the choice is reflected in the interface");
      assert.equal(await page.evaluate(() => localStorage.getItem("pi-locale")), next, "the choice is stored");
      await page.keyboard.press("Escape");
      await page.getByText(byLocale[next].empty, { exact: true }).waitFor({ state: "attached" });
      await page.reload();
      await page.waitForFunction((value) => document.documentElement.lang === value, next);
      await page.getByText(byLocale[next].empty, { exact: true }).waitFor({ state: "attached" });
      locale = next;
    }
    assert.deepEqual(errors, []);
    console.log(`PASS ${width}px: palettes, persistence, system preference, keyboard navigation, language switching`);
    await context.close();
  }
  // Every palette's pairs, named together and once: a manual run has to finish the whole suite and
  // then say where the palette stands, not stop at the first pair that misses.
  const gaps = [...lowContrast];
  console.log(`palette below its floor: ${gaps.join(" | ") || "none"}`);
  assert.deepEqual(gaps, [], "all palette pairs meet their contrast floors");
} finally {
  await browser.close();
}
