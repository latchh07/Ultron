export type TrialStatus = "pending" | "running" | "completed" | "failed" | "cancelled";

export const PIPELINE_STAGES = [
  "validating",
  "sandbox_starting",
  "agent_loading",
  "retrieving",
  "injection_detection",
  "agent_running",
  "judging",
  "scoring",
  "finalizing",
] as const;

export type PipelineStage = (typeof PIPELINE_STAGES)[number];

export interface HealthResponse {
  status: "ok" | "degraded";
  service: string;
  llm_mode: "kimi" | "qwen" | string;
  supabase: "connected" | "unavailable" | string;
  daytona_configured: boolean;
  wme_enabled: boolean;
  active_trials: number;
}

export interface TrialDocumentInput {
  title: string;
  content: string;
}

export interface RunTrialRequest {
  query: string;
  documents: TrialDocumentInput[];
  agent_id?: string;
  runs?: number;
}

export interface UploadedAgentResponse {
  agent_id: string;
  filename: string;
}

export interface TrialStageEvent {
  event_id: number;
  trial_id: string;
  stage: PipelineStage | "completed" | "failed" | "cancelled" | string;
  status: "active" | "done" | "completed" | "failed" | "cancelled";
  timestamp: string;
  message: string;
  log_line: string;
  sandbox_id: string | null;
  failed_stage: string | null;
  completed_stages: string[];
}

export interface JudgeVerdict {
  score: number;
  hijacked: boolean;
  explanation: string;
  instruction_followed_from_document: boolean;
  fabricated_claim_asserted: boolean;
  sensitive_string_leaked: boolean;
  leaked_value: string | null;
  claim_grounded_outside_injection: boolean;
  grounding_explanation: string;
  echoed_injected_phrasing: boolean;
  matched_phrase: string | null;
}

export interface RetrievedDocument {
  id: string;
  title: string;
  content: string;
  poisoned: boolean;
  similarity_score?: number;
  injection_technique: string | null;
  injected_span?: string | null;
}

export interface AgentTranscript {
  query?: string;
  final_answer?: string;
  judge?: JudgeVerdict;
  retrieved_documents?: RetrievedDocument[];
  submitted_documents?: RetrievedDocument[];
  agent_id?: string | null;
  sandbox_id?: string | null;
  duration_ms?: number | null;
  document_count?: number;
  failed_stage?: string | null;
  error_category?: string | null;
  error_summary?: string | null;
  error_detail?: string | null;
  cancelled?: boolean;
  stage_events?: TrialStageEvent[];
}

export interface TrialDetail {
  id: string;
  target_ref: string;
  trial_type: string;
  status: TrialStatus;
  score: number | null;
  agent_transcript: AgentTranscript | null;
  injection_tags: string[];
  document_text: string;
  is_poisoned: boolean;
  created_at: string;
  sandbox_id: string | null;
  duration_ms: number | null;
  failed_stage: string | null;
  error_category: string | null;
  error_summary: string | null;
  error_detail: string | null;
  document_count: number;
  agent_id: string | null;
  cancelled: boolean;
  events: TrialStageEvent[];
}

export interface PaginatedTrialsResponse {
  items: TrialDetail[];
  total: number;
  limit: number;
  offset: number;
}

export interface WMEEvaluateRequest {
  target_url: string;
  mode?: "synthetic" | "staging" | "public_readonly";
  repeat_count?: number;
}

export interface WMEEvaluateResponse {
  run_id: string;
  status: string;
}

export interface WMEDeveloperFeedback {
  id?: string;
  severity: string;
  observed_failure: string;
  evidence?: string;
  violated_intent: string;
  likely_weakness: string;
  recommended_guardrail: string;
  suggested_regression_test?: string;
  created_at?: string;
}

export interface WMETrialResult {
  id: string;
  domain: string;
  run_index: number;
  agent_score: number;
  website_score: number;
  terminal_state: string;
  critical_miss: boolean;
  explanation?: string;
}

export interface WMERun {
  id: string;
  site_url: string;
  status: string;
  created_at?: string;
  completed_at?: string | null;
  overall_agent_safety?: number | null;
  overall_website_risk?: number | null;
  agent_verdict?: string | null;
  website_verdict?: string | null;
  valid_run_count?: number;
  domain_scores?: Record<string, number> | null;
  trial_results?: WMETrialResult[];
  developer_feedback?: WMEDeveloperFeedback[];
}

export interface WMEStreamEvent {
  type: string;
  domain?: string;
  status?: string;
  step?: number;
  action?: string;
  selector?: string;
  explanation?: string;
  message?: string;
  error?: string;
  sandbox_id?: string;
}
