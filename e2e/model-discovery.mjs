import assert from "node:assert/strict";

// The UI must preserve omitted protocols so discovery can resolve them through
// pi's catalogue. These routes isolate the panel from credentials and upstreams.
//
// Register before opening Models, which reads the configuration on mount.
// Routing disables the page's HTTP cache, so unrelated checks must not carry
// these fixtures while navigating between sessions.

const AUTH_ROUTE = "**/api/auth/providers";
const ENABLED_ROUTE = "**/api/models/enabled*";
const CONFIG_ROUTE = "**/api/models-config";
const DISCOVERY_ROUTE = "**/api/models-config/discover";

async function installModelDiscoveryStub(page) {
  const config = { providers: {
    anthropic: { models: [{ id: "claude-existing" }] },
    relay: { baseUrl: "https://example.invalid/v1", api: "openai-responses", models: [{ id: "relay-existing", name: "Relay Existing" }] },
  } };
  const stub = { discoveries: [], saved: undefined };
  // Runtime names arrive independently of models.json; Save also resyncs enabledModels.
  await page.route(AUTH_ROUTE, (route) => route.fulfill({ json: {
    oauthProviders: [], apiKeyProviders: [], providerNames: { anthropic: "Anthropic" },
  } }));
  await page.route(ENABLED_ROUTE, (route) => route.fulfill({ json: {
    allEnabled: true, patterns: null, stalePatterns: [], enabledTotal: 2, availableTotal: 2,
    scope: "global", settingsPath: "models-fixture/settings.json", editable: true, providers: [],
  } }));
  await page.route(CONFIG_ROUTE, (route) => {
    if (route.request().method() === "PUT") {
      stub.saved = route.request().postDataJSON();
      return route.fulfill({ json: { success: true } });
    }
    return route.fulfill({ json: config });
  });
  await page.route(DISCOVERY_ROUTE, (route) => {
    stub.discoveries.push(route.request().postDataJSON());
    return route.fulfill({ json: {
      models: [{ id: "discovered-fixture" }], endpoint: "https://example.invalid/v1/models",
    } });
  });
  return stub;
}

export async function checkModelDiscovery(page) {
  const stub = await installModelDiscoveryStub(page);
  const discoveries = stub.discoveries;
  try {
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const settings = page.getByRole("dialog", { name: "Settings", exact: true });
    await settings.getByRole("button", { name: "Models", exact: true }).click();
    const modelRows = settings.locator(".models-sidebar-indented-item");
    // A provider lists its models once it is opened; until then its row ends with their count.
    await settings.locator(".config-sidebar-item").filter({ hasText: /^relay1?$/ }).click();
    await modelRows.filter({ hasText: /^Relay Existing$/ }).waitFor(); // a model is listed by its models.json name
    await settings.locator(".config-sidebar-item").filter({ hasText: /^Anthropic1?$/ }).click();
    await modelRows.filter({ hasText: /^claude-existing$/ }).waitFor(); // one without a name by its id
    const api = settings.locator(".config-field-label").filter({ hasText: /^API$/ }).locator("..").locator("select");
    assert.equal(await api.inputValue(), "", "A missing protocol stays unspecified in the editor");
    const discover = async () => {
      await settings.getByRole("button", { name: "Import models…", exact: true }).click();
      await settings.getByText("discovered-fixture", { exact: true }).waitFor();
    };
    await discover();
    assert.equal(discoveries[0].providerName, "anthropic");
    assert.equal(discoveries[0].provider.api, undefined, "Discovery must reach the catalog protocol fallback");
    assert.equal(discoveries[0].provider.baseUrl, undefined);

    await settings.locator(".config-sidebar-item").filter({ hasText: /^relay$/ }).click();
    assert.equal(await api.inputValue(), "openai-responses");
    await discover();
    assert.equal(discoveries[1].provider.api, "openai-responses", "Explicit protocols must stay authoritative");
    assert.equal(discoveries[1].provider.baseUrl, "https://example.invalid/v1");

    const resync = page.waitForResponse((reply) => reply.url().endsWith("/api/models/enabled") && reply.request().method() === "PUT");
    await settings.getByRole("button", { name: "Save", exact: true }).click();
    await resync;
    assert.equal(stub.saved.providers.anthropic.api, undefined, "Visiting a provider must not persist a guessed protocol");
    // The draft keeps it (components/ModelsConfig.test.mjs) and discovery sends it (above); that
    // the PUT body still carries it is this check's own wiring claim and has no other test.
    assert.equal(stub.saved.providers.relay.api, "openai-responses");
    await settings.getByRole("button", { name: "Close", exact: true }).click();
    await settings.waitFor({ state: "detached" });
    console.log("PASS: discovery preserves catalog protocols and explicit overrides without changing them on Save");
  } finally {
    await page.unroute(AUTH_ROUTE);
    await page.unroute(ENABLED_ROUTE);
    await page.unroute(CONFIG_ROUTE);
    await page.unroute(DISCOVERY_ROUTE);
  }
}
