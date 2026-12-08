// Quran text service: metadata is bundled; the full text is downloaded once
// (with explicit status/size/retry in the UI) and kept in IndexedDB so it
// works offline afterwards. Displayed text is stored exactly as received
// from the source; normalization is applied only to the search index.

import { normalizeArabic } from './adhkar.js';

// Filled from the documented source choice (see README "المصادر").
// adapter: 'alquran-cloud' | 'fawazahmed0'
export const QURAN_SOURCE = {
  edition: 'quran-uthmani',
  label: 'الرسم العثماني (AlQuran Cloud / Tanzil)',
  url: 'https://api.alquran.cloud/v1/quran/quran-uthmani',
  adapter: 'alquran-cloud',
  approxBytes: 2109200, // measured 2026-12-08
};

export const RECITERS = [
  { id: 'Alafasy_128kbps', name: 'مشاري راشد العفاسي' },
  { id: 'Husary_128kbps', name: 'محمود خليل الحصري' },
  { id: 'Abdul_Basit_Murattal_192kbps', name: 'عبد الباسط عبد الصمد (مرتل)' },
  { id: 'Minshawy_Murattal_128kbps', name: 'محمد صديق المنشاوي (مرتل)' },
  { id: 'Fares_Abbad_64kbps', name: 'فارس عباد' },
];

// Per-ayah audio from EveryAyah (loaded on demand, never bundled).
export function ayahAudioUrl(reciterId, surah, ayah) {
  const s = String(surah).padStart(3, '0');
  const a = String(ayah).padStart(3, '0');
  return `https://everyayah.com/data/${reciterId}/${s}${a}.mp3`;
}

let metaCache = null;
export async function loadQuranMeta(fetchFn = fetch) {
  if (metaCache) return metaCache;
  const res = await fetchFn('data/quran-meta.json');
  if (!res.ok) throw new Error(`quran meta HTTP ${res.status}`);
  metaCache = await res.json();
  // Precompute global index offsets.
  let offset = 0;
  for (const surah of metaCache.surahs) {
    surah.offset = offset;
    offset += surah.ayahs;
  }
  metaCache.totalAyahs = offset;
  return metaCache;
}

export function globalIndex(meta, surah, ayah) {
  return meta.surahs[surah - 1].offset + (ayah - 1);
}

export function fromGlobalIndex(meta, index) {
  let lo = 0;
  let hi = meta.surahs.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const s = meta.surahs[mid];
    if (index < s.offset) hi = mid - 1;
    else if (index >= s.offset + s.ayahs) lo = mid + 1;
    else return { surah: s.number, ayah: index - s.offset + 1 };
  }
  return null;
}

// ---- IndexedDB (tiny promise wrapper) ----
const DB_NAME = 'zad-al-yawm';
const DB_STORE = 'quran';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(DB_STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet(key) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(DB_STORE).objectStore(DB_STORE).get(key);
    req.onsuccess = () => resolve(req.result ?? null);
    req.onerror = () => reject(req.error);
  });
}

async function idbPut(key, value) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, 'readwrite');
    tx.objectStore(DB_STORE).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function idbDelete(key) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, 'readwrite');
    tx.objectStore(DB_STORE).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

const TEXT_KEY = 'text-v1';
let textCache = null; // { edition, downloadedAt, bytes, ayahs: [{s,a,t}] , bySurah: Map }

function indexText(record) {
  const bySurah = new Map();
  for (const ayah of record.ayahs) {
    if (!bySurah.has(ayah.s)) bySurah.set(ayah.s, []);
    bySurah.get(ayah.s).push(ayah);
  }
  return { ...record, bySurah };
}

export async function getStoredQuran() {
  if (textCache) return textCache;
  try {
    const record = await idbGet(TEXT_KEY);
    if (record?.ayahs?.length === 6236) textCache = indexText(record);
  } catch {
    textCache = null;
  }
  return textCache;
}

export async function deleteStoredQuran() {
  textCache = null;
  await idbDelete(TEXT_KEY);
}

