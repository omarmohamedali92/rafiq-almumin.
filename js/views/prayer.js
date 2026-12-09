import { el, toast, confirmSheet } from '../ui.js';
import { PRAYERS, METHODS, COUNTDOWN_PRAYERS } from '../prayer.js';
import { CITIES, COUNTRIES, isValidTimeZone } from '../store.js';
import {
  citySourceDescription, compassHeadingFromEvent, currentScreenOrientationAngle,
  geolocationErrorMessage, headingDifference, placeLabel, qiblaMarkerPosition,
  resolveCurrentPlace, smoothHeading,
} from '../location.js';
import {
  dateKeyInTz, formatTimeInTz, formatCountdown, addDaysToKey, parseDateKey,
} from '../time.js';
import { prayerTable } from './today.js';
import { normalizeArabic } from '../adhkar.js';

export function renderPrayer(ctx, root) {
  const { store, engine, go } = ctx;
  const settings = store.state.settings;
  const tz = settings.city.tz;
  const todayKey = dateKeyInTz(tz);
  const next = engine.nextPrayer(settings, todayKey, new Date());

  const countEl = el('p', { class: 'hero-count' });
  const tick = () => {
    const remaining = next.at - new Date();
    countEl.textContent = formatCountdown(remaining);
    if (remaining <= 0) ctx.rerender();
  };
  tick();
  const timer = setInterval(tick, 1000);
  ctx.onCleanup(() => clearInterval(timer));

  root.append(
    el('h1', { class: 'view-title', text: 'الصلاة' }),
    el('p', { class: 'view-sub', text: settings.city.name }),
    el('section', { class: 'hero', 'aria-label': 'الصلاة القادمة' }, [
      el('p', { class: 'hero-label', text: 'الصلاة القادمة' }),
      el('p', { class: 'hero-prayer', text: next.name }),
      el('p', { class: 'hero-time', text: formatTimeInTz(tz, next.at) }),
      countEl,
    ]),
    el('section', { class: 'card' }, [
      el('h2', { class: 'section-title', style: 'margin-top:0', text: 'مواقيت اليوم' }),
      prayerTable(ctx, todayKey),
    ]),
    el('div', { class: 'grid' }, [
      shortcut('🧭', 'القبلة', () => go('#/qibla')),
      shortcut('🗓️', 'الجدول الشهري', () => go('#/month')),
      shortcut('📍', 'المدينة والموقع', () => go('#/settings/city')),
      shortcut('⚙️', 'طريقة الحساب', () => go('#/settings/prayer')),
      shortcut('⏰', 'منبهات عادية', () => go('#/alarms')),
      shortcut('🔔', 'منبهات الصلاة', () => go('#/settings/alerts')),
    ]),
    alertsSection(ctx),
  );
}

export function shortcut(icon, name, onclick, sub = '') {
  return el('button', { class: 'shortcut', type: 'button', onclick, 'aria-label': name }, [
    el('span', { class: 's-icon', 'aria-hidden': 'true', text: icon }),
    el('span', { class: 's-name', text: name }),
    sub ? el('span', { class: 's-sub', text: sub }) : null,
  ]);
}

export function switchInput(checked, onChange, label) {
  const input = el('input', { type: 'checkbox', 'aria-label': label });
  input.checked = checked;
  input.addEventListener('change', () => onChange(input.checked));
  return el('label', { class: 'switch' }, [input, el('span', { class: 'track', 'aria-hidden': 'true' })]);
}

// ---- Prayer alerts (منبهات الصلاة) ----
export function notificationPermissionLabel() {
  if (!('Notification' in window)) return 'غير مدعومة في هذا المتصفح';
  return {
    granted: 'ممنوح ✓',
    denied: 'مرفوض — فعّله من إعدادات المتصفح/النظام',
    default: 'لم يُطلب بعد',
  }[Notification.permission] || Notification.permission;
}

