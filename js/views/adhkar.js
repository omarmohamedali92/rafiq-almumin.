import { el, toast, progressBar, emptyState, shareOrCopy, vibrate, confirmSheet, setChildren } from '../ui.js';
import {
  loadAdhkar, categoryById, categoryProgress, itemCount,
  increment, decrement, resetCategory, searchAdhkar, allItems,
} from '../adhkar.js';
import { dateKeyInTz } from '../time.js';
import { playCounterSound } from '../counter-sound.js';
import { field } from './prayer.js';
import { trackEvent } from '../analytics.js';

const CATEGORY_ICONS = {
  morning: '🌅', evening: '🌇', 'after-prayer': '🕌', sleep: '🌙',
  waking: '☀️', travel: '✈️', home: '🏠', duas: '🤲',
};

async function withData(ctx, root, render) {
  root.append(el('div', { class: 'spinner', 'aria-label': 'جارٍ تحميل الأذكار' }));
  try {
    const data = await loadAdhkar();
    root.replaceChildren();
    render(data);
  } catch {
    root.replaceChildren(
      el('div', { class: 'error-box' }, [
        el('p', { text: 'تعذّر تحميل بيانات الأذكار. إن كنت دون اتصال ولم تكتمل زيارة سابقة، اتصل بالإنترنت مرة واحدة ثم أعد المحاولة.' }),
        el('button', {
          class: 'btn', type: 'button', text: 'إعادة المحاولة',
          onclick: () => ctx.rerender(),
        }),
      ]),
    );
  }
}

export function renderAdhkarHome(ctx, root) {
  const { store, go } = ctx;
  const todayKey = dateKeyInTz(store.state.settings.city.tz);
  withData(ctx, root, (data) => {
    const searchInput = el('input', {
      class: 'input', type: 'search', placeholder: 'ابحث في الأذكار…',
      'aria-label': 'البحث في الأذكار',
    });
    const results = el('div', { class: 'mt' });
    searchInput.addEventListener('input', () => {
      const q = searchInput.value.trim();
      if (!q) { results.replaceChildren(); return; }
      const found = searchAdhkar(data, q);
      results.replaceChildren(
        el('p', { class: 'small muted', text: found.length > 30 ? `${found.length} نتيجة — يُعرض أول 30، ضيّق البحث` : `${found.length} نتيجة` }),
        ...found.slice(0, 30).map((item) => dhikrListItem(ctx, item)),
      );
    });

    root.append(
      el('h1', { class: 'view-title', text: 'الأذكار والأدعية' }),
      el('p', { class: 'view-sub', text: 'عداد باللمس مع حفظ التقدّم على جهازك' }),
      el('div', { class: 'field' }, [searchInput]),
      results,
      el('div', { class: 'grid', style: 'margin-bottom:14px' }, [
        el('button', {
          class: 'shortcut', type: 'button', onclick: () => go('#/favorites'),
          'aria-label': 'المفضلة',
        }, [
          el('span', { class: 's-icon', 'aria-hidden': 'true', text: '⭐' }),
          el('span', { class: 's-name', text: 'المفضلة' }),
          el('span', { class: 's-sub', text: `${store.state.adhkar.favorites.filter((id) => data.categories.some((c) => c.items.some((i) => i.id === id))).length} ذكر` }),
        ]),
        el('button', {
          class: 'shortcut', type: 'button', onclick: () => go('#/tasbih'),
          'aria-label': 'المسبحة',
        }, [
          el('span', { class: 's-icon', 'aria-hidden': 'true', text: '📿' }),
          el('span', { class: 's-name', text: 'المسبحة' }),
          el('span', { class: 's-sub', text: `الهدف ${store.state.tasbih.target}` }),
        ]),
      ]),
      ...data.categories.map((cat) => {
        const p = categoryProgress(store.state, cat, todayKey);
        return el('button', {
          class: 'list-item', type: 'button',
          'aria-label': `${cat.name}، ${cat.items.length} ذكر، أُنجز ${p.done} من ${p.total}`,
          onclick: () => go(`#/adhkar/${cat.id}`),
        }, [
          el('span', { style: 'font-size:1.5rem', 'aria-hidden': 'true', text: CATEGORY_ICONS[cat.id] || '📿' }),
          el('span', { class: 'grow' }, [
            el('span', { class: 'title', text: cat.name }),
            el('br'),
            el('span', { class: 'sub', text: `${cat.items.length} ذكر${p.complete ? ' • اكتمل ✓' : ''}` }),
          ]),
          el('span', { class: 'chev', 'aria-hidden': 'true', text: '‹' }),
        ]);
      }),
      el('p', { class: 'small muted', text: `المصدر: ${data.source}` }),
    );
  });
}

