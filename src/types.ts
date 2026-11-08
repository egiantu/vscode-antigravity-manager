export interface TranscriptToolCall {
  name: string;
  args?: Record<string, unknown>;
}

export interface TranscriptMedia {
  mime_type: string;
  uri: string;
}

export interface TranscriptStep {
  step_index: number;
  source: 'USER_EXPLICIT' | 'MODEL' | 'SYSTEM' | string;
  type: 'USER_INPUT' | 'PLANNER_RESPONSE' | 'GENERIC' | string;
  status: 'DONE' | 'ERROR' | string;
  created_at: string;
  content?: string;
  thinking?: string;
  tool_calls?: TranscriptToolCall[];
  media?: TranscriptMedia[];
  truncated_fields?: string[];
  input_tokens?: number;
  cache_read_tokens?: number;
  output_tokens?: number;
}

export interface ArtifactInfo {
  name: string;
  filePath: string;
  updatedAt: Date;
  isScratch: boolean;
}

export interface ConversationSummary {
  id: string;
  title: string;
  folderPath: string;
  transcriptPath: string;
  fullTranscriptPath: string;
  createdAt: Date;
  updatedAt: Date;
  stepCount: number;
  artifacts: ArtifactInfo[];
  scratchFiles: ArtifactInfo[];
}

export interface ProjectInfo {
  name: string;
  folderPath: string;
  source: 'scratch' | 'custom';
  hasAgentsCustomization: boolean;
  customizationFiles: string[];
  updatedAt: Date;
}

