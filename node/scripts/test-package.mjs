import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("../", import.meta.url));
const temporary = mkdtempSync(join(tmpdir(), "iskra-apisdk-package-"));
try {
  const packages = Object.values(
    JSON.parse(
      execFileSync("npm", ["pack", "--json", "--pack-destination", temporary], {
        cwd: root,
        encoding: "utf8",
      }),
    ),
  );
  assert.equal(packages.length, 1, "npm pack must return exactly one package");
  const [packed] = packages;
  const artifact = join(temporary, packed.filename);
  assert.ok(packed.files.some((file) => file.path === "LICENSE"));
  assert.ok(
    packed.files.every(
      (file) =>
        !file.path.includes("node_modules") &&
        !file.path.startsWith("src/") &&
        !file.path.startsWith("test/"),
    ),
  );
  writeFileSync(join(temporary, "package.json"), '{"private":true,"type":"module"}\n');
  execFileSync("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund", artifact], {
    cwd: temporary,
    stdio: "inherit",
  });
  const smoke = String.raw`
assert.equal(typeof APIError, 'function');
const client = new Iskra({
  apiKey: 'test',
  baseUrl: 'https://host.invalid',
  fetch: async (url) => String(url).endsWith('/events')
    ? new Response('event: completed\ndata: {"ok":true}\n\n', { headers: { 'Content-Type': 'text/event-stream' } })
    : Response.json({ skills: [] }),
});
async function check() {
  assert.deepEqual(await client.skills.list(), { skills: [] });
  const events = await Array.fromAsync(client.runs.events('run'));
  assert.deepEqual(events, [{ kind: 'completed', data: { ok: true } }]);
}
check().catch(error => { console.error(error); process.exitCode = 1; });
`;
  writeFileSync(
    join(temporary, "smoke.cjs"),
    `const assert = require('node:assert/strict');
const { Iskra, APIError } = require('@iskradevs/apisdk');
${smoke}`,
  );
  writeFileSync(
    join(temporary, "smoke.mjs"),
    `import assert from 'node:assert/strict';
import { Iskra, APIError } from '@iskradevs/apisdk';
${smoke}`,
  );
  for (const file of ["smoke.cjs", "smoke.mjs"])
    execFileSync(process.execPath, [file], { cwd: temporary, stdio: "inherit" });
  const typeSmoke = `
import { Iskra, type RunRequest, type ConversationContext, type ExecPlanDefaults } from '@iskradevs/apisdk';
const client = new Iskra({ apiKey: 'test', baseUrl: 'https://host.invalid' });
const request: RunRequest = { message: 'hello', files: [{ id: 'version' }], iskra_exec: { skills: null } };
const run = client.runs.create(request);
const plan: Promise<ExecPlanDefaults> = client.execPlan.defaults();
const context: Promise<ConversationContext> = client.conversations.context('id');
const chat = client.chat.create<{ total: number }>({ message: 'go', iskra_exec: { skills: [] } });
chat.then(result => { const value: number | undefined = result.output?.total; });
client.memory.download('file', { directory_id: 'dir', format: 'spreadsheet-asset', asset: 'sheet/1', download: '1' });
client.openai.chatCompletions({ model: 'iskra-llm', messages: [{ role: 'assistant', content: null, tool_calls: [{ id: 'call', type: 'function', function: { name: 'lookup', arguments: '{}' } }] }, { role: 'tool', content: 'result', tool_call_id: 'call' }], tools: [{ type: 'function', function: { name: 'lookup', parameters: {} } }], tool_choice: 'auto', temperature: 0.5 });
const stream = client.openai.chatCompletions({ model: 'iskra', messages: [], stream: true });
stream.next().then(event => { const data: unknown = event.value; });

type MustBeFalse<T extends false> = T;
type InlineUpload = { message: string; files: { name: string; mime: string; content_base64: string }[] };
type RejectInlineUpload = MustBeFalse<InlineUpload extends Parameters<typeof client.runs.create>[0] ? true : false>;
type RequireBaseURL = MustBeFalse<{ apiKey: string } extends ConstructorParameters<typeof Iskra>[0] ? true : false>;
`;
  for (const extension of ["mts", "cts"])
    writeFileSync(join(temporary, "types." + extension), typeSmoke);
  const tsc = join(root, "node_modules/typescript/bin/tsc");
  execFileSync(
    process.execPath,
    [
      tsc,
      "--noEmit",
      "--strict",
      "--module",
      "NodeNext",
      "--moduleResolution",
      "NodeNext",
      "--target",
      "ES2022",
      "types.mts",
      "types.cts",
    ],
    { cwd: temporary, stdio: "inherit" },
  );
  const manifest = JSON.parse(
    readFileSync(join(temporary, "node_modules/@iskradevs/apisdk/package.json"), "utf8"),
  );
  assert.equal(manifest.version, JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version);
  console.log("Packed SDK installs and runs with ESM, CommonJS, and both declaration entrypoints.");
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
