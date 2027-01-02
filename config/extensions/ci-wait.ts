import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { monitor, target } from './ci-wait-core.mjs';

export default function ciWait(pi: ExtensionAPI) {
  if (process.env.MONIKA_SSH_LOCK_DESCRIPTOR) return;
  const id = Type.Optional(Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }));
  pi.registerTool({
    name: 'ci_wait', label: 'Wait for CI',
    description: 'Wait in this turn for authenticated GitHub/Forgejo CI instead of shell polling. Specify pr (optional expected full sha), sha, or run ID. Defaults to runtime checkout origin; specify provider and repo for other targets. checks selects exact required names. Observed checks are not merge eligibility. mode=status inspects once. Timeout in seconds (default 1800).',
    parameters: Type.Object({
      provider: Type.Optional(Type.Union([Type.Literal('github'), Type.Literal('forgejo')])),
      repo: Type.Optional(Type.String({ maxLength: 201 })),
      pr: id, run: id, sha: Type.Optional(Type.String({ pattern: '^[0-9a-f]{40}$' })),
      checks: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 120 }), { minItems: 1, maxItems: 32, uniqueItems: true })),
      failFast: Type.Optional(Type.Boolean()),
      timeout: Type.Optional(Type.Integer({ minimum: 1, maximum: 7200 })),
      mode: Type.Optional(Type.Union([Type.Literal('wait'), Type.Literal('status')])),
    }, { additionalProperties: false }),
    async execute(_id, args, signal, update, ctx) {
      const deadline = AbortSignal.timeout((args.timeout ?? 1800) * 1000);
      const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
      const render = (details: object) => ({ content: [{ type: 'text' as const, text: JSON.stringify(details) }], details });
      const result = await monitor(target(args, ctx.cwd), combined, (state: object) => update?.(render(state)));
      if (result.outcome === 'error') throw Error(JSON.stringify(result));
      return render(result);
    },
  });
}
