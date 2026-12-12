import starlight from "@astrojs/starlight";
import { defineConfig } from "astro/config";
import { createStarlightTypeDocPlugin } from "starlight-typedoc";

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
].map(({ name, label, entries, output = `${name}/api` }) => {
  const [typeDoc, sidebar] = createStarlightTypeDocPlugin();
  const root = `../../packages/${name}`;
  const plugin = typeDoc({
    output,
    entryPoints: entries.map((entry) => `${root}/src/${entry}.ts`),
    tsconfig: `${root}/tsconfig.json`,
    sidebar: { label, collapsed: true },
    typeDoc: { disableSources: true, entryFileName: "overview.md" },
  });
  return { plugin, sidebar };
});

export default defineConfig({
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
        ...references.map(({ sidebar }) => sidebar),
      ],
      plugins: references.map(({ plugin }) => plugin),
    }),
  ],
});
