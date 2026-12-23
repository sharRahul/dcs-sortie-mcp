/** What a client is shown: small, fully described, and never at the price of weaker validation. */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { PER_TOOL } from "../src/tools/param-docs.js";
import { fitText } from "../src/tools/format.js";
import { CHARACTER_LIMIT } from "../src/constants.js";

const client = new Client({ name: "published-schema", version: "1" });
type Listed = Awaited<ReturnType<typeof client.listTools>>["tools"];
let tools: Listed;
before(async () => {
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ["--import", "tsx", "src/index.ts"],
    env: { ...process.env, DCS_MCP_STATE_DIR: "off", DCS_MCP_CORE_TOOLS: "false" } as Record<string, string>, stderr: "ignore" }));
  tools = (await client.listTools()).tools;
});
after(() => client.close());

const properties = (tool: Listed[number]) => (tool.inputSchema.properties ?? {}) as Record<string, { description?: string }>;
const call = async (name: string, args: Record<string, unknown>) => {
  const r = await client.callTool({ name, arguments: args });
  return { ...r, text: (r.content as { text: string }[])[0].text, data: r.structuredContent as any };
};

test("every tool has a title and safety hints, and every argument a description", () => {
  const gaps = tools.flatMap((t) => [
    ...(t.title ? [] : [`${t.name}: title`]),
    ...(t.annotations?.readOnlyHint === undefined || t.annotations.destructiveHint === undefined ? [`${t.name}: hints`] : []),
    ...Object.entries(properties(t)).filter(([, p]) => !p.description).map(([key]) => `${t.name}.${key}`),
  ]);
  assert.deepEqual(gaps, [], "describe new arguments with .describe() or in src/tools/param-docs.ts");
});

test("argument documentation names only arguments that exist", () => {
  const byName = new Map(tools.map((t) => [t.name, properties(t)]));
  const stale = Object.entries(PER_TOOL).flatMap(([tool, docs]) => Object.keys(docs).filter((key) => !byName.get(tool)?.[key]).map((key) => `${tool}.${key}`));
  assert.deepEqual(stale, []);
});

test("the tool list stays within its size budget", () => {
  // It was 646,000 characters before outlines. Clients carry this in every conversation.
  const total = JSON.stringify(tools).length;
  assert.ok(total < 375_000, `tools/list is ${total} characters`);
  for (const t of tools) assert.ok(JSON.stringify(t).length < 20_000, `${t.name} is too large; outline it in published-schema.ts`);
});

test("an outlined argument is still validated in full, and its full schema is one call away", async () => {
  const specification = JSON.parse(readFileSync("examples/scenarios/interception.json", "utf8"));
  assert.equal((await call("dcs_scenario_validate", { specification })).data.valid, true);
  const broken = structuredClone(specification);
  broken.forces[0].notAField = 1;
  const refused = await call("dcs_scenario_validate", { specification: broken });
  assert.equal(refused.isError, true);
  assert.match(refused.text, /notAField/);

  const pointer = JSON.stringify(tools.find((t) => t.name === "dcs_scenario_generate")!.inputSchema).match(/topic=([\w.]+)/)![1];
  assert.equal((await call("dcs_tool_catalogue", { guide: "schema", topic: pointer })).isError, undefined);
  const forces = await call("dcs_tool_catalogue", { guide: "schema", topic: "dcs_scenario_generate.specification.forces" });
  assert.ok(JSON.parse(forces.text).items.properties.composition);
  const wrong = await call("dcs_tool_catalogue", { guide: "schema", topic: "dcs_scenario_generate.specification.nope" });
  assert.match(wrong.text, /has no field 'nope'. Fields: .*forces/);
});

test("every pointer in an outline leads to a schema that fits one answer", async () => {
  const seen = new Set<string>();
  const queue = [...JSON.stringify(tools).matchAll(/guide=schema topic=(dcs_[\w.]+)/g)].map((m) => m[1]);
  while (queue.length) {
    const topic = queue.pop()!;
    if (seen.has(topic)) continue;
    seen.add(topic);
    const r = await call("dcs_tool_catalogue", { guide: "schema", topic });
    assert.ok(!r.isError, `${topic}: ${r.text}`);
    assert.doesNotMatch(r.text, /_shortened/, topic);
    queue.push(...[...r.text.matchAll(/guide=schema topic=(dcs_[\w.]+)/g)].map((m) => m[1]));
  }
  assert.ok(seen.size > 10);
});

test("guides and long lists page without losing anything", async () => {
  const whole = readFileSync("skills/dcs-mission-production/references/mission-content.md", "utf8");
  let text = "", offset: number | null = 0;
  while (offset !== null) {
    const r = await call("dcs_tool_catalogue", { guide: "checklist", offset });
    assert.ok(r.text.length <= CHARACTER_LIMIT);
    text += r.data.text;
    offset = r.data.nextOffset;
  }
  assert.equal(text, whole);

  const names: string[] = [];
  let count = 0;
  for (let next: number | null = 0; next !== null; ) {
    const r = await call("dcs_list_airfields", { theatre: "GermanyCW", offset: next, response_format: "json" });
    names.push(...JSON.parse(r.text).airfields.map((a: { name: string }) => a.name));
    next = r.data.nextOffset;
    count = r.data.count;
  }
  assert.equal(names.length, count);
});

test("a long answer is shortened by whole entries: JSON stays JSON and says what is missing", () => {
  const rows = Array.from({ length: 5000 }, (_, i) => ({ id: i, name: `row "${i}"` }));
  const fitted = fitText(JSON.stringify({ total: rows.length, nested: { rows } }, null, 2));
  assert.ok(fitted.length <= CHARACTER_LIMIT && fitted.length > CHARACTER_LIMIT / 2);
  const parsed = JSON.parse(fitted);
  assert.equal(parsed.total, 5000);
  assert.deepEqual(parsed._shortened.lists, [{ path: "nested.rows", shown: parsed.nested.rows.length, total: 5000 }]);
  assert.deepEqual(parsed.nested.rows, rows.slice(0, parsed.nested.rows.length));
  assert.ok(Array.isArray(JSON.parse(fitText(JSON.stringify(rows))).items));

  const long = "x".repeat(CHARACTER_LIMIT + 10);
  assert.equal(JSON.parse(fitText(JSON.stringify({ long }))).long, long, "one huge string is never cut");
  const markdown = fitText(Array.from({ length: 5000 }, (_, i) => `- line ${i}`).join("\n"));
  assert.match(markdown, /- line \d+\n\n\[Shortened: \d+ more characters/);
});
