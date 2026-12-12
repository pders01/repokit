import starlight from "@astrojs/starlight";
import { defineConfig } from "astro/config";
import starlightTypeDoc, { createStarlightTypeDocPlugin, typeDocSidebarGroup } from "starlight-typedoc";

const core = "../../packages/repository-core";
const annotations = "../../packages/source-annotations";
const context = "../../packages/context-records";
const [annotationTypeDoc, annotationSidebar] = createStarlightTypeDocPlugin();
const [contextTypeDoc, contextSidebar] = createStarlightTypeDocPlugin();
const typeDoc = { disableSources: true, entryFileName: "overview.md" };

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
        typeDocSidebarGroup,
        annotationSidebar,
        contextSidebar,
      ],
      plugins: [
        starlightTypeDoc({
          entryPoints: ["index", "workspace", "git", "bounded-stream", "repository-log", "text-preview"]
            .map((name) => `${core}/src/${name}.ts`),
          tsconfig: `${core}/tsconfig.json`,
          sidebar: { label: "Repository API" },
          typeDoc,
        }),
        annotationTypeDoc({
          output: "source-annotations/api",
          entryPoints: ["contracts", "index", "cli"].map((name) => `${annotations}/src/${name}.ts`),
          tsconfig: `${annotations}/tsconfig.json`,
          sidebar: { label: "Annotations API" },
          typeDoc,
        }),
        contextTypeDoc({
          output: "context-records/api",
          entryPoints: [
            "inputs", "context-sources", "context-policy", "context-aggregation", "context-prompt", "index",
          ].map((name) => `${context}/src/${name}.ts`),
          tsconfig: `${context}/tsconfig.json`,
          sidebar: { label: "Context records API" },
          typeDoc,
        }),
      ],
    }),
  ],
});
