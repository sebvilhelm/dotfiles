#!/usr/bin/env -S mise exec node@24 -- node

// Pinned through mise so a project's Node version can't override it; Node 24
// runs this file directly via type stripping. Dependencies are loaded by the
// served page, so this script only uses the Node standard library.

import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createReadStream, watch } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  sep,
} from "node:path";
import { promisify } from "node:util";

const HELP = `Usage: mdopen.ts [--no-open] <markdown-file>

Preview a markdown file in the browser through a local server. The page
re-renders when the file changes, and links to other markdown files open their
previews. Preview URLs are relative to the directory mdopen was launched from;
files outside that directory are not served. The server runs in the foreground
until you press Ctrl-C, even if no preview is connected.
Markdown is rendered client-side with micromark (GFM), and Mermaid code fences
with Pele. Without network access the page shows the markdown source.
Task checkboxes are interactive; changes are not saved to the markdown file.

Options:
  --no-open   Print the preview URL but do not open it
  -h, --help  Show this help
`;

const MARKDOWN = /\.(md|markdown)$/i;
const DIRECTORY_INDEXES = ["README.md", "readme.md", "index.md"];
const CONTENT_TYPES: Record<string, string> = {
  ".avif": "image/avif",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
};
const TEXT = new Set([
  ".css",
  ".csv",
  ".go",
  ".html",
  ".js",
  ".json",
  ".log",
  ".markdown",
  ".md",
  ".py",
  ".sh",
  ".toml",
  ".ts",
  ".txt",
  ".yaml",
  ".yml",
]);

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

  const directory = await realpath(process.cwd());
  const absolutePath = await realpath(inputPath).catch(() => {
    console.error(`File not found: ${inputPath}`);
    process.exit(1);
  });
  if (!isWithin(directory, absolutePath)) {
    console.error(`File is outside the working directory: ${inputPath}`);
    process.exit(1);
  }

  const isFile = await stat(absolutePath).then((info) => info.isFile());
  if (!isFile) {
    console.error(`Not a file: ${absolutePath}`);
    process.exit(1);
  }

  const base = await serve(directory).catch((error: unknown) => {
    console.error("Could not start the preview server");
    if (error instanceof Error) {
      console.error(error.message);
    }
    process.exit(1);
  });

  const url = base +
    encodeURLPath(relative(directory, absolutePath).split(sep));
  console.log(url);
  console.error("Press Ctrl-C to stop the preview server.");

  if (!noOpen) {
    await promisify(execFile)("open", [url]).catch(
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

function isWithin(directory: string, filePath: string): boolean {
  const localPath = relative(directory, filePath);
  return !isAbsolute(localPath) && localPath !== ".." &&
    !localPath.startsWith(`..${sep}`);
}

async function resolveServedPath(directory: string, filePath: string) {
  if (!isWithin(directory, filePath)) {
    return undefined;
  }
  const resolved = await realpath(filePath).catch(() => undefined);
  return resolved !== undefined && isWithin(directory, resolved)
    ? resolved
    : undefined;
}

function encodeURLPath(segments: string[]): string {
  return "/" + segments.map(encodeURIComponent).join("/");
}

// Serves files within directory at /<token>/<path relative to directory>.
// Keeping their relative paths lets links and images resolve in the browser.
// Resolves with the base URL once listening.
function serve(directory: string): Promise<string> {
  const root = `/${randomBytes(16).toString("base64url")}`;
  let host = "";

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    // Rejects DNS rebinding; the token keeps other local users and sites out.
    if (req.headers.host !== host) {
      return send(res, 403, "Forbidden");
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      return send(res, 405, "Method not allowed");
    }

    const url = new URL(req.url ?? "/", `http://${host}`);
    if (!url.pathname.startsWith(`${root}/`)) {
      return send(res, 404, "Not found");
    }

    let segments: string[];
    try {
      segments = url.pathname.slice(root.length + 1).split("/")
        .filter(Boolean).map(decodeURIComponent);
    } catch {
      return send(res, 400, "Bad path");
    }
    // Decoding must not turn one URL segment into multiple path components.
    if (
      segments.some((segment) =>
        segment === "." || segment === ".." || segment.includes("/") ||
        segment.includes("\0") ||
        (sep === "\\" && (segment.includes("\\") || segment.includes(":")))
      )
    ) {
      return send(res, 400, "Bad path");
    }

    const filePath = join(directory, ...segments);
    const resolved = await resolveServedPath(directory, filePath);
    if (resolved === undefined) {
      return send(res, 404, "Not found");
    }
    const info = await stat(resolved).catch(() => undefined);
    if (info?.isDirectory()) {
      for (const name of DIRECTORY_INDEXES) {
        const indexPath = join(filePath, name);
        const index = await resolveServedPath(directory, indexPath);
        if (index && await stat(index).then((s) => s.isFile(), () => false)) {
          res.writeHead(302, {
            location: root + encodeURLPath([...segments, name]),
          });
          res.end();
          return;
        }
      }
    }
    if (!info?.isFile()) {
      return send(res, 404, "Not found");
    }

    const isMarkdown = MARKDOWN.test(filePath);

    if (isMarkdown && url.searchParams.has("events")) {
      streamChanges(req, res, resolved);
      return;
    }

    if (isMarkdown && !url.searchParams.has("raw")) {
      const markdown = await readFile(resolved, "utf8");
      const html = buildDocument({
        root,
        sourcePath: segments.join("/"),
        markdown,
      });
      res.writeHead(200, {
        "cache-control": "no-store",
        "content-type": "text/html; charset=utf-8",
      });
      res.end(req.method === "HEAD" ? undefined : html);
      return;
    }

    const extension = extname(filePath).toLowerCase();
    res.writeHead(200, {
      "cache-control": "no-store",
      "content-length": info.size,
      // Static files never run as this origin's scripts.
      "content-security-policy": "sandbox",
      "content-type": CONTENT_TYPES[extension] ??
        (TEXT.has(extension)
          ? "text/plain; charset=utf-8"
          : "application/octet-stream"),
      "x-content-type-options": "nosniff",
    });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    createReadStream(resolved).on("error", () => res.destroy()).pipe(res);
  };

  const server = createServer((req, res) => {
    handle(req, res).catch(() => {
      if (res.headersSent) {
        res.destroy();
      } else {
        send(res, 500, "Internal error");
      }
    });
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      host = `127.0.0.1:${port}`;
      resolve(`http://${host}${root}`);
    });
  });
}