function dhikrListItem(ctx, item) {
  return el('button', {
    class: 'list-item', type: 'button',
    'aria-label': `${item.categoryName}: ${item.text.slice(0, 60)}`,
    onclick: () => ctx.go(`#/adhkar/${item.categoryId}/${item.id}`),
  }, [
    el('span', { class: 'grow' }, [
      el('span', { class: 'title', text: item.text.slice(0, 90) + (item.text.length > 90 ? '…' : '') }),
      el('br'),
      el('span', { class: 'sub', text: `${item.categoryName} • يُكرر ${item.repeat}` }),
    ]),
    el('span', { class: 'chev', 'aria-hidden': 'true', text: '‹' }),
  ]);
}

export function renderAdhkarCategory(ctx, root, categoryId, focusItemId = null) {
  const { store } = ctx;
  const todayKey = dateKeyInTz(store.state.settings.city.tz);
  withData(ctx, root, (data) => {
    const category = categoryById(data, categoryId);
    if (!category) {
      root.append(emptyState('🔍', 'القسم غير موجود', 'ارجع إلى قائمة الأذكار.'));
      return;
    }
    const progressWrap = el('div', { class: 'card' });
    const listWrap = el('div', {});

    function drawProgress() {
      const p = categoryProgress(store.state, category, todayKey);
      setChildren(progressWrap,
        progressBar(p.done, p.total, `تقدّم ${category.name}`),
        p.complete ? el('p', { class: 'center', style: 'font-weight:700;margin:8px 0 0', text: 'أتممت هذا القسم، تقبّل الله ✓' }) : null,
      );
    }

    function drawList() {
      listWrap.replaceChildren(...category.items.map((item) => dhikrCard(ctx, category, item, todayKey, () => {
        drawProgress();
      })));
      if (focusItemId) {
        document.getElementById(`dhikr-${focusItemId}`)?.scrollIntoView({ block: 'center' });
      }
    }

    root.append(
      el('h1', { class: 'view-title', text: category.name }),
      el('p', {
        class: 'view-sub',
        text: categoryId === 'morning' || categoryId === 'evening'
          ? 'يُحفظ تقدّم اليوم ويبدأ من جديد غدًا بتوقيت مدينتك.'
          : 'يُحفظ عدّادك وتستأنف من حيث توقفت.',
      }),
      progressWrap,
      listWrap,
      el('button', {
        class: 'btn btn-danger btn-block', type: 'button', text: 'إعادة ضبط عدّادات هذا القسم',
        onclick: () => confirmSheet('إعادة الضبط', `سيتم تصفير عدّادات «${category.name}».`, 'إعادة ضبط', () => {
          store.update((s) => resetCategory(s, category.id, dateKeyInTz(store.state.settings.city.tz)));
          drawProgress();
          drawList();
          toast('تمت إعادة الضبط');
        }),
      }),
    );
    drawProgress();
    drawList();
  });
}

