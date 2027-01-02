import type {
  AdminForumDto,
  ChatContextOption,
  AttachmentDto,
  AuthIdentityDto,
  ChatCategoryDto,
  ChatMessageDto,
  ChatRoomDto,
  CloneOperationDto,
  CompactionCheckpointDispatchDto,
  CompactionOperationDto,
  DeploymentAdmissionCancelResponseDto,
  DeploymentAdmissionResultDto,
  DeploymentAdmissionStatusDto,
  ExternalRefDto,
  ForkOperationDto,
  ForumDto,
  ForumThemeKey,
  IdentityDto,
  InviteDto,
  MessageDraftDto,
  MessageTemplateDto,
  NotepadEntryDto,
  PlanDto,
  PostDto,
  RobotPersonaDto,
  RobotStateDto,
  SessionDto,
  SessionInspectorDto,
  SessionMessageDto,
  ToolRunDto,
  TopicAutoRunDto,
  TopicCompactionStateDto,
  TopicDto,
  TopicOperationalEventDto,
  TopicPostDispatchProjectionDto,
  UserFileDto,
  UserPostHistoryItemDto,
  UserPostHistoryResponseDto,
  WebAuthnCredentialDto,
} from '@irrigationreal/codex-forum-contracts';
import type {
  CloneOperation,
  CompactionOperation,
  ExternalRef,
  ForkOperation,
  IdentityPrivate,
  MessageDraft,
  MessageTemplate,
  NotepadEntry,
  PlanArtifact,
  RobotState,
  ToolRunSummary,
  TopicOperationalEvent,
  TopicPostDispatchProjection,
  UserFile,
  WebAuthnCredential,
} from '@irrigationreal/codex-forum-core';

import type { ChatCategoryRow, ChatMessageRow, ChatRoomRow } from '../db';
import type { TopicCompactionState } from '../services/compactionService';
import type {
  DeploymentAdmissionCoordinator,
  DeploymentAdmissionResult,
} from '../services/deploymentAdmissionCoordinator';
import type {
  Attachment,
  ForumReadModel,
  IdentityReadModel,
  Invite,
  Plan,
  PostReadModel,
  RobotPersona,
  Session,
  SessionInspector,
  SessionMessage,
  ToolRun,
  TopicAutoRun,
  TopicReadModel,
  UserPostHistoryItem,
} from './domain';

type ChatCategorySummaryRow = ChatCategoryRow & { room_count: number };

export function mapTopicPostDispatchProjectionToDto(
  projection: TopicPostDispatchProjection
): TopicPostDispatchProjectionDto {
  return {
    topicId: projection.topicId,
    polling: projection.polling,
    current: projection.current.map((item) => ({ ...item })),
    attempts: projection.attempts.map((attempt) => ({ ...attempt })),
  };
}

export function mapDeploymentAdmissionResultToDto(result: DeploymentAdmissionResult): DeploymentAdmissionResultDto {
  return { ...result, blockers: result.blockers.map((blocker) => ({ ...blocker })) };
}

export function mapDeploymentAdmissionStatusToDto(
  status: ReturnType<DeploymentAdmissionCoordinator['getStatus']>
): DeploymentAdmissionStatusDto {
  return { ...status };
}

export function mapDeploymentAdmissionCancelResponseToDto(
  result: ReturnType<DeploymentAdmissionCoordinator['cancel']>
): DeploymentAdmissionCancelResponseDto {
  return { ...result };
}

export function mapCloneOperationToDto(operation: CloneOperation): CloneOperationDto {
  return {
    id: operation.id,
    sourceTopicId: operation.sourceTopicId,
    status: operation.status,
    childTopicId: operation.childTopicId,
    errorMessage: operation.errorMessage,
    createdAt: operation.createdAt,
    startedAt: operation.startedAt,
    finishedAt: operation.finishedAt,
  };
}

export function mapForkOperationToDto(operation: ForkOperation): ForkOperationDto {
  return {
    id: operation.id,
    sourceTopicId: operation.sourceTopicId,
    boundaryPostId: operation.boundaryPostId,
    model: operation.model,
    reasoningEffort: operation.reasoningEffort,
    status: operation.status,
    childTopicId: operation.childTopicId,
    errorMessage: operation.errorMessage,
    createdAt: operation.createdAt,
    startedAt: operation.startedAt,
    finishedAt: operation.finishedAt,
  };
}

