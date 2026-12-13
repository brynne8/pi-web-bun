const suites = ["transcript", "interactions", "settings", "navigation"];
const viewports = {
  desktop: { width: 1280, height: 800 },
  mobile: { width: 390, height: 844 },
};

export function e2eMatrix() {
  return {
    include: [
      ...Object.keys(viewports).flatMap((viewport) =>
        suites.filter((suite) => suite !== "navigation").map((suite) => ({ suite, viewport }))),
      { suite: "navigation", viewport: "all" },
    ],
  };
}

export function selectE2ePlan({ suite = "all", viewport = "all" } = {}) {
  if (suite !== "all" && !suites.includes(suite)) throw new Error(`Unknown E2E_SUITE: ${suite}`);
  if (viewport !== "all" && !Object.hasOwn(viewports, viewport)) {
    throw new Error(`Unknown E2E_VIEWPORT: ${viewport}`);
  }
  if (suite === "navigation" && viewport !== "all") {
    throw new Error("The navigation suite owns both viewports; E2E_VIEWPORT must be all");
  }
  return {
    suites: new Set(suite === "all" ? suites : [suite]),
    viewports: suite === "navigation" ? []
      : viewport === "all" ? Object.values(viewports) : [viewports[viewport]],
  };
}
