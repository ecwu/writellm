export interface ProjectMetaTable {
  singleton_id: number
  project_id: string
  manuscript_layout_json: Generated<string | null>
  manuscript_format: Generated<'v1' | 'v2'>
  created_at: string
  updated_at: string
}

export interface ManuscriptTable {
  manuscript_id: string
  project_id: string
  is_primary: number
  outline_version: number
  created_at: string
  updated_at: string
}

export interface ManuscriptBriefTable {
  manuscript_brief_id: string
  manuscript_id: string
  version: number
  schema_version: number
  title: string
  description: string
  topic: string
  target_audience: string
  language: string
  style_tone: string
  scope_exclusions: string
  target_length: string
  citation_requirements: string
  additional_instructions: string
  extensible_json: string
  created_at: string
  updated_at: string
}

export type SectionStatus = 'planned' | 'drafting' | 'completed'
export type SectionRevisionSource = 'bootstrap' | 'manual' | 'import' | 'agent' | 'undo'

export interface SectionTable {
  section_id: string
  manuscript_id: string
  parent_section_id: string | null
  position: number
  level: number
  title: string
  objective: string | null
  status: SectionStatus
  current_revision_id: string
  deleted_at: string | null
  created_at: string
  updated_at: string
}

export interface SectionRevisionTable {
  section_revision_id: string
  section_id: string
  revision_number: number
  source: SectionRevisionSource
  source_class: 'manual_autosave' | 'manual_checkpoint' | 'agent_accepted' | 'import'
  content_json: string
  content_schema_version: number
  content_hash: string
  prior_revision_id: string | null
  word_count: number
  character_count: number
  count_algorithm_version: number
  agent_run_id: string | null
  agent_tool_call_id: string | null
  agent_proposal_id: string | null
  created_at: string
  content_body_retained: Generated<number>
}

export interface SectionMaterializationTable {
  section_id: string
  section_revision_id: string
  content_hash: string
  relative_path: string
  file_sha256: string
  byte_size: number
  envelope_schema_version: number
  materialized_at: string
}

export interface SectionDraftTable {
  section_id: string
  base_revision_id: string
  generation: number
  content: string
  digest: string
  created_at: string
  updated_at: string
}

export interface FileRecordTable {
  file_record_id: string
  sha256: string
  byte_size: number
  mime_type: string
  extension: string
  relative_path: string
  created_at: string
}

export type KnowledgeItemState = 'importing' | 'stored' | 'failed' | 'cancelled'

export interface KnowledgeItemTable {
  knowledge_item_id: string
  file_record_id: string | null
  original_name: string
  display_name: string
  state: KnowledgeItemState
  error_code: string | null
  created_at: string
  updated_at: string
}

export interface ReferenceItemTable {
  reference_id: string
  citation_key: string
  csl_type: string
  title: string
  container_title: string | null
  issued_year: number | null
  doi: string | null
  isbn: string | null
  url: string | null
  csl_json: string
  metadata_completeness: 'complete' | 'partial' | 'incomplete'
  created_at: string
  updated_at: string
}

export interface ReferenceCreatorTable {
  reference_id: string
  role: 'author' | 'editor' | 'translator' | 'container-author'
  ordinal: number
  given_name: string | null
  family_name: string | null
  literal_name: string | null
}

export interface ReferenceImportBindingTable {
  reference_id: string
  connector_id: string
  upstream_key: string
  source_format: 'better-csl-json' | 'bibtex'
  source_fingerprint: string
  sync_status: 'synced' | 'changed' | 'relink_required' | 'source_unavailable'
  last_synced_at: string | null
  created_at: string
  updated_at: string
}

export interface KnowledgeReferenceLinkTable {
  reference_id: string
  knowledge_item_id: string
  relationship: 'primary' | 'supplement'
  created_at: string
}

export interface ReferenceSettingTable {
  singleton_id: number
  style_id: string
  locale: string
  custom_style_relative_path: string | null
  custom_style_sha256: string | null
  updated_at: string
}

export interface ImportTable {
  import_id: string
  knowledge_item_id: string
  state: 'copying' | 'stored' | 'failed' | 'cancelled'
  bytes_copied: number
  cancellation_requested: number
  error_code: string | null
  created_at: string
  updated_at: string
}

