// Adhkar data loading + counter progress logic (pure, testable).
// Data lives in data/adhkar.json with documented sources; see README.

export const DAILY_CATEGORIES = new Set(['morning', 'evening']);

let cache = null;

export async function loadAdhkar(fetchFn = fetch) {
  if (cache) return cache;
  const res = await fetchFn('data/adhkar.json');
  if (!res.ok) throw new Error(`adhkar data HTTP ${res.status}`);
  cache = await res.json();
  return cache;
}

export function categoryById(data, id) {
  return data.categories.find((c) => c.id === id) || null;
}

export function allItems(data) {
  const out = [];
  for (const cat of data.categories) {
    for (const item of cat.items) out.push({ ...item, categoryId: cat.id, categoryName: cat.name });
  }
  return out;
}

// Ensure the stored counter bucket for a category is for the right day.
// Morning/evening progress resets each day (city time zone date key);
// other categories persist until the user resets them.
export function bucketFor(state, categoryId, todayKey) {
  const counts = state.adhkar.counts;
  let bucket = counts[categoryId];
  if (!bucket || typeof bucket !== 'object') {
    bucket = { date: DAILY_CATEGORIES.has(categoryId) ? todayKey : null, items: {} };
    counts[categoryId] = bucket;
  }
  if (DAILY_CATEGORIES.has(categoryId) && bucket.date !== todayKey) {
    bucket.date = todayKey;
    bucket.items = {};
  }
  if (!bucket.items || typeof bucket.items !== 'object') bucket.items = {};
  return bucket;
}

export function itemCount(state, categoryId, itemId, todayKey) {
  return bucketFor(state, categoryId, todayKey).items[itemId] || 0;
}

export function increment(state, categoryId, item, todayKey) {
  const bucket = bucketFor(state, categoryId, todayKey);
  const current = Math.max(0, Math.floor(Number(bucket.items[item.id]) || 0));
  if (current >= item.repeat) return current;
  bucket.items[item.id] = current + 1;
  return bucket.items[item.id];
}

export function decrement(state, categoryId, item, todayKey) {
  const bucket = bucketFor(state, categoryId, todayKey);
  const current = Math.max(0, Math.floor(Number(bucket.items[item.id]) || 0));
  if (current <= 0) return 0;
  bucket.items[item.id] = current - 1;
  return bucket.items[item.id];
}

export function resetCategory(state, categoryId, todayKey) {
  const bucket = bucketFor(state, categoryId, todayKey);
  bucket.items = {};
}

export function categoryProgress(state, category, todayKey) {
  const bucket = bucketFor(state, category.id, todayKey);
  let done = 0;
  let total = 0;
  for (const item of category.items) {
    total += item.repeat;
    done += Math.min(Math.max(0, Math.floor(Number(bucket.items[item.id]) || 0)), item.repeat);
  }
  return { done, total, complete: total > 0 && done >= total };
}

// Arabic-insensitive search normalization (search index only; displayed
// text is never altered).
export function normalizeArabic(text) {
  return String(text)
    .replace(/ٰ/g, 'ا') // superscript alef is a long alef (العالمين)
    .replace(/[ً-ٟ]/g, '') // harakat / diacritics
    .replace(/[إأآاٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/الرحمان/g, 'الرحمن')
    .replace(/(^| )الاه(?= |$)/g, '$1اله')
    .replace(/ـ/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function searchAdhkar(data, query) {
  const q = normalizeArabic(query);
  if (!q) return [];
  return allItems(data).filter(
    (item) =>
      normalizeArabic(item.text).includes(q) ||
      normalizeArabic(item.categoryName).includes(q) ||
      normalizeArabic(item.reference || '').includes(q),
  );
}
