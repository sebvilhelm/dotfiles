// Run with: mise exec node@24 -- node --test tests/mdopen.test.ts
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const script = fileURLToPath(
  new URL("../bin/executable_mdopen.ts", import.meta.url),
);

test("mdopen serves only files under its launch directory", async (t) => {
  const temp = await realpath(await mkdtemp(join(tmpdir(), "mdopen-test-")));
  t.after(() => rm(temp, { recursive: true, force: true }));

  const cwd = join(temp, "project");
  const outside = join(temp, "project-other"); // Shared prefix is not containment.
  const docs = join(cwd, "docs");
  const escapeIndex = join(cwd, "escape-index");
  const secret = join(outside, "private.md");
  const directories = [docs, escapeIndex, outside];
  await Promise.all(
    directories.map((path) => mkdir(path, { recursive: true })),
  );
  await Promise.all([
    writeFile(secret, "private fixture"),
    writeFile(join(cwd, "notes.md"), "# Local notes"),
    writeFile(join(cwd, "asset.txt"), "local asset"),
    writeFile(join(docs, "README.md"), "# Local docs"),
    symlink(secret, join(cwd, "escape.md")),
    symlink(outside, join(cwd, "escape-dir")),
    symlink(secret, join(escapeIndex, "README.md")),
    symlink(join(cwd, "notes.md"), join(cwd, "local-link.md")),
  ]);

  for (const input of [secret, "../project-other/private.md", "escape.md"]) {
    const result = spawnSync(process.execPath, [script, "--no-open", input], {
      cwd,
      encoding: "utf8",
      timeout: 3000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 1, input);
    assert.match(result.stderr, /outside the working directory/);
    assert.equal(result.stdout, "");
  }

  const child = spawn(
    process.execPath,
    [script, "--no-open", "docs/README.md"],
    {
      cwd,
      stdio: ["ignore", "pipe", "inherit"],
    },
  );
  const exited = once(child, "close");
  try {
    const lines = createInterface({ input: child.stdout });
    const [line] = await once(lines, "line", {
      signal: AbortSignal.timeout(3000),
    });
    lines.close();
    assert.equal(typeof line, "string");
    const preview = new URL(line);
    const base = preview.origin + "/" + preview.pathname.split("/")[1];
    const request = (path: string, query = "", method = "GET") =>
      fetch(base + pathToFileURL(path).pathname + query, {
        method,
        redirect: "manual",
        signal: AbortSignal.timeout(3000),
      });

    const markdown = await fetch(preview, {
      signal: AbortSignal.timeout(3000),
    });
    assert.equal(markdown.status, 200);
    assert.match(await markdown.text(), /# Local docs/);
    for (const name of ["notes.md", "local-link.md"]) {
      const raw = await request(join(cwd, name), "?raw");
      assert.equal(raw.status, 200);
      assert.equal(await raw.text(), "# Local notes");
    }
    const asset = await request(join(cwd, "asset.txt"));
    assert.equal(asset.status, 200);
    assert.equal(await asset.text(), "local asset");

    const index = await request(docs);
    assert.equal(index.status, 302);
    assert.equal(index.headers.get("location"), preview.pathname);

    const events = await request(join(docs, "README.md"), "?events");
    assert.equal(events.status, 200);
    assert.equal(events.headers.get("content-type"), "text/event-stream");
    await events.body?.cancel();

    const escapingPaths = [
      secret,
      join(cwd, "escape.md"),
      join(cwd, "escape-dir", "private.md"),
    ];
    for (const denied of escapingPaths) {
      for (const query of ["", "?raw", "?events"]) {
        const response = await request(denied, query);
        assert.equal(response.status, 404, `${denied}${query}`);
        await response.body?.cancel();
      }
      assert.equal((await request(denied, "", "HEAD")).status, 404);
    }
    const deniedIndex = await request(escapeIndex);
    assert.equal(deniedIndex.status, 404);
    await deniedIndex.body?.cancel();
  } finally {
    child.kill();
    await exited;
  }
});
