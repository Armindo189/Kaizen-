import { GoogleGenAI } from '@google/genai';
import { getProviderApiKey, sanitizeSecretFromText } from './credentials.ts';
import type { ChatTurn, ProviderId } from './types.ts';

export interface AdapterTextParams {
  model: string;
  systemInstruction?: string;
  prompt: string;
  history?: ChatTurn[];
  jsonMode?: boolean;
  jsonSchema?: Record<string, any>;
  maxTokens?: number;
  signal?: AbortSignal;
  onChunk?: (chunk: string) => void;
}

export interface AdapterTextResult {
  text: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
}

export interface AdapterSttParams {
  model: string;
  audioBase64: string;
  mimeType: string;
  language?: string;
  promptHint?: string;
  signal?: AbortSignal;
}

export interface AdapterSttResult {
  text: string;
  latencyMs: number;
  languageDetected: string | null;
  audioSeconds: number;
  lowConfidence: boolean;
  confidenceNote: string | null;
}

export interface AdapterTtsParams {
  model: string;
  text: string;
  voice?: string;
  language?: string;
  speed?: number;
  signal?: AbortSignal;
}

export interface AdapterTtsResult {
  audioBase64: string;
  mimeType: string;
  latencyMs: number;
  languageSupported: boolean;
  warning: string | null;
}

// Dedicated module-scope Gemini clients (following SDK guidelines)
let geminiClientCached: { key: string; client: GoogleGenAI } | null = null;
let geminiAudioClientCached: { key: string; client: GoogleGenAI } | null = null;

function getGeminiClient(): GoogleGenAI {
  const apiKey = getProviderApiKey('gemini');
  if (!apiKey) {
    const err = new Error('Chave GEMINI_API_KEY não configurada no servidor.');
    (err as any).statusCode = 503;
    (err as any).code = 'PROVIDER_NOT_CONFIGURED';
    throw err;
  }
  if (!geminiClientCached || geminiClientCached.key !== apiKey) {
    geminiClientCached = {
      key: apiKey,
      client: new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } }
      })
    };
  }
  return geminiClientCached.client;
}

function getGeminiAudioClient(): GoogleGenAI {
  const apiKey = getProviderApiKey('gemini');
  if (!apiKey) {
    const err = new Error('Chave GEMINI_API_KEY não configurada no servidor.');
    (err as any).statusCode = 503;
    (err as any).code = 'PROVIDER_NOT_CONFIGURED';
    throw err;
  }
  if (!geminiAudioClientCached || geminiAudioClientCached.key !== apiKey) {
    geminiAudioClientCached = {
      key: apiKey,
      client: new GoogleGenAI({
        apiKey,
        apiVersion: 'v1beta',
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } }
      })
    };
  }
  return geminiAudioClientCached.client;
}

function buildOpenAiMessages(params: AdapterTextParams) {
  const msgs: Array<{ role: string; content: string }> = [];
  if (params.systemInstruction) {
    msgs.push({ role: 'system', content: params.systemInstruction });
  }
  if (Array.isArray(params.history)) {
    for (const h of params.history.slice(-10)) {
      const content = String(h.content || '').trim();
      if (!content) continue;
      msgs.push({ role: h.role === 'assistant' ? 'assistant' : 'user', content });
    }
  }
  msgs.push({ role: 'user', content: params.prompt });
  return msgs;
}

function makeProviderError(provider: ProviderId, status: number, rawBody: string): Error {
  const clean = sanitizeSecretFromText(rawBody || '').slice(0, 260);
  let msg = clean;
  try {
    const j = JSON.parse(rawBody);
    msg = sanitizeSecretFromText(j?.error?.message || j?.error || j?.message || clean).slice(0, 260);
  } catch {}

  const err = new Error(`${provider.toUpperCase()} HTTP ${status}: ${msg}`);
  (err as any).statusCode = status;
  (err as any).provider = provider;
  if (status === 401 || status === 403) (err as any).code = 'AUTH_ERROR';
  else if (status === 402) (err as any).code = 'CREDITS_REQUIRED';
  else if (status === 429) (err as any).code = 'RATE_LIMITED';
  else if (status === 404) (err as any).code = 'MODEL_NOT_FOUND';
  else (err as any).code = 'UPSTREAM_ERROR';
  return err;
}

