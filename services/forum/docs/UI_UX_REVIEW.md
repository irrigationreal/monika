# Forum UI/UX review

Use with the [design guide](UI_UX_GUIDE.md) and [service instructions](../AGENTS.md). Judge by user-visible effect, not file extension. This is a project acceptance procedure, not a CI check. Review the proposed placement early for large workflows; review the actual implementation before declaring completion or requesting merge.

## Choose the smallest sufficient review

| Change | Evidence and reviewer |
| --- | --- |
| No presentation impact, e.g. internal refactor | Normal correctness review. Confirm that permissions, timing and state semantics really are unchanged. |
| Small, e.g. typo or isolated alignment | Self-check the affected state, nearby controls, representative light/dark renderings and relevant tests. Escalate if meaning, wrapping or workflow changes. |
| Substantive: new page, control, dialog, form, navigation, consequential wording, access, lifecycle, recovery, responsive or interaction change | **Independent `ui-ux-reviewer` required** plus rendered desktop/mobile evidence, keyboard, role, state and theme checks below. Backend-only changes count if the experience changes. |
| Shared component, shared CSS, palette or theme infrastructure | Substantive review plus multiple consumers, route transitions, all concrete themes, computed styles, contrast and boundary checks. Apply the all-theme surface check to new popovers and modals too. |

The parent provides fresh context: working directory, base and diff, goal and non-goals, affected routes/roles, closest precedent, fixture instructions or sanitized screenshots, and test results. Request read-only findings, not a patch. Do not delegate when prohibited. If unavailable or prohibited, perform the same checklist directly, disclose the missing independent pass and name any evidence gaps. Do not substitute another launch path after failure. The parent owns judgment and acceptance.

## Walk the task

- [ ] **Find it.** Start one step before the feature. Can the intended role locate it, predict scope, understand the primary action and back out? Could an existing section, component or menu do this better?
- [ ] **Use it.** Check realistic and long content, keyboard-only operation, labels, focus order/return, touch and scroll. Open/close, Back, reload and switch topics. Check related surfaces for leaked CSS, stale state or displaced controls.
- [ ] **Interrupt it.** Inspect loading versus empty, disabled, pending, partial, failed, retry, cancellation, uncertain and restored states where applicable. Delay hydration, navigate during an update, preserve drafts/files and avoid duplicate writes. Confirm a completed message isn't mistaken for idle.
- [ ] **Check boundaries.** Compare guest/member/moderator/admin as applicable, including locked or archived targets. Verify restricted data is absent from unauthorized responses, not merely hidden. Confirm audience, storage, irreversible actions and safe defaults.
- [ ] **Inspect actual rendering.** Check hierarchy, density, alignment, copy, hover, keyboard focus, selected, pressed, disabled, errors and long identifiers. Check modal stacking, background scroll, keyboard reachability and the last item behind fixed UI. Test reduced motion, forced colors where relevant, zoom and text enlargement. Use the [accessibility targets](UI_UX_GUIDE.md#responsive-layout-and-accessibility).
- [ ] **Vary the screen.** Start at 1366×768 and 375×720. Add 320×568 for reflow, 390×844 for touch, 768×1024 for intermediate layouts, 844×390 for short dialogs, 1920×1080 for wide workspaces. Probe changed breakpoints ±1px. Record real-device gaps; a screenshot cannot verify a software keyboard.
- [ ] **Vary the theme.** Start with vMonika and vMonika Light. Include Classic Light/Dark, CRT Green, Windows 95 Classic and an ornamental palette such as Lunar New Year (Horse) for substantive work. Check themes while overlays are open. For system behavior select System and emulate both OS preferences including a live change.

## Obtain evidence

Use an isolated checkout and synthetic fixtures, never a live account or production data. From `services/forum` with dependencies and Chromium available, ensure the configured Playwright port is free (the dev server can reuse a running process). Example commands; select specs matching the task:

```sh
pnpm build:packages
cd apps/codex-forum
pnpm exec vitest run src/styles
pnpm exec playwright test e2e/threading-replies-moderation.spec.ts --project=chromium -g 'Branch and Duplicate'
pnpm exec playwright test e2e/auth-profile-flow.spec.ts --project=chromium -g 'temporary chat|chat tools'
```

Use `robot-ui` for execution, `forum-discovery` for navigation, `admin-developer-portal` for settings, `analytics`, `attachments` and `mermaid` for their respective surfaces. See [setup](../README.md#quick-start-local). The static component token test checks declarations, not `views/`, selector reachability or pairings. Contrast tests cover selected Classic baselines and vMonika pairs, not every state. Passing either cannot certify the rendered UI.

For all-theme checks follow `expectThemedStyle` in [the Branch test](../apps/codex-forum/e2e/threading-replies-moderation.spec.ts). In a disposable Playwright page, iterate `FORUM_THEMES` excluding `system`, set `document.documentElement.dataset.theme` to each key, disable transitions, and compare computed text, background, border and focus outline against resolved semantic roles. Inspect contrast separately, including gradients. Directly setting the attribute tests CSS only, not preference storage or JS-driven rendering. Check actual theme switching separately. Don't mandate new test files for every change; follow the service testing policy.

A reviewer with a parent-provided **local synthetic** page can also use the runtime CLI from Bash (example, replace the URL with the supplied fixture). Use a separate browser session, never the parent's profile. The CLI is not required if project Playwright or equivalent evidence is available.

```sh
session="ux-review-$$"
shots=$(mktemp -d)
agent-browser --session "$session" open http://127.0.0.1:5173/
agent-browser --session "$session" snapshot -i
agent-browser --session "$session" set viewport 375 720
agent-browser --session "$session" screenshot "$shots/mobile.png"
agent-browser --session "$session" close
```

Inspect the pixels with `read` before removing the temporary capture. Close even on errors. A DOM snapshot alone is not a visual check. If a role or state can't be reached safely, request evidence and mark the gap. Never invent a pass.

## Report and close

1. **Scope:** revision, task, routes, fixtures, roles, themes, viewports and interactions checked. Separate visually verified, behavior-tested, source-inferred and not verified. Report tests by name and result.
2. **Findings:** severity · location/state · reproduction · expected versus observed · user impact · guide rule · evidence/source line · smallest correction. Separate new defects from pre-existing debt. Say explicitly if none were found.
3. **Disposition:** Blocker (unusable critical path, data loss or privacy failure) and Major (misleading state, broken theme, inaccessible action or significant friction) must be resolved for the change. Evaluate Minor (localized friction) and record deferrals; Suggestion is optional, never a veto for taste. Track unrelated debt separately. Recheck material fixes independently under the original conditions and a neighboring state. State residual gaps before the parent decides.

**Calibration example:** “Major · Duplicate Thread · CRT Green · open Branch → Duplicate. The heading and primary action nearly disappear against their gradients. Compare the [rendered example](screenshots/ui/duplicate-crt-green.png) and `styles/theme.css` inverse/gradient pairing. Fix the palette role and check other consumers, not just this modal.” A matching class name alone would miss this.

Potential future automation: broader view/token checks, literal-color detection with ornament exceptions, shared all-theme probes, overflow assertions and automated accessibility scans. These are not current gates or replacements for judgment.