export function alertsSection(ctx) {
  const { store } = ctx;
  const alerts = store.state.settings.alerts;
  const update = (mutate, message) => {
    store.update((s) => { mutate(s.settings.alerts); s.settings.inAppAlert = s.settings.alerts.enabled; });
    if (message) toast(message);
    ctx.rerender();
  };

  const minutesSelect = el('select', { class: 'input', 'aria-label': 'التنبيه قبل الوقت', style: 'max-width:190px' },
    [[0, 'عند دخول الوقت'], [5, 'قبل 5 دقائق'], [10, 'قبل 10 دقائق'], [15, 'قبل 15 دقيقة']]
      .map(([value, label]) => el('option', { value: String(value), text: label })));
  minutesSelect.value = String(alerts.minutesBefore);
  minutesSelect.addEventListener('change', () => {
    update((a) => { a.minutesBefore = Number(minutesSelect.value); }, 'تم تحديث وقت التنبيه');
  });

  const readinessEl = el('p', {
    style: 'margin:10px 0 0;font-weight:800',
    text: ctx.backgroundSoundReadiness(),
  });
  const readinessTimer = setInterval(() => {
    readinessEl.textContent = ctx.backgroundSoundReadiness();
  }, 1000);
  ctx.onCleanup(() => clearInterval(readinessTimer));

  return el('section', { class: 'card mt' }, [
    el('h2', { class: 'section-title', style: 'margin-top:0', text: '🔔 منبهات الصلاة' }),
    el('p', {
      class: 'small muted',
      text: 'تنبيه عند حلول الوقت (أو قبله) أثناء فتح التطبيق أو عمله في الخلفية، مع إشعار نظام إن منحت الإذن. لسماع الأذان تلقائيًا في الخلفية فعّل «وضع عمل المنبه في الخلفية» بالأسفل وافتح التطبيق مرة داخل 30 دقيقة قبل الموعد، وتأكد أن مؤشر الجاهزية يقول «جاهز ✓» قبل الخروج من التطبيق. نسخة الويب لا تضمن التنبيه بعد إغلاق التطبيق تمامًا أو قفل الهاتف؛ ذلك يحتاج Web Push بخادم أو تطبيقًا أصليًا.',
    }),
    el('div', { class: 'switch-row' }, [
      el('span', { style: 'font-weight:700', text: 'وضع عمل المنبه والأذان في الخلفية' }),
      switchInput(store.state.settings.alarmBackgroundMode === true, (checked) => {
        store.update((s) => { s.settings.alarmBackgroundMode = checked; });
        ctx.syncBackgroundKeepAlive({ fromGesture: true });
        toast(checked
          ? 'تم تفعيل وضع عمل المنبه والأذان في الخلفية'
          : 'تم إيقاف وضع عمل المنبه والأذان في الخلفية');
        ctx.rerender();
      }, 'وضع عمل المنبه والأذان في الخلفية'),
    ]),
    readinessEl,
    el('div', { class: 'switch-row' }, [
      el('span', { style: 'font-weight:700', text: 'تفعيل منبهات الصلاة' }),
      switchInput(alerts.enabled, (checked) => {
        update((a) => { a.enabled = checked; },
          checked ? 'تم تفعيل منبهات الصلاة' : 'تم إلغاء منبهات الصلاة');
      }, 'تفعيل منبهات الصلاة'),
    ]),
    ...COUNTDOWN_PRAYERS.map(({ id, name }) => el('div', { class: 'switch-row' }, [
      el('span', { text: `منبه ${name}` }),
      switchInput(alerts.prayers[id], (checked) => {
        update((a) => { a.prayers[id] = checked; },
          checked ? `تم تفعيل منبه ${name}` : `تم إلغاء منبه ${name}`);
      }, `منبه ${name}`),
    ])),
    el('div', { class: 'switch-row' }, [
      el('span', { text: 'وقت التنبيه' }),
      minutesSelect,
    ]),
    el('div', { class: 'switch-row' }, [
      el('span', { text: 'صوت الأذان' }),
      switchInput(alerts.sound, (checked) => {
        update((a) => { a.sound = checked; }, checked ? 'صوت الأذان مفعّل' : 'صوت الأذان متوقف');
      }, 'صوت الأذان'),
    ]),
    el('div', { class: 'switch-row' }, [
      el('span', { text: 'الاهتزاز (إن توفر)' }),
      switchInput(alerts.vibrate, (checked) => {
        update((a) => { a.vibrate = checked; }, checked ? 'الاهتزاز مفعّل' : 'الاهتزاز متوقف');
      }, 'الاهتزاز'),
    ]),
    el('p', { class: 'small muted', text: `إذن إشعارات النظام: ${notificationPermissionLabel()}` }),
    el('div', { class: 'btn-row mt' }, [
      el('button', {
        class: 'btn btn-secondary', type: 'button', text: 'طلب إذن الإشعارات',
        onclick: async () => {
          if (!('Notification' in window)) {
            toast('الإشعارات غير مدعومة في هذا المتصفح');
            return;
          }
          try {
            const result = await Notification.requestPermission();
            toast(result === 'granted' ? 'تم منح إذن الإشعارات ✓' : 'لم يُمنح إذن الإشعارات');
          } catch {
            toast('تعذّر طلب إذن الإشعارات');
          }
          ctx.rerender();
        },
      }),
      el('button', {
        class: 'btn btn-secondary', type: 'button', text: 'تجربة تنبيه',
        onclick: () => ctx.testPrayerAlert(),
      }),
      el('button', {
        class: 'btn btn-ghost', type: 'button', text: 'إيقاف الصوت',
        onclick: () => ctx.stopAllAudio(),
      }),
    ]),
  ]);
}

