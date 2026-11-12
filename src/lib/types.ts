export type Modality =
  | 'text'
  | 'image-understanding'
  | 'image-generation'
  | 'video-generation'
  | 'audio'
  | 'unknown';

export type RequestForm = 'sync' | 'stream' | 'async-task' | 'unknown';

export type MaterialForm = 'inline' | 'url' | 'asset' | 'none' | 'unknown';

/** strong: 原文几乎只有一种解释；medium: 需一个字段佐证；weak: 只是包装词；pending: 无法定性 */
export type Determinism = 'strong' | 'medium' | 'weak' | 'pending';

export interface ExtractedFields {
  httpStatus?: number;
  errorCode?: string;
  errorMessage?: string;
  errorType?: string;
  model?: string;
  user?: string;
  group?: string;
  endpoint?: string;
  upstreamEndpoint?: string;
  finalAccount?: string;
  taskId?: string;
  upstreamTaskId?: string;
  requestId?: string;
  stage?: string;
  /** 异步任务状态：queued / processing / failed / succeeded */
  taskStatus?: string;
  /** 异步任务是否已到终态 */
  isFinal?: boolean;
  createdAt?: string;
  finishedAt?: string;
  elapsedMs?: number;
  materialUrl?: string;
  materialForm?: MaterialForm;
  bodyRecorded?: boolean;
  contentChars?: number;
  imageCount?: number;
  modality?: Modality;
  form?: RequestForm;
  rawJson?: unknown;
  notes?: string[];
}

export interface NextStep {
  action: string;
  ifSuccess: string;
  ifFail: string;
  cost?: string;
}

export interface Evidence {
  kind: '原文' | '字段' | '推断' | 'OCR';
  text: string;
}

export interface RuleHit {
  ruleId: string;
  group: string;
  title: string;
  determinism: Determinism;
  positionLayer: string;
  responsibilityLayer: string;
  cause: string;
  customerCause: string;
  customerFix: string;
  internalAction: string;
  quote: string;
  score: number;
}

export interface RedlineResult {
  level: 'ok' | 'warn' | 'block';
  issues: string[];
  customerScript: string;
}

export interface Diagnosis {
  version: string;
  createdAt: string;
  modality: Modality;
  form: RequestForm;
  material: MaterialForm;
  title: string;
  positionLayer: string;
  responsibilityLayer: string;
  confidence: Determinism;
  cause: string;
  evidence: Evidence[];
  excluded: string[];
  nextSteps: NextStep[];
  pending: string[];
  scopeHint: string;
  customerScript: string;
  internalNote: string;
  redline: RedlineResult;
  hits: RuleHit[];
  extracted: ExtractedFields;
  llm: { used: boolean; model?: string; error?: string; note?: string };
  rawInput: string;
}

export interface RuleDef {
  id: string;
  group: string;
  title: string;
  priority: number;
  determinism: Determinism;
  modalities?: Modality[];
  when: {
    all?: string[];
    any?: string[];
    none?: string[];
    regex?: string;
  };
  positionLayer: string;
  responsibilityLayer: string;
  cause: string;
  customerCause?: string;
  customerFix: string;
  internalAction: string;
  excluded?: string[];
  next?: NextStep[];
  pending?: string[];
  scopeHint?: string;
}

export interface Clue {
  id: string;
  weight: number;
  evidence: Evidence;
  title?: string;
  customerTitle?: string;
  cause?: string;
  customerCause?: string;
  customerFix?: string;
  positionHint?: string;
  responsibilityHint?: string;
  excluded?: string[];
  next?: NextStep[];
  pending?: string[];
}

export interface DiagnoseInput {
  text: string;
  fields?: Partial<ExtractedFields>;
  ocrNote?: string;
}