async function runOpenAiCompatChat(
  provider: Exclude<ProviderId, 'gemini'>,
  endpoint: string,
  extraHeaders: Record<string, string>,
  params: AdapterTextParams
): Promise<AdapterTextResult> {
  const key = getProviderApiKey(provider);
  if (!key) {
    const err = new Error(`Chave API do fornecedor ${provider} não configurada no servidor.`);
    (err as any).statusCode = 503;
    (err as any).code = 'PROVIDER_NOT_CONFIGURED';
    throw err;
  }

  const t0 = Date.now();
  const isReasoningModel = /gpt-oss|deepseek-r1|reasoning|nemotron.*lightning|think/i.test(params.model);
  const desiredMax = Math.max(params.maxTokens || (params.jsonMode ? 2200 : 1200), isReasoningModel ? 1400 : 400);

  const body: Record<string, any> = {
    model: params.model,
    messages: buildOpenAiMessages(params),
    max_tokens: desiredMax,
    stream: Boolean(params.onChunk)
  };
  if (params.jsonMode && provider === 'groq') {
    body.response_format = { type: 'json_object' };
  }
  if (provider === 'groq' && /gpt-oss/.test(params.model) && !params.jsonMode) {
    body.reasoning_effort = 'low';
  }

  const timeoutSignal = AbortSignal.timeout(params.jsonMode ? 45000 : 32000);
  const combinedSignal = params.signal ? AbortSignal.any([params.signal, timeoutSignal]) : timeoutSignal;

  const r = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${key}`,
      ...extraHeaders
    },
    body: JSON.stringify(body),
    signal: combinedSignal
  });

  if (!r.ok) {
    const errText = await r.text().catch(() => '');
    throw makeProviderError(provider, r.status, errText);
  }

  if (params.onChunk && r.body && (r.headers.get('content-type') || '').includes('text/event-stream')) {
    const reader = r.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let fullText = '';
    let inTok = 0;
    let outTok = 0;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) continue;
        const dataStr = line.replace(/^data:\s*/, '').trim();
        if (dataStr === '[DONE]') continue;
        try {
          const parsed = JSON.parse(dataStr);
          const delta = parsed?.choices?.[0]?.delta?.content;
          if (typeof delta === 'string' && delta) {
            fullText += delta;
            params.onChunk(delta);
          }
          if (parsed?.usage) {
            inTok = Number(parsed.usage.prompt_tokens || inTok);
            outTok = Number(parsed.usage.completion_tokens || outTok);
          }
        } catch {}
      }
    }

    if (!fullText.trim()) {
      throw makeProviderError(provider, 502, `Stream vazio retornado por ${params.model}.`);
    }
    return {
      text: fullText,
      inputTokens: inTok || Math.round(params.prompt.length / 4),
      outputTokens: outTok || Math.round(fullText.length / 4),
      latencyMs: Date.now() - t0
    };
  }

  const json = await r.json();
  const choice = json?.choices?.[0];
  let content = String(choice?.message?.content || '').trim();
  // Clean accidental <think>...</think> blocks emitted by reasoning models
  content = content.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();

  if (!content) {
    throw makeProviderError(provider, 502, `Resposta vazia retornada por ${params.model} (pode ter gasto todos os tokens em raciocínio).`);
  }

  return {
    text: content,
    inputTokens: Number(json?.usage?.prompt_tokens || Math.round(params.prompt.length / 4)),
    outputTokens: Number(json?.usage?.completion_tokens || Math.round(content.length / 4)),
    latencyMs: Date.now() - t0
  };
}

function normalizeAudioMime(mime: string): { mime: string; ext: string } {
  const m = String(mime || 'audio/webm').toLowerCase().split(';')[0].trim();
  if (m.includes('wav')) return { mime: 'audio/wav', ext: 'wav' };
  if (m.includes('mp3') || m.includes('mpeg')) return { mime: 'audio/mp3', ext: 'mp3' };
  if (m.includes('ogg')) return { mime: 'audio/ogg', ext: 'ogg' };
  if (m.includes('mp4') || m.includes('m4a')) return { mime: 'audio/mp4', ext: 'm4a' };
  return { mime: 'audio/webm', ext: 'webm' };
}

export const groqAdapter = {
  id: 'groq' as const,
  async chat(params: AdapterTextParams): Promise<AdapterTextResult> {
    return runOpenAiCompatChat('groq', 'https://api.groq.com/openai/v1/chat/completions', {}, params);
  },
  async transcribe(params: AdapterSttParams): Promise<AdapterSttResult> {
    const key = getProviderApiKey('groq');
    if (!key) throw makeProviderError('groq', 503, 'GROQ_API_KEY ausente no servidor.');

    const t0 = Date.now();
    const { mime, ext } = normalizeAudioMime(params.mimeType);
    const buffer = Buffer.from(params.audioBase64, 'base64');
    const form = new FormData();
    form.append('file', new Blob([buffer], { type: mime }), `audio.${ext}`);
    form.append('model', params.model || 'whisper-large-v3-turbo');
    const langCode = String(params.language || 'pt').toLowerCase();
    if (langCode !== 'auto') {
      form.append('language', langCode.startsWith('pt') ? 'pt' : langCode.slice(0, 2));
    }
    form.append('response_format', 'verbose_json');
    const domainPrompt = params.promptHint ||
      'Deriv Pro Bot, Kaizén, Rise e Fall, Subida e Descida, RISE, FALL, CALL, PUT, Híbrida, Dashboard, Martingale, Stop Win, Stop Loss, R_10, R_25, R_50, R_75, R_100, 1HZ10V, 1HZ100V, 0.35 dólares, 60%, ticks.';
    form.append('prompt', domainPrompt);

    const r = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}` },
      body: form,
      signal: params.signal ? AbortSignal.any([params.signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000)
    });

    const raw = await r.text();
    if (!r.ok) throw makeProviderError('groq', r.status, raw);

    let json: any = {};
    try { json = JSON.parse(raw); } catch {}
    const text = String(json?.text || '').trim();
    const segments: any[] = Array.isArray(json?.segments) ? json.segments : [];
    const avgNoSpeech = segments.length
      ? segments.reduce((s, seg) => s + Number(seg.no_speech_prob || 0), 0) / segments.length
      : 0;
    const avgLogprob = segments.length
      ? segments.reduce((s, seg) => s + Number(seg.avg_logprob || 0), 0) / segments.length
      : 0;
    const lowConfidence = !text || avgNoSpeech > 0.65 || avgLogprob < -1.0;

    return {
      text,
      latencyMs: Date.now() - t0,
      languageDetected: json?.language || null,
      audioSeconds: Number(json?.duration || 0),
      lowConfidence,
      confidenceNote: lowConfidence
        ? 'Confiança reduzida na transcrição (ruído, silêncio ou pronúncia pouco clara). Por favor revise o texto antes de enviar.'
        : null
    };
  },
  async synthesize(params: AdapterTtsParams): Promise<AdapterTtsResult> {
    const key = getProviderApiKey('groq');
    if (!key) throw makeProviderError('groq', 503, 'GROQ_API_KEY ausente no servidor.');
    const t0 = Date.now();
    const model = params.model || 'canopylabs/orpheus-v1-english';
    const isEnModel = /english/i.test(model);
    const reqPt = String(params.language || 'pt-BR').toLowerCase().startsWith('pt');
    const langSupported = !reqPt;
    const voice = isEnModel ? (['autumn', 'diana', 'hannah', 'austin', 'daniel', 'troy'].includes(String(params.voice || '').toLowerCase()) ? String(params.voice).toLowerCase() : 'diana') : 'fahad';

    const r = await fetch('https://api.groq.com/openai/v1/audio/speech', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model,
        input: params.text.slice(0, 800),
        voice,
        response_format: 'wav'
      }),
      signal: params.signal ? AbortSignal.any([params.signal, AbortSignal.timeout(25000)]) : AbortSignal.timeout(25000)
    });

    if (!r.ok) {
      const txt = await r.text().catch(() => '');
      throw makeProviderError('groq', r.status, txt);
    }
    const buf = Buffer.from(await r.arrayBuffer());
    return {
      audioBase64: buf.toString('base64'),
      mimeType: 'audio/wav',
      latencyMs: Date.now() - t0,
      languageSupported: langSupported,
      warning: langSupported ? null : `O modelo ${model} na Groq não suporta Português nativamente (idioma do modelo: ${isEnModel ? 'Inglês' : 'Árabe'}). Recomenda-se Gemini TTS para Português.`
    };
  }
};