export function renderAlertsSettings(ctx, root) {
  root.append(
    el('h1', { class: 'view-title', text: 'منبهات الصلاة' }),
    el('p', { class: 'view-sub', text: 'فعّل أو ألغِ كل منبه، واختر التنبيه قبل الوقت والصوت والاهتزاز' }),
    alertsSection(ctx),
    el('button', {
      class: 'btn btn-ghost btn-block mt', type: 'button', text: '⏰ المنبهات العادية',
      onclick: () => ctx.go('#/alarms'),
    }),
  );
}

// ---- Monthly table ----
export function renderMonth(ctx, root) {
  const { store, engine } = ctx;
  const settings = store.state.settings;
  const todayKey = dateKeyInTz(settings.city.tz);
  const { year, month } = parseDateKey(todayKey);
  let viewYear = year;
  let viewMonth = month;

  const title = el('h1', { class: 'view-title' });
  const tableWrap = el('div', { class: 'table-wrap' });

  function draw() {
    title.textContent = `مواقيت ${settings.city.name} — ${viewMonth}/${viewYear}`;
    const rows = engine.monthTable(settings, viewYear, viewMonth);
    const head = el('tr', {}, [
      el('th', { text: 'اليوم' }),
      ...PRAYERS.map((p) => el('th', { text: p.name })),
    ]);
    const body = rows.map(({ dateKey, times }) =>
      el('tr', { class: dateKey === todayKey ? 'today' : '' }, [
        el('td', { text: String(parseDateKey(dateKey).day) }),
        ...PRAYERS.map((p) => el('td', { text: formatTimeInTz(settings.city.tz, times[p.id]) })),
      ]),
    );
    tableWrap.replaceChildren(
      el('table', { class: 'month', 'aria-label': 'جدول مواقيت الشهر' }, [
        el('thead', {}, [head]),
        el('tbody', {}, body),
      ]),
    );
  }
  draw();

  root.append(
    title,
    el('div', { class: 'btn-row', style: 'margin-bottom:14px' }, [
      el('button', {
        class: 'btn btn-secondary', type: 'button', text: 'الشهر السابق',
        onclick: () => {
          viewMonth--; if (viewMonth < 1) { viewMonth = 12; viewYear--; } draw();
        },
      }),
      el('button', {
        class: 'btn btn-secondary', type: 'button', text: 'هذا الشهر',
        onclick: () => { viewYear = year; viewMonth = month; draw(); },
      }),
      el('button', {
        class: 'btn btn-secondary', type: 'button', text: 'الشهر التالي',
        onclick: () => {
          viewMonth++; if (viewMonth > 12) { viewMonth = 1; viewYear++; } draw();
        },
      }),
    ]),
    tableWrap,
  );
}

