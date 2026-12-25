import { el, toast, progressBar, emptyState, shareOrCopy, confirmSheet } from '../ui.js';
import {
  loadQuranMeta, getStoredQuran, downloadQuran, deleteStoredQuran,
  searchQuran, globalIndex, markRead, unmarkRead, readOnDate,
  khatmahProgress, ayahAudioUrl, RECITERS, QURAN_SOURCE,
  BASMALA_TEXT, displayAyahText,
} from '../quran.js';
import { dateKeyInTz } from '../time.js';
import { field } from './prayer.js';
import { trackEvent } from '../analytics.js';

// Kept for the whole SPA session so reopening a surah preserves the choice;
// collapsed by default so the sticky bar never covers the Quran text.
let readerToolsOpen = false;

function formatBytes(bytes) {
  if (!bytes) return '—';
  return bytes > 1048576
    ? `${(bytes / 1048576).toFixed(1)} ميجابايت`
    : `${Math.round(bytes / 1024)} كيلوبايت`;
}

export async function renderQuranHome(ctx, root) {
  const { store, go } = ctx;
  root.append(el('div', { class: 'spinner', 'aria-label': 'جارٍ تحميل فهرس القرآن' }));
  let meta;
  let stored;
  try {
    [meta, stored] = await Promise.all([loadQuranMeta(), getStoredQuran()]);
  } catch {
    root.replaceChildren(el('div', { class: 'error-box' }, [
      el('p', { text: 'تعذّر تحميل فهرس القرآن. أعد المحاولة.' }),
      el('button', { class: 'btn', type: 'button', text: 'إعادة المحاولة', onclick: () => ctx.rerender() }),
    ]));
    return;
  }
  root.replaceChildren();
  const todayKey = dateKeyInTz(store.state.settings.city.tz);
  const lastRead = store.state.quran.lastRead;

  root.append(
    el('h1', { class: 'view-title', text: 'القرآن الكريم' }),
    el('p', { class: 'view-sub', text: QURAN_SOURCE.label }),
  );

  // Download / offline status
  const statusCard = el('section', { class: 'card' });
  function drawStatus() {
    if (stored) {
      statusCard.replaceChildren(
        el('p', { style: 'margin:0;font-weight:700', text: '✓ النص متاح دون اتصال' }),
        el('p', {
          class: 'small muted',
          text: `الحجم ${formatBytes(stored.bytes)} • نُزّل في ${new Date(stored.downloadedAt).toLocaleDateString('ar-SA-u-nu-latn')}`,
        }),
        el('button', {
          class: 'btn btn-ghost btn-small', type: 'button', text: 'حذف النص المنزّل',
          onclick: () => confirmSheet('حذف النص', 'سيُحذف نص القرآن من الجهاز وستحتاج إلى تنزيله مجددًا للقراءة دون اتصال. تقدّمك وعلاماتك تبقى.', 'حذف', async () => {
            await deleteStoredQuran();
            store.update((s) => { s.quran.downloaded = null; });
            ctx.rerender();
          }),
        }),
      );
    } else {
      const progress = el('div', { hidden: true });
      const btn = el('button', {
        class: 'btn btn-block', type: 'button',
        text: `تنزيل النص للعمل دون اتصال (نحو ${formatBytes(QURAN_SOURCE.approxBytes)})`,
      });
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        progress.hidden = false;
        progress.replaceChildren(el('p', { class: 'small muted', text: 'جارٍ التنزيل…' }));
        try {
          stored = await downloadQuran({
            onProgress: (received, total) => {
              progress.replaceChildren(progressBar(
                Math.round(received / 1024), Math.max(1, Math.round(total / 1024)),
                'تنزيل نص القرآن (كيلوبايت)',
              ));
            },
          });
          store.update((s) => {
            s.quran.downloaded = { at: stored.downloadedAt, bytes: stored.bytes, edition: stored.edition };
          });
          toast('اكتمل تنزيل النص');
          ctx.rerender();
        } catch (err) {
          btn.disabled = false;
          progress.replaceChildren(
            el('p', { class: 'small', style: 'color:var(--danger)', text: err.message }),
            el('button', {
              class: 'btn btn-secondary btn-small', type: 'button', text: 'إعادة المحاولة',
              onclick: () => btn.click(),
            }),
          );
        }
      });
      statusCard.replaceChildren(
        el('p', { style: 'margin:0;font-weight:700', text: 'النص غير منزّل بعد' }),
        el('p', { class: 'small muted', text: 'نزّله مرة واحدة لتقرأ وتبحث دون اتصال. الفهرس والعلامات تعمل الآن.' }),
        btn,
        progress,
      );
    }
  }
  drawStatus();
  root.append(statusCard);

  if (lastRead) {
    root.append(el('button', {
      class: 'btn btn-block', type: 'button', style: 'margin-bottom:14px',
      text: `استئناف القراءة: ${meta.surahs[lastRead.surah - 1].name}، آية ${lastRead.ayah}`,
      onclick: () => go(`#/quran/read/${lastRead.surah}/${lastRead.ayah}`),
    }));
  }

  // Search
  const searchInput = el('input', {
    class: 'input', type: 'search', placeholder: 'ابحث في آيات القرآن…',
    'aria-label': 'البحث في القرآن',
  });
  const searchResults = el('div', { class: 'mt' });
  let searchTimer;
  searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      const q = searchInput.value.trim();
      if (!q) { searchResults.replaceChildren(); return; }
      if (!stored) {
        searchResults.replaceChildren(el('p', {
          class: 'small muted',
          text: 'البحث يحتاج إلى تنزيل النص أولًا (يعمل بعدها دون اتصال).',
        }));
        return;
      }
      const results = searchQuran(stored, meta, q);
      searchResults.replaceChildren(
        el('p', { class: 'small muted', text: `${results.length} نتيجة${results.length >= 60 ? ' (أول 60)' : ''}` }),
        ...results.map((r) => el('button', {
          class: 'list-item', type: 'button',
          'aria-label': `${r.surahName} آية ${r.ayah}`,
          onclick: () => go(`#/quran/read/${r.surah}/${r.ayah}`),
        }, [
          el('span', { class: 'grow' }, [
            el('span', { class: 'title', text: `${r.surahName} • آية ${r.ayah}` }),
            el('br'),
            el('span', { class: 'sub', text: r.text.slice(0, 110) + (r.text.length > 110 ? '…' : '') }),
          ]),
          el('span', { class: 'chev', 'aria-hidden': 'true', text: '‹' }),
        ])),
      );
    }, 250);
  });
  root.append(el('div', { class: 'field' }, [searchInput]), searchResults);

  // Wird & khatmah
  root.append(wirdCard(ctx, meta, todayKey));

  // Go to surah/ayah
  const surahSelect = el('select', { class: 'input', 'aria-label': 'اختيار السورة' },
    meta.surahs.map((s) => el('option', { value: String(s.number), text: `${s.number}. ${s.name}` })));
  const ayahInput = el('input', {
    class: 'input', type: 'number', min: '1', value: '1', 'aria-label': 'رقم الآية',
  });
  root.append(el('section', { class: 'card' }, [
    el('h2', { class: 'section-title', style: 'margin-top:0', text: 'الانتقال إلى سورة وآية' }),
    field('السورة', surahSelect),
    field('الآية', ayahInput),
    el('button', {
      class: 'btn btn-block', type: 'button', text: 'اذهب',
      onclick: () => {
        const surah = Number(surahSelect.value);
        const max = meta.surahs[surah - 1].ayahs;
        const ayah = Math.max(1, Math.min(max, Math.round(Number(ayahInput.value) || 1)));
        go(`#/quran/read/${surah}/${ayah}`);
      },
    }),
  ]));

  // Bookmarks
  const bookmarks = store.state.quran.bookmarks;
  root.append(el('h2', { class: 'section-title', text: 'العلامات المرجعية' }));
  if (!bookmarks.length) {
    root.append(emptyState('🔖', 'لا توجد علامات بعد', 'أثناء القراءة اضغط على آية ثم «علامة مرجعية».'));
  } else {
    root.append(...bookmarks.map((b) => el('div', { class: 'list-item' }, [
      el('button', {
        class: 'grow', type: 'button',
        style: 'background:none;border:none;text-align:start;padding:0;min-height:44px',
        'aria-label': `فتح ${meta.surahs[b.surah - 1].name} آية ${b.ayah}`,
        onclick: () => go(`#/quran/read/${b.surah}/${b.ayah}`),
      }, [
        el('span', { class: 'title', text: `${meta.surahs[b.surah - 1].name} • آية ${b.ayah}` }),
      ]),
      el('button', {
        class: 'btn btn-danger btn-small', type: 'button', text: 'حذف',
        'aria-label': `حذف علامة ${meta.surahs[b.surah - 1].name} آية ${b.ayah}`,
        onclick: () => {
          store.update((s) => {
            s.quran.bookmarks = s.quran.bookmarks.filter(
              (x) => !(x.surah === b.surah && x.ayah === b.ayah),
            );
          });
          ctx.rerender();
        },
      }),
    ])));
  }

  // Juz index
  root.append(el('h2', { class: 'section-title', text: 'الأجزاء' }));
  root.append(el('div', { class: 'grid' }, meta.juzStarts.map((start, i) =>
    el('button', {
      class: 'shortcut', type: 'button',
      'aria-label': `الجزء ${i + 1}، يبدأ من ${meta.surahs[start.surah - 1].name} آية ${start.ayah}`,
      onclick: () => go(`#/quran/read/${start.surah}/${start.ayah}`),
    }, [
      el('span', { class: 's-name', text: `الجزء ${i + 1}` }),
      el('span', { class: 's-sub', text: `${meta.surahs[start.surah - 1].name} ${start.ayah}` }),
    ]),
  )));

  // Surah index
  root.append(el('h2', { class: 'section-title', text: 'فهرس السور' }));
  root.append(...meta.surahs.map((s) => el('button', {
    class: 'list-item', type: 'button',
    'aria-label': `${s.name}، ${s.ayahs} آية`,
    onclick: () => go(`#/quran/read/${s.number}/1`),
  }, [
    el('span', { style: 'font-weight:800;color:var(--accent)', text: String(s.number) }),
    el('span', { class: 'grow' }, [
      el('span', { class: 'title', text: s.name }),
      el('br'),
      el('span', { class: 'sub', text: `${s.ayahs} آية • ${s.revelation === 'Meccan' ? 'مكية' : 'مدنية'}` }),
    ]),
    el('span', { class: 'chev', 'aria-hidden': 'true', text: '‹' }),
  ])));
}

