const suites = ["core", "transcript", "interactions", "settings", "sessions", "projects"];
const navigationSuites = new Set(["sessions", "projects"]);
const viewports = {
  desktop: { width: 1280, height: 800 },
  mobile: { width: 390, height: 844 },
};

export function selectE2ePlan({ suite = "core", viewport = "all" } = {}) {
  const selected = suite === "all" ? suites : suite.split(",");
  if (selected.some((name) => !suites.includes(name)) || new Set(selected).size !== selected.length) {
    throw new Error(`Unknown or repeated E2E_SUITE: ${suite}`);
  }
  if (viewport !== "all" && !Object.hasOwn(viewports, viewport)) {
    throw new Error(`Unknown E2E_VIEWPORT: ${viewport}`);
  }
  if (selected.some((name) => navigationSuites.has(name)) && suite !== "all" && viewport !== "all") {
    throw new Error("Navigation suites own both viewports; E2E_VIEWPORT must be all");
  }
  return {
    suites: new Set(selected),
    viewports: selected.every((name) => navigationSuites.has(name)) ? []
      : viewport === "all" ? Object.values(viewports) : [viewports[viewport]],
  };
}