export function mapMessageDraftToDto(
  draft: MessageDraft,
  presentation: { destinationName?: string | null; canContinue?: boolean } = {}
): MessageDraftDto {
  return {
    id: draft.id,
    context: draft.context,
    forumId: draft.forumId,
    topicId: draft.topicId,
    title: draft.title,
    body: draft.body,
    options: draft.options,
    revision: draft.revision,
    createdAt: draft.createdAt,
    updatedAt: draft.updatedAt,
    expiresAt: draft.expiresAt,
    destinationName: presentation.destinationName ?? null,
    canContinue: presentation.canContinue ?? false,
  };
}

export function mapNotepadEntryToDto(entry: NotepadEntry): NotepadEntryDto {
  return {
    id: entry.id,
    contentFormat: entry.contentFormat,
    title: entry.title,
    body: entry.body,
    tags: entry.tags,
    pinned: entry.pinned,
    revision: entry.revision,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
    expiresAt: entry.expiresAt,
  };
}

export function mapMessageTemplateToDto(template: MessageTemplate): MessageTemplateDto {
  return {
    id: template.id,
    scope: template.scope,
    name: template.name,
    category: template.category,
    body: template.body,
    threadTitle: template.threadTitle,
    forumScope: template.forumScope,
    forumIds: template.forumIds,
    contexts: template.contexts,
    enabled: template.enabled,
    sortOrder: template.sortOrder,
    revision: template.revision,
    createdAt: template.createdAt,
    updatedAt: template.updatedAt,
  };
}

export function mapTopicToDto(topic: TopicReadModel): TopicDto {
  const dto: TopicDto = {
    id: topic.id,
    forumId: topic.forumId,
    title: topic.title,
    status: topic.status as TopicDto['status'],
    autoCompactEnabled: topic.autoCompactEnabled ?? false,
    autoCompactRevision: topic.autoCompactRevision ?? 0,
    tags: topic.tags,
    createdBy: topic.createdBy,
    createdAt: topic.createdAt,
    updatedAt: topic.updatedAt,
  };
  if (topic.tenantId !== undefined) dto.tenantId = topic.tenantId;
  if (topic.robotMode != null) dto.robotMode = topic.robotMode;
  if (topic.createdByName !== undefined) dto.createdByName = topic.createdByName;
  if (topic.postCount !== undefined) dto.postCount = topic.postCount;
  if (topic.lastPostAuthorId !== undefined) dto.lastPostAuthorId = topic.lastPostAuthorId;
  if (topic.lastPostAuthorName !== undefined) dto.lastPostAuthorName = topic.lastPostAuthorName;
  if (topic.lastPostAt !== undefined) dto.lastPostAt = topic.lastPostAt;
  return dto;
}

export function mapChatContextOption(
  forum: import('../db').ForumRow,
  chatContext: ChatContextOption['chatContext']
): ChatContextOption {
  return { id: forum.id, name: forum.name, visibility: forum.visibility, chatContext };
}

export function mapAdminForumToDto(
  forum: import('../db').ForumRow,
  topicCount: number,
  chatContext: ChatContextOption['chatContext']
): AdminForumDto {
  return {
    id: forum.id,
    parentForumId: forum.parent_forum_id,
    category: forum.category,
    name: forum.name,
    description: forum.description,
    cwd: forum.cwd,
    prePrompt: forum.pre_prompt,
    chatContext,
    status: forum.status as AdminForumDto['status'],
    visibility: forum.visibility as AdminForumDto['visibility'],
    archivedAt: forum.archived_at,
    topicCount,
    createdAt: forum.created_at,
    updatedAt: forum.updated_at,
  };
}


export function mapForumToDto(forum: ForumReadModel): ForumDto {
  return {
    id: forum.id,
    ...(forum.tenantId !== undefined && { tenantId: forum.tenantId }),
    ...(forum.parentForumId !== undefined && { parentForumId: forum.parentForumId }),
    ...(forum.category !== undefined && { category: forum.category }),
    name: forum.name,
    ...(forum.description !== undefined && { description: forum.description }),
    status: forum.status as ForumDto['status'],
    visibility: forum.visibility as ForumDto['visibility'],
    ...(forum.archivedAt !== undefined && { archivedAt: forum.archivedAt }),
    threadCount: forum.threadCount ?? 0,
    postCount: forum.postCount ?? 0,
    lastPost: forum.lastPost ?? null,
    createdAt: forum.createdAt,
    updatedAt: forum.updatedAt,
  };
}