function wirdCard(ctx, meta, todayKey) {
  const { store } = ctx;
  const readToday = readOnDate(store.state, todayKey);
  const goal = store.state.settings.dailyGoalAyahs;
  const khatmah = khatmahProgress(store.state, meta.totalAyahs);

  const goalInput = el('input', {
    class: 'input', type: 'number', min: '1', max: '6236', value: String(goal),
    'aria-label': 'هدف الورد اليومي بالآيات',
  });
  goalInput.addEventListener('change', () => {
    const value = Math.max(1, Math.min(6236, Math.round(Number(goalInput.value) || 20)));
    goalInput.value = String(value);
    store.update((s) => { s.settings.dailyGoalAyahs = value; });
    ctx.rerender();
  });

  const daysInput = el('input', {
    class: 'input', type: 'number', min: '1', max: '3650',
    value: String(store.state.quran.khatmah?.days || 30),
    'aria-label': 'عدد أيام الختمة',
  });

  const nodes = [
    el('h2', { class: 'section-title', style: 'margin-top:0', text: 'الورد والختمة' }),
    progressBar(Math.min(readToday, goal), goal, 'ورد اليوم'),
    el('p', {
      class: 'small muted',
      text: readToday >= goal
        ? 'أتممت ورد اليوم ✓'
        : `قرأت ${readToday} آية اليوم. علّم الآيات كمقروءة أثناء القراءة؛ لا تُحسب الآية مرتين.`,
    }),
    field('هدف الورد اليومي (آيات)', goalInput),
  ];

  if (khatmah) {
    nodes.push(
      progressBar(khatmah.done, khatmah.total, 'تقدّم الختمة'),
      el('p', {
        class: 'small muted',
        text: `المطلوب يوميًا نحو ${khatmah.perDay} آية لإنهائها في ${store.state.quran.khatmah.days} يومًا. المتبقي ${khatmah.remaining} آية.`,
      }),
      el('button', {
        class: 'btn btn-danger btn-small', type: 'button', text: 'إنهاء خطة الختمة الحالية',
        onclick: () => confirmSheet('إنهاء الخطة', 'ستُحذف خطة الختمة الحالية (يبقى سجل القراءة).', 'إنهاء', () => {
          store.update((s) => { s.quran.khatmah = null; });
          ctx.rerender();
        }),
      }),
    );
  } else {
    nodes.push(
      field('خطة ختمة بعدد أيام', daysInput),
      el('button', {
        class: 'btn btn-secondary btn-block', type: 'button', text: 'بدء خطة ختمة من اليوم',
        onclick: () => {
          const days = Math.max(1, Math.min(3650, Math.round(Number(daysInput.value) || 30)));
          store.update((s) => { s.quran.khatmah = { startDate: todayKey, days }; });
          toast('بدأت خطة الختمة');
          ctx.rerender();
        },
      }),
    );
  }
  return el('section', { class: 'card' }, nodes);
}

