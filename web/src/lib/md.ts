import fs from "node:fs";
import path from "node:path";
import { Marked, type Tokens } from "marked";
import { REPO, href, type Lang } from "./i18n";

/** The repository root: web/ sits directly under it. */
const ROOT = path.resolve(process.cwd(), "..");

/**
 * Docs shown on the site, in order. Internal planning and design notes stay
 * on GitHub; links to them point there.
 */
export const DOCS = [
  "getting-started",
  "user-guide",
  "architecture",
  "core-api",
  "privacy-and-data-flow",
  "agent-terms",
  "status",
  "release",
  "fork-maintenance",
] as const;
export type DocSlug = (typeof DOCS)[number];

const slugify = (s: string) =>
  s
    .toLowerCase()
    .replace(/<[^>]+>/g, "")
    .replace(/[`*_~]/g, "")
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .trim()
    .replace(/\s+/g, "-");

/** Where a relative link in a repository file should go on the site. */
function rewrite(link: string, fromFile: string, lang: Lang, isImage: boolean): string {
  if (/^([a-z]+:|#|\/\/)/i.test(link)) return link;
  const [rawPath, hash = ""] = link.split("#");
  const anchor = hash ? `#${hash}` : "";
  const abs = path.resolve(path.dirname(fromFile), rawPath || path.basename(fromFile));
  const rel = path.relative(ROOT, abs).split(path.sep).join("/");
  if (isImage) return `${REPO}/raw/main/${rel}`;
  const doc = rel.match(/^docs\/([\w-]+)\.md$/);
  if (doc && (DOCS as readonly string[]).includes(doc[1])) return href(lang, `/docs/${doc[1]}`) + anchor;
  if (rel === "CHANGELOG.md") return href("en", "/changelog") + anchor;
  if (rel === "CHANGELOG.ko.md") return href("ko", "/changelog") + anchor;
  const kind = fs.existsSync(abs) && fs.statSync(abs).isDirectory() ? "tree" : "blob";
  return `${REPO}/${kind}/main/${rel}${anchor}`;
}

export interface Rendered {
  title: string;
  description: string;
  html: string;
  headings: { depth: number; text: string; id: string }[];
}

/** Render a markdown file from the repository, with links that work on the site. */
export function renderRepoFile(relPath: string, lang: Lang): Rendered {
  const file = path.join(ROOT, relPath);
  const src = fs.readFileSync(file, "utf8");
  const headings: Rendered["headings"] = [];
  const seen = new Map<string, number>();

  const md = new Marked({ gfm: true });
  md.use({
    renderer: {
      heading({ tokens, depth }) {
        const inner = this.parser.parseInline(tokens);
        const text = inner.replace(/<[^>]+>/g, "");
        let id = slugify(text) || "section";
        const n = seen.get(id) ?? 0;
        seen.set(id, n + 1);
        if (n) id = `${id}-${n}`;
        if (depth === 2 || depth === 3) headings.push({ depth, text, id });
        return `<h${depth} id="${id}">${inner}</h${depth}>\n`;
      },
      link({ href: raw, title, tokens }) {
        const h = rewrite(raw, file, lang, false);
        const inner = this.parser.parseInline(tokens);
        const external = /^https?:/.test(h);
        const t = title ? ` title="${title}"` : "";
        return `<a href="${h}"${t}${external ? ' target="_blank" rel="noopener"' : ""}>${inner}</a>`;
      },
      image({ href: raw, text }) {
        return `<img src="${rewrite(raw, file, lang, true)}" alt="${text.replace(/"/g, "&quot;")}" loading="lazy">`;
      },
    },
  });

  const lexed = md.lexer(src);
  const h1 = lexed.find((tk) => tk.type === "heading" && (tk as Tokens.Heading).depth === 1) as Tokens.Heading | undefined;
  const para = lexed.find((tk) => tk.type === "paragraph") as Tokens.Paragraph | undefined;
  const plain = (s: string) =>
    s
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/[`*_]/g, "")
      .replace(/\s+/g, " ")
      .trim();

  const html = md.parser(lexed);
  const description = para ? plain(para.text) : "";
  return {
    title: h1 ? plain(h1.text) : path.basename(relPath, ".md"),
    description: description.length > 220 ? description.slice(0, 217).replace(/\s+\S*$/, "") + "…" : description,
    html,
    headings,
  };
}

export const docSourcePath = (slug: DocSlug) => `docs/${slug}.md`;
export const changelogPath = (lang: Lang) => (lang === "ko" ? "CHANGELOG.ko.md" : "CHANGELOG.md");
export const editUrl = (rel: string) => `${REPO}/blob/main/${rel}`;
