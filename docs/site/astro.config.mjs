import starlight from "@astrojs/starlight";
import { defineConfig } from "astro/config";
import starlightTypeDoc, { typeDocSidebarGroup } from "starlight-typedoc";

const core = "../../packages/repository-core";

export default defineConfig({
  server: { host: "127.0.0.1", port: 4173 },
  integrations: [
    starlight({
      title: "Repokit",
      expressiveCode: { defaultProps: { wrap: true } },
      sidebar: [{ label: "Reading a repository", link: "/" }, typeDocSidebarGroup],
      plugins: [
        starlightTypeDoc({
          entryPoints: ["index", "workspace", "git", "bounded-stream", "repository-log", "text-preview"]
            .map((name) => `${core}/src/${name}.ts`),
          tsconfig: `${core}/tsconfig.json`,
          sidebar: { label: "API reference" },
          typeDoc: { disableSources: true, entryFileName: "overview.md" },
        }),
      ],
    }),
  ],
});