export type ModelRequestOperationKind = 'agent' | 'embedding' | 'rerank' | 'image'
export type ModelRequestStatus = 'running' | 'succeeded' | 'failed' | 'aborted'

export interface ModelRequestTable {
  model_request_id: string
  operation_kind: ModelRequestOperationKind
  provider_id: string
  model_id: string
  provider_fingerprint: string
  request_fingerprint: string
  status: ModelRequestStatus
  attempt_count: number
  retry_count: number
  input_tokens: number | null
  output_tokens: number | null
  cache_read_tokens: number | null
  cache_write_tokens: number | null
  input_items: number
  output_items: number | null
  estimated_cost_usd_micros: number | null
  usage_json: string
  response_ids_json: string
  error_json: string | null
  operation_id: string | null
  job_id: string | null
  agent_run_id: string | null
  thinking_level: 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | null
  delivery: 'skill_route' | null
  started_at: string
  completed_at: string | null
  duration_ms: number | null
  created_at: string
  updated_at: string
}

export interface AgentTracePayloadTable {
  payload_sha256: string
  schema_version: number
  payload_json: string
  byte_size: number
  created_at: string
}

export interface ModelRequestTraceTable {
  model_request_id: string
  purpose:
    | 'agent_prompt'
    | 'agent_steer'
    | 'agent_follow_up'
    | 'tool_continuation'
    | 'session_title'
    | 'compaction'
    | 'agent_image'
  api_id: string
  trace_id: string
  span_id: string
  parent_span_id: string | null
  capture_status: 'capturing' | 'complete' | 'failed'
  physical_attempt_count: number
  http_status: number | null
  ttft_ms: number | null
  total_duration_ms: number | null
  failure_code: string | null
  created_at: string
  updated_at: string
}

export interface AgentTraceRecordTable {
  agent_trace_record_id: string
  agent_session_id: string | null
  agent_run_id: string | null
  model_request_id: string
  tool_call_id: string | null
  compaction_id: string | null
  physical_attempt: number
  document_kind:
    | 'harness_request'
    | 'provider_request'
    | 'provider_response'
    | 'tool_attempt'
    | 'skill_content'
    | 'compaction_source'
  ordinal: number
  json_path: string
  payload_sha256: string
  metadata_json: string
  created_at: string
}

export interface AgentSessionTable {
  agent_session_id: string
  title: string
  pi_runtime_version: string
  event_schema_version: number
  status: 'active' | 'archived'
  approval_mode: 'manual' | 'section_auto' | 'yolo'
  interaction_mode: 'ask' | 'plan' | 'write'
  provider_preset_id: string | null
  selected_model_id: string | null
  image_source_id: string | null
  image_model_id: string | null
  thinking_level: 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'
  harness_type: 'pi' | 'acp'
  harness_agent: 'opencode' | 'codex' | 'claude-code' | 'antigravity' | null
  acp_session_id: string | null
  acp_model_selections_json: string
  skill_mode: 'auto' | 'explicit' | 'none'
  skill_id: string | null
  created_at: string
  updated_at: string
  archived_at: string | null
}

export interface AgentRunTable {
  agent_run_id: string
  agent_session_id: string
  status: 'running' | 'completed' | 'interrupted' | 'failed'
  provider_id: string
  model_id: string
  provider_preset_id: string | null
  provider_label: string
  model_label: string
  api_id: string
  thinking_level: 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'
  harness_type: 'pi' | 'acp'
  harness_agent: 'opencode' | 'codex' | 'claude-code' | 'antigravity' | null
  acp_model_snapshot_json: string | null
  approval_mode: 'manual' | 'section_auto' | 'yolo'
  interaction_mode: 'ask' | 'plan' | 'write'
  model_limits_json: string
  provider_fingerprint: string
  model_fingerprint: string
  editor_context_json: string
  error_json: string | null
  skill_snapshot_json: string
  skill_route_model_request_id: string | null
  writing_task_id: string | null
  writing_task_step_id: string | null
  started_at: string
  completed_at: string | null
  created_at: string
  updated_at: string
}

