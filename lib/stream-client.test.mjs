import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { describeStreamClient, streamAddress, streamClientLabel } from "./stream-client.ts";

const UA = {
  macChrome: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36",
  macSafari: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15",
  iphoneSafari: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1",
  iphoneChrome: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/141.0.0.0 Mobile/15E148 Safari/604.1",
  windowsEdge: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36 Edg/141.0.0.0",
  androidChrome: "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36",
  linuxFirefox: "Mozilla/5.0 (X11; Linux x86_64; rv:143.0) Gecko/20100101 Firefox/143.0",
};

test("a user agent becomes a browser and a system, never itself", () => {
  assert.equal(streamClientLabel(UA.macChrome), "Chrome · macOS");
  assert.equal(streamClientLabel(UA.macSafari), "Safari · macOS");
  // iOS browsers say Safari and Mac OS X too.
  assert.equal(streamClientLabel(UA.iphoneSafari), "Safari · iOS");
  assert.equal(streamClientLabel(UA.iphoneChrome), "Chrome · iOS");
  // Edge says Chrome; Android says Linux.
  assert.equal(streamClientLabel(UA.windowsEdge), "Edge · Windows");
  assert.equal(streamClientLabel(UA.androidChrome), "Chrome · Android");
  assert.equal(streamClientLabel(UA.linuxFirefox), "Firefox · Linux");
  assert.equal(streamClientLabel("curl/8.7.1"), null);
  assert.equal(streamClientLabel(null), null);
});

test("the address is the first forwarded entry, IPv4-mapped IPv6 shortened, junk dropped", () => {
  assert.equal(streamAddress("203.0.113.7, 10.0.0.1"), "203.0.113.7");
  assert.equal(streamAddress("::ffff:192.168.1.20"), "192.168.1.20");
  assert.equal(streamAddress("::1"), "::1");
  assert.equal(streamAddress("fe80::1%en0"), "fe80::1%en0");
  assert.equal(streamAddress(" "), null);
  assert.equal(streamAddress(null), null);
  assert.equal(streamAddress("<script>"), null);
  assert.equal(streamAddress("a".repeat(65)), null);
});

test("both from a request's headers", () => {
  const headers = new Headers({ "x-forwarded-for": "::ffff:127.0.0.1", "user-agent": UA.macChrome });
  assert.deepEqual(describeStreamClient(headers), { address: "127.0.0.1", client: "Chrome · macOS" });
  assert.deepEqual(describeStreamClient(new Headers()), { address: null, client: null });
});

// The route's fast path is `getRpcSession(id)?.isAlive()`, so the session a stream needs is the
// registry's own: a wrapper put into `globalThis.__piSessions` drives the real route with no
// AgentSession, and lib/agent-event-stream's registry is what the Debug panel lists of a stream.
// The root from this file, not `process.cwd()`: the route below imports `@/…`, and a run from any
// other directory would resolve those against the wrong tree.
const jiti = createJiti(import.meta.url, { alias: { "@": fileURLToPath(new URL("../", import.meta.url)) }, interopDefault: true });

test("the events route labels each stream with the request's address and browser", async (t) => {
  const sessionId = "stream-client-labels";
  const previousRegistry = globalThis.__piSessions;
  globalThis.__piSessions = new Map([[sessionId, {
    isStreaming: false,
    streamingMessage: null,
    isAlive: () => true,
    onEvent: () => () => {},
  }]]);
  t.after(() => {
    if (previousRegistry === undefined) delete globalThis.__piSessions;
    else globalThis.__piSessions = previousRegistry;
  });

  const { GET } = await jiti.import("../app/api/agent/[id]/events/route.ts");
  const { listAgentEventStreams } = await jiti.import("./agent-event-stream.ts");
  const decoder = new TextDecoder();

  /** Open one stream of this session, let it publish its snapshot, and report the panel's row. */
  const openStream = async (headers) => {
    const abort = new AbortController();
    const response = await GET(
      new Request(`http://localhost/api/agent/${sessionId}/events?holder=page-1`, { headers, signal: abort.signal }),
      { params: Promise.resolve({ id: sessionId }) },
    );
    // Registered before any assertion: a stream left open holds the file's process, whatever the
    // failure that got us here was.
    t.after(() => {
      abort.abort();
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "text/event-stream");
    const reader = response.body.getReader();
    t.after(() => {
      void reader.cancel().catch(() => {});
    });
    const read = async (what) => {
      const { value, done } = await reader.read();
      assert.equal(done, false, `the stream ended before ${what}`);
      return decoder.decode(value);
    };
    assert.equal(await read("the transport opened"), ":\n\n");
    const snapshot = await read("the session published its snapshot");
    assert.match(snapshot, /"type":"connected"/);
    return {
      rows: listAgentEventStreams().filter((row) => row.sessionId === sessionId),
      close: () => reader.cancel(),
    };
  };

  const labelled = await openStream({
    "x-forwarded-for": "203.0.113.7, 10.0.0.1",
    "user-agent": UA.macChrome,
  });
  assert.equal(labelled.rows.length, 1);
  assert.deepEqual(
    labelled.rows.map(({ holder, address, client }) => ({ holder, address, client })),
    [{ holder: "page-1", address: "203.0.113.7", client: "Chrome · macOS" }],
  );
  await labelled.close();

  // A command-line client of the same session is listed without either label: they come from this
  // request's headers, not from the session the stream is attached to.
  const bare = await openStream({ "user-agent": "curl/8.7.1" });
  assert.equal(bare.rows.length, 1, "the closed stream left the list");
  assert.deepEqual(
    bare.rows.map(({ holder, address, client }) => ({ holder, address, client })),
    [{ holder: "page-1", address: null, client: null }],
  );
  await bare.close();
});
