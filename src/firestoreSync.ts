import { doc, getDoc, setDoc, onSnapshot } from 'firebase/firestore';
import { db } from './firebase';

const COLLECTION_NAME = 'tripPlanners';
const DOC_ID = 'main-sync';

export interface CloudTripPayload {
  exists?: boolean;
  updatedAt: number;
  activeTripId?: string;
  trips?: unknown[];
  startDate?: string;
  endDate?: string;
  regionHint?: string;
  displayStartHour?: number;
  displayEndHour?: number;
  colorOrder?: string[];
  colorLabels?: Record<string, string>;
  activities?: unknown[];
}

export async function loadTripFromCloud(): Promise<CloudTripPayload | null> {
  const ref = doc(db, COLLECTION_NAME, DOC_ID);
  const snap = await getDoc(ref);
  if (!snap.exists()) return null;
  return { exists: true, ...(snap.data() as CloudTripPayload) };
}

export async function saveTripToCloud(
  payload: Omit<CloudTripPayload, 'updatedAt' | 'exists'>
): Promise<number> {
  const updatedAt = Date.now();
  const ref = doc(db, COLLECTION_NAME, DOC_ID);
  await setDoc(ref, { ...payload, exists: true, updatedAt }, { merge: true });
  return updatedAt;
}

export function subscribeTripCloud(onUpdate: (data: CloudTripPayload) => void): () => void {
  const ref = doc(db, COLLECTION_NAME, DOC_ID);
  return onSnapshot(ref, snap => {
    if (snap.exists()) {
      onUpdate({ exists: true, ...(snap.data() as CloudTripPayload) });
    }
  });
}