export function mapPostToDto(post: PostReadModel): PostDto {
  return {
    id: post.id,
    topicId: post.topicId,
    ...(post.tenantId !== undefined && { tenantId: post.tenantId }),
    ...(post.parentPostId !== undefined && { parentPostId: post.parentPostId }),
    authorId: post.authorId,
    body: post.body,
    ...(post.sourceMessageId !== undefined && { sourceMessageId: post.sourceMessageId }),
    silent: post.silent,
    followUp: post.followUp,
    createdAt: post.createdAt,
    ...(post.editedAt !== undefined && { editedAt: post.editedAt }),
    ...(post.deletedAt !== undefined && { deletedAt: post.deletedAt }),
    ...(post.reactionCounts !== undefined && { reactionCounts: post.reactionCounts }),
  };
}

export function mapChatCategoryRowToDto(category: ChatCategorySummaryRow): ChatCategoryDto {
  return {
    id: category.id,
    name: category.name,
    description: category.description ?? null,
    visibility: category.visibility as ChatCategoryDto['visibility'],
    roomCount: category.room_count ?? 0,
    createdAt: category.created_at,
    updatedAt: category.updated_at,
  };
}

export function mapChatRoomRowToDto(room: ChatRoomRow): ChatRoomDto {
  return {
    id: room.id,
    categoryId: room.category_id,
    name: room.name,
    status: room.status as ChatRoomDto['status'],
    visibility: room.visibility as ChatRoomDto['visibility'],
    messageCount: room.message_count ?? 0,
    lastMessageAt: room.last_message_at ?? null,
    lastMessageAuthorName: room.last_message_author_name ?? null,
    createdAt: room.created_at,
    updatedAt: room.updated_at,
  };
}

export function mapChatMessageRowToDto(message: ChatMessageRow): ChatMessageDto {
  return {
    id: message.id,
    roomId: message.room_id,
    author: {
      id: message.author_id,
      displayName: message.author_name,
      avatarUrl: message.author_avatar_url ?? null,
    },
    body: message.body,
    createdAt: message.created_at,
    editedAt: message.edited_at ?? null,
    expiresAt: message.expires_at ?? null,
    attachments: [],
  };
}

export function mapAttachmentToDto(attachment: Attachment): AttachmentDto {
  return {
    id: attachment.id,
    postId: attachment.postId,
    filename: attachment.filename,
    mimeType: attachment.mimeType,
    sizeBytes: attachment.sizeBytes,
    createdAt: attachment.createdAt,
    deletedAt: attachment.deletedAt ?? null,
  };
}

export function mapUserFileToDto(file: UserFile): UserFileDto {
  return {
    id: file.id,
    ownerId: file.ownerIdentityId,
    filename: file.filename,
    mimeType: file.mimeType,
    sizeBytes: file.sizeBytes,
    standalone: file.standalone,
    visibility: file.visibility,
    expiresAt: file.expiresAt,
    revision: file.revision,
    blobState: file.blobState,
    associations: file.associations.map((association) => ({
      id: association.id,
      postId: association.postId,
      topicId: association.topicId,
      topicTitle: association.topicTitle,
      postNumber: association.postNumber,
      filename: association.filename,
      mimeType: association.mimeType,
      deletedAt: association.deletedAt,
    })),
    createdAt: file.createdAt,
    updatedAt: file.updatedAt,
  };
}

export function mapWebAuthnCredentialToDto(credential: WebAuthnCredential): WebAuthnCredentialDto {
  return {
    id: credential.id,
    name: credential.name,
    transports: credential.transports,
    deviceType: credential.deviceType,
    backedUp: credential.backedUp,
    createdAt: credential.createdAt,
    lastUsedAt: credential.lastUsedAt,
  };
}

export function mapIdentityToDto(identity: IdentityReadModel): IdentityDto {
  const dto: IdentityDto = {
    id: identity.id,
    displayName: identity.displayName,
    kind: identity.kind as IdentityDto['kind'],
    createdAt: identity.createdAt,
    updatedAt: identity.updatedAt,
  };
  if (identity.tenantId !== undefined) dto.tenantId = identity.tenantId;
  if (identity.parentIdentityId !== undefined) dto.parentIdentityId = identity.parentIdentityId;
  if (identity.avatarUrl !== undefined) dto.avatarUrl = identity.avatarUrl;
  if (identity.location !== undefined) dto.location = identity.location;
  if (identity.signature !== undefined) dto.signature = identity.signature;
  if (identity.theme !== undefined) dto.theme = identity.theme as ForumThemeKey | null;
  if (identity.postCount !== undefined) dto.postCount = identity.postCount;
  if (identity.rank !== undefined) dto.rank = identity.rank;
  if (identity.joinDate !== undefined) dto.joinDate = identity.joinDate;
  return dto;
}

