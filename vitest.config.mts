import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		projects: [
			{
				plugins: [
					cloudflareTest({
						wrangler: { configPath: "./wrangler.jsonc" },
						remoteBindings: false,
					}),
				],
				test: {
					name: "workers",
					exclude: [...configDefaults.exclude, "**/*.node.spec.ts"],
				},
			},
			{
				test: {
					name: "node",
					include: ["**/*.node.spec.ts"],
				},
			},
		],
	},
});