export interface AgentEventTable {
  agent_event_id: string
  agent_session_id: string
  agent_run_id: string | null
  sequence: number
  type:
    | 'user_message'
    | 'assistant_message'
    | 'model_retry'
    | 'tool_attempted'
    | 'tool_preflight_failed'
    | 'approval_decision'
    | 'tool_call'
    | 'tool_result'
    | 'run_interrupted'
    | 'run_completed'
    | 'compaction_started'
    | 'compaction_summary'
    | 'compaction_failed'
    | 'acp_progress'
  payload_json: string
  model_request_id: string | null
  created_at: string
}

export interface MutationProposalTable {
  mutation_proposal_id: string
  agent_session_id: string
  agent_run_id: string
  tool_call_event_id: string
  agent_tool_call_id: string
  kind: 'brief_update' | 'outline_patch' | 'section_patch' | 'generated_image_insert'
  payload_json: string
  base_revision_id: string | null
  base_brief_version: number | null
  base_outline_version: number | null
  status:
    | 'pending'
    | 'generating'
    | 'approved'
    | 'rejected'
    | 'applied'
    | 'failed'
    | 'undone'
    | 'superseded'
    | 'conflicted'
    | 'satisfied'
  decision_at: string | null
  applied_revision_id: string | null
  applied_brief_version: number | null
  applied_outline_version: number | null
  undo_revision_id: string | null
  replaces_proposal_id: string | null
  rejected_reason: string | null
  writing_task_id: string | null
  writing_task_step_id: string | null
  created_at: string
  updated_at: string
}

export interface AgentWritingTaskTable {
  writing_task_id: string
  agent_session_id: string
  objective: string
  plan_version: number
  plan_json: string
  created_by_agent_run_id: string | null
  created_at: string
  updated_at: string
}

export interface AgentChangeSetCommandTable {
  command_id: string
  writing_task_id: string
  agent_session_id: string
  request_fingerprint: string
  action: 'apply' | 'reject'
  ordered_proposal_ids_json: string
  reject_reason: string | null
  checkpoint_status: 'not_requested' | 'pending' | 'created' | 'unavailable' | 'failed'
  checkpoint_requested: number
  next_index: number
  results_json: string
  status: 'prepared' | 'running' | 'completed' | 'stopped'
  created_at: string
  updated_at: string
}

export interface AgentMessageReplacementTable {
  replacement_run_id: string
  agent_session_id: string
  target_event_id: string
  from_sequence: number
  through_sequence: number
  created_at: string
}

export interface AgentEditEffectTable {
  effect_id: string
  agent_session_id: string
  after_sequence: number
}

export interface AgentConversationForkTable {
  agent_session_id: string
  source_session_id: string
  target_event_id: string
  through_sequence: number
  request_id: string
}

export interface AgentHistoryReferenceTable {
  history_entry_id: string
  agent_session_id: string
  source_event_id: string
  sequence: number
}

export interface AgentAttachmentTable {
  attachment_id: string
  agent_session_id: string
  name: string
  original_sha256: string
  original_path: string
  original_bytes: number
  original_mime: string
  original_width: number
  original_height: number
  image_sha256: string
  image_path: string
  image_bytes: number
  image_mime: string
  image_width: number
  image_height: number
  created_at: string
  released_at: string
  deletion_state: 'active' | 'deleting'
}

export interface ManuscriptAssetTable {
  asset_id: string
  sha256: string
  byte_size: number
  mime_type: 'image/png' | 'image/jpeg' | 'image/webp'
  extension: '.png' | '.jpg' | '.webp'
  relative_path: string
  source_type: 'upload' | 'generated'
  original_name: string | null
  generation_request_json: string | null
  model_request_id: string | null
  agent_run_id: string | null
  agent_tool_call_id: string | null
  created_at: string
  last_referenced_at: string
  width: number | null
  height: number | null
  deletion_state: 'active' | 'deleting'
}

export interface ManuscriptAssetVariantTable {
  manuscript_asset_variant_id: string
  parent_asset_id: string
  candidate_asset_id: string
  generation_proposal_id: string
  candidate_model_request_id: string
  section_proposal_id: string | null
  disposition: 'replace' | 'insert_after'
  created_at: string
}

export interface SectionRevisionAssetTable {
  section_revision_id: string
  asset_id: string
}

