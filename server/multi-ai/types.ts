export type ProviderId = 'groq' | 'openrouter' | 'gemini' | 'huggingface';

export type ServiceId =
  | 'conversation'
  | 'strategy_generation'
  | 'coding'
  | 'analysis'
  | 'interpretation'
  | 'stt'
  | 'tts'
  | 'image_generation'
  | 'image_edit';

export type ModelCategory =
  | 'conversation'
  | 'strategy_generation'
  | 'coding'
  | 'analysis'
  | 'stt'
  | 'tts'
  | 'multimodal'
  | 'image_generation';

export type CostTier = 'free' | 'paid' | 'freemium' | 'credits_required' | 'unknown';
export type AvailabilityStatus = 'available' | 'limited' | 'credits_required' | 'unavailable' | 'unverified';
export type EvaluationStatus = 'evaluated' | 'provisional';

export interface DiscoveredModel {
  id: string; // official provider model id
  name: string; // display name
  provider: ProviderId;
  providerLabel: string;
  categories: ModelCategory[];
  modalitiesIn: string[];
  modalitiesOut: string[];
  contextWindow: number | null;
  limits: string | null;
  availability: AvailabilityStatus;
  costTier: CostTier;
  usageTerms: string;
  supportsStreaming: boolean;
  supportsJson: boolean;
  supportsPortuguese: boolean;
  supportsImageEdit?: boolean;
  routerRoute?: { provider: string; providerId: string } | null;
  languages: string[];
  verified: boolean;
  evaluationStatus: EvaluationStatus;
  /** Per-category ranking score (0-100) and speed */
  scores: Partial<Record<ModelCategory, number>>;
  speedMs: number | null;
  speedRating: 'ultra-rapida' | 'rapida' | 'moderada' | 'lenta' | 'desconhecida';
  notes?: string;
}

export interface ProviderMeta {
  provider: ProviderId;
  label: string;
  configured: boolean;
  keySource: 'env' | 'vault' | 'none';
  keyHint: string | null;
  connected: boolean;
  status: 'connected' | 'limited' | 'credits_required' | 'auth_error' | 'offline' | 'unconfigured';
  modelsCount: number;
  freeModelsCount: number;
  imageModelsCount?: number;
  freeImageModelsCount?: number;
  imageStatus?: 'available' | 'credits_required' | 'unsupported' | 'unavailable';
  imageStatusNote?: string | null;
  lastRefreshAt: string | null;
  lastError: string | null;
  quotaInfo: {
    tierLabel: string;
    dailyLimit?: number | null;
    dailyUsed?: number | null;
    dailyRemaining?: number | null;
    accountLabel?: string | null;
    details?: string | null;
  };
}

export interface ModelRef {
  provider: ProviderId;
  model: string;
}

export interface ServiceModelSelection {
  primary: ModelRef;
  secondary?: ModelRef | null;
  fallback?: ModelRef | null;
  enableFallback: boolean;
}

export interface VoicePreferences {
  ttsMode: 'text_only' | 'text_and_voice' | 'voice_only';
  ttsVoice: string;
  ttsLanguage: 'pt-BR' | 'pt-PT' | 'en-US';
  ttsSpeed: number;
  ttsVolume: number;
  sttLanguage: 'pt-AO' | 'pt-PT' | 'pt-BR' | 'auto';
  autoSpeakShortReplies: boolean;
}

export interface BudgetPreferences {
  monthlyBudgetUsd: number | null;
  warnAtPercent: number;
  disabledProviders: ProviderId[];
  blockPaidModels: boolean;
}

export interface MultiAiPreferences {
  services: Record<ServiceId, ServiceModelSelection>;
  voice: VoicePreferences;
  budget: BudgetPreferences;
  autoRefreshHours: number;
  updatedAt: string;
}

export interface ChatTurn {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface RouterTextRequest {
  service: Exclude<ServiceId, 'stt' | 'tts' | 'image_generation' | 'image_edit'>;
  ownerKey: string;
  systemInstruction?: string;
  prompt: string;
  history?: ChatTurn[];
  jsonMode?: boolean;
  jsonSchema?: Record<string, any>;
  maxTokens?: number;
  stream?: boolean;
  signal?: AbortSignal;
  overrideModel?: ModelRef;
  allowFallback?: boolean;
}

export interface RouterTextResponse {
  text: string;
  provider: ProviderId;
  model: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  costTier: CostTier;
  switchedFrom: ModelRef | null;
  switchReason: string | null;
}

export interface RouterSttRequest {
  ownerKey: string;
  audioBase64: string;
  mimeType: string;
  language?: string;
  promptHint?: string;
  signal?: AbortSignal;
  overrideModel?: ModelRef;
}

export interface RouterSttResponse {
  text: string;
  provider: ProviderId;
  model: string;
  latencyMs: number;
  audioSeconds: number;
  languageDetected: string | null;
  confidenceNote: string | null;
  lowConfidence: boolean;
  switchedFrom: ModelRef | null;
  switchReason: string | null;
}

export interface RouterTtsRequest {
  ownerKey: string;
  text: string;
  voice?: string;
  language?: string;
  speed?: number;
  signal?: AbortSignal;
  overrideModel?: ModelRef;
}

export interface RouterTtsResponse {
  audioBase64: string;
  mimeType: string;
  provider: ProviderId;
  model: string;
  latencyMs: number;
  languageSupported: boolean;
  warning: string | null;
  switchedFrom: ModelRef | null;
  switchReason: string | null;
}

export const PROVIDER_LABELS: Record<ProviderId, string> = {
  groq: 'Groq',
  openrouter: 'OpenRouter',
  gemini: 'Google Gemini',
  huggingface: 'Hugging Face'
};

export const ALL_PROVIDERS: ProviderId[] = ['groq', 'openrouter', 'gemini', 'huggingface'];

export const ALL_SERVICES: ServiceId[] = [
  'conversation',
  'strategy_generation',
  'coding',
  'analysis',
  'interpretation',
  'stt',
  'tts'
];

export const SERVICE_LABELS: Record<ServiceId, string> = {
  conversation: 'Conversação',
  strategy_generation: 'Geração de Estratégias',
  coding: 'Programação e Código',
  analysis: 'Análise Técnica',
  interpretation: 'Interpretação de Pedidos',
  stt: 'Reconhecimento de Voz (STT)',
  tts: 'Síntese de Voz (TTS)',
  image_generation: 'Geração de Imagens IA',
  image_edit: 'Edição de Imagens IA'
};

export const CATEGORY_LABELS: Record<ModelCategory, string> = {
  conversation: 'Inteligência e Conversação',
  strategy_generation: 'Geração de Estratégias',
  coding: 'Programação e Engenharia de Código',
  analysis: 'Análise e Interpretação',
  stt: 'Speech-to-Text (Reconhecimento de Voz)',
  tts: 'Text-to-Speech (Geração de Voz)',
  multimodal: 'Modelos Multimodais',
  image_generation: 'Geração e Edição de Imagens'
};

export function serviceToCategory(service: ServiceId): ModelCategory {
  if (service === 'interpretation') return 'analysis';
  if (service === 'image_edit') return 'image_generation';
  return service;
}
