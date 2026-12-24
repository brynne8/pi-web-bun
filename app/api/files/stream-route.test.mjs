import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
// vinext serves the app here, so the runtime's own request type comes from it.
import { NextRequest } from "vinext/shims/server";
import { createJiti } from "jiti";

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-stream-")));
process.env.PI_CODING_AGENT_DIR = path.join(root, "agent");
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, moduleCache: false });
const { GET } = await jiti.import("./[...path]/route.ts");
const { allowFileRoot } = await jiti.import("../../../lib/allowed-roots.ts");
allowFileRoot(root);

/** GET ?type=read for a file written into the allowed root, with a range so the reply streams. */
const read = async (name, body) => {
  const file = path.join(root, name);
  fs.writeFileSync(file, body);
  return GET(new NextRequest(`http://localhost/api/files/${name}?type=read`, { headers: { range: "bytes=0-999" } }), {
    params: Promise.resolve({ path: file.replace(/\\/g, "/").split("/").filter(Boolean) }),
  });
}

test("a streamed file names its type, says it is not sniffable, and honours the range", async () => {
  const response = await read("clip.png", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]));
  assert.equal(response.status, 206);
  assert.equal(response.headers.get("content-type"), "image/png");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("content-range"), "bytes 0-5/6");
});

test("a rendered image outside the allowed roots still reads", async () => {
  const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-outside-")));
  try {
    const file = path.join(outside, "preview.png");
    fs.writeFileSync(file, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const response = await GET(new NextRequest(`http://localhost/api/files/outside.png?type=read`), {
      params: Promise.resolve({ path: file.replace(/\\/g, "/").split("/").filter(Boolean) }),
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "image/png");
  } finally {
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test("inline SVG is served with a script-blocking content security policy", async () => {
  // SVG is the only inline preview type a browser executes as a document: a
  // repo-controlled SVG navigated to directly would run script in the Pi Web
  // origin, where it can call any /api route. The defense is the headers, and
  // the file's own bytes go out untouched — an <img> preview ignores them.
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
  const response = await read("mark.svg", svg);
  assert.equal(response.status, 206);
  assert.equal(response.headers.get("content-type"), "image/svg+xml");
  const policy = response.headers.get("content-security-policy");
  assert.ok(policy, "an inline SVG carries a policy");
  assert.match(policy, /default-src 'none'/);
  // `default-src 'none'` is what forbids script; opening a script source here
  // would hand the file its own `<script>` back.
  assert.doesNotMatch(policy, /script-src/);
  assert.match(policy, /base-uri 'none'/);
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  assert.equal(await response.text(), svg);
});
