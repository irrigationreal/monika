# Monika Forum UI/UX guide

Start with the task someone is trying to finish. Find the closest working screen, try the task there, then decide what needs to change. A new capability should feel like it was always part of this forum.

**Required** rules protect user work, access, accessibility and product consistency. **Prefer** describes the normal solution; explain a departure with a concrete user need. **Examples** illustrate decisions, not pixel specifications. Existing code is evidence, not blanket approval of every historical choice. Use the [review procedure](UI_UX_REVIEW.md) before acceptance.

[Placement](#where-a-feature-belongs) · [Code map](#where-to-implement-it) · [Patterns](#component-and-interaction-catalogue) · [Themes](#themes-and-contrast) · [State](#state-and-recovery) · [Layout](#responsive-layout-and-accessibility) · [Copy](#interface-language) · [Examples](#visual-field-guide)

## Where a feature belongs

Keep the compact, vBulletin-inspired forum identity. The eye should find the discussion, editor or data before it finds the controls. Use aligned rows, section bars, small groups of related controls, separators and ordinary links. Preserve enough breathing room to distinguish groups and enough target area to operate them. Prefer one clear action per task over several competing highlights. Avoid a new dashboard of rounded cards, giant headings, decorative gradients, badges on every row or paragraphs introducing an obvious control.

**Required:** keep common actions discoverable. Put secondary complexity behind a named control, not behind hover or an unlabeled icon. Preserve orientation, useful URLs and Back behavior. Don't require a user to inspect every child object to find a global choice.

| User's question | First place to look | Design decision |
| --- | --- | --- |
| Where am I? | `App.vue`, `router/index.ts`, `ForumHomeView`, `ForumIndexView` | Keep forum destinations in the navbar and hierarchy in breadcrumbs. Preserve search, filters, page and permalink targets when returning. |
| Where are my things? | Account strip, `ProfileView`, `DraftsView`, `NotepadView`, `UserFilesView`, `MessageTemplatesView`, `SecretsView` | Personal preferences belong in User CP. Keep private controls out of `UserProfileView`, the public-facing profile. Registration, verification and login should return people to the intended task. |
| What can I do with this post or thread? | `TopicView`, `ReplyView`, `NewThreadView` | Place actions beside their target. Group related actions before widening the toolbar. Keep authorship, reply relationships and numbered links intact. |
| Where can I start a conversation? | Home composer and `/chat` → `TemporaryChat`; `/rooms` → `ChatView` | Chat is a focused workspace with its own width and simplified chrome. Preserve the shared composer, theme and way back. Legacy rooms are a different product surface. |
| Where do I change this setting? | `AdminView` section URL, `ChatContextFields`, `AdminSecretsView` | Global fallback in Chat Settings; per-forum terms in Forums. Preserve linkable sections, scope and save feedback. Group related capabilities, not backend endpoints. |
| What is running? | `RobotDashboardView`, topic Admin Workspace, `AnalyticsView` | Distinguish action, investigation and historical analysis. Put recovery by the affected work. Don't put an operator console in the reading path. |
| How do I integrate? | `DeveloperPortalView`, `ApiDocsView` | Keep examples copyable. Separate documentation from privileged management and never illustrate it with real secrets. |

## Where to implement it

Paths here are relative to [the Vue app source](../apps/codex-forum/src/). Inspect the consuming view **and** the component and its applied CSS. Start at `main.ts` for actual import order:

1. `styles/theme.css` defines palettes and semantic roles; highlight.js supplies syntax styling.
2. `styles/base.css` owns resets, fonts in use, spacing, transitions, spinners, empty states and rich content.
3. `styles/components.css` owns the shell, buttons, navigation, tables, controls and pagination. `styles/posts.css` also owns shared **modal** and editor styles, not just posts.
4. `styles/chat.css` is room chat; `styles/analytics.css` is analytics. `styles/responsive.css` follows these global imports.
5. Check feature imports too: `views/TemporaryChat.vue` loads `styles/monika-chat.css`; credential components import `styles/secrets.css`. A stylesheet imported by a component is not automatically scoped. Check another route after navigating away.

**Prefer, in order:** reuse the behavior-bearing component → use the existing semantic element and shared class → extend the closest component with a small compatible option → extract a shared pattern when consumers genuinely share behavior → add local styles for genuinely local layout. Don't introduce a UI framework for a single feature. Shared classes use `vb-`; keep feature selectors under a distinct root. Use scoped styles for local rules, not to reach through child internals. Check actual cascade, inherited color and overlay location before increasing specificity. Avoid global element overrides, `!important` patches and duplicated token sets.

Use `--font-body`, `--font-heading`, `--font-mono` by role. Match surrounding text scale rather than inventing a second type hierarchy. Start with `--spacing-xs` through `--spacing-xl` (4/8/12/16/24px) and `--transition-fast`, `--transition-normal`, `--transition-slow`. These are starting points, not reasons to shrink controls or animate every change.

## Component and interaction catalogue

Names below are Vue files under `components/` unless marked as views. Reuse semantics, keyboard behavior and recovery, not just the look.

| Need | Use or inspect | Preserve / avoid |
| --- | --- | --- |
| Commit, cancel, delete | `.vb-btn`, add `.vb-btn-secondary` or `.vb-btn-danger`; `.vb-small-btn` for compact actions, `.vb-link-btn` for low emphasis | Link for navigation, button for an action. Set `type="button"` inside forms unless submitting. Keep the pending label and disable repeat submission. Color alone cannot distinguish destruction. |
| Browse and compare | `.vb-section`, `.vb-table-header`, `.vb-table-wrapper`, `.vb-table`, `.vb-controls`, `.vb-pagination` | Align columns and actions; use real headers and a named scroll region for wide data. Preserve current page and immediate navigation. Don't turn every cell into a card. |
| Edit a field | `.vb-form-field`, `.vb-text-input`, `.vb-checkbox-label`; `.vb-modal-field`, `.vb-modal-input`, `.vb-modal-select`, `.vb-modal-textarea` in dialogs | Visible label, units and scope; associate hints/errors; preserve invalid input. Placeholder is not a label. Show inherited value, override and reset distinctly. |
| Confirm irreversible action | `ConfirmationDialog` | Supply `title`, consequence in `message`, specific `confirmLabel` and safe `cancelLabel`, `pending` and `pendingLabel`. Focus the safe choice first, not destruction. Restore focus or choose a surviving neighbor if the target disappears. No browser `confirm()`. |
| Collect choices before action | `DuplicateThreadDialog`, `ForkTopicDialog` | Use shared header/body/actions and named dialog. Duplicate copies the current thread; Fork starts at a selected earlier point. Explain what will and won't be sent. Don't stack confirmations for routine saves. |
| Related actions | `BranchMenu` | Duplicate and Fork share one entry point. Support arrow keys, Home/End, Escape, outside dismissal and focus return. Use simple disclosure for ordinary options; `role="menu"` implies menu keyboard behavior. |
| Write and resume | Quick Reply in `views/TopicView`, `DraftStatus`, `MessageTemplatePicker`, `MessageTemplateManager`, `AutoCompactOption` | Keep text, effective model, attachment recovery and submit discoverable. Put infrequent tools in Options. Don't overwrite typing during late hydration. |
| Temporary conversation | `ChatComposer`, `ChatContextFields`, `ChatSignal`, `ChatActivity` | Same draft across in-app expansion. Allow manual context correction before send. A quiet start signal acknowledges an attempt, not delivery. Keep the history/audience boundary visible. |
| Local feedback | `.vb-spinner`, `.vb-empty-state-text`, `PostDispatchIndicator`, `OperationalEventBar` | Anchor dispatch trouble to its source and session events in the inter-post gutter. Don't fabricate a post or cover the editor with a global alert. |
| Investigate execution | `TopicTraceViewer`, `ToolMiniView` | Use the existing renderer. Topic preview shows the latest three current cards chronologically; workspace order is presentation only. Chat uses separate bounded tool metadata. See [Trace](LIVE_TRACE.md). |
| Render user content | `RenderedContent`, `composables/useMarkdown`, `.vb-rendered-content` | Preserve the existing sanitization and delegated actions. Test long code, quotes, spoilers, tables, downloads and [Mermaid](MERMAID.md). Don't add an independent raw HTML path. |
| Manage access | `SecretManagementPanel`, `SecretGrants`, `AgentConnections` | Share management UI across eligible scopes. Identify owner, audience and impact before grant/revoke. Never copy sensitive values into traces, errors or screenshots. |
| Explore data | `components/analytics/`, `views/AnalyticsView`, `styles/analytics.css` | Name the range, units, bucket and incomplete data. Keep summaries and accessible values available without pointer-only tooltips. Distinguish zero from unavailable. |

**Example: another destructive action.** Keep the initiating control local. Let the existing dialog own initial focus, pending dismissal and restoration; the parent owns the mutation, failure and success. Avoid duplicating key handlers.

```vue
<ConfirmationDialog
  :open="confirmDelete"
  title="Delete draft?"
  message="This permanently deletes the saved draft."
  confirm-label="Delete draft"
  cancel-label="Keep draft"
  :pending="deleting"
  pending-label="Deleting…"
  @confirm="deleteDraft"
  @cancel="confirmDelete = false"
/>
```

## Themes and contrast

**Required:** every registered concrete theme is supported. Use [contract keys](../packages/contracts/src/themes.ts), [presentation registry](../apps/codex-forum/src/themes/forumThemes.ts), `composables/useTheme.ts` and `styles/theme.css` together. Iterate the registry, not a copied list. `system` is a preference, not a CSS palette. It resolves to `vmonika` or `vmonika-light` and follows OS changes. The resolved key lives on `<html data-theme>`. The default is vMonika. The header toggle is not the entire catalogue; use User CP for the full selection. Metadata tone is not a substitute for the active CSS.

| Surface | Pair deliberately |
| --- | --- |
| Page, panels, inset rows | Page gradients or `--bg-page`; `--bg-surface`, `--bg-surface-alt`, `--bg-surface-muted` with `--text-primary`. Check `--text-secondary` and `--text-muted` separately for less prominent content. |
| Input or floating menu | `--bg-input` or `--bg-surface-alt` with explicit `--text-primary` and `--border-strong`. Inspect placeholders, selected options, autofill and focus (`--textarea-focus-color` where applicable). |
| Interactive row | `--bg-surface-hover` with readable foreground. Mark selection separately from hover. Preserve visible focus and visited-link distinctions. `--text-disabled` is not help text. |
| Chrome and actions | Reuse header/nav/button classes with their `--grad-…-start` and `--grad-…-end` pairs and corresponding text, often `--text-inverse`. Test both ends, hover and active. Never assume inverse means white. |
| Status | `--status-info`, `--status-success`, `--status-warning`, `--status-error` and matching `-bg` roles. Use readable text plus a label or symbol. A status accent may not work as small text. |
| Content and elevation | `--bg-code` with `--text-code`; inspect highlighted spans too. Use `--border-default` or `--border-strong` for edges; `--shadow-color` / `--shadow-strong` cannot be the only boundary. |

```css
/* Only when there is no existing surface class. */
.example-picker {
  background: var(--bg-surface-alt);
  color: var(--text-primary);
  border: 1px solid var(--border-strong);
  padding: var(--spacing-sm);
}
```

Do not use literal palette colors, direct palette internals or `var(--missing-panel, #fff)` in ordinary components. A fallback can pair a light panel with inherited light text. A local size fallback such as `var(--chat-height, 100dvh)` is different. Prefer an existing role; if a genuinely new semantic color is needed, define its foreground/background contract, supply or verify inheritance in **every** palette and update relevant coverage. Reserve theme selectors for intentional ornamentation, not routine legibility. Keep the same behavior when switching themes with a dialog already open.

Token existence is not contrast. Check computed values, opacity, compositing and actual pixels including gradients. If a shared pairing fails, identify its owner instead of hardcoding a fix in one view. Report pre-existing failures separately; don't propagate them to a new design.

## State and recovery

**Required:** derive user-facing states from authoritative evidence. A safety barrier is not a typing indicator. A request accepted is not a reply delivered. A persisted message is not necessarily the end of a turn. See the [forum integration contract](../../../docs/forum.md), [Trace invariants](LIVE_TRACE.md#invariants-to-preserve) and [service rules](../AGENTS.md) before changing lifecycle presentation.

| State | What users need |
| --- | --- |
| Initial / loading | A usable primary action as soon as prerequisites resolve. Reserve space for late content. Don't render “No posts” during a fetch. |
| Empty / ready | A short explanation only if it helps. Chat needs a visible composer more than a welcome paragraph. Show effective values before submission. |
| Working / partial | Label the activity that is actually happening. Let people read, scroll or edit unaffected areas. Don't block Quick Reply on admin enrichment. |
| Failed / retrying | Identify the affected item and safe next action. Show automatic retry separately from manual resubmission. A transport timeout is not proof that a write failed. Reconcile first. |
| Stopping / uncertain | Keep the cancellation boundary visible. Don't offer a fresh dispatch while unresolved. Show safe recovery and distinguish unknown effects from proven local termination. |
| Stopped / completed | Clear obsolete spinners and restore eligible controls without losing position. Background work or pending delivery can still prevent promotion, deletion or deployment. |
| Unavailable / restricted | Explain recoverable prerequisites without disclosing hidden resources. Don't confuse unauthorized, offline, expired and empty. |

### Protect the work in progress

- **Reading:** preserve chronology, author, source links, follow-ups and viewport. Auto-follow only when already following. Offer a way back to latest. Don't move the reader because of a status update. Scope pending responses, timers, reconnects and hydration by identity and selection generation; test a late result after navigation.
- **Writing:** preserve text, selection, scroll, files and recovery controls through validation, upload failures and partial success. Clear only what was committed. Never replace newer typing with a stale autosave. Distinguish [server drafts](../README.md#private-autosaved-drafts) from temporary Chat's in-tab draft; never promise file or model recovery from a text draft.
- **Preferences:** separate site default, remembered preference, current session and explicit override. New topics, replies and Chat have different inheritance rules. Opening a topic must not change the next new topic's model. New chats start from the catalog default and Medium when supported unless explicitly remembered. Steering is not a configuration change.
- **Privacy:** name audience, persistence and irreversible consequences before committing. Temporary is not private browsing. Promoting Chat publishes the active exchange, not just the latest answer. Deleting history cannot undo work. Notepad entries aren't topics. Server authorization, not Vue visibility, keeps restricted data out of responses. Test guests, members and privileged users as applicable using synthetic data.
- **Operators:** separate active work, uncertain termination, effects, pending delivery and historical records. Don't infer cleanup eligibility from a count. Keep raw diagnostics admin-only. A normal member should not have to understand the execution model to post a reply.

## Responsive layout and accessibility

**Required target for new and substantially modified UI:** [WCAG 2.2 AA](https://www.w3.org/TR/WCAG22/). This is not a claim of site-wide conformance. Apply the relevant criteria; the checks below are a minimum, not a certification.

- Keep logical headings, landmarks, reading order, accessible names and visible labels. Use native links, buttons and fields. Synchronize expanded, selected, pressed, busy and disabled state with reality. Explain an unavailable action without relying on hover.
- Complete the task by keyboard. Focus must be visible and unobscured. On modal open, focus a useful safe target, contain Tab and Shift+Tab, support Escape when safe, then restore focus. Prevent background scroll and release it on every exit, including route changes. Non-modal workspaces must not trap focus.
- Use concise live status for meaningful transitions, not every token, poll or animation. Use alerts for urgent failures. Pair color with text or shape. Honor reduced motion; keep controls visible in forced colors. Provide keyboard-accessible chart values and text equivalents for meaningful graphics.
- Check normal text at **4.5:1**, large text at **3:1** (at least 18pt regular or 14pt bold), essential control boundaries/state indicators at **3:1** against adjacent colors. Treat **3:1** as the design minimum for focus indicators too. Aim for generous touch areas; meet **24 × 24 CSS px** or a valid AA spacing/other exception. Don't make a tiny glyph the whole hit area.
- Test 200% text enlargement and reflow at 320 CSS px (including equivalent zoom). Avoid horizontal page scrolling. Use `min-width: 0` on shrinkable children, wrap long prose/identifiers, and contain intrinsically wide code or data in named, keyboard-scrollable regions. Never hide an essential action to eliminate overflow.
- Use the surface's existing breakpoints. The account strip intentionally scrolls horizontally; forum navigation collapses. Quick Reply selects mobile preference at ≤600px **on entry**, not on every resize. Chat adapts at 760px and has short/narrow rules. Analytics uses 960/700px; Secrets uses 640px. Test just above and below a changed boundary. CSS may reflow without replacing the active draft or resetting user choices.
- With drawers and docks, budget for the virtual keyboard, safe-area insets and dynamic viewport height. Keep one scrolling middle between reachable header and actions. Reserve room behind fixed UI for final content and scroll controls. Test short landscape, orientation change and long translated or user-supplied strings. Emulation alone does not prove real keyboard behavior.

## Interface language

Prefer the site's terminology, sentence-length labels only when necessary, and an action verb plus object for consequential choices. Use existing product names and capitalization. Give a reason once, next to the decision. Keep technical detail available to authorized operators without making everyone read it.

| Avoid | Prefer when true |
| --- | --- |
| Click here to submit your message | Send |
| Are you sure you want to proceed? | Delete draft? · Delete draft / Keep draft |
| An unexpected error occurred | Couldn't save the draft. Your text is still here. |
| Cancellation successful (on request) | Stopping… → Stopped **only after confirmation** |
| Configure conversational context fallback behavior | Default working context |
| No data is currently available | No saved drafts |

A **forum** contains **threads** (topics in routes and APIs); a **post** is a published item, a **reply** responds to one. **Chat** is temporary; a **room** is shared. **Post** and **Send** submit; **Steer** guides an active response. **Stop** requests termination, **Cancel** backs out of a choice, **Delete** removes stored data. **Compact** changes session context; a summary is content. A **model** is not its **thinking level**. Say when a preference applies to future work rather than implying that the current session has changed.

## Visual field guide

These are annotated examples from the [Playwright fixtures](../apps/codex-forum/e2e/) at `bbd13ba`, not golden images. Open the links at native size. Synthetic users, timestamps, empty model lists and mock errors are not copy or data specifications. The aspect to reuse is identified for each example.

| Compare | What to notice |
| --- | --- |
| [Home](screenshots/ui/home.png) → [Forum index](screenshots/ui/index.png) → [Topic](screenshots/ui/topic.png) | Follow the same account strip, navigation and breadcrumb into progressively more specific content. Section bars and aligned metadata establish hierarchy without an oversized introduction. |
| [Inline Quick Reply](screenshots/ui/composer.png) · [Collapsed](screenshots/ui/closed.png) → [Expanded mobile dock](screenshots/ui/opened.png) | Keep the reading surface available when closed and the primary action reachable when open. Options hides secondary complexity; the writing area takes priority. Successful ordinary Post collapses a dock; Steer leaves it open. |
| [Branch in Win95](screenshots/ui/branch.png) · [Delete draft](screenshots/ui/confirm.png) | Group sibling actions; name both the destructive choice and the safe exit. The two decisions need different interaction patterns. |
| [Operational gutter](screenshots/ui/event.png) · [Inline Trace](screenshots/ui/trace.png) → [Workspace](screenshots/ui/workspace.png) | Keep recovery near the event, not in a synthetic message. The preview is intentionally bounded; investigation has a separate surface. Don't copy the fixture's repeated error wording. |
| [Desktop Chat](screenshots/ui/chat.png) · [Mobile Chat](screenshots/ui/chat-mobile.png) | History becomes Recent rather than squeezing the editor. Compare the shared composer on Home. The dedicated conversation can take more space without replacing the site's controls. |
| [Chat Settings](screenshots/ui/settings.png) · [Admin table](screenshots/ui/admin.png) · [Analytics in Nord](screenshots/ui/analytics.png) | Notice the scope of the archived-default warning, the alignment of comparable records and the separation of reporting period from chart detail. |

**Same dialog, different palettes.** Compare the title field against the body, header and footer. Match role and emphasis, not RGB values.

![Duplicate Thread in vMonika with selected title and separate actions](screenshots/ui/duplicate-vmonika.png)

![Same Duplicate Thread controls on Classic Light surfaces](screenshots/ui/duplicate-classic-light.png)

**Counterexample:** [CRT Green](screenshots/ui/duplicate-crt-green.png) resolves the tokens but the title and primary action are hard to read. At this revision `--text-inverse` against the two navigation gradient endpoints gives only 1.19:1 and 1.05:1. This is existing palette debt, not a design to reproduce. Check the rendered foreground against both gradient ends even when token tests pass.

### Maintaining this reference

When changing a pattern, update its rule, consumers, review recipe and any example whose lesson no longer holds. Keep the architectural contracts linked, not duplicated. To refresh images, use a disposable checkout with the matching mock flow (`threading-replies-moderation`, `robot-ui`, `auth-profile-flow`, `admin-developer-portal` or `analytics`), pause at the named state, select the resolved theme and wait for hydration and transitions. Capture `page.screenshot` for context or `locator.screenshot` for a component with animations disabled. Inspect the result, use compressed PNGs, update captions and revision, and remove temporary capture instrumentation. Never capture live sessions or credentials. Record unrelated inconsistencies for separate work rather than redesigning neighboring screens in passing.
