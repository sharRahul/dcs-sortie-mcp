import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
// @ts-ignore Build tooling is JavaScript, outside the server's TypeScript compilation.
import { buildManifest } from '../scripts/build/claude-bundle-manifest.mjs';

const json = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
const website = 'https://github.com/sharRahul/dcs-sortie-mcp';

test('every platform manifest names the project website', () => {
  const pkg = json('package.json');
  assert.equal(pkg.homepage, website);
  assert.equal(json('server.json').websiteUrl, website);
  assert.equal(json('plugins/dcs-chatgpt/plugin.json').extensions['com.openai'].interface.websiteURL, website);
  assert.equal(buildManifest(pkg).homepage, website);
});

test('the server tells connecting clients its website', async t => {
  const client = new Client({ name: 'website-test', version: '1.0.0' });
  t.after(() => client.close());
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: ['--import', 'tsx', 'src/index.ts'],
    env: { ...process.env, DCS_MCP_STATE_DIR: 'off', DCS_MCP_UPDATE_CHECK: 'false', DCS_MCP_BACKGROUND_LEARNING: 'false' } as Record<string, string>,
    stderr: 'ignore',
  }));
  assert.equal(client.getServerVersion()?.websiteUrl, website);
});