// ---- Qibla ----
export function renderQibla(ctx, root) {
  const { store, engine } = ctx;
  const settings = store.state.settings;
  const city = settings.city;
  const bearing = engine.qiblaBearing(city.lat, city.lon);
  const source = citySourceDescription(city);

  const rose = el('div', { class: 'rose', 'aria-hidden': 'true' }, [
    el('div', { class: 'dial-ticks' }),
    el('div', { class: 'dial-star' }),
    cardinal('ش', '50%', '14%'),
    cardinal('ق', '86%', '50%'),
    cardinal('ج', '50%', '86%'),
    cardinal('غ', '14%', '50%'),
  ]);
  const needle = el('div', { class: 'needle', 'aria-hidden': 'true' });
  const arrow = el('div', { class: 'qibla-arrow', 'aria-hidden': 'true' });
  // Position the Kaaba marker on the bearing around the dial and rotate the
  // gold needle so it always connects the dial center to that marker.
  const placeArrow = (heading) => {
    const pos = qiblaMarkerPosition(bearing, heading);
    arrow.style.left = `${pos.left}%`;
    arrow.style.top = `${pos.top}%`;
    needle.style.transform = `rotate(${pos.angle}deg)`;
  };
  placeArrow(0);

  const sourceEl = el('p', {
    class: source.isCurrentLocation ? 'center qibla-source' : 'center qibla-source qibla-source-warn',
    role: 'status',
    text: source.text,
  });
  const status = el('p', {
    class: 'center muted',
    role: 'status',
    'aria-live': 'polite',
    text: `زاوية القبلة من ${placeLabel(city)}: ${bearing.toFixed(1)}° من الشمال باتجاه عقارب الساعة. وجّه أعلى الهاتف نحو الشمال ثم اتبع علامة الكعبة، أو فعّل البوصلة.`,
  });
  // Guidance pill: qibla angle from north before the compass is live, then
  // the turn direction + degrees remaining (or the aligned state).
  const guideMain = el('span', {
    class: 'qibla-guide-main', text: `زاوية القبلة ${bearing.toFixed(1)}°`,
  });
  const guideSub = el('span', {
    class: 'qibla-guide-sub', text: 'من الشمال باتجاه عقارب الساعة',
  });
  const headingEl = el('div', { class: 'qibla-guidance' }, [guideMain, guideSub]);

  async function useCurrentLocation(btn) {
    btn.disabled = true;
    status.textContent = 'جارٍ تحديد موقعك الحالي…';
    try {
      const resolved = await resolveCurrentPlace({
        fallbackTz: city.tz,
        onCoordinates: () => {
          status.textContent = 'تم تحديد الإحداثيات، جارٍ التعرف على اسم المكان…';
        },
      });
      store.update((state) => {
        state.settings.city = { ...resolved.city, source: resolved.source };
        if (resolved.method) state.settings.method = resolved.method;
      });
      toast(`تم تعيين موقعك الحالي: ${placeLabel(resolved.city)}`);
      ctx.rerender();
    } catch (error) {
      btn.disabled = false;
      status.textContent = `${geolocationErrorMessage(error)} زاوية القبلة اليدوية من ${placeLabel(city)}: ${bearing.toFixed(1)}° من الشمال.`;
    }
  }

  let listening = false;
  let smoothedHeading = null;
  function onOrientation(event) {
    const heading = compassHeadingFromEvent(
      event,
      currentScreenOrientationAngle(window),
    );
    if (heading === null) return;
    smoothedHeading = smoothHeading(smoothedHeading, heading, 0.25);
    rose.style.transform = `rotate(${-smoothedHeading}deg)`;
    placeArrow(smoothedHeading);
    const diff = headingDifference(bearing, smoothedHeading);
    const aligned = Math.abs(diff) <= 5;
    headingEl.classList.toggle('is-aligned', aligned);
    guideMain.textContent = aligned
      ? 'أنت تواجه القبلة الآن ✓'
      : `أدر ${diff > 0 ? 'يمينًا' : 'يسارًا'} ${Math.abs(diff).toFixed(0)}°`;
    guideSub.textContent =
      `زاوية القبلة ${bearing.toFixed(1)}° • اتجاه الهاتف ${smoothedHeading.toFixed(0)}°`;
  }

  async function enableCompass() {
    try {
      if (typeof DeviceOrientationEvent !== 'undefined' &&
          typeof DeviceOrientationEvent.requestPermission === 'function') {
        const permission = await DeviceOrientationEvent.requestPermission();
        if (permission !== 'granted') {
          status.textContent =
            'لم يُمنح إذن الحركة. يمكنك استخدام زاوية القبلة من الشمال يدويًا: ' +
            `${bearing.toFixed(1)}° من ${placeLabel(city)}.`;
          return;
        }
      }
      if (!listening) {
        // Exactly one listener: the absolute event where the browser has
        // it (Android), otherwise the regular event (iOS webkit heading).
        // Listening to both double-applies readings and makes the dial jump.
        const eventName = 'ondeviceorientationabsolute' in window
          ? 'deviceorientationabsolute'
          : 'deviceorientation';
        window.addEventListener(eventName, onOrientation, true);
        listening = true;
        ctx.onCleanup(() => {
          window.removeEventListener(eventName, onOrientation, true);
        });
      }
      status.textContent = 'البوصلة مفعّلة. أدر الهاتف حتى تصل علامة الكعبة إلى الأعلى. دقة البوصلة تعتمد على مستشعر جهازك؛ حرّكه على شكل 8 للمعايرة عند الحاجة، وابتعد عن المعادن والمغناطيس وأغطية الهاتف المغناطيسية.';
    } catch {
      status.textContent =
        'تعذّر استخدام بوصلة هذا الجهاز. زاوية القبلة من الشمال: ' +
        `${bearing.toFixed(1)}° من ${placeLabel(city)}.`;
    }
  }

  root.append(
    el('h1', { class: 'view-title', text: 'القبلة' }),
    el('p', { class: 'view-sub', text: placeLabel(city) }),
    el('div', { class: 'compass-wrap' }, [
      el('section', { class: 'qibla-panel' }, [
        el('div', {
          class: 'compass', role: 'img',
          'aria-label': `بوصلة القبلة. زاوية القبلة ${bearing.toFixed(1)} درجة من الشمال من ${placeLabel(city)}`,
        }, [
          rose,
          needle,
          arrow,
          el('div', { class: 'center-dot', 'aria-hidden': 'true' }),
          el('div', { class: 'compass-notch', 'aria-hidden': 'true' }),
        ]),
        headingEl,
        sourceEl,
      ]),
      status,
      el('button', {
        class: 'btn btn-gold', type: 'button', text: '📍 استخدم موقعي الحالي',
        onclick: (event) => useCurrentLocation(event.currentTarget),
      }),
      el('p', {
        class: 'hint small muted center',
        text: 'لا يُطلب الموقع إلا عند ضغط الزر. عند الضغط فقط تُرسل إحداثياتك إلى خدمة BigDataCloud للتعرف على اسم المكان، وتُحفظ الإحداثيات الفعلية في التطبيق لمواقيت الصلاة والقبلة.',
      }),
      el('button', {
        class: 'btn btn-secondary', type: 'button', text: 'تفعيل البوصلة',
        onclick: enableCompass,
      }),
    ]),
  );
}