export interface AdapterImageResult {
  imageBase64: string;
  mimeType: string;
  model: string;
  provider: ProviderId;
  latencyMs: number;
}

const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);

function normalizeImageMime(mime: string): string {
  const m = String(mime || 'image/png').toLowerCase().split(';')[0].trim();
  if (m === 'image/jpg') return 'image/jpeg';
  return ALLOWED_IMAGE_MIMES.has(m) ? m : 'image/png';
}

function isSafeExternalHttpsUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return false;
    if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) return false;
    if (host === '::1' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:')) return false;
    return true;
  } catch {
    return false;
  }
}

async function resolveImageUrlToBase64(urlOrData: string, provider: ProviderId): Promise<{ base64: string; mimeType: string }> {
  const raw = String(urlOrData || '').trim();
  const dataMatch = raw.match(/^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (dataMatch) {
    return { mimeType: normalizeImageMime(dataMatch[1]), base64: dataMatch[2] };
  }
  if (!isSafeExternalHttpsUrl(raw)) {
    throw makeProviderError(provider, 502, 'URL de imagem devolvido pelo fornecedor não é HTTPS válido/seguro.');
  }
  const r = await fetch(raw, { signal: AbortSignal.timeout(25000) });
  if (!r.ok) {
    throw makeProviderError(provider, r.status, 'Falha ao descarregar a imagem gerada pelo fornecedor.');
  }
  const ct = normalizeImageMime(r.headers.get('content-type') || 'image/png');
  const buf = Buffer.from(await r.arrayBuffer());
  if (!buf.length || buf.length > 6_500_000) {
    throw makeProviderError(provider, 502, 'Tamanho de imagem inválido ou acima do limite (6.5 MB).');
  }
  return { base64: buf.toString('base64'), mimeType: ct };
}

function extractOpenRouterImageCandidate(json: any): string | null {
  const msg = json?.choices?.[0]?.message;
  if (!msg) return null;
  if (Array.isArray(msg.images)) {
    for (const img of msg.images) {
      const url = img?.image_url?.url || img?.url || (typeof img === 'string' ? img : null);
      if (url && typeof url === 'string') return url;
    }
  }
  if (Array.isArray(msg.content)) {
    for (const part of msg.content) {
      if (part?.type === 'image_url' && part?.image_url?.url) return String(part.image_url.url);
      if (part?.type === 'image' && part?.data) {
        return `data:${normalizeImageMime(part.mime_type || 'image/png')};base64,${part.data}`;
      }
    }
  }
  if (typeof msg.content === 'string') {
    const m = msg.content.match(/data:image\/(?:png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+/);
    if (m) return m[0];
  }
  return null;
}

export const openrouterAdapter = {
  id: 'openrouter' as const,
  async chat(params: AdapterTextParams): Promise<AdapterTextResult> {
    return runOpenAiCompatChat(
      'openrouter',
      'https://openrouter.ai/api/v1/chat/completions',
      {
        'HTTP-Referer': process.env.APP_URL || 'https://kaizen-deriv-pro.local',
        'X-Title': 'KAIZEN DERIV PRO BOT'
      },
      params
    );
  },

  async generateImage(params: {
    model: string;
    prompt: string;
    aspectRatio?: string;
    modalitiesOut?: string[];
  }): Promise<AdapterImageResult> {
    const key = getProviderApiKey('openrouter');
    if (!key) throw makeProviderError('openrouter', 503, 'OPENROUTER_API_KEY não configurada no servidor.');

    const t0 = Date.now();
    const outMods = Array.isArray(params.modalitiesOut) && params.modalitiesOut.includes('text')
      ? ['image', 'text']
      : ['image'];

    const body: Record<string, any> = {
      model: params.model,
      messages: [{ role: 'user', content: params.prompt.trim().slice(0, 1400) }],
      modalities: outMods
    };
    if (params.aspectRatio) {
      body.image_config = { aspect_ratio: params.aspectRatio };
    }

    const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
        'HTTP-Referer': process.env.APP_URL || 'https://kaizen-deriv-pro.local',
        'X-Title': 'KAIZEN DERIV PRO BOT'
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(45000)
    });

    const raw = await r.text();
    if (!r.ok) throw makeProviderError('openrouter', r.status, raw);

    let json: any = {};
    try { json = JSON.parse(raw); } catch {
      throw makeProviderError('openrouter', 502, 'Resposta inválida (JSON) devolvida pelo OpenRouter.');
    }
    const candidate = extractOpenRouterImageCandidate(json);
    if (!candidate) {
      throw makeProviderError('openrouter', 502, `O modelo ${params.model} não devolveu imagem na resposta.`);
    }
    const resolved = await resolveImageUrlToBase64(candidate, 'openrouter');
    return {
      imageBase64: resolved.base64,
      mimeType: resolved.mimeType,
      model: params.model,
      provider: 'openrouter',
      latencyMs: Date.now() - t0
    };
  },

  async editImage(params: {
    model: string;
    prompt: string;
    imageBase64: string;
    mimeType: string;
    aspectRatio?: string;
    modalitiesOut?: string[];
  }): Promise<AdapterImageResult> {
    const key = getProviderApiKey('openrouter');
    if (!key) throw makeProviderError('openrouter', 503, 'OPENROUTER_API_KEY não configurada no servidor.');

    const t0 = Date.now();
    const outMods = Array.isArray(params.modalitiesOut) && params.modalitiesOut.includes('text')
      ? ['image', 'text']
      : ['image'];

    const body: Record<string, any> = {
      model: params.model,
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'image_url',
              image_url: { url: `data:${normalizeImageMime(params.mimeType)};base64,${params.imageBase64}` }
            },
            { type: 'text', text: params.prompt.trim().slice(0, 1200) }
          ]
        }
      ],
      modalities: outMods
    };
    if (params.aspectRatio) {
      body.image_config = { aspect_ratio: params.aspectRatio };
    }

    const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
        'HTTP-Referer': process.env.APP_URL || 'https://kaizen-deriv-pro.local',
        'X-Title': 'KAIZEN DERIV PRO BOT'
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(50000)
    });

    const raw = await r.text();
    if (!r.ok) throw makeProviderError('openrouter', r.status, raw);

    let json: any = {};
    try { json = JSON.parse(raw); } catch {
      throw makeProviderError('openrouter', 502, 'Resposta inválida (JSON) devolvida pelo OpenRouter.');
    }
    const candidate = extractOpenRouterImageCandidate(json);
    if (!candidate) {
      throw makeProviderError('openrouter', 502, `O modelo ${params.model} não devolveu a imagem editada.`);
    }
    const resolved = await resolveImageUrlToBase64(candidate, 'openrouter');
    return {
      imageBase64: resolved.base64,
      mimeType: resolved.mimeType,
      model: params.model,
      provider: 'openrouter',
      latencyMs: Date.now() - t0
    };
  }
};