// ---- Reader ----
export async function renderQuranReader(ctx, root, surahNumber, ayahNumber) {
  const { store, go } = ctx;
  root.append(el('div', { class: 'spinner', 'aria-label': 'جارٍ تحميل السورة' }));
  let meta;
  let stored;
  try {
    [meta, stored] = await Promise.all([loadQuranMeta(), getStoredQuran()]);
  } catch {
    root.replaceChildren(el('div', { class: 'error-box' }, [
      el('p', { text: 'تعذّر تحميل بيانات القرآن.' }),
      el('button', { class: 'btn', type: 'button', text: 'إعادة المحاولة', onclick: () => ctx.rerender() }),
    ]));
    return;
  }
  const surah = meta.surahs[surahNumber - 1];
  if (!surah) {
    root.replaceChildren(emptyState('🔍', 'السورة غير موجودة', ''));
    return;
  }
  const startAyah = Math.max(1, Math.min(surah.ayahs, ayahNumber || 1));
  store.update((s) => { s.quran.lastRead = { surah: surahNumber, ayah: startAyah }; });
  trackEvent('surah_open', String(surahNumber), 1);
  root.replaceChildren();

  root.append(
    // Surah name and both navigation buttons are pinned under the app
    // header while scrolling, so moving to the next/previous surah
    // (especially after a short one) never needs opening «الأدوات» first
    // and stays reachable deep into a long surah. Disabled at the
    // first/last surah.
    el('div', { class: 'surah-sticky' }, [
      el('div', { class: 'surah-head' }, [
        el('div', { class: 'surah-name', text: surah.name }),
        el('div', {
          class: 'surah-meta',
          text: `${surah.ayahs} آية • ${surah.revelation === 'Meccan' ? 'مكية' : 'مدنية'}`,
        }),
      ]),
      el('nav', { class: 'surah-nav', 'aria-label': 'التنقل بين السور' }, [
        el('button', {
          class: 'btn btn-secondary surah-nav-btn', type: 'button', text: 'السورة السابقة',
          disabled: surahNumber <= 1,
          'aria-label': surahNumber > 1 ? `السورة السابقة: ${meta.surahs[surahNumber - 2].name}` : 'السورة السابقة',
          onclick: () => go(`#/quran/read/${surahNumber - 1}/1`),
        }),
        el('button', {
          class: 'btn btn-secondary surah-nav-btn', type: 'button', text: 'السورة التالية',
          disabled: surahNumber >= 114,
          'aria-label': surahNumber < 114 ? `السورة التالية: ${meta.surahs[surahNumber].name}` : 'السورة التالية',
          onclick: () => go(`#/quran/read/${surahNumber + 1}/1`),
        }),
      ]),
    ]),
  );

  if (!stored) {
    root.append(el('div', { class: 'error-box' }, [
      el('p', { text: 'نص القرآن غير منزّل على هذا الجهاز بعد. نزّله من صفحة القرآن لتقرأ دون اتصال.' }),
      el('button', {
        class: 'btn', type: 'button', text: 'الذهاب لتنزيل النص',
        onclick: () => go('#/quran'),
      }),
    ]));
    return;
  }

  const ayahs = stored.bySurah.get(surahNumber) || [];
  const todayKey = dateKeyInTz(store.state.settings.city.tz);
  let selected = startAyah;
  const audio = new Audio();
  audio.preload = 'none';
  let continuous = false;
  ctx.onCleanup(() => {
    audio.pause();
    audio.removeAttribute('src');
    ctx.unregisterAudioSource?.('quran');
  });

  const textWrap = el('div', {
    class: 'quran-text card',
    style: `font-size:${store.state.settings.quranFontSize}px`,
    'aria-label': `نص ${surah.name}`,
  });
  // Basmala as its own centered, unnumbered heading above ayah 1 — never
  // part of ayah 1's selectable/highlighted text. Absent for Al-Fatiha
  // (it is ayah 1 there) and At-Tawbah (no basmala).
  const basmala = stored.basmalaBySurah?.get(surahNumber) ??
    (surahNumber !== 1 && surahNumber !== 9 ? BASMALA_TEXT : null);
  if (basmala) {
    textWrap.append(el('div', { class: 'basmala', text: basmala, 'aria-label': 'البسملة' }));
  }
  const ayahNodes = new Map();
  for (const ayah of ayahs) {
    const node = el('span', {
      class: 'ayah', tabindex: '0', role: 'button',
      'aria-label': `آية ${ayah.a}`,
      dataset: { ayah: String(ayah.a) },
    }, [
      document.createTextNode(`${displayAyahText(surahNumber, ayah.a, ayah.t)} `),
      el('span', { class: 'ayah-num', text: `﴿${ayah.a}﴾ ` }),
    ]);
    const select = () => selectAyah(ayah.a, false);
    node.addEventListener('click', select);
    node.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(); }
    });
    ayahNodes.set(ayah.a, node);
    textWrap.append(node);
  }
  root.append(textWrap);

  const status = el('p', { class: 'small muted center reader-status', role: 'status' });
  const selectedLabel = el('p', { class: 'reader-selected' });
  const markBtn = el('button', { class: 'btn btn-secondary btn-small', type: 'button' });
  const playBtn = el('button', { class: 'btn btn-small', type: 'button', text: '▶ تلاوة الآية' });

  function drawSelection() {
    for (const [num, node] of ayahNodes) {
      node.classList.toggle('selected', num === selected);
    }
    selectedLabel.textContent = `الآية ${selected}/${surah.ayahs}`;
    const idx = globalIndex(meta, surahNumber, selected);
    markBtn.textContent = store.state.quran.read[idx] ? 'إلغاء تعليمها كمقروءة' : 'تعليمها كمقروءة';
  }
  function selectAyah(num, scroll = true) {
    selected = num;
    store.update((s) => { s.quran.lastRead = { surah: surahNumber, ayah: num }; });
    drawSelection();
    if (scroll) ayahNodes.get(num)?.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }

  function stopRecitation() {
    continuous = false;
    const toggle = document.querySelector('[aria-label="تلاوة متصلة"]');
    if (toggle) toggle.checked = false;
    audio.pause();
    playBtn.textContent = '▶ تلاوة الآية';
    status.textContent = 'أُوقف التشغيل.';
    ctx.unregisterAudioSource?.('quran');
  }

  function playAyah(num) {
    const reciter = store.state.settings.reciter;
    audio.src = ayahAudioUrl(reciter, surahNumber, num);
    status.textContent = `جارٍ تشغيل الآية ${num}…`;
    ctx.registerAudioSource?.('quran', 'تلاوة القرآن', stopRecitation);
    audio.play().catch((err) => {
      if (err?.name === 'AbortError') return; // user stopped it meanwhile
      ctx.unregisterAudioSource?.('quran');
      playBtn.textContent = '▶ تلاوة الآية';
      status.textContent = navigator.onLine
        ? 'تعذّر تشغيل التلاوة من المصدر الآن. أعد المحاولة.'
        : 'التلاوة تحتاج إلى اتصال بالإنترنت (الصوت يُحمّل عند الطلب).';
    });
  }
  playBtn.addEventListener('click', () => {
    if (!audio.paused && audio.dataset.ayah === String(selected)) {
      stopRecitation();
      return;
    }
    audio.dataset.ayah = String(selected);
    playBtn.textContent = '⏸ إيقاف';
    trackEvent('recitation_play', `${surahNumber}:${store.state.settings.reciter}`, 1);
    playAyah(selected);
  });
  audio.addEventListener('ended', () => {
    if (continuous && selected < surah.ayahs) {
      selectAyah(selected + 1);
      audio.dataset.ayah = String(selected);
      playAyah(selected);
    } else {
      playBtn.textContent = '▶ تلاوة الآية';
      status.textContent = '';
      ctx.unregisterAudioSource?.('quran');
    }
  });
  audio.addEventListener('error', () => {
    ctx.unregisterAudioSource?.('quran');
    playBtn.textContent = '▶ تلاوة الآية';
    status.textContent = navigator.onLine
      ? 'تعذّر جلب صوت هذه الآية من المصدر.'
      : 'التلاوة تحتاج إلى اتصال بالإنترنت (الصوت يُحمّل عند الطلب).';
  });

  const reciterSelect = el('select', { class: 'input', 'aria-label': 'اختيار القارئ' },
    RECITERS.map((r) => el('option', { value: r.id, text: r.name })));
  reciterSelect.value = store.state.settings.reciter;
  reciterSelect.addEventListener('change', () => {
    store.update((s) => { s.settings.reciter = reciterSelect.value; });
    stopRecitation();
  });

  const fontRange = el('input', {
    class: 'input', type: 'range', min: '20', max: '44', step: '1',
    value: String(store.state.settings.quranFontSize),
    'aria-label': 'حجم خط القرآن',
  });
  fontRange.addEventListener('input', () => {
    textWrap.style.fontSize = `${fontRange.value}px`;
  });
  fontRange.addEventListener('change', () => {
    store.update((s) => { s.settings.quranFontSize = Number(fontRange.value); });
  });

  const continuousToggle = el('input', { type: 'checkbox', 'aria-label': 'تلاوة متصلة' });
  continuousToggle.addEventListener('change', () => { continuous = continuousToggle.checked; });

  markBtn.addEventListener('click', () => {
    const idx = globalIndex(meta, surahNumber, selected);
    store.update((s) => {
      if (s.quran.read[idx]) unmarkRead(s, idx);
      else markRead(s, idx, dateKeyInTz(store.state.settings.city.tz));
    });
    drawSelection();
  });

  const toolsPanel = el('div', {
    class: 'reader-tools', id: 'reader-tools', hidden: !readerToolsOpen,
  }, [
    el('div', { class: 'btn-row mt' }, [
      el('button', {
        class: 'btn btn-ghost btn-small', type: 'button', text: '⏹ إيقاف الصوت',
        onclick: () => stopRecitation(),
      }),
      markBtn,
    ]),
    el('div', { class: 'btn-row mt' }, [
      el('button', {
        class: 'btn btn-secondary btn-small', type: 'button', text: 'تعليم حتى هنا كمقروء',
        onclick: () => {
          let added = 0;
          store.update((s) => {
            for (let a = 1; a <= selected; a++) {
              if (markRead(s, globalIndex(meta, surahNumber, a), dateKeyInTz(store.state.settings.city.tz))) added++;
            }
          });
          toast(added ? `سُجّلت ${added} آية جديدة في ورد اليوم` : 'هذه الآيات مسجلة من قبل');
          drawSelection();
        },
      }),
      el('button', {
        class: 'btn btn-ghost btn-small', type: 'button', text: '🔖 علامة مرجعية',
        onclick: () => {
          const exists = store.state.quran.bookmarks.some(
            (b) => b.surah === surahNumber && b.ayah === selected,
          );
          if (exists) { toast('العلامة موجودة من قبل'); return; }
          store.update((s) => {
            s.quran.bookmarks.push({ surah: surahNumber, ayah: selected, at: new Date().toISOString() });
          });
          toast('أُضيفت العلامة المرجعية');
        },
      }),
      el('button', {
        class: 'btn btn-ghost btn-small', type: 'button', text: 'مشاركة الآية',
        onclick: () => {
          const ayah = ayahs.find((a) => a.a === selected);
          shareOrCopy(surah.name, `${displayAyahText(surahNumber, selected, ayah.t)}\n(${surah.name}: ${selected})`);
        },
      }),
    ]),
    el('div', { class: 'switch-row mt' }, [
      el('span', { text: 'تلاوة متصلة للآيات التالية' }),
      el('label', { class: 'switch' }, [continuousToggle, el('span', { class: 'track', 'aria-hidden': 'true' })]),
    ]),
    field('القارئ', reciterSelect),
    field('حجم الخط', fontRange),
    // Prev/next surah live at the top of the reader; only the index stays here.
    el('div', { class: 'btn-row' }, [
      el('button', {
        class: 'btn btn-secondary', type: 'button', text: 'فهرس السور',
        onclick: () => go('#/quran'),
      }),
    ]),
  ]);
  const toolsToggle = el('button', {
    class: 'btn btn-secondary btn-small reader-tools-toggle', type: 'button',
    'aria-expanded': String(readerToolsOpen),
    'aria-controls': 'reader-tools',
    'aria-label': readerToolsOpen ? 'إغلاق أدوات القراءة' : 'فتح أدوات القراءة',
    text: readerToolsOpen ? 'الأدوات ⌄' : 'الأدوات ⌃',
  });
  toolsToggle.addEventListener('click', () => {
    readerToolsOpen = !readerToolsOpen;
    toolsPanel.hidden = !readerToolsOpen;
    toolsToggle.setAttribute('aria-expanded', String(readerToolsOpen));
    toolsToggle.setAttribute('aria-label', readerToolsOpen ? 'إغلاق أدوات القراءة' : 'فتح أدوات القراءة');
    toolsToggle.textContent = readerToolsOpen ? 'الأدوات ⌄' : 'الأدوات ⌃';
  });
  root.append(
    el('div', { class: 'reader-bar' }, [
      el('div', { class: 'reader-bar-main' }, [selectedLabel, playBtn, toolsToggle]),
      status,
      toolsPanel,
    ]),
    // Lets the last ayahs scroll clear of the sticky bar and tab bar.
    el('div', { class: 'quran-end-spacer', 'aria-hidden': 'true' }),
  );

  drawSelection();
  requestAnimationFrame(() => {
    ayahNodes.get(startAyah)?.scrollIntoView({ block: 'center' });
  });
}
