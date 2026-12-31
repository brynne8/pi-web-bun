import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true, tryNative: false, jsx: { runtime: "automatic" } });
const { ModelSelector, filterModelOptions, groupModelOptions, mobileModelParts } = await jiti.import("./ModelSelector.tsx");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");

function render(props) {
  return renderToStaticMarkup(
    createElement(
      I18nProvider,
      null,
      createElement(ModelSelector, {
        onChange() {},
        ...props,
      }),
    ),
  );
}

test("mobile model labels reserve the version or parameter count even when the prefix shrinks", () => {
  assert.deepEqual(mobileModelParts("GPT-5"), { prefix: "GPT-5", suffix: "" });
  assert.deepEqual(mobileModelParts("Claude Sonnet 4.6"), { prefix: "Claude Sonnet ", suffix: "4.6" });
  for (const size of ["30B", "480B"]) {
    const name = `Qwen3-Coder-${size}-A3B-Instruct`;
    assert.deepEqual(mobileModelParts(name), { prefix: "Qwen3…", suffix: size });
    const option = { provider: "qwen", modelId: name, name };
    assert.ok(render({ options: [option], value: option }).includes(name));
  }
});

test("filters model options by model name, id, provider, and provider/id", () => {
  const options = [
    { provider: "anthropic", providerName: "Anthropic", modelId: "claude-opus-5", name: "Claude Opus 5" },
    { provider: "openai", providerName: "OpenAI", modelId: "gpt-6-luna", name: "GPT-6 Luna" },
    { provider: "acme", providerName: "Acme Gateway", modelId: "custom-one", name: "Custom One" },
  ];

  assert.deepEqual(filterModelOptions(options, "opus"), [options[0]]);
  assert.deepEqual(filterModelOptions(options, "gpt-6"), [options[1]]);
  assert.deepEqual(filterModelOptions(options, "acme/custom"), [options[2]]);
  assert.deepEqual(filterModelOptions(options, "gateway"), [options[2]]);
  // Several words narrow one provider's models, in any order.
  assert.deepEqual(filterModelOptions(options, "gateway custom"), [options[2]]);
  assert.deepEqual(filterModelOptions(options, "one  Acme"), [options[2]]);
  assert.deepEqual(filterModelOptions(options, "anthropic gpt"), []);
  assert.deepEqual(filterModelOptions(options, "   "), options);
  assert.deepEqual(filterModelOptions(options, "nonexistent"), []);
});

test("groups models by provider and labels each group with the provider's display name", () => {
  const options = [
    { provider: "aiflashapi", providerName: "AI Flash API", modelId: "one", name: "One" },
    { provider: "aiflashapi", modelId: "two", name: "Two" },
    { provider: "commandcode", modelId: "three", name: "Three" },
  ];

  const groups = groupModelOptions(options);
  assert.deepEqual(groups.map((group) => group.provider), ["aiflashapi", "commandcode"]);
  assert.deepEqual(groups.map((group) => group.providerName), ["AI Flash API", "commandcode"]);
  assert.deepEqual(groups[0].options.map((option) => option.modelId), ["one", "two"]);
});

test("names a current model outside the scope from the loaded full list", () => {
  const html = render({
    options: [{ provider: "anthropic", modelId: "claude-opus-5", name: "Claude Opus 5" }],
    allOptions: [{ provider: "openai", modelId: "gpt-6-luna", name: "GPT-6 Luna" }],
    value: { provider: "openai", modelId: "gpt-6-luna" },
    onShowAll() {},
  });

  assert.match(html, /GPT-6 Luna/);
});
