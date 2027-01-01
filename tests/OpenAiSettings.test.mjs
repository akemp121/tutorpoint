import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("OpenAI settings keeps credentials masked and uses the native key commands", async () => {
  const source = await readFile(new URL("../src/OpenAiSettings.tsx", import.meta.url), "utf8");
  assert.match(source, /invoke<boolean>\("ai_key_status"\)/);
  assert.match(source, /invoke\("ai_set_key", \{ key \}\)/);
  assert.match(source, /invoke\("ai_remove_key"\)/);
  assert.match(source, /type="password"/);
  assert.match(source, /Removing the local key does not revoke it/);
  assert.doesNotMatch(source, /localStorage|console\./);
  assert.match(source, /setKey\(""\)/);
});
