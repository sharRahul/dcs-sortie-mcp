/** Descriptions serve two readers: people see the first sentence, the model reads all of it. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { McpServer } from "@modelcontextprotocol/server";
import { captureCatalogue } from "../src/tools/catalogue.js";
// @ts-ignore Plain JavaScript, shared with the bundle build.
import { listTools, renderToolsPage, summary, TOOLS_PAGE } from "../scripts/build/tool-list.mjs";

const tools: { name: string; description: string }[] = await listTools(["--import", "tsx", "src/index.ts"]);

test("every tool opens with one plain sentence and then says more", () => {
  const problems = tools.flatMap(({ name, description = "" }) => {
    const first: string = summary(description);
    return [
      ...(first.length < 25 || first.length > 260 ? [`${name}: first sentence is ${first.length} characters`] : []),
      ...(/pydcs|oracle|CLSID|1-based|\(\w+\.\w+\)/.test(first) ? [`${name}: jargon in "${first}"`] : []),
      ...(description.length < 120 ? [`${name}: only ${description.length} characters`] : []),
    ];
  });
  assert.deepEqual(problems, []);
});

test("docs/user/tools.md matches the server", () => {
  const page = readFileSync(TOOLS_PAGE, "utf8").replaceAll("\r\n", "\n");
  assert.ok(page === renderToolsPage(tools), "run npm run docs:tools");
  for (const { name } of tools) assert.ok(page.includes(`\`${name}\``), `${name} is missing from the page`);
});

test("a handler that throws gives the client an error result", async () => {
  let registered: ((args: unknown) => Promise<unknown>) | undefined;
  const server = { registerTool: (_name: string, _config: unknown, callback: typeof registered) => { registered = callback; } };
  captureCatalogue(server as unknown as McpServer);
  (server as any).registerTool("dcs_example", { description: "x", inputSchema: undefined }, () => { throw new Error("no such group"); });
  assert.deepEqual(await registered!({}), { isError: true, content: [{ type: "text", text: "Error: no such group" }] });
});