function parseQuranPayload(payload, adapter) {
  const ayahs = [];
  if (adapter === 'alquran-cloud') {
    for (const surah of payload.data.surahs) {
      for (const ayah of surah.ayahs) {
        ayahs.push({ s: surah.number, a: ayah.numberInSurah, t: ayah.text });
      }
    }
  } else if (adapter === 'fawazahmed0') {
    for (const item of payload.quran) {
      ayahs.push({ s: item.chapter, a: item.verse, t: item.text });
    }
  } else {
    throw new Error(`unknown adapter ${adapter}`);
  }
  return ayahs;
}

// Downloads the full text with progress callbacks. Throws Arabic-readable
// errors; caller shows retry.
export async function downloadQuran({ onProgress } = {}) {
  let response;
  try {
    response = await fetch(QURAN_SOURCE.url);
  } catch {
    throw new Error('تعذّر الاتصال بالمصدر. تحقق من الاتصال ثم أعد المحاولة.');
  }
  if (!response.ok) throw new Error(`فشل التنزيل (HTTP ${response.status}). أعد المحاولة لاحقًا.`);

  const total = Number(response.headers.get('content-length')) || QURAN_SOURCE.approxBytes;
  let received = 0;
  const chunks = [];
  if (response.body?.getReader) {
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.byteLength;
      onProgress?.(received, total);
    }
  } else {
    const buf = new Uint8Array(await response.arrayBuffer());
    chunks.push(buf);
    received = buf.byteLength;
    onProgress?.(received, total);
  }
  const blob = new Blob(chunks, { type: 'application/json' });
  let payload;
  try {
    payload = JSON.parse(await blob.text());
  } catch {
    throw new Error('وصلت بيانات غير صالحة من المصدر. أعد المحاولة.');
  }
  const ayahs = parseQuranPayload(payload, QURAN_SOURCE.adapter);
  const validText = ayahs.length === 6236 && ayahs.every(
    (a, i) => a.s >= 1 && a.s <= 114 && a.a >= 1 && typeof a.t === 'string' && a.t.trim() &&
      (i === 0 || a.s > ayahs[i - 1].s || (a.s === ayahs[i - 1].s && a.a === ayahs[i - 1].a + 1)),
  );
  if (!validText) {
    throw new Error('النص المنزّل ناقص؛ لم يتم حفظه. أعد المحاولة.');
  }
  const record = {
    edition: QURAN_SOURCE.edition,
    downloadedAt: new Date().toISOString(),
    bytes: received,
    ayahs,
  };
  await idbPut(TEXT_KEY, record);
  textCache = indexText(record);
  return textCache;
}

let searchIndex = null;
export function searchQuran(stored, meta, query, limit = 60) {
  const q = normalizeArabic(query);
  if (!q || !stored) return [];
  if (!searchIndex || searchIndex.source !== stored) {
    searchIndex = {
      source: stored,
      entries: stored.ayahs.map((ayah) => ({ ...ayah, norm: normalizeArabic(ayah.t) })),
    };
  }
  const results = [];
  for (const entry of searchIndex.entries) {
    if (entry.norm.includes(q)) {
      results.push({
        surah: entry.s,
        ayah: entry.a,
        text: entry.t,
        surahName: meta.surahs[entry.s - 1].name,
      });
      if (results.length >= limit) break;
    }
  }
  return results;
}

// ---- Wird / khatmah accounting (no double counting) ----
// state.quran.read maps globalIndex -> first-marked date key.
export function markRead(state, index, todayKey) {
  if (state.quran.read[index]) return false;
  state.quran.read[index] = todayKey;
  return true;
}

export function unmarkRead(state, index) {
  if (!state.quran.read[index]) return false;
  delete state.quran.read[index];
  return true;
}

export function readOnDate(state, dateKey) {
  let count = 0;
  for (const date of Object.values(state.quran.read)) if (date === dateKey) count++;
  return count;
}

export function khatmahProgress(state, totalAyahs) {
  const khatmah = state.quran.khatmah;
  if (!khatmah) return null;
  let done = 0;
  for (const date of Object.values(state.quran.read)) {
    if (date >= khatmah.startDate) done++;
  }
  const perDay = Math.ceil(totalAyahs / khatmah.days);
  return {
    done,
    total: totalAyahs,
    perDay,
    remaining: Math.max(0, totalAyahs - done),
    daysLeftAtPace: done >= totalAyahs ? 0 : Math.ceil((totalAyahs - done) / perDay),
  };
}
