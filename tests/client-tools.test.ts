import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { Client } from "@modelcontextprotocol/client";

test('a limited client discovers and can call only its selected DCS tools', async () => {
  const client = new Client({ name: 'limited-client-test', version: '1' });
  const names = ['dcs_miz_new', 'dcs_miz_get_summary', 'dcs_miz_validate'];
  await client.connect(new StdioClientTransport({ command: process.execPath,
    args: ['--import', 'tsx', 'src/index.ts', '--tools', names.join(',')],
    env: { ...process.env, DCS_MCP_STATE_DIR: 'off' } as Record<string, string>, stderr: 'ignore' }));
  try {
    const listed = await client.listTools();
    assert.deepEqual(listed.tools.map(t => t.name).sort(), [...names].sort());
    const created = await client.callTool({ name: 'dcs_miz_new', arguments: { theatre: 'Caucasus' } });
    assert.ok(!created.isError);
    const sessionId = (created.structuredContent as { sessionId: string }).sessionId;
    const validated = await client.callTool({ name: 'dcs_miz_validate', arguments: { sessionId } });
    assert.ok(!validated.isError);
    await assert.rejects(client.callTool({ name: 'dcs_miz_save_as', arguments: { sessionId, outPath: 'never-written.miz' } }), /disabled/);
  } finally { await client.close(); }
});

test('misspelled or empty selections fail before starting the server', () => {
  for (const args of [['--tools', 'dcs_missing_tool'], ['--tools'], ['--tools', ','], ['--toolsets', 'no-such-set'], ['--toolsets']]) {
    const result = spawnSync(process.execPath, ['--import', 'tsx', 'src/index.ts', ...args],
      { encoding: 'utf8', timeout: 30000, windowsHide: true });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /tools|tool/i);
  }
});

test('--toolsets exposes whole purpose groups, adds up with --tools and keeps the catalogue', async () => {
  const { toolsets } = await import('../src/tools/toolsets.js');
  const client = new Client({ name: 'toolset-client-test', version: '1' });
  await client.connect(new StdioClientTransport({ command: process.execPath,
    args: ['--import', 'tsx', 'src/index.ts', '--toolsets', 'mission-session,voice-comms', '--tools', 'dcs_miz_validate'],
    env: { ...process.env, DCS_MCP_STATE_DIR: 'off' } as Record<string, string>, stderr: 'ignore' }));
  try {
    const expected = new Set(['dcs_tool_catalogue', 'dcs_miz_validate', ...toolsets().get('mission-session')!, ...toolsets().get('voice-comms')!]);
    assert.deepEqual((await client.listTools()).tools.map(t => t.name).sort(), [...expected].sort());
  } finally { await client.close(); }
});