/** Maps private authenticated-self state without exposing it through public identity DTOs. */
export function mapAuthenticatedIdentityToDto(identity: IdentityPrivate): AuthIdentityDto {
  return {
    id: identity.id,
    displayName: identity.displayName,
    kind: identity.kind,
    username: identity.username,
    parentIdentityId: identity.parentIdentityId,
    avatarUrl: identity.avatarUrl,
    location: identity.location,
    signature: identity.signature,
    theme: identity.theme as ForumThemeKey | null | undefined,
    hasPrivateEmail: Boolean(identity.privateEmail),
    hasPassword: Boolean(identity.passwordHash),
    quickReplyDesktopMode: identity.quickReplyDesktopMode ?? null,
    quickReplyMobileMode: identity.quickReplyMobileMode ?? null,
  };
}

export function mapUserPostHistoryItemToDto(item: UserPostHistoryItem): UserPostHistoryItemDto {
  return {
    postId: item.postId,
    topicId: item.topicId,
    topicTitle: item.topicTitle,
    forumId: item.forumId,
    forumName: item.forumName,
    createdAt: item.createdAt,
    excerpt: item.excerpt,
  };
}

export function mapUserPostHistoryResponseToDto(response: UserPostHistoryResponseDto): UserPostHistoryResponseDto {
  return response;
}

export function mapRobotPersonaToDto(persona: RobotPersona): RobotPersonaDto {
  return {
    key: persona.key,
    forumId: persona.forumId,
    displayName: persona.displayName,
    description: persona.description,
    accentColor: persona.accentColor,
    avatarUrl: persona.avatarUrl,
    signature: persona.signature,
    createdAt: persona.createdAt,
    updatedAt: persona.updatedAt,
  };
}

export function mapExternalRefToDto(ref: ExternalRef): ExternalRefDto {
  const dto: ExternalRefDto = {
    id: ref.id,
    surfaceId: ref.surfaceId,
    surfaceKind: ref.surfaceKind as ExternalRefDto['surfaceKind'],
    externalId: ref.externalId,
    kind: ref.kind as ExternalRefDto['kind'],
  };
  if (ref.scope !== undefined) dto.scope = ref.scope;
  if (ref.scopeKind !== undefined) dto.scopeKind = ref.scopeKind as Exclude<ExternalRefDto['scopeKind'], undefined>;
  if (ref.mappedForumId !== undefined) dto.mappedForumId = ref.mappedForumId;
  if (ref.mappedTopicId !== undefined) dto.mappedTopicId = ref.mappedTopicId;
  if (ref.mappedPostId !== undefined) dto.mappedPostId = ref.mappedPostId;
  if (ref.mappedIdentityId !== undefined) dto.mappedIdentityId = ref.mappedIdentityId;
  return dto;
}

export function mapPlanToDto(plan: Plan): PlanDto {
  return {
    id: plan.id,
    content: plan.content,
    summary: plan.summary ?? null,
    parentPostId: plan.parentPostId ?? null,
    visibility: plan.visibility as PlanDto['visibility'],
    createdAt: plan.createdAt,
    updatedAt: plan.updatedAt,
  };
}

export function mapToolRunToDto(run: ToolRun): ToolRunDto {
  return {
    id: run.id,
    tool: run.tool,
    parentPostId: run.parentPostId ?? null,
    callId: run.callId ?? null,
    parentCallId: run.parentCallId ?? null,
    nestedCalls: run.nestedCalls ?? null,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt ?? null,
    exitCode: run.exitCode ?? null,
    command: run.command ?? null,
    filesTouched: run.filesTouched ?? null,
    outputSummary: run.outputSummary ?? null,
    redactionsApplied: run.redactionsApplied,
    visibility: run.visibility as ToolRunDto['visibility'],
  };
}

function mapPlanArtifactToDto(plan: PlanArtifact): PlanDto {
  return {
    id: plan.id,
    content: plan.content,
    ...(plan.summary !== undefined && { summary: plan.summary }),
    visibility: plan.visibility as PlanDto['visibility'],
    createdAt: plan.createdAt,
    updatedAt: plan.updatedAt,
  };
}

