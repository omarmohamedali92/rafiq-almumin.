import { el, progressBar } from '../ui.js';
import { PRAYERS } from '../prayer.js';
import {
  dateKeyInTz, formatTimeInTz, formatGregorianAr, hijriParts,
  formatCountdown, formatCountdownAr,
} from '../time.js';
import { loadAdhkar, categoryById, categoryProgress } from '../adhkar.js';
import { loadQuranMeta, readOnDate } from '../quran.js';

export function prayerTable(ctx, dateKey) {
  const { store, engine } = ctx;
  const settings = store.state.settings;
  const times = engine.timesForDate(settings, dateKey);
  const now = new Date();
  const next = engine.nextPrayer(settings, dateKey, now);
  const current = engine.currentPrayer(settings, dateKey, now);
  const rows = PRAYERS.map(({ id, name }) =>
    el('li', {
      class: [
        id === next.id && next.dateKey === dateKey ? 'is-next' : '',
        current?.id === id && current.dateKey === dateKey ? 'is-current' : '',
        id === 'sunrise' ? 'is-sunrise' : '',
      ].join(' ').trim(),
    }, [
      el('span', { class: 'p-name', text: name }),
      el('span', { class: 'p-time', text: formatTimeInTz(settings.city.tz, times[id]) }),
    ]),
  );
  return el('ul', { class: 'prayer-rows', 'aria-label': 'مواقيت اليوم' }, rows);
}

export async function renderToday(ctx, root) {
  const { store, engine, go } = ctx;
  const settings = store.state.settings;
  const tz = settings.city.tz;
  const todayKey = dateKeyInTz(tz);
  const now = new Date();
  const next = engine.nextPrayer(settings, todayKey, now);
  const hijri = hijriParts(tz, now, settings.hijriOffset);

  const countEl = el('p', { class: 'hero-count', 'aria-live': 'off' });
  const countArEl = el('span', {});
  function tick() {
    const remaining = next.at - new Date();
    countEl.textContent = formatCountdown(remaining);
    countArEl.textContent = formatCountdownAr(remaining);
    if (remaining <= 0) ctx.rerender();
  }
  tick();
  const timer = setInterval(tick, 1000);
  ctx.onCleanup(() => clearInterval(timer));

  root.append(
    el('h1', { class: 'sr-only', text: 'اليوم' }),
    el('section', { class: 'hero', 'aria-label': 'الصلاة القادمة' }, [
      el('p', { class: 'hero-label', text: `الصلاة القادمة في ${settings.city.name}` }),
      el('p', { class: 'hero-prayer', text: next.name }),
      el('p', { class: 'hero-time', text: formatTimeInTz(tz, next.at) }),
      countEl,
      el('p', { class: 'hero-meta' }, [countArEl]),
      el('p', {
        class: 'hero-meta',
        text: `${hijri.weekday} ${hijri.text} • ${formatGregorianAr(tz, now)}`,
      }),
    ]),
    el('section', { class: 'card' }, [
      el('h2', { class: 'section-title', style: 'margin-top:0', text: 'مواقيت اليوم' }),
      prayerTable(ctx, todayKey),
      el('p', {
        class: 'small muted',
        text: 'الشروق وقت مستقل في الجدول ولا يدخل في عدّاد الصلاة القادمة.',
      }),
    ]),
  );

  // Progress summary (local data; clear empty states).
  const progressCard = el('section', { class: 'card' }, [
    el('h2', { class: 'section-title', style: 'margin-top:0', text: 'تقدّم اليوم' }),
    el('div', { class: 'spinner', 'aria-label': 'جارٍ تحميل التقدّم' }),
  ]);
  root.append(progressCard);
  try {
    const [adhkar, meta] = await Promise.all([loadAdhkar(), loadQuranMeta()]);
    const morning = categoryById(adhkar, 'morning');
    const evening = categoryById(adhkar, 'evening');
    const readToday = readOnDate(store.state, todayKey);
    const nodes = [el('h2', { class: 'section-title', style: 'margin-top:0', text: 'تقدّم اليوم' })];
    if (morning) {
      const p = categoryProgress(store.state, morning, todayKey);
      nodes.push(progressBar(p.done, p.total, 'أذكار الصباح'));
    }
    if (evening) {
      const p = categoryProgress(store.state, evening, todayKey);
      nodes.push(el('div', { class: 'mt' }, [progressBar(p.done, p.total, 'أذكار المساء')]));
    }
    nodes.push(el('div', { class: 'mt' }, [
      progressBar(
        Math.min(readToday, settings.dailyGoalAyahs),
        settings.dailyGoalAyahs,
        `الورد اليومي (${meta.totalAyahs} آية في المصحف)`,
      ),
    ]));
    if (readToday === 0) {
      nodes.push(el('p', { class: 'small muted', text: 'لم تسجّل قراءة اليوم بعد. افتح القرآن وعلّم الآيات التي قرأتها.' }));
    }
    progressCard.replaceChildren(...nodes);
  } catch {
    progressCard.replaceChildren(
      el('h2', { class: 'section-title', style: 'margin-top:0', text: 'تقدّم اليوم' }),
      el('p', { class: 'muted', text: 'تعذّر تحميل بيانات التقدّم. أعد فتح الصفحة.' }),
    );
  }

  const lastRead = store.state.quran.lastRead;
  const shortcuts = [
    { icon: '🧭', name: 'القبلة', sub: 'اتجاه الكعبة', route: '#/qibla' },
    { icon: '🌅', name: 'أذكار الصباح', sub: '', route: '#/adhkar/morning' },
    { icon: '🌇', name: 'أذكار المساء', sub: '', route: '#/adhkar/evening' },
    {
      icon: '📖', name: 'استئناف القراءة',
      sub: lastRead ? `سورة ${lastRead.surah}، آية ${lastRead.ayah}` : 'ابدأ من الفاتحة',
      route: lastRead ? `#/quran/read/${lastRead.surah}/${lastRead.ayah}` : '#/quran/read/1/1',
    },
    { icon: '📿', name: 'المسبحة', sub: `الهدف ${store.state.tasbih.target}`, route: '#/tasbih' },
    { icon: '🎯', name: 'الورد اليومي', sub: `${settings.dailyGoalAyahs} آية`, route: '#/quran' },
  ];
  root.append(
    el('h2', { class: 'section-title', text: 'اختصارات' }),
    el('div', { class: 'grid' }, shortcuts.map((s) =>
      el('button', {
        class: 'shortcut', type: 'button',
        'aria-label': s.sub ? `${s.name}: ${s.sub}` : s.name,
        onclick: () => go(s.route),
      }, [
        el('span', { class: 's-icon', 'aria-hidden': 'true', text: s.icon }),
        el('span', { class: 's-name', text: s.name }),
        s.sub ? el('span', { class: 's-sub', text: s.sub }) : null,
      ]),
    )),
  );
}
