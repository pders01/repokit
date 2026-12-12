import { unified } from "@astrojs/markdown-remark";
import starlight from "@astrojs/starlight";
import { defineConfig } from "astro/config";
import starlightLinksValidator from "starlight-links-validator";
import { createStarlightTypeDocPlugin } from "starlight-typedoc";
import { OptionDefaults } from "typedoc";
import { visit } from "unist-util-visit";

const site = new URL(process.env.DOCS_URL || "http://127.0.0.1:4173/");
const base = site.pathname.replace(/\/?$/, "/");

// Starlight and TypeDoc include the base already. Plain Markdown links don't.
function guideLinks() {
  return (tree) => {
    visit(tree, ["link", "definition", "image"], (node) => {
      if (/^\/(?!\/)/.test(node.url) && !node.url.startsWith(base)) {
        node.url = base + node.url.slice(1);
      }
    });
  };
}

const references = [
  {
    name: "repository-core",
    label: "Repository API",
    output: "api",
    entries: ["index", "workspace", "git", "bounded-stream", "repository-log", "text-preview"],
  },
  {
    name: "source-annotations",
    label: "Annotations API",
    entries: ["contracts", "index", "cli"],
  },
  {
    name: "context-records",
    label: "Context records API",
    entries: ["inputs", "context-sources", "context-policy", "context-aggregation", "context-prompt", "index"],
  },
  {
    name: "commits-core",
    label: "Commits reader API",
    entries: ["contracts", "reader-state", "index"],
  },
  {
    name: "commits-adapters",
    label: "Commits adapters API",
    entries: ["common", "git-chat-provider", "git-chat-transport"],
  },
  {
    name: "git-chat-protocol",
    label: "Generated git-chat protocol",
    entries: ["gen/gitchat/v1/auth_pb", "gen/gitchat/v1/chat_pb", "gen/gitchat/v1/repo_pb"],
    options: { blockTags: [...OptionDefaults.blockTags, "@generated"] },
  },
].map(({ name, label, entries, options, output = `${name}/api` }) => {
  const [typeDoc, sidebar] = createStarlightTypeDocPlugin();
  const root = `../../packages/${name}`;
  const plugin = typeDoc({
    output,
    entryPoints: entries.map((entry) => `${root}/src/${entry}.ts`),
    tsconfig: `${root}/tsconfig.json`,
    sidebar: { label, collapsed: true },
    typeDoc: { disableSources: true, entryFileName: "overview.md", ...options },
  });
  return { plugin, sidebar };
});

export default defineConfig({
  site: site.origin,
  base,
  markdown: { processor: unified({ remarkPlugins: [guideLinks] }) },
  server: { host: "127.0.0.1", port: 4173 },
  integrations: [
    starlight({
      title: "Repokit",
      expressiveCode: { defaultProps: { wrap: true } },
      sidebar: [
        { label: "Reading a repository", link: "/" },
        { label: "Annotating source", link: "/source-annotations/" },
        { label: "Building context from approved records", link: "/context-records/" },
        { label: "Reading commit history", link: "/commits-core/" },
        { label: "Connecting a reader to git-chat", link: "/commits-adapters/" },
        { label: "Using git-chat protocol descriptors", link: "/git-chat-protocol/" },
        ...references.map(({ sidebar }) => sidebar),
      ],
      plugins: [...references.map(({ plugin }) => plugin), starlightLinksValidator()],
    }),
  ],
});