function cardinal(label, left, top) {
  return el('span', { class: 'cardinal', text: label, style: `left:${left};top:${top}` });
}

// ---- City & location settings ----
export function renderCitySettings(ctx, root) {
  const { store, go } = ctx;
  const settings = store.state.settings;
  const currentPreset = CITIES.find((c) => c.id === settings.city.id) ||
    CITIES.find((c) => c.name === settings.city.name && c.countryCode === settings.city.countryCode);

  const countrySelect = el('select', { class: 'input', id: 'country-select', 'aria-label': 'اختيار الدولة' },
    COUNTRIES.map((c) => el('option', { value: c.code, text: c.name })));
  const initialCountry = settings.city.countryCode || currentPreset?.countryCode || 'SA';
  // A geolocated country may not be in the preset list; assigning it would
  // blank the select and show zero cities.
  countrySelect.value = COUNTRIES.some((c) => c.code === initialCountry)
    ? initialCountry : 'SA';

  const searchInput = el('input', {
    class: 'input', type: 'search', placeholder: 'ابحث عن مدينة أو دولة…',
    'aria-label': 'البحث عن مدينة أو دولة',
  });
  const citySelect = el('select', { class: 'input', id: 'city-select', 'aria-label': 'اختيار المدينة' });
  const cityHint = el('p', { class: 'hint small muted', role: 'status' });

  function drawCities() {
    const query = normalizeArabic(searchInput.value.trim());
    const matches = query
      ? CITIES.filter((c) => normalizeArabic(c.name).includes(query) ||
          normalizeArabic(c.country).includes(query))
      : CITIES.filter((c) => c.countryCode === countrySelect.value);
    citySelect.replaceChildren(...matches.map((c) =>
      el('option', { value: c.id, text: query ? `${c.name} — ${c.country}` : c.name })));
    if (currentPreset && matches.some((c) => c.id === currentPreset.id)) {
      citySelect.value = currentPreset.id;
    }
    cityHint.textContent = matches.length
      ? `${matches.length} مدينة متاحة${query ? ' مطابقة للبحث في كل الدول' : ''}. اعتماد المدينة يضبط منطقتها الزمنية وطريقة الحساب المقترحة لبلدها.`
      : 'لا توجد مدينة مطابقة؛ جرّب اسمًا آخر أو الإدخال اليدوي بالأسفل.';
  }
  countrySelect.addEventListener('change', () => { searchInput.value = ''; drawCities(); });
  searchInput.addEventListener('input', drawCities);
  drawCities();

  const status = el('p', { class: 'small muted', role: 'status' });

  const latInput = el('input', { class: 'input', inputmode: 'decimal', value: String(settings.city.lat), 'aria-label': 'خط العرض' });
  const lonInput = el('input', { class: 'input', inputmode: 'decimal', value: String(settings.city.lon), 'aria-label': 'خط الطول' });
  const tzInput = el('input', { class: 'input', value: settings.city.tz, 'aria-label': 'المنطقة الزمنية', dir: 'ltr' });
  const nameInput = el('input', { class: 'input', value: settings.city.name, 'aria-label': 'اسم المكان' });

  function applyCity(cityValue, source, method) {
    store.update((s) => {
      s.settings.city = { ...cityValue, source };
      if (method) s.settings.method = method;
    });
    toast(`تم تعيين المكان: ${cityValue.name}${cityValue.country ? `، ${cityValue.country}` : ''}`);
    ctx.rerender();
  }

  async function useMyLocation(btn) {
    btn.disabled = true;
    status.textContent = 'جارٍ تحديد الموقع…';
    let resolved;
    try {
      resolved = await resolveCurrentPlace({
        fallbackTz: settings.city.tz,
        onCoordinates: () => {
          status.textContent = 'تم تحديد الإحداثيات، جارٍ التعرف على المدينة…';
        },
      });
    } catch (err) {
      btn.disabled = false;
      status.textContent = err?.code === 1
        ? 'تم رفض إذن الموقع. يمكنك اختيار دولة ومدينة يدويًا أو إدخال الإحداثيات، أو منح الإذن من إعدادات المتصفح ثم إعادة المحاولة.'
        : err?.code === 3
          ? 'انتهت مهلة تحديد الموقع. أعد المحاولة في مكان مفتوح أو اختر مدينة يدويًا.'
          : 'تعذّر تحديد الموقع الآن. اختر مدينة يدويًا أو أعد المحاولة.';
      return;
    }
    btn.disabled = false;
    applyCity(resolved.city, resolved.source, resolved.method);
    if (resolved.source === 'geolocation-nearest') {
      toast(`تعذّر التعرف على المدينة من الخدمة؛ استُخدمت أقرب مدينة معروفة تقريبًا: ${placeLabel(resolved.city)}`);
    }
  }

  const placeLabel = `${settings.city.name}${settings.city.country ? `، ${settings.city.country}` : ''}` +
    (settings.city.approximate ? ' (أقرب مدينة معروفة — تقريبي)' : '');

  root.append(
    el('h1', { class: 'view-title', text: 'المدينة والموقع' }),
    el('p', { class: 'view-sub', text: `الحالي: ${placeLabel} (${settings.city.lat}, ${settings.city.lon}) • ${settings.city.tz}` }),
    el('section', { class: 'card' }, [
      el('div', { class: 'mt' }, [
        el('button', {
          class: 'btn btn-block', type: 'button', text: '📍 استخدم موقعي',
          onclick: (event) => useMyLocation(event.currentTarget),
        }),
        status,
        el('p', {
          class: 'hint small muted',
          text: 'لا يُطلب الموقع إلا عند ضغط الزر. عند الضغط فقط تُرسل إحداثياتك إلى خدمة BigDataCloud للتعرف على اسم المدينة والدولة، ولا تُحفظ لديها من طرف التطبيق. إن تعذّر الاتصال بالخدمة تُستخدم أقرب مدينة معروفة من القائمة كبديل تقريبي.',
        }),
      ]),
      el('div', { class: 'field mt' }, [
        el('label', { for: 'country-select', text: 'الدولة' }),
        countrySelect,
      ]),
      el('div', { class: 'field' }, [
        el('label', { text: 'بحث في كل المدن' }),
        searchInput,
      ]),
      el('div', { class: 'field' }, [
        el('label', { for: 'city-select', text: 'المدينة' }),
        citySelect,
        cityHint,
      ]),
      el('button', {
        class: 'btn btn-block', type: 'button', text: 'اعتماد المدينة المختارة',
        onclick: () => {
          const chosen = CITIES.find((c) => c.id === citySelect.value);
          if (chosen) applyCity(chosen, 'preset', chosen.method);
          else toast('اختر مدينة أولًا');
        },
      }),
    ]),
    el('section', { class: 'card' }, [
      el('h2', { class: 'section-title', style: 'margin-top:0', text: 'إدخال يدوي' }),
      field('اسم المكان', nameInput),
      field('خط العرض (-90 إلى 90)', latInput),
      field('خط الطول (-180 إلى 180)', lonInput),
      field('المنطقة الزمنية (مثال Africa/Cairo)', tzInput),
      el('button', {
        class: 'btn btn-block', type: 'button', text: 'اعتماد الإدخال اليدوي',
        onclick: () => {
          const lat = latInput.value.trim() === '' ? NaN : Number(latInput.value);
          const lon = lonInput.value.trim() === '' ? NaN : Number(lonInput.value);
          const tz = tzInput.value.trim();
          if (!Number.isFinite(lat) || lat < -90 || lat > 90) { toast('خط العرض غير صالح'); return; }
          if (!Number.isFinite(lon) || lon < -180 || lon > 180) { toast('خط الطول غير صالح'); return; }
          if (!isValidTimeZone(tz)) { toast('المنطقة الزمنية غير صالحة'); return; }
          applyCity({ name: nameInput.value.trim() || 'موقع مخصص', lat, lon, tz }, 'manual');
        },
      }),
    ]),
    el('button', {
      class: 'btn btn-ghost btn-block', type: 'button', text: 'إعدادات طريقة الحساب',
      onclick: () => go('#/settings/prayer'),
    }),
  );
}

