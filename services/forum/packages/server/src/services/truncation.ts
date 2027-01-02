// Live ingestion and branch sync must agree even for empty/tool-only responses.
export const truncationSummary = 'The response was cut short by a generation limit.';

export function truncationSource(topicId: string, entryId: string): string {
  return `truncation:${topicId}:${entryId}`;
}