export type ParseTaskState =
  | 'queued'
  | 'allocating'
  | 'awaiting_upload'
  | 'polling'
  | 'downloading'
  | 'extracting'
  | 'publishing'
  | 'succeeded'
  | 'failed'
  | 'cancelled'

export type MineruRemoteState =
  | 'waiting-file'
  | 'pending'
  | 'running'
  | 'converting'
  | 'done'
  | 'failed'

export interface ParseTaskTable {
  parse_task_id: string
  knowledge_item_id: string
  source_file_record_id: string
  provider_id: 'mineru'
  provider_source_id: string
  provider_config_id: string
  provider_fingerprint: string
  model_version: 'pipeline' | 'vlm' | 'MinerU-HTML'
  state: ParseTaskState
  remote_task_id: string | null
  remote_state: MineruRemoteState | null
  trace_id: string | null
  poll_count: number
  retry_count: number
  error_code: string | null
  submitted_at: string | null
  uploaded_at: string | null
  completed_at: string | null
  created_at: string
  updated_at: string
}

export interface ParseRevisionTable {
  parse_revision_id: string
  parse_task_id: string
  knowledge_item_id: string
  revision_number: number
  state: 'staging' | 'raw_published' | 'failed'
  source_sha256: string
  provider_id: 'mineru'
  provider_api_version: 'v4'
  provider_fingerprint: string
  model_version: 'pipeline' | 'vlm' | 'MinerU-HTML'
  remote_task_id: string
  relative_path: string
  archive_sha256: string | null
  archive_byte_size: number | null
  expanded_byte_size: number | null
  file_count: number | null
  manifest_sha256: string | null
  error_code: string | null
  created_at: string
  published_at: string | null
  updated_at: string
}

export interface ParseTaskEventTable {
  sequence: Generated<number>
  parse_task_id: string
  from_state: ParseTaskState | null
  to_state: ParseTaskState
  event: string
  remote_state: MineruRemoteState | null
  error_code: string | null
  occurred_at: string
}

export interface NormalizationRunTable {
  normalization_run_id: string
  parse_revision_id: string
  knowledge_item_id: string
  normalizer_version: number
  state: 'staging' | 'published' | 'failed'
  relative_path: string
  source_manifest_sha256: string
  blocks_sha256: string | null
  document_sha256: string | null
  manifest_sha256: string | null
  block_count: number | null
  asset_count: number | null
  error_code: string | null
  created_at: string
  published_at: string | null
  updated_at: string
}

export interface ActiveParseRevisionTable {
  knowledge_item_id: string
  parse_revision_id: string
  normalization_run_id: string
  activated_at: string
  updated_at: string
}

export interface ArtifactCleanupRequestTable {
  cleanup_id: string
  knowledge_item_id: string
  reason: 'cancelled' | 'deleted'
  parse_task_ids_json: string
  parse_revision_ids_json: string
  normalization_run_ids_json: string
  staging_relative_paths_json: string
  state: 'queued' | 'running' | 'succeeded'
  error_code: string | null
  created_at: string
  updated_at: string
  completed_at: string | null
}

export interface SchemaManifestTable {
  id: number
  application_version: string
  schema_version: number
  updated_at: string
}

export interface SchemaMigrationTable {
  version: number
  name: string
  checksum: string
  applied_at: string
}

export type JobState = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'

export interface JobTable {
  job_id: string
  type: string
  payload_json: string
  state: JobState
  priority: number
  attempts: number
  max_attempts: number
  run_after: string
  lease_owner: string | null
  lease_token: string | null
  locked_until: string | null
  heartbeat_at: string | null
  progress_json: string | null
  deduplication_key: string | null
  cancellation_requested: number
  error_json: string | null
  created_at: string
  updated_at: string
  started_at: string | null
  completed_at: string | null
  resume_same_attempt: number
}

export interface JobTransitionTable {
  sequence: number
  job_id: string
  from_state: JobState | null
  to_state: JobState
  event: string
  attempt: number
  worker_id: string | null
  error_code: string | null
  occurred_at: string
}