function mapToolRunSummaryToDto(run: ToolRunSummary): ToolRunDto {
  return {
    id: run.id,
    tool: run.tool,
    ...(run.callId !== undefined && { callId: run.callId }),
    ...(run.parentCallId !== undefined && { parentCallId: run.parentCallId }),
    ...(run.nestedCalls !== undefined && { nestedCalls: run.nestedCalls }),
    startedAt: run.startedAt,
    ...(run.finishedAt !== undefined && { finishedAt: run.finishedAt }),
    ...(run.exitCode !== undefined && { exitCode: run.exitCode }),
    ...(run.command !== undefined && { command: run.command }),
    ...(run.filesTouched !== undefined && { filesTouched: run.filesTouched }),
    ...(run.outputSummary !== undefined && { outputSummary: run.outputSummary }),
    redactionsApplied: run.redactionsApplied,
    visibility: run.visibility as ToolRunDto['visibility'],
  };
}

export function mapTopicOperationalEventToDto(
  event: TopicOperationalEvent,
  includeDetail: boolean
): TopicOperationalEventDto {
  return { ...event, detail: includeDetail ? event.detail : null };
}

export function mapCompactionOperationToDto(operation: CompactionOperation): CompactionOperationDto {
  return { ...operation };
}

export function mapTopicCompactionStateToDto(state: TopicCompactionState): TopicCompactionStateDto {
  return {
    active: state.active ? mapCompactionOperationToDto(state.active) : null,
    latest: state.latest ? mapCompactionOperationToDto(state.latest) : null,
    checkpointDispatch: state.checkpointDispatch
      ? {
          status: state.checkpointDispatch.status as CompactionCheckpointDispatchDto['status'],
          errorMessage: state.checkpointDispatch.error_message,
        }
      : null,
  };
}

export function mapRobotStateToDto(state: RobotState): RobotStateDto {
  return {
    topicId: state.topicId,
    sessionId: state.sessionId,
    activity: state.activity as RobotStateDto['activity'],
    model: state.model ?? null,
    reasoningEffort: state.reasoningEffort ?? null,
    lastUpdatedAt: state.lastUpdatedAt,
    lastTurnError: state.lastTurnError ?? null,
    currentPlan: state.currentPlan ? mapPlanArtifactToDto(state.currentPlan) : null,
    recentToolRuns: state.recentToolRuns.map(mapToolRunSummaryToDto),
  };
}

export function mapTopicAutoRunToDto(autoRun: TopicAutoRun): TopicAutoRunDto {
  return {
    topicId: autoRun.topicId,
    enabled: autoRun.enabled,
    context: autoRun.context,
    worker: autoRun.worker as TopicAutoRunDto['worker'],
    model: autoRun.model ?? null,
    reasoningEffort: autoRun.reasoningEffort ?? null,
    maxReplies: autoRun.maxReplies,
    replyCount: autoRun.replyCount,
    status: autoRun.status,
    lastRunAt: autoRun.lastRunAt ?? null,
    lastReplyAt: autoRun.lastReplyAt ?? null,
    lastSummary: autoRun.lastSummary ?? null,
    lastNotes: autoRun.lastNotes ?? null,
    lastError: autoRun.lastError ?? null,
    steerMessage: autoRun.steerMessage ?? null,
    createdAt: autoRun.createdAt ?? null,
    updatedAt: autoRun.updatedAt ?? null,
  };
}

export function mapSessionToDto(session: Session): SessionDto {
  return {
    id: session.id,
    topicId: session.topicId,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    status: session.status as SessionDto['status'],
  };
}

export function mapSessionMessageToDto(message: SessionMessage): SessionMessageDto {
  return {
    id: message.id,
    sessionId: message.sessionId,
    role: message.role as SessionMessageDto['role'],
    content: message.content,
    createdAt: message.createdAt,
    visibility: message.visibility as SessionMessageDto['visibility'],
  };
}

export function mapSessionInspectorToDto(inspector: SessionInspector): SessionInspectorDto {
  return {
    session: mapSessionToDto(inspector.session),
    messages: inspector.messages.map(mapSessionMessageToDto),
    toolRuns: inspector.toolRuns.map(mapToolRunToDto),
    plans: inspector.plans.map(mapPlanToDto),
    artifacts: inspector.artifacts.map((artifact) => ({
      id: artifact.id,
      kind: artifact.kind,
      label: artifact.label,
      visibility: artifact.visibility as SessionInspectorDto['artifacts'][number]['visibility'],
    })),
  };
}

export function mapInviteToDto(invite: Invite): InviteDto {
  return {
    id: invite.id,
    code: invite.code,
    createdBy: invite.createdBy,
    maxUses: invite.maxUses,
    uses: invite.uses,
    expiresAt: invite.expiresAt,
    createdAt: invite.createdAt,
  };
}