// Sends an event whenever the file changes. Watches the parent directory
// because editors often save by renaming a new file over the old one.
function streamChanges(
  req: IncomingMessage,
  res: ServerResponse,
  filePath: string,
) {
  res.writeHead(200, {
    "cache-control": "no-store",
    "content-type": "text/event-stream",
  });
  res.write(": connected\n\n");

  const name = basename(filePath);
  let debounce: NodeJS.Timeout | undefined;
  const watcher = watch(dirname(filePath), (_event, changed) => {
    if (changed !== null && changed !== name) {
      return;
    }
    clearTimeout(debounce);
    debounce = setTimeout(() => res.write("data: change\n\n"), 100);
  });
  watcher.on("error", () => res.end());

  req.on("close", () => {
    clearTimeout(debounce);
    watcher.close();
  });
}

function send(res: ServerResponse, status: number, message: string) {
  res.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
  res.end(message);
}

function buildDocument(
  { root, sourcePath, markdown }: {
    root: string;
    sourcePath: string;
    markdown: string;
  },
): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="color-scheme" content="light">
    <title>${escapeHtml(basename(sourcePath))}</title>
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
      const root = ${scriptString(root)};
      const content = document.getElementById("content");
      const source = document.getElementById("markdown-source");

      let render = (markdown) => {
        source.textContent = markdown;
      };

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

        render = (markdown) => {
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

          // Relative URLs already resolve. A leading slash means relative
          // to the launch directory, so add the preview token prefix.
          for (const element of content.querySelectorAll("img[src], a[href]")) {
            const attribute = element.tagName === "IMG" ? "src" : "href";
            const value = element.getAttribute(attribute);
            if (value.startsWith("/") && !value.startsWith("//")) {
              element.setAttribute(attribute, root + value);
            }
          }

          for (const element of content.querySelectorAll(".mermaid")) {
            mount(element, element.textContent, { onError: console.error });
          }
        };

        render(source.textContent);
      }

      // Re-render in place on change, which keeps the scroll position.
      let latest = 0;
      const events = new EventSource(location.pathname + "?events");
      events.onmessage = async () => {
        const request = ++latest;
        try {
          const response = await fetch(location.pathname + "?raw", { cache: "no-store" });
          if (!response.ok) {
            throw new Error(response.status + " " + response.statusText);
          }
          const markdown = await response.text();
          if (request === latest) {
            render(markdown);
          }
        } catch (error) {
          console.error(error);
        }
      };

      // Pages restored from the back/forward cache have lost their event stream.
      addEventListener("pageshow", (event) => {
        if (event.persisted) {
          location.reload();
        }
      });
    </script>
  </body>
</html>`;
}

// Serializes a string for an inline script without allowing </script>.
function scriptString(value: string): string {
  return JSON.stringify(value).replaceAll("<", "\\u003c");
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

await main();