export const huggingfaceAdapter = {
  id: 'huggingface' as const,
  async chat(params: AdapterTextParams): Promise<AdapterTextResult> {
    return runOpenAiCompatChat(
      'huggingface',
      'https://router.huggingface.co/v1/chat/completions',
      {},
      params
    );
  },

  async generateImage(params: {
    model: string;
    prompt: string;
    routerRoute?: { provider: string; providerId: string } | null;
  }): Promise<AdapterImageResult> {
    const key = getProviderApiKey('huggingface');
    if (!key) throw makeProviderError('huggingface', 503, 'HUGGINGFACE_API_KEY não configurada no servidor.');

    const t0 = Date.now();
    const route = params.routerRoute;
    let url = `https://router.huggingface.co/hf-inference/models/${params.model}`;
    let payload: Record<string, any> = { inputs: params.prompt.trim().slice(0, 1200) };

    if (route?.provider === 'fal-ai' && route.providerId) {
      url = `https://router.huggingface.co/fal-ai/${route.providerId}`;
      payload = { prompt: params.prompt.trim().slice(0, 1200), image_size: 'square_hd' };
    } else if (route?.provider === 'wavespeed' && route.providerId) {
      url = `https://router.huggingface.co/wavespeed/api/v3/${route.providerId}`;
      payload = { prompt: params.prompt.trim().slice(0, 1200), size: '1024*1024' };
    } else if (route?.provider === 'replicate' && route.providerId) {
      url = `https://router.huggingface.co/replicate/v1/models/${route.providerId}/predictions`;
      payload = { input: { prompt: params.prompt.trim().slice(0, 1200) } };
    }

    const r = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(45000)
    });

    const ct = String(r.headers.get('content-type') || '').toLowerCase();
    if (!r.ok) {
      const errTxt = await r.text().catch(() => '');
      throw makeProviderError('huggingface', r.status, errTxt);
    }

    // Binary image response (hf-inference)
    if (ct.startsWith('image/')) {
      const buf = Buffer.from(await r.arrayBuffer());
      if (!buf.length || buf.length > 6_500_000) {
        throw makeProviderError('huggingface', 502, 'Imagem binária vazia ou acima do limite (6.5 MB).');
      }
      return {
        imageBase64: buf.toString('base64'),
        mimeType: normalizeImageMime(ct),
        model: params.model,
        provider: 'huggingface',
        latencyMs: Date.now() - t0
      };
    }

    // JSON response (fal-ai, wavespeed, replicate)
    const json = await r.json().catch(() => ({}));
    const imgUrl =
      json?.images?.[0]?.url ||
      json?.data?.outputs?.[0] ||
      (Array.isArray(json?.output) ? json.output[0] : json?.output) ||
      json?.url ||
      null;

    if (!imgUrl || typeof imgUrl !== 'string') {
      throw makeProviderError('huggingface', 502, `O modelo ${params.model} não devolveu URL de imagem.`);
    }
    const resolved = await resolveImageUrlToBase64(imgUrl, 'huggingface');
    return {
      imageBase64: resolved.base64,
      mimeType: resolved.mimeType,
      model: params.model,
      provider: 'huggingface',
      latencyMs: Date.now() - t0
    };
  }
};