function dhikrCard(ctx, category, item, todayKey, onChange) {
  const { store } = ctx;
  const countEl = el('span', { class: 'c-num' });
  const ofEl = el('span', { class: 'c-of' });
  const counterBtn = el('button', {
    class: 'counter-btn', type: 'button',
    'aria-label': `عدّاد الذكر. اضغط للزيادة. الهدف ${item.repeat}`,
  }, [countEl, ofEl]);

  const favBtn = el('button', { class: 'btn btn-ghost btn-small', type: 'button' });
  function drawFav() {
    const isFav = store.state.adhkar.favorites.includes(item.id);
    favBtn.textContent = isFav ? '⭐ في المفضلة' : '☆ أضف للمفضلة';
    favBtn.setAttribute('aria-pressed', String(isFav));
  }
  favBtn.addEventListener('click', () => {
    store.update((s) => {
      const idx = s.adhkar.favorites.indexOf(item.id);
      if (idx >= 0) s.adhkar.favorites.splice(idx, 1);
      else s.adhkar.favorites.push(item.id);
    });
    drawFav();
  });
  drawFav();

  function drawCount() {
    const count = itemCount(store.state, category.id, item.id, todayKey);
    countEl.textContent = String(count);
    ofEl.textContent = count >= item.repeat ? 'اكتمل ✓' : `من ${item.repeat}`;
    counterBtn.classList.toggle('done', count >= item.repeat);
    counterBtn.setAttribute('aria-label',
      `عدّاد الذكر: ${count} من ${item.repeat}. اضغط للزيادة`);
  }
  counterBtn.addEventListener('click', () => {
    const before = itemCount(store.state, category.id, item.id, todayKey);
    let next;
    store.update((s) => { next = increment(s, category.id, item, dateKeyInTz(store.state.settings.city.tz)); });
    if (next > before) {
      playCounterSound(next >= item.repeat ? 'complete' : 'tap', {
        count: next, volume: store.state.settings.alarmVolume,
      });
    }
    if ((category.id === 'morning' || category.id === 'evening') &&
        next > before &&
        categoryProgress(store.state, category, todayKey).complete) {
      trackEvent('adhkar_complete', category.id, 1);
    }
    vibrate(next >= item.repeat ? [30, 60, 30] : 12);
    drawCount();
    onChange();
  });
  drawCount();

  return el('article', { class: 'card dhikr-card', id: `dhikr-${item.id}` }, [
    el('p', { class: 'dhikr-text', text: item.text }),
    item.reference ? el('p', { class: 'dhikr-ref', text: item.reference }) : null,
    counterBtn,
    el('div', { class: 'dhikr-actions' }, [
      el('button', {
        class: 'btn btn-secondary btn-small', type: 'button', text: '↩ تراجع',
        'aria-label': 'التراجع عن آخر ضغطة',
        onclick: () => {
          const before = itemCount(store.state, category.id, item.id, todayKey);
          let next;
          store.update((s) => { next = decrement(s, category.id, item, dateKeyInTz(store.state.settings.city.tz)); });
          if (next < before) {
            playCounterSound('undo', { volume: store.state.settings.alarmVolume });
          }
          drawCount();
          onChange();
        },
      }),
      favBtn,
      el('button', {
        class: 'btn btn-ghost btn-small', type: 'button', text: 'مشاركة',
        onclick: () => shareOrCopy(category.name, item.text),
      }),
    ]),
  ]);
}

export function renderFavorites(ctx, root) {
  const { store } = ctx;
  withData(ctx, root, (data) => {
    const favIds = new Set(store.state.adhkar.favorites);
    const items = allItems(data).filter((item) => favIds.has(item.id));
    root.append(el('h1', { class: 'view-title', text: 'المفضلة' }));
    if (!items.length) {
      root.append(emptyState('⭐', 'لا توجد أذكار مفضلة بعد', 'اضغط «أضف للمفضلة» عند أي ذكر ليظهر هنا، ويعمل دون اتصال.'));
      return;
    }
    root.append(...items.map((item) => dhikrListItem(ctx, item)));
  });
}

