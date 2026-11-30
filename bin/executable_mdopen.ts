#!/usr/bin/env -S mise exec node@24 -- node

// Pinned through mise so a project's Node version can't override it; Node 24
// runs this file directly via type stripping. Dependencies are loaded by the
// generated page, so this script only uses the Node standard library.

import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";

const HELP = `Usage: mdopen.ts [--no-open] <markdown-file>

Render a markdown file to a temporary HTML file and open it in the browser.
Markdown is rendered client-side with micromark (GFM), and Mermaid code fences
with Pele. Without network access the page shows the markdown source.
Task checkboxes are interactive; changes are not saved to the markdown file.

Options:
  --no-open   Generate the HTML file but do not open it
  -h, --help  Show this help
`;

async function main() {
  const args = process.argv.slice(2);
  const noOpenIndex = args.indexOf("--no-open");
  const noOpen = noOpenIndex !== -1;

  if (noOpen) {
    args.splice(noOpenIndex, 1);
  }

  if (args.includes("-h") || args.includes("--help")) {
    console.log(HELP.trimEnd());
    return;
  }

  const inputPath = args[0];
  if (!inputPath || args.length !== 1) {
    console.error(HELP.trimEnd());
    process.exit(1);
  }

  const absolutePath = await realpath(inputPath).catch(() => {
    console.error(`File not found: ${inputPath}`);
    process.exit(1);
  });

  const markdown = await readFile(absolutePath, "utf8").catch(
    (error: unknown) => {
      console.error(`Could not read ${absolutePath}`);
      if (error instanceof Error) {
        console.error(error.message);
      }
      process.exit(1);
    },
  );

  const title = basename(absolutePath);
  const html = buildDocument({ title, sourcePath: absolutePath, markdown });

  const outputPath = join(
    tmpdir(),
    `mdopen-${safeStem(title)}-${randomBytes(4).toString("hex")}.html`,
  );
  await writeFile(outputPath, html, { flag: "wx", mode: 0o600 });
  console.log(outputPath);

  if (!noOpen) {
    await promisify(execFile)("open", [outputPath]).catch(
      (error: unknown) => {
        const stderr = typeof error === "object" && error !== null &&
            "stderr" in error && typeof error.stderr === "string"
          ? error.stderr.trim()
          : "";
        console.error(stderr || "Failed to open browser");
        const code = typeof error === "object" && error !== null &&
            "code" in error && typeof error.code === "number"
          ? error.code
          : 1;
        process.exit(code);
      },
    );
  }
}

function buildDocument(
  { title, sourcePath, markdown }: {
    title: string;
    sourcePath: string;
    markdown: string;
  },
): string {
  const scriptSourcePath = JSON.stringify(sourcePath);

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="color-scheme" content="light">
    <title>${escapeHtml(title)}</title>
    <style>
      :root {
        color-scheme: light;
        --bg: #ffffff;
        --fg: #1f2328;
        --muted: #59636e;
        --border: #d0d7de;
        --code-bg: #f6f8fa;
        --link: #0969da;
      }

      * {
        box-sizing: border-box;
      }

      body {
        margin: 0;
        padding: 2rem;
        font: 16px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        color: var(--fg);
        background: var(--bg);
      }

      main {
        max-width: 56rem;
        margin: 0 auto 4rem;
      }

      a {
        color: var(--link);
      }

      img {
        max-width: 100%;
        height: auto;
      }

      pre,
      code {
        font-family: ui-monospace, SFMono-Regular, SFMono-Regular, Menlo, Consolas, monospace;
      }

      code {
        padding: 0.15em 0.3em;
        border-radius: 0.25rem;
        background: var(--code-bg);
      }

      pre {
        overflow-x: auto;
        padding: 1rem;
        border: 1px solid var(--border);
        border-radius: 0.5rem;
        background: var(--code-bg);
      }

      pre code {
        padding: 0;
        background: transparent;
      }

      blockquote {
        margin: 0;
        padding-left: 1rem;
        border-left: 0.25rem solid var(--border);
        color: var(--muted);
      }

      table {
        border-collapse: collapse;
        width: 100%;
      }

      th,
      td {
        padding: 0.5rem 0.75rem;
        border: 1px solid var(--border);
        text-align: left;
      }

      hr {
        border: 0;
        border-top: 1px solid var(--border);
        margin: 2rem 0;
      }

      .render-error {
        margin-bottom: 1rem;
        color: #d1242f;
      }

      #markdown-source {
        white-space: pre-wrap;
      }

      .source-path {
        margin-bottom: 2rem;
        color: var(--muted);
        font-size: 0.95rem;
      }

      .mermaid {
        overflow-x: auto;
        margin: 1.5rem 0;
        --pele-bg: var(--bg);
        --pele-fg: var(--fg);
        --pele-muted: var(--muted);
        --pele-line: var(--fg);
        --pele-surface: var(--code-bg);
        --pele-border: var(--border);
        --pele-accent: var(--link);
        --pele-error: #d1242f;
      }
    </style>
  </head>
  <body>
    <main>
      <div class="source-path">${escapeHtml(sourcePath)}</div>
      <div id="content"><pre id="markdown-source">${
    escapeHtml(markdown)
  }</pre></div>
    </main>
    <script type="module">
      const sourcePath = ${scriptSourcePath};
      const sourceUrl = new URL(sourcePath, "file://");
      const content = document.getElementById("content");

      let modules;
      try {
        modules = await Promise.all([
          import("https://cdn.jsdelivr.net/npm/micromark@4.0.2/+esm"),
          import("https://cdn.jsdelivr.net/npm/micromark-extension-gfm@3.0.0/+esm"),
          import("https://cdn.jsdelivr.net/npm/pele@1.6.0/dist/pele.js"),
        ]);
      } catch (error) {
        console.error(error);
        const notice = document.createElement("p");
        notice.className = "render-error";
        notice.textContent = "Could not load the markdown renderer; showing the source.";
        content.prepend(notice);
      }

      if (modules) {
        const [{ micromark }, { gfm, gfmHtml }, { mount }] = modules;
        const markdown = document.getElementById("markdown-source").textContent;
        content.innerHTML = micromark(markdown, {
          extensions: [gfm()],
          htmlExtensions: [gfmHtml(), {
            enter: {
              // Same as the default, minus disabled: checkboxes stay clickable.
              taskListCheck() {
                this.tag('<input type="checkbox" ');
              },
            },
          }],
        });

        for (const code of content.querySelectorAll("pre > code.language-mermaid")) {
          const element = document.createElement("div");
          element.className = "mermaid";
          element.textContent = code.textContent.replace(/\\n$/, "");
          code.parentElement.replaceWith(element);
        }

        for (const image of content.querySelectorAll("img[src]")) {
          const src = image.getAttribute("src");
          if (!src || src.startsWith("#") || /^[a-zA-Z][a-zA-Z\\d+.-]*:/.test(src)) {
            continue;
          }
          image.src = new URL(src, sourceUrl).href;
        }

        for (const link of content.querySelectorAll("a[href]")) {
          const href = link.getAttribute("href");
          if (!href || href.startsWith("#") || /^[a-zA-Z][a-zA-Z\\d+.-]*:/.test(href)) {
            continue;
          }
          link.href = new URL(href, sourceUrl).href;
        }

        for (const element of content.querySelectorAll(".mermaid")) {
          mount(element, element.textContent, { onError: console.error });
        }
      }
    </script>
  </body>
</html>`;
}

function safeStem(fileName: string): string {
  return fileName.replace(/\.[^.]+$/, "").replace(/[^a-zA-Z0-9_-]+/g, "-") ||
    "note";
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

await main();