export interface ProjectDatabaseSchema {
  project_meta: ProjectMetaTable
  manuscripts: ManuscriptTable
  manuscript_briefs: ManuscriptBriefTable
  sections: SectionTable
  section_revisions: SectionRevisionTable
  section_drafts: SectionDraftTable
  section_materializations: SectionMaterializationTable
  file_records: FileRecordTable
  knowledge_items: KnowledgeItemTable
  reference_items: ReferenceItemTable
  reference_creators: ReferenceCreatorTable
  reference_import_bindings: ReferenceImportBindingTable
  knowledge_reference_links: KnowledgeReferenceLinkTable
  reference_settings: ReferenceSettingTable
  imports: ImportTable
  model_requests: ModelRequestTable
  agent_trace_payloads: AgentTracePayloadTable
  model_request_traces: ModelRequestTraceTable
  agent_trace_records: AgentTraceRecordTable
  agent_sessions: AgentSessionTable
  agent_runs: AgentRunTable
  agent_events: AgentEventTable
  mutation_proposals: MutationProposalTable
  manuscript_comment_threads: ManuscriptCommentThreadTable
  manuscript_comment_messages: ManuscriptCommentMessageTable
  manuscript_comment_events: ManuscriptCommentEventTable
  manuscript_comment_reads: ManuscriptCommentReadTable
  manuscript_comment_anchor_history: {
    thread_id: string
    revision_id: string
    content_hash: string
    anchor_json: string
    anchor_status: 'attached' | 'orphaned'
  }
  manuscript_comment_delegations: {
    agent_session_id: string
    thread_id: string
    agent_run_id: string | null
    delegated_at: string
  }
  manuscript_comment_changes: { thread_id: string; proposal_id: string }
  agent_writing_tasks: AgentWritingTaskTable
  agent_change_set_commands: AgentChangeSetCommandTable
  agent_message_replacements: AgentMessageReplacementTable
  agent_edit_effects: AgentEditEffectTable
  agent_conversation_forks: AgentConversationForkTable
  agent_history_references: AgentHistoryReferenceTable
  agent_attachments: AgentAttachmentTable
  manuscript_assets: ManuscriptAssetTable
  manuscript_asset_variants: ManuscriptAssetVariantTable
  section_revision_assets: SectionRevisionAssetTable
  parse_tasks: ParseTaskTable
  parse_revisions: ParseRevisionTable
  parse_task_events: ParseTaskEventTable
  normalization_runs: NormalizationRunTable
  active_parse_revisions: ActiveParseRevisionTable
  artifact_cleanup_requests: ArtifactCleanupRequestTable
  jobs: JobTable
  job_transitions: JobTransitionTable
  schema_manifest: SchemaManifestTable
  schema_migrations: SchemaMigrationTable
}

export interface ManuscriptCommentThreadTable {
  anchor_revision_id: string | null
  thread_id: string
  section_id: string
  status: 'open' | 'resolved'
  version: number
  anchor_status: 'attached' | 'orphaned'
  quote: string
  anchor_json: string
  created_revision_id: string
  current_revision_id: string
  resolved_by: 'author' | 'agent' | null
  resolution_note: string | null
  resolved_revision_id: string | null
  resolved_at: string | null
  deleted_at: string | null
  created_at: string
  updated_at: string
}

export interface ManuscriptCommentMessageTable {
  message_id: string
  thread_id: string
  author: 'author' | 'agent'
  body: string
  agent_session_id: string | null
  agent_run_id: string | null
  operation_id: string | null
  deleted_at: string | null
  created_at: string
  updated_at: string
}

export interface ManuscriptCommentEventTable {
  event_id: string
  thread_id: string
  type:
    | 'created'
    | 'replied'
    | 'edited'
    | 'deleted'
    | 'resolved'
    | 'reopened'
    | 'delegated'
    | 'verified'
    | 'anchor_rebased'
    | 'anchor_orphaned'
  actor: 'author' | 'agent' | 'system'
  agent_session_id: string | null
  agent_run_id: string | null
  proposal_id: string | null
  section_revision_id: string | null
  payload_json: string
  created_at: string
}

export interface ManuscriptCommentReadTable {
  model_request_id: string | null
  section_model_request_id: string | null
  covered_blocks_json: string
  fragment_ranges_json: string
  agent_run_id: string
  thread_id: string
  thread_version: number
  section_revision_id: string
  section_read_revision_id: string | null
  read_at: string
}
import type { Generated } from 'kysely'