export const geminiAdapter = {
  id: 'gemini' as const,
  async chat(params: AdapterTextParams): Promise<AdapterTextResult> {
    const ai = getGeminiClient();
    const t0 = Date.now();
    const model = params.model || 'gemini-3.5-flash-lite';

    // Compose input using Interactions API format
    const historyBlock = Array.isArray(params.history) && params.history.length
      ? params.history.slice(-10).map(h => `${h.role === 'assistant' ? 'Kaizén' : 'Utilizador'}: ${h.content}`).join('\n') + '\n\nUtilizador: '
      : '';
    const fullInput = `${historyBlock}${params.prompt}`;

    const reqPayload: any = {
      model,
      input: fullInput,
      store: false
    };
    if (params.systemInstruction) {
      reqPayload.system_instruction = params.systemInstruction;
    }
    if (params.jsonMode) {
      reqPayload.response_format = params.jsonSchema
        ? { type: 'text', mime_type: 'application/json', schema: params.jsonSchema }
        : { type: 'text', mime_type: 'application/json' };
    }
    if (model === 'gemini-3.5-flash-lite' || model === 'gemini-helium') {
      reqPayload.generation_config = {
        thinking_level: params.jsonMode ? 'low' : 'minimal'
      };
    }

    if (params.onChunk) {
      reqPayload.stream = true;
      const stream = await ai.interactions.create(reqPayload);
      let fullText = '';
      for await (const event of stream as any) {
        if (params.signal?.aborted) {
          const e = new Error('CLIENT_ABORTED');
          (e as any).code = 'CLIENT_ABORTED';
          throw e;
        }
        if (event?.event_type === 'step.delta' && event?.delta?.type === 'text' && event.delta.text) {
          fullText += event.delta.text;
          params.onChunk(event.delta.text);
        }
      }
      if (!fullText.trim()) {
        throw makeProviderError('gemini', 502, `Stream vazio retornado por ${model}.`);
      }
      return {
        text: fullText,
        inputTokens: Math.round(fullInput.length / 4),
        outputTokens: Math.round(fullText.length / 4),
        latencyMs: Date.now() - t0
      };
    }

    const interaction: any = await ai.interactions.create(reqPayload);
    const text = String(interaction?.output_text || '').trim();
    if (!text) {
      throw makeProviderError('gemini', 502, `Resposta vazia retornada por ${model}.`);
    }
    const usage = interaction?.usage || {};
    return {
      text,
      inputTokens: Number(usage.input_tokens || usage.total_input_tokens || Math.round(fullInput.length / 4)),
      outputTokens: Number(usage.output_tokens || usage.total_output_tokens || Math.round(text.length / 4)),
      latencyMs: Date.now() - t0
    };
  },

  async transcribe(params: AdapterSttParams): Promise<AdapterSttResult> {
    const audioAi = getGeminiAudioClient();
    const t0 = Date.now();
    const { mime } = normalizeAudioMime(params.mimeType);
    const langHint = String(params.language || 'pt-AO');
    const instruction = params.promptHint ||
      `Transcreva este áudio com exatidão absoluta no idioma falado (${langHint}, com atenção especial a português de Angola/Portugal/Brasil). Preserve exatamente números, percentagens (%), valores financeiros ($), nomes de mercados (R_10, R_25, R_50, R_75, R_100, 1HZ10V, 1HZ100V), direções (RISE, FALL, Subida, Descida, CALL, PUT), nomes de estratégias e termos técnicos (Martingale, Stop Win, Stop Loss, tick, Híbrida, Dashboard). Se algo estiver inaudível ou duvidoso, escreva [inaudível] em vez de inventar palavras. Responda APENAS com a transcrição.`;

    const interaction: any = await audioAi.interactions.create({
      model: params.model || 'gemini-3.5-transcribe',
      input: [
        { type: 'audio', data: params.audioBase64, mime_type: mime },
        { type: 'text', text: instruction }
      ],
      store: false
    });

    const text = String(interaction?.output_text || '').trim();
    const lowConfidence = !text || /\[inaud[ií]vel\]|\[incerto\]/i.test(text);
    const approxSeconds = Math.max(0.5, Math.round((Buffer.from(params.audioBase64, 'base64').length / 16000) * 10) / 10);

    return {
      text,
      latencyMs: Date.now() - t0,
      languageDetected: langHint,
      audioSeconds: approxSeconds,
      lowConfidence,
      confidenceNote: lowConfidence
        ? 'Há trechos com baixa confiança ou inaudíveis. Verifique e corrija antes de enviar.'
        : null
    };
  },

  async synthesize(params: AdapterTtsParams): Promise<AdapterTtsResult> {
    const audioAi = getGeminiAudioClient();
    const t0 = Date.now();
    const model = params.model === 'gemini-3.8-flash-tts' ? 'gemini-3.8-flash-tts' : 'gemini-3.8-flash-lite-tts';
    const allowedVoices = ['Kore', 'Puck', 'Charon', 'Fenrir', 'Zephyr'];
    const voice = allowedVoices.includes(String(params.voice || '')) ? String(params.voice) : 'Kore';
    const language = params.language === 'pt-PT' ? 'pt-PT' : (params.language === 'en-US' ? 'en-US' : 'pt-BR');

    const interaction: any = await audioAi.interactions.create({
      model,
      input: [
        {
          type: 'text',
          text: params.text.slice(0, 1200),
          annotations: [
            {
              type: 'speech_metadata',
              style: 'Voz clara, natural, profissional e objetiva de assistente financeiro.'
            }
          ]
        }
      ],
      response_format: { type: 'audio' },
      generation_config: {
        speech_config: [{ language, voice }]
      },
      store: false
    });

    const audio = interaction?.output_audio;
    if (!audio?.data) {
      throw makeProviderError('gemini', 502, `O modelo ${model} não devolveu áudio.`);
    }
    return {
      audioBase64: audio.data,
      mimeType: audio.mime_type || 'audio/wav',
      latencyMs: Date.now() - t0,
      languageSupported: true,
      warning: null
    };
  },

  async generateImage(params: {
    model?: string;
    prompt: string;
    aspectRatio?: string;
    imageSize?: '1K' | '2K' | '4K';
  }): Promise<AdapterImageResult> {
    const ai = getGeminiClient();
    const t0 = Date.now();
    const allowedModels = new Set([
      'gemini-3.1-flash-lite-image',
      'gemini-2.5-flash-image',
      'gemini-3.1-flash-image',
      'gemini-3-pro-image',
      'gemini-nano-banana-2.1',
      'gemini-nano-banana-3'
    ]);
    const model = params.model && allowedModels.has(params.model)
      ? params.model
      : 'gemini-3.1-flash-lite-image';
    const aspectRatio = params.aspectRatio || '1:1';
    const responseFormat: Record<string, any> = {
      type: 'image',
      aspect_ratio: aspectRatio
    };
    if ((model === 'gemini-nano-banana-3' || model === 'gemini-3-pro-image') && params.imageSize) {
      responseFormat.image_size = params.imageSize;
    }

    const interaction: any = await ai.interactions.create({
      model,
      input: params.prompt.trim().slice(0, 1400),
      response_format: responseFormat,
      store: false
    });

    let img = interaction?.output_image;
    if (!img?.data && Array.isArray(interaction?.steps)) {
      for (const step of interaction.steps) {
        if (step?.type === 'model_output' && Array.isArray(step?.content)) {
          for (const block of step.content) {
            if (block?.type === 'image' && block?.data) {
              img = block;
            }
          }
        }
      }
    }
    if (!img?.data) {
      throw makeProviderError('gemini', 502, `O modelo ${model} não devolveu imagem.`);
    }
    return {
      imageBase64: img.data,
      mimeType: normalizeImageMime(img.mime_type || 'image/png'),
      model,
      provider: 'gemini',
      latencyMs: Date.now() - t0
    };
  },

  async editImage(params: {
    model?: string;
    prompt: string;
    imageBase64: string;
    mimeType: string;
    aspectRatio?: string;
  }): Promise<AdapterImageResult> {
    const ai = getGeminiClient();
    const t0 = Date.now();
    const allowedModels = new Set([
      'gemini-3.1-flash-lite-image',
      'gemini-2.5-flash-image',
      'gemini-3.1-flash-image',
      'gemini-3-pro-image',
      'gemini-nano-banana-2.1',
      'gemini-nano-banana-3'
    ]);
    const model = params.model && allowedModels.has(params.model)
      ? params.model
      : 'gemini-3.1-flash-lite-image';

    const interaction: any = await ai.interactions.create({
      model,
      input: [
        {
          type: 'image',
          data: params.imageBase64,
          mime_type: normalizeImageMime(params.mimeType || 'image/png')
        },
        {
          type: 'text',
          text: params.prompt.trim().slice(0, 1200)
        }
      ],
      response_format: {
        type: 'image',
        aspect_ratio: params.aspectRatio || '1:1'
      },
      store: false
    });

    let img = interaction?.output_image;
    if (!img?.data && Array.isArray(interaction?.steps)) {
      for (const step of interaction.steps) {
        if (step?.type === 'model_output' && Array.isArray(step?.content)) {
          for (const block of step.content) {
            if (block?.type === 'image' && block?.data) {
              img = block;
            }
          }
        }
      }
    }
    if (!img?.data) {
      throw makeProviderError('gemini', 502, `O modelo ${model} não devolveu a imagem editada.`);
    }
    return {
      imageBase64: img.data,
      mimeType: normalizeImageMime(img.mime_type || 'image/png'),
      model,
      provider: 'gemini',
      latencyMs: Date.now() - t0
    };
  }
};
