import { SettingsManager } from "@earendil-works/pi-coding-agent";
import assert from "node:assert/strict";
import test from "node:test";

import {
  applyAutoCompactionOverride,
  requestedAutoCompaction,
} from "../src/session-config.mjs";

test("accepts only explicit boolean auto-compaction configuration", () => {
  assert.equal(requestedAutoCompaction({}), null);
  assert.equal(requestedAutoCompaction({ auto_compact: true }), true);
  assert.equal(requestedAutoCompaction({ autoCompact: false }), false);
  assert.throws(
    () => requestedAutoCompaction({ auto_compact: "true" }),
    /must be a boolean/,
  );
});

test('explicit policies survive settings rebuilds without changing Pi budgets or shared defaults', async () => {
  for (const enabled of [true, false]) {
    const manager = SettingsManager.inMemory({ compaction: {
      enabled: !enabled, modelOverrides: { 'fixture/model': { reserveTokens: 32000 } },
    } });
    applyAutoCompactionOverride(manager, { auto_compact: enabled });
    assert.equal(applyAutoCompactionOverride(manager, {}), null);
    await manager.reload();
    const settings = manager.getCompactionSettings({ provider: 'fixture', id: 'model' });
    assert.equal(settings.enabled, enabled);
    assert.equal(settings.reserveTokens, 32000);
    applyAutoCompactionOverride(manager, { auto_compact: !enabled });
    assert.equal(manager.getCompactionEnabled(), !enabled);
  }
});
