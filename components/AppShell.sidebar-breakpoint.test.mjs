import assert from "node:assert/strict";
import test from "node:test";
import { sidebarOpenForBreakpoint, toggleSidebar } from "../lib/sidebar-breakpoint.ts";

import { sidebarSearchQuery } from "../lib/sidebar-open.ts";

/** One page, as the breakpoint resolves and the reader uses the hamburger. */
function page(collapsed = false) {
  let state = {
    isMobile: false,
    sidebarOpen: !collapsed,
    desktopSidebarOpen: !collapsed,
  };
  return {
    get state() { return state; },
    resize: (mobile) => {
      state = { ...state, isMobile: mobile, sidebarOpen: sidebarOpenForBreakpoint(mobile, state.desktopSidebarOpen) };
    },
    toggle: () => { state = toggleSidebar(state); },
  };
}

test("closing a mobile drawer restores the previously open desktop sidebar", () => {
  const shell = page();
  shell.resize(true);
  assert.equal(shell.state.sidebarOpen, false);
  shell.toggle();
  assert.equal(shell.state.sidebarOpen, true);
  shell.toggle();
  assert.equal(shell.state.sidebarOpen, false);
  shell.resize(false);
  assert.equal(shell.state.sidebarOpen, true);
});

test("opening a mobile drawer does not reopen an explicitly collapsed desktop sidebar", () => {
  const shell = page();
  shell.toggle();
  assert.equal(shell.state.sidebarOpen, false);
  shell.resize(true);
  shell.toggle();
  shell.resize(false);
  assert.equal(shell.state.sidebarOpen, false);
  shell.toggle();
  shell.resize(true);
  shell.resize(false);
  assert.equal(shell.state.sidebarOpen, true);
});

test("URL sidebar collapse survives hydration and repeated breakpoint crossings", () => {
  const shell = page(true);
  shell.resize(false);
  assert.equal(shell.state.sidebarOpen, false);
  shell.resize(true);
  shell.toggle();
  shell.resize(false);
  assert.equal(shell.state.sidebarOpen, false);
  shell.resize(true);
  shell.resize(false);
  assert.equal(shell.state.sidebarOpen, false);
});

test("a drawer action never writes the desktop preference", () => {
  const shell = page();
  shell.resize(true);
  shell.toggle();
  shell.toggle();
  assert.equal(shell.state.desktopSidebarOpen, true, "the drawer's own state is not remembered as the desktop's");
  shell.resize(false);
  assert.equal(shell.state.sidebarOpen, true);
});

// The address is this tab's memory of the choice (no store, nothing to restore
// after paint): a reload reads it in getInitialNavigation(), and another tab
// has its own address.
test("the query says whether this tab's sidebar is closed, and nothing else", () => {
  // Open: the parameter is not there, which a fresh tab and a reload both read as open.
  assert.equal(sidebarSearchQuery("", true), null, "already open: nothing to replace");
  assert.equal(sidebarSearchQuery("sidebar=collapsed", true), "", "the parameter goes");
  assert.equal(sidebarSearchQuery("sidebar=open", true), null, "any value but collapsed reads as open");
  // Closed.
  assert.equal(sidebarSearchQuery("", false), "sidebar=collapsed");
  assert.equal(sidebarSearchQuery("sidebar=open", false), "sidebar=collapsed", "an open link toggled closed");
  assert.equal(sidebarSearchQuery("sidebar=collapsed", false), null, "already closed: nothing to replace");
  // The rest of the address is kept: a session, a folder, both.
  assert.equal(sidebarSearchQuery("session=abc", false), "session=abc&sidebar=collapsed");
  assert.equal(sidebarSearchQuery("session=abc&sidebar=collapsed", true), "session=abc");
  assert.equal(sidebarSearchQuery("cwd=%2Ftmp%2Fx", false), "cwd=%2Ftmp%2Fx&sidebar=collapsed");
  // A round trip: what a reload would read back. The second call returning null is
  // also what makes AppShell’s effect settle: it replaces once, then finds the
  // query consistent and stops.
  const closed = sidebarSearchQuery("session=abc", false);
  assert.equal(new URLSearchParams(closed).get("sidebar"), "collapsed");
  assert.equal(new URLSearchParams(sidebarSearchQuery(closed, true)).get("sidebar"), null);
});
