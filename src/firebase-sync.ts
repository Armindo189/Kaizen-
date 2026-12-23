import { initializeApp, getApps, getApp } from 'firebase/app';
import { getAuth, onAuthStateChanged, User } from 'firebase/auth';
import {
  getFirestore,
  doc,
  getDoc,
  getDocFromServer,
  setDoc,
  updateDoc,
  serverTimestamp
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
const auth = getAuth(app);
// CRITICAL: Always bind to the provisioned database ID from firebase-applet-config.json
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

if (typeof window !== 'undefined') {
  testConnection();
}

let currentFirebaseUser: User | null = auth.currentUser;
let authResolved = false;
const authReadyPromise = new Promise<User | null>((resolve) => {
  const unsub = onAuthStateChanged(auth, (user) => {
    currentFirebaseUser = user;
    if (!authResolved) {
      authResolved = true;
      resolve(user);
    }
  });
  setTimeout(() => {
    if (!authResolved) {
      authResolved = true;
      resolve(auth.currentUser);
    }
  }, 2500);
  void unsub;
});

function sanitizeForFirestore(value: any, depth = 0): any {
  if (depth > 8) return null;
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : 0;
  }
  if (Array.isArray(value)) {
    return value
      .slice(0, 120)
      .filter((item) => item !== undefined && typeof item !== 'function')
      .map((item) => sanitizeForFirestore(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined || typeof v === 'function' || typeof v === 'symbol') continue;
      if (typeof v === 'object' && v !== null && typeof (v as any).toMillis === 'function') {
        out[k] = v;
        continue;
      }
      out[k] = sanitizeForFirestore(v, depth + 1);
    }
    return out;
  }
  return String(value);
}

function sanitizeRuntimeRiskNoStrategyCloud<T>(rr: T): T {
  if (!rr || typeof rr !== 'object') return rr;
  const next: any = { ...(rr as any) };
  if (next.mgMode === 'strategy') next.mgMode = 'dashboard';
  if (next.mg && typeof next.mg === 'object') {
    const mgCopy: any = { ...next.mg };
    if (mgCopy.mode === 'strategy') mgCopy.mode = 'dashboard';
    if (mgCopy.type === 'strategy') mgCopy.type = 'none';
    next.mg = mgCopy;
  }
  return next as T;
}