let fieldSeq = 0;
export function field(labelText, input, hint) {
  if (!input.id) input.id = `field-${++fieldSeq}`;
  return el('div', { class: 'field' }, [
    el('label', { text: labelText, for: input.id }),
    input,
    hint ? el('p', { class: 'hint', text: hint }) : null,
  ]);
}

// ---- Calculation settings ----
export function renderPrayerSettings(ctx, root) {
  const { store } = ctx;
  const settings = store.state.settings;

  const methodSelect = el('select', { class: 'input', 'aria-label': 'طريقة الحساب' },
    METHODS.map((m) => el('option', { value: m.id, text: m.name })));
  methodSelect.value = settings.method;
  methodSelect.addEventListener('change', () => {
    store.update((s) => { s.settings.method = methodSelect.value; });
    toast('تم تحديث طريقة الحساب');
    ctx.rerender(); // refresh method-specific hints (e.g. Ramadan Isha)
  });

  const madhabSeg = el('div', { class: 'seg', role: 'group', 'aria-label': 'مذهب حساب العصر' },
    [['shafi', 'الجمهور (الشافعي)'], ['hanafi', 'الحنفي']].map(([value, label]) =>
      el('button', {
        type: 'button', text: label,
        'aria-pressed': String(settings.madhab === value),
        onclick: () => {
          store.update((s) => { s.settings.madhab = value; });
          ctx.rerender();
        },
      })));

  const adjustmentRows = PRAYERS.map(({ id, name }) => {
    const input = el('input', {
      class: 'input', type: 'number', min: '-30', max: '30', step: '1',
      value: String(settings.adjustments[id]),
      'aria-label': `تصحيح ${name} بالدقائق`, style: 'max-width:110px',
    });
    input.addEventListener('change', () => {
      const value = Math.max(-30, Math.min(30, Math.round(Number(input.value) || 0)));
      input.value = String(value);
      store.update((s) => { s.settings.adjustments[id] = value; });
      toast(`تصحيح ${name}: ${value} دقيقة`);
    });
    return el('div', { class: 'switch-row' }, [el('span', { text: name }), input]);
  });

  root.append(
    el('h1', { class: 'view-title', text: 'إعدادات الحساب' }),
    el('p', {
      class: 'view-sub',
      text: 'تُحسب المواقيت محليًا بمكتبة adhan-js. الافتراضي للمدن السعودية: أم القرى.',
    }),
    el('section', { class: 'card' }, [
      field('طريقة الحساب', methodSelect,
        settings.method === 'UmmAlQura'
          ? 'ملاحظة: في رمضان يُضاف عادةً 30 دقيقة لعشاء أم القرى؛ استخدم تصحيح العشاء بالأسفل عند الحاجة.'
          : ''),
      el('div', { class: 'field' }, [
        el('label', { text: 'مذهب حساب العصر' }),
        madhabSeg,
      ]),
    ]),
    el('section', { class: 'card' }, [
      el('h2', { class: 'section-title', style: 'margin-top:0', text: 'تصحيح بالدقائق لكل صلاة' }),
      ...adjustmentRows,
      el('button', {
        class: 'btn btn-ghost btn-block mt', type: 'button', text: 'تصفير كل التصحيحات',
        onclick: () => confirmSheet('تصفير التصحيحات', 'سيتم إرجاع تصحيح كل الصلوات إلى صفر.', 'تصفير', () => {
          store.update((s) => {
            for (const k of Object.keys(s.settings.adjustments)) s.settings.adjustments[k] = 0;
          });
          ctx.rerender();
        }),
      }),
    ]),
  );
}

export { addDaysToKey };
