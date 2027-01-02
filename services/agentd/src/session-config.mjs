export function requestedAutoCompaction(config = {}) {
  const value =
    config.auto_compact ?? config.autoCompact ?? config.auto_compact_enabled;
  if (value === undefined) return null;
  if (typeof value !== "boolean")
    throw new TypeError("auto_compact must be a boolean");
  return value;
}

/** Pin the policy on this conversation's manager, not its transient settings
 * snapshot. Pi 1.6 rebuilds that snapshot during reload and settings saves.
 * Both AgentSession.autoCompactionEnabled and getCompactionSettings(model)
 * consult this getter; leave Pi's model-specific token budgets untouched. */
export function applyAutoCompactionOverride(settingsManager, config = {}) {
  const enabled = requestedAutoCompaction(config);
  if (enabled === null) return null;
  settingsManager.getCompactionEnabled = () => enabled;
  return enabled;
}