function sanitizeStrategyNoInternalMartingaleCloud<T>(raw: T): T {
  if (!raw || typeof raw !== 'object') return raw;
  const s: any = { ...(raw as any) };
  delete s.martingale;
  delete s.martingaleType;
  delete s.martingaleStages;
  delete s.martingaleFactor;
  delete s.martingaleParts;
  delete s.mg;
  delete s.mgType;
  delete s.mgMode;

  if (s.risk && typeof s.risk === 'object') {
    const riskCopy: any = { ...s.risk };
    delete riskCopy.martingale;
    delete riskCopy.martingaleType;
    delete riskCopy.martingaleStages;
    delete riskCopy.martingaleFactor;
    delete riskCopy.martingaleParts;
    delete riskCopy.mg;
    delete riskCopy.signalPolicy;
    delete riskCopy.mgMode;
    s.risk = riskCopy;
  }

  if (s.config && typeof s.config === 'object') {
    const cfgCopy: any = { ...s.config };
    if (cfgCopy.parameters && typeof cfgCopy.parameters === 'object') {
      const pCopy: any = { ...cfgCopy.parameters };
      delete pCopy.martingale;
      delete pCopy.martingaleType;
      delete pCopy.martingaleStages;
      delete pCopy.martingaleFactor;
      delete pCopy.martingaleParts;
      delete pCopy.martingale_mode;
      delete pCopy.mg;
      delete pCopy.mgType;
      delete pCopy.mgFactor;
      delete pCopy.mgParts;
      delete pCopy.mgSequence;
      delete pCopy.mgFormula;
      cfgCopy.parameters = pCopy;
    }
    const prevMgmt = (cfgCopy.management && typeof cfgCopy.management === 'object') ? { ...cfgCopy.management } : {};
    prevMgmt.martingale = { mode: 'dashboard', type: 'none' };
    prevMgmt.martingale_mode = 'dashboard';
    cfgCopy.management = prevMgmt;
    s.config = cfgCopy;
  }

  if (typeof s.code === 'string' && s.code.length > 0) {
    s.code = s.code
      .replace(/mode\s*:\s*['"]strategy['"]/g, 'mode: "dashboard"')
      .replace(/mgMode\s*:\s*['"]strategy['"]/g, 'mgMode: "dashboard"')
      .replace(/martingale_mode\s*:\s*['"]strategy['"]/g, 'martingale_mode: "dashboard"');
  }

  return s as T;
}

function getVerifiedUid(): string | null {
  const u = currentFirebaseUser || auth.currentUser;
  if (!u || !u.uid || !u.emailVerified) return null;
  return u.uid;
}

async function waitForAuthUid(): Promise<string | null> {
  if (!authResolved) {
    await authReadyPromise;
  }
  return getVerifiedUid();
}

async function ensureUserProfile(profile?: { name?: string; email?: string }) {
  const uid = await waitForAuthUid();
  const u = currentFirebaseUser || auth.currentUser;
  if (!uid || !u) return null;
  const path = `users/${uid}`;
  const ref = doc(db, 'users', uid);
  const cleanEmail = String(profile?.email || u.email || '').trim().toLowerCase().slice(0, 254);
  const cleanName = String(profile?.name || u.displayName || '').trim().slice(0, 120);

  let snap;
  try {
    snap = await getDoc(ref);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }

  if (!snap.exists()) {
    try {
      await setDoc(ref, {
        uid,
        email: cleanEmail,
        name: cleanName,
        role: 'user',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }
  } else {
    try {
      await updateDoc(ref, {
        email: cleanEmail,
        name: cleanName,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  }
  return uid;
}

async function loadCloudWorkspace(): Promise<any | null> {
  const uid = await waitForAuthUid();
  if (!uid) return null;
  const path = `users/${uid}/workspace/main`;
  const ref = doc(db, 'users', uid, 'workspace', 'main');
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) return null;
    const data = snap.data();
    if (data && Array.isArray(data.strategies)) {
      data.strategies = data.strategies.map((s: any) => sanitizeStrategyNoInternalMartingaleCloud(s));
    }
    if (data && data.runtimeRisk) {
      data.runtimeRisk = sanitizeRuntimeRiskNoStrategyCloud(data.runtimeRisk);
    }
    return data;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

async function saveCloudWorkspace(workspace: any): Promise<boolean> {
  const uid = await waitForAuthUid();
  if (!uid || !workspace) return false;
  await ensureUserProfile();

  const path = `users/${uid}/workspace/main`;
  const ref = doc(db, 'users', uid, 'workspace', 'main');

  const compactStrategies = Array.isArray(workspace.strategies)
    ? workspace.strategies
        .filter((s: any) => s && s.id && !s.deleted)
        .slice(0, 120)
        .map((s: any) => sanitizeForFirestore(sanitizeStrategyNoInternalMartingaleCloud(s)))
    : [];

  const cleanPrefs = sanitizeForFirestore(workspace.preferences || {});
  const prefEntries = Object.entries(cleanPrefs).slice(0, 48);
  const boundedPrefs = Object.fromEntries(prefEntries);

  const payloadBase: Record<string, any> = {
    schemaVersion: 1,
    activeStrategyId: String(workspace.activeStrategyId || '').slice(0, 128),
    strategies: compactStrategies,
    preferences: boundedPrefs,
    clientUpdatedAt: Number(workspace.clientUpdatedAt || Date.now()),
    updatedAt: serverTimestamp(),
  };

  if (workspace.sinais && typeof workspace.sinais === 'object') {
    payloadBase.sinais = Object.fromEntries(
      Object.entries(sanitizeForFirestore(workspace.sinais)).slice(0, 48)
    );
  }
  if (workspace.multiReal && typeof workspace.multiReal === 'object') {
    payloadBase.multiReal = Object.fromEntries(
      Object.entries(sanitizeForFirestore(workspace.multiReal)).slice(0, 48)
    );
  }
  if (workspace.runtimeRisk && typeof workspace.runtimeRisk === 'object') {
    payloadBase.runtimeRisk = Object.fromEntries(
      Object.entries(sanitizeForFirestore(sanitizeRuntimeRiskNoStrategyCloud(workspace.runtimeRisk))).slice(0, 48)
    );
  }

  let snap;
  try {
    snap = await getDoc(ref);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }

  if (!snap.exists()) {
    try {
      await setDoc(ref, {
        ownerId: uid,
        createdAt: serverTimestamp(),
        ...payloadBase,
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }
  } else {
    try {
      await updateDoc(ref, payloadBase);
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  }
  return true;
}

async function loadSoundSettings(): Promise<any | null> {
  const uid = await waitForAuthUid();
  if (!uid) return null;
  const path = `users/${uid}/meta/sound`;
  const ref = doc(db, 'users', uid, 'meta', 'sound');
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) return null;
    const raw = snap.data();
    return {
      enabled: raw.enabled !== false,
      volume: typeof raw.volume === 'number' ? raw.volume : 0.7,
      winTone: raw.winStyle || 'chime',
      lossTone: raw.lossStyle === 'alert' ? 'soft_drop' : (raw.lossStyle || 'soft_drop')
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

async function saveSoundSettings(cfg: any): Promise<boolean> {
  const uid = await waitForAuthUid();
  if (!uid || !cfg) return false;
  const path = `users/${uid}/meta/sound`;
  const ref = doc(db, 'users', uid, 'meta', 'sound');

  const rawWin = String(cfg.winTone || cfg.winStyle || 'chime');
  const rawLoss = String(cfg.lossTone || cfg.lossStyle || 'alert');
  const winStyle = ['chime', 'bell', 'pulse'].includes(rawWin) ? rawWin : 'chime';
  const lossStyle = ['alert', 'tone', 'soft'].includes(rawLoss) ? rawLoss : 'alert';
  const volNum = Number(cfg.volume);
  const volume = Number.isFinite(volNum) ? Math.min(1, Math.max(0, volNum)) : 0.7;

  const baseFields = {
    enabled: cfg.enabled !== false,
    volume,
    playWin: cfg.playWin !== false,
    playLoss: cfg.playLoss !== false,
    onlyReal: cfg.onlyReal === true,
    winStyle,
    lossStyle,
    updatedAt: serverTimestamp(),
  };

  let snap;
  try {
    snap = await getDoc(ref);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }

  if (!snap.exists()) {
    try {
      await setDoc(ref, {
        ownerId: uid,
        createdAt: serverTimestamp(),
        ...baseFields,
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }
  } else {
    try {
      await updateDoc(ref, baseFields);
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  }
  return true;
}

function mergeWorkspaces(serverWs: any, cloudWs: any): any {
  if (!cloudWs) return serverWs;
  if (!serverWs) return cloudWs;

  const mergedStrategiesMap = new Map<string, any>();
  const addAll = (list: any[], preferOverwrite: boolean) => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      if (!item || !item.id || item.deleted) continue;
      if (!mergedStrategiesMap.has(item.id) || preferOverwrite) {
        mergedStrategiesMap.set(item.id, item);
      }
    }
  };

  const cloudTs = Number(cloudWs.clientUpdatedAt || 0);
  const serverTs = Number(serverWs.preferences?.clientUpdatedAt || 0);
  const cloudIsNewer = cloudTs > serverTs;

  // Preserve custom & AI strategies across both sources
  addAll(serverWs.strategies || [], true);
  addAll(cloudWs.strategies || [], cloudIsNewer);

  const mergedPrefs = {
    ...(serverWs.preferences || {}),
    ...(cloudIsNewer ? (cloudWs.preferences || {}) : {}),
  };
  if (!mergedPrefs.soundSettings && cloudWs.preferences?.soundSettings) {
    mergedPrefs.soundSettings = cloudWs.preferences.soundSettings;
  }

  return {
    ...serverWs,
    strategies: Array.from(mergedStrategiesMap.values()).map((s: any) => sanitizeStrategyNoInternalMartingaleCloud(s)),
    activeStrategyId: cloudIsNewer
      ? (cloudWs.activeStrategyId || serverWs.activeStrategyId)
      : (serverWs.activeStrategyId || cloudWs.activeStrategyId),
    preferences: mergedPrefs,
    sinais: (cloudIsNewer && cloudWs.sinais) ? cloudWs.sinais : (serverWs.sinais || cloudWs.sinais || null),
    multiReal: (cloudIsNewer && cloudWs.multiReal) ? cloudWs.multiReal : (serverWs.multiReal || cloudWs.multiReal || null),
    runtimeRisk: sanitizeRuntimeRiskNoStrategyCloud(
      (cloudIsNewer && cloudWs.runtimeRisk) ? cloudWs.runtimeRisk : (serverWs.runtimeRisk || cloudWs.runtimeRisk || null)
    ),
  };
}

declare global {
  interface Window {
    FirebaseSync?: {
      isReady: () => boolean;
      getCurrentUid: () => string | null;
      ensureUserProfile: typeof ensureUserProfile;
      loadCloudWorkspace: typeof loadCloudWorkspace;
      saveCloudWorkspace: typeof saveCloudWorkspace;
      loadSoundSettings: typeof loadSoundSettings;
      saveSoundSettings: typeof saveSoundSettings;
      mergeWorkspaces: typeof mergeWorkspaces;
    };
  }
}

if (typeof window !== 'undefined') {
  window.FirebaseSync = {
    isReady: () => Boolean(getVerifiedUid()),
    getCurrentUid: () => getVerifiedUid(),
    ensureUserProfile,
    loadCloudWorkspace,
    saveCloudWorkspace,
    loadSoundSettings,
    saveSoundSettings,
    mergeWorkspaces,
  };
}