// ---- Tasbih ----
export function renderTasbih(ctx, root) {
  const { store } = ctx;
  const labels = [
    'سبحان الله', 'الحمد لله', 'الله أكبر', 'لا إله إلا الله', 'أستغفر الله',
    'سبحان الله وبحمده',
    'لا إله إلا الله وحده لا شريك له، له الملك وله الحمد، وهو على كل شيء قدير',
  ];
  const rewards = {
    'سبحان الله وبحمده': 'أجرها: من قالها مائة مرة في يوم حُطّت خطاياه وإن كانت مثل زبد البحر (رواه البخاري ومسلم). وبلفظ «سبحان الله العظيم وبحمده» تُغرس له نخلة في الجنة (رواه الترمذي).',
    'لا إله إلا الله وحده لا شريك له، له الملك وله الحمد، وهو على كل شيء قدير': 'أجرها: من قالها مائة مرة في يوم كانت له عدل عشر رقاب، وكُتبت له مائة حسنة، ومُحيت عنه مائة سيئة، وكانت له حرزًا من الشيطان يومه ذلك حتى يمسي، ولم يأتِ أحد بأفضل مما جاء به إلا رجل عمل أكثر منه (رواه البخاري ومسلم).',
  };
  const targets = {
    'سبحان الله وبحمده': 100,
    'لا إله إلا الله وحده لا شريك له، له الملك وله الحمد، وهو على كل شيء قدير': 100,
  };
  const rewardEl = el('p', { class: 'center muted', style: 'line-height:1.9' });
  function drawReward() {
    const reward = rewards[labelSelect.value] || '';
    rewardEl.textContent = reward;
    rewardEl.style.display = reward ? '' : 'none';
  }
  const countEl = el('span', { class: 'c-num' });
  const ofEl = el('span', { class: 'c-of' });
  const totalEl = el('p', { class: 'center muted' });
  const counterBtn = el('button', { class: 'counter-btn', type: 'button' }, [countEl, ofEl]);

  function draw() {
    const t = store.state.tasbih;
    countEl.textContent = String(t.count);
    ofEl.textContent = `من ${t.target}`;
    counterBtn.classList.toggle('done', t.count >= t.target);
    counterBtn.setAttribute('aria-label', `المسبحة: ${t.count} من ${t.target}. اضغط للزيادة`);
    totalEl.textContent = `المجموع الكلي المحفوظ: ${t.total}`;
  }
  counterBtn.addEventListener('click', () => {
    let next;
    let target;
    store.update((s) => {
      s.tasbih.count++;
      s.tasbih.total++;
      next = s.tasbih.count;
      target = s.tasbih.target;
      if (s.tasbih.count >= s.tasbih.target) vibrate([40, 70, 40]);
      else vibrate(12);
    });
    playCounterSound(next === target ? 'complete' : 'tap', {
      count: next, volume: store.state.settings.alarmVolume,
    });
    // Aggregated client-side into deltas per dhikr; never one request per tap.
    trackEvent('tasbih', labelSelect.value, 1);
    draw();
  });

  const labelSelect = el('select', { class: 'input', 'aria-label': 'نص الذكر' },
    labels.map((l) => el('option', { value: l, text: l })));
  labelSelect.value = labels.includes(store.state.tasbih.label) ? store.state.tasbih.label : labels[0];
  if (targets[labelSelect.value] && store.state.tasbih.target !== targets[labelSelect.value]) {
    store.update((s) => { s.tasbih.target = targets[labelSelect.value]; });
  }
  labelSelect.addEventListener('change', () => {
    store.update((s) => {
      s.tasbih.label = labelSelect.value;
      if (targets[labelSelect.value]) s.tasbih.target = targets[labelSelect.value];
    });
    targetInput.value = String(store.state.tasbih.target);
    drawReward();
    draw();
  });

  const targetInput = el('input', {
    class: 'input', type: 'number', min: '1', max: '100000',
    value: String(store.state.tasbih.target), 'aria-label': 'هدف المسبحة',
  });
  targetInput.addEventListener('change', () => {
    const value = Math.max(1, Math.min(100000, Math.round(Number(targetInput.value) || 33)));
    targetInput.value = String(value);
    store.update((s) => { s.tasbih.target = value; });
    draw();
  });

  root.append(
    el('h1', { class: 'view-title', text: 'المسبحة' }),
    el('p', { class: 'view-sub', text: 'تُحفظ الجلسة تلقائيًا على جهازك' }),
    el('section', { class: 'card dhikr-card' }, [
      field('الذكر', labelSelect),
      rewardEl,
      counterBtn,
      totalEl,
      el('div', { class: 'dhikr-actions' }, [
        el('button', {
          class: 'btn btn-secondary btn-small', type: 'button', text: '↩ تراجع',
          onclick: () => {
            let undone = false;
            store.update((s) => {
              if (s.tasbih.count > 0) {
                s.tasbih.count--;
                s.tasbih.total = Math.max(0, s.tasbih.total - 1);
                undone = true;
              }
            });
            if (undone) {
              playCounterSound('undo', { volume: store.state.settings.alarmVolume });
            }
            draw();
          },
        }),
        el('button', {
          class: 'btn btn-danger btn-small', type: 'button', text: 'إعادة ضبط الجلسة',
          onclick: () => confirmSheet('إعادة ضبط المسبحة', 'سيتم تصفير عدّاد الجلسة الحالي (يبقى المجموع الكلي).', 'تصفير', () => {
            store.update((s) => { s.tasbih.count = 0; });
            draw();
          }),
        }),
      ]),
    ]),
    el('section', { class: 'card' }, [field('الهدف', targetInput, 'أمثلة شائعة: 33 أو 100 أو 1000')]),
  );
  drawReward();
  draw();
}
