import { el, toast, confirmSheet } from '../ui.js';
import { dateKeyInTz, hijriParts, formatGregorianAr, parseDateKey } from '../time.js';
import { field, switchInput } from './prayer.js';
import { clearAnalyticsQueue } from '../analytics.js';

export const APP_VERSION = '1.4.11';

export function renderMore(ctx, root) {
  const { store, go } = ctx;
  const settings = store.state.settings;
  const items = [
    ['🗓️', 'التقويم الهجري والميلادي', hijriParts(settings.city.tz, new Date(), settings.hijriOffset).text, '#/calendar'],
    ['⭐', 'المفضلة', `${store.state.adhkar.favorites.length} ذكر`, '#/favorites'],
    ['📿', 'المسبحة', `الهدف ${store.state.tasbih.target}`, '#/tasbih'],
    ['📍', 'المدينة والموقع', settings.city.country ? `${settings.city.name}، ${settings.city.country}` : settings.city.name, '#/settings/city'],
    ['🔔', 'منبهات الصلاة', settings.alerts.enabled ? 'مفعّلة' : 'ملغاة', '#/settings/alerts'],
    ['⏰', 'المنبهات العادية', `${store.state.alarms.filter((a) => a.enabled).length} مفعّل`, '#/alarms'],
    ['🕌', 'طريقة حساب المواقيت', '', '#/settings/prayer'],
    ['🎨', 'المظهر وحجم الخط', '', '#/settings/appearance'],
    ['📲', 'طريقة التثبيت على الموبايل', '', '#/install'],
    ['💾', 'تصدير واستيراد البيانات', 'JSON', '#/data'],
    ['📚', 'المصادر والتراخيص', '', '#/sources'],
  ];
  root.append(
    el('h1', { class: 'view-title', text: 'المزيد' }),
    el('p', { class: 'view-sub', text: `إعدادات وأدوات «رفيق المؤمن» — الإصدار ${APP_VERSION} — كل بياناتك على جهازك` }),
    ...items.map(([icon, name, sub, route]) => el('button', {
      class: 'list-item', type: 'button', 'aria-label': name,
      onclick: () => go(route),
    }, [
      el('span', { style: 'font-size:1.4rem', 'aria-hidden': 'true', text: icon }),
      el('span', { class: 'grow' }, [
        el('span', { class: 'title', text: name }),
        sub ? el('span', {}, [el('br'), el('span', { class: 'sub', text: sub })]) : null,
      ]),
      el('span', { class: 'chev', 'aria-hidden': 'true', text: '‹' }),
    ])),
    el('section', { class: 'card' }, [
      el('h2', { class: 'section-title', style: 'margin-top:0', text: 'إحصاءات الاستخدام' }),
      el('p', {
        class: 'small muted',
        text: 'قد يرسل التطبيق عدّادات مجمعة مجهولة (فتح التطبيق، التسبيحات، السور الأكثر فتحًا واستماعًا) لتحسينه، دون أي بيانات شخصية أو موقع. يمكنك إيقافها من هنا في أي وقت.',
      }),
      field('إرسال إحصاءات مجهولة', switchInput(
        settings.analyticsOptOut !== true,
        (checked) => {
          store.update((s) => { s.settings.analyticsOptOut = !checked; });
          if (!checked) clearAnalyticsQueue();
          toast(checked ? 'تم تفعيل الإحصاءات المجهولة' : 'تم إيقاف الإحصاءات المجهولة');
        },
        'إرسال إحصاءات استخدام مجهولة',
      )),
    ]),
  );
}

// ---- Calendar ----
export function renderCalendar(ctx, root) {
  const { store } = ctx;
  const settings = store.state.settings;
  const tz = settings.city.tz;
  const todayKey = dateKeyInTz(tz);
  const { year, month } = parseDateKey(todayKey);
  let viewYear = year;
  let viewMonth = month;

  const title = el('h1', { class: 'view-title' });
  const grid = el('div', { class: 'cal-grid', role: 'grid', 'aria-label': 'تقويم الشهر' });

  function draw() {
    const monthName = new Intl.DateTimeFormat('ar-SA-u-nu-latn', {
      timeZone: 'UTC', month: 'long', year: 'numeric',
    }).format(new Date(Date.UTC(viewYear, viewMonth - 1, 1)));
    title.textContent = monthName;
    const firstDow = new Date(Date.UTC(viewYear, viewMonth - 1, 1)).getUTCDay(); // 0=Sunday
    const daysInMonth = new Date(Date.UTC(viewYear, viewMonth, 0)).getUTCDate();
    const cells = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت']
      .map((d) => el('div', { class: 'dow', text: d.slice(0, 3), 'aria-label': d }));
    for (let i = 0; i < firstDow; i++) cells.push(el('div', {}));
    for (let day = 1; day <= daysInMonth; day++) {
      const key = `${viewYear}-${String(viewMonth).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      // Noon UTC keeps the civil date stable for the Hijri conversion display.
      const date = new Date(Date.UTC(viewYear, viewMonth - 1, day, 12));
      const hijri = hijriParts('UTC', date, settings.hijriOffset);
      cells.push(el('div', {
        class: `cal-day${key === todayKey ? ' today' : ''}`,
        role: 'gridcell',
        'aria-label': `${day} ميلادي، يوافق ${hijri.text}`,
      }, [
        el('span', { class: 'g', text: String(day) }),
        el('span', { class: 'h', text: `${hijri.day} ${hijri.month.split(' ')[0]}` }),
      ]));
    }
    grid.replaceChildren(...cells);
  }
  draw();

  const offsetInput = el('input', {
    class: 'input', type: 'number', min: '-2', max: '2', step: '1',
    value: String(settings.hijriOffset), 'aria-label': 'فرق أيام الهجري',
  });
  offsetInput.addEventListener('change', () => {
    const value = Math.max(-2, Math.min(2, Math.round(Number(offsetInput.value) || 0)));
    offsetInput.value = String(value);
    store.update((s) => { s.settings.hijriOffset = value; });
    ctx.rerender();
  });

  root.append(
    title,
    el('p', {
      class: 'view-sub',
      text: `اليوم: ${hijriParts(tz, new Date(), settings.hijriOffset).text} • ${formatGregorianAr(tz)}`,
    }),
    el('div', { class: 'btn-row', style: 'margin-bottom:14px' }, [
      el('button', {
        class: 'btn btn-secondary', type: 'button', text: 'الشهر السابق',
        onclick: () => { viewMonth--; if (viewMonth < 1) { viewMonth = 12; viewYear--; } draw(); },
      }),
      el('button', {
        class: 'btn btn-secondary', type: 'button', text: 'هذا الشهر',
        onclick: () => { viewYear = year; viewMonth = month; draw(); },
      }),
      el('button', {
        class: 'btn btn-secondary', type: 'button', text: 'الشهر التالي',
        onclick: () => { viewMonth++; if (viewMonth > 12) { viewMonth = 1; viewYear++; } draw(); },
      }),
    ]),
    el('section', { class: 'card' }, [grid]),
    el('section', { class: 'card' }, [
      el('h2', { class: 'section-title', style: 'margin-top:0', text: 'طريقة التحويل' }),
      el('p', {
        class: 'small muted',
        text: 'يستخدم التطبيق تقويم أم القرى الحسابي المدمج في المتصفح. قد يختلف عن إعلان رؤية الهلال في بلدك بيوم؛ عدّل الفرق يدويًا عند الحاجة.',
      }),
      field('فرق الأيام (-2 إلى +2)', offsetInput),
    ]),
  );
}

// ---- Appearance ----
export function renderAppearance(ctx, root) {
  const { store } = ctx;
  const settings = store.state.settings;
  const themeSeg = el('div', { class: 'seg', role: 'group', 'aria-label': 'المظهر' },
    [['system', 'النظام'], ['light', 'فاتح'], ['dark', 'داكن']].map(([value, label]) =>
      el('button', {
        type: 'button', text: label,
        'aria-pressed': String(settings.theme === value),
        onclick: () => {
          store.update((s) => { s.settings.theme = value; });
          ctx.applyTheme();
          ctx.rerender();
        },
      })));

  const fontRange = el('input', {
    class: 'input', type: 'range', min: '0.85', max: '1.4', step: '0.05',
    value: String(settings.fontScale), 'aria-label': 'حجم خط الواجهة',
  });
  fontRange.addEventListener('input', () => {
    document.documentElement.style.setProperty('--font-scale', fontRange.value);
  });
  fontRange.addEventListener('change', () => {
    store.update((s) => { s.settings.fontScale = Number(fontRange.value); });
  });

  root.append(
    el('h1', { class: 'view-title', text: 'المظهر وحجم الخط' }),
    el('section', { class: 'card' }, [
      el('div', { class: 'field' }, [el('label', { text: 'الوضع الفاتح/الداكن' }), themeSeg]),
      field('حجم خط الواجهة', fontRange, 'حجم خط القرآن يُضبط من شاشة القراءة.'),
      el('p', { class: 'small muted', text: 'يحترم التطبيق إعداد تقليل الحركة وتكبير النص في جهازك، ويدعم VoiceOver بعناوين وأزرار موصوفة.' }),
    ]),
  );
}

// ---- Install guide ----
export function renderInstall(ctx, root) {
  const standalone =
    window.matchMedia('(display-mode: standalone)').matches ||
    window.navigator.standalone === true;
  const steps = (items) => el('ol', { style: 'margin:0;padding-inline-start:22px;line-height:2' },
    items.map((text) => el('li', { text })));
  root.append(
    el('h1', { class: 'view-title', text: 'التثبيت على الموبايل' }),
    standalone
      ? el('div', { class: 'card' }, [
          el('p', { style: 'font-weight:700;margin:0', text: '✓ التطبيق يعمل الآن كتطبيق مثبّت' }),
          el('p', { class: 'small muted', text: 'يمكنك فتحه من الشاشة الرئيسية مباشرة. التحديثات تصل عند فتحه مع وجود اتصال.' }),
        ])
      : el('div', {}, [
          el('section', { class: 'card' }, [
            el('h2', { class: 'section-title', style: 'margin-top:0', text: 'على الآيفون' }),
            steps([
              'افتح رابط التطبيق في متصفح Safari. لو فتح الرابط داخل واتساب، انسخه والصقه في Safari أولًا.',
              'اضغط زر «مشاركة» أسفل الشاشة.',
              'اختر «إضافة إلى الشاشة الرئيسية».',
              'فعّل «فتح كتطبيق ويب» إن ظهر الخيار، ثم اضغط «إضافة».',
            ]),
          ]),
          el('section', { class: 'card' }, [
            el('h2', { class: 'section-title', style: 'margin-top:0', text: 'على الأندرويد' }),
            steps([
              'افتح رابط التطبيق في متصفح Chrome. لو ظهرت رسالة «تثبيت التطبيق» اضغطها وخلاص.',
              'لو لم تظهر، اضغط قائمة النقاط الثلاث ⋮ أعلى الشاشة.',
              'اختر «تثبيت التطبيق»، أو «إضافة إلى الشاشة الرئيسية» إن ظهرت بدلًا منها.',
              'أكّد التثبيت، وستجد أيقونة «رفيق المؤمن» على الشاشة الرئيسية.',
            ]),
          ]),
          el('div', { class: 'card' }, [
            el('p', {
              style: 'margin:0',
              text: 'بعد التثبيت افتح «رفيق المؤمن» من الشاشة الرئيسية مرة واحدة وأنت متصل بالإنترنت، واضبط مدينتك، ونزّل نص القرآن مرة واحدة للعمل دون اتصال.',
            }),
          ]),
        ]),
    el('section', { class: 'card' }, [
      el('h2', { class: 'section-title', style: 'margin-top:0', text: 'ملاحظة عن التنبيهات' }),
      el('p', {
        class: 'small muted',
        text: 'منبهات الصلاة والمنبهات العادية ترن أثناء فتح التطبيق أو عمله في الخلفية، مع إشعار نظام إن منحت الإذن. نسخة الويب لا تضمن الرنين بعد إغلاق التطبيق تمامًا أو قفل الهاتف؛ ذلك يتطلب Web Push مع خادم جدولة، أو تغليفًا أصليًا.',
      }),
    ]),
  );
}

// ---- Export / import ----
export function renderData(ctx, root) {
  const { store } = ctx;
  const fileInput = el('input', {
    type: 'file', accept: 'application/json,.json', class: 'sr-only',
    'aria-label': 'اختيار ملف الاستيراد',
  });
  const status = el('p', { class: 'small muted', role: 'status' });

  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      confirmSheet(
        'استيراد البيانات',
        'سيتم استبدال الإعدادات والتقدّم والمفضلة الحالية ببيانات الملف بعد التحقق منه. تابع؟',
        'استيراد',
        () => {
          try {
            store.importJSON(text);
            ctx.applyTheme();
            toast('تم استيراد البيانات بنجاح');
            ctx.go('#/today');
          } catch (err) {
            status.textContent = err.message;
          }
        },
      );
    } catch {
      status.textContent = 'تعذّرت قراءة الملف.';
    }
    fileInput.value = '';
  });

  root.append(
    el('h1', { class: 'view-title', text: 'تصدير واستيراد البيانات' }),
    el('p', {
      class: 'view-sub',
      text: 'الإعدادات والتقدّم والمفضلة والعلامات في ملف JSON واحد. نص القرآن المنزّل لا يدخل في الملف.',
    }),
    el('section', { class: 'card' }, [
      el('button', {
        class: 'btn btn-block', type: 'button', text: 'تصدير نسخة احتياطية JSON',
        onclick: () => {
          const blob = new Blob([store.exportJSON()], { type: 'application/json' });
          const url = URL.createObjectURL(blob);
          const a = el('a', { href: url, download: 'zad-al-yawm-backup.json' });
          document.body.append(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 5000);
          toast('تم إنشاء ملف النسخة الاحتياطية');
        },
      }),
      el('div', { class: 'mt' }, [
        el('button', {
          class: 'btn btn-secondary btn-block', type: 'button', text: 'استيراد من ملف JSON',
          onclick: () => fileInput.click(),
        }),
        fileInput,
        status,
      ]),
      el('p', {
        class: 'small muted',
        text: 'يُتحقق من بنية الملف وإصداره قبل تطبيقه، وتُرحَّل بيانات الإصدارات الأقدم تلقائيًا.',
      }),
    ]),
  );
}

// ---- Sources ----
export function renderSources(ctx, root) {
  root.append(
    el('h1', { class: 'view-title', text: 'المصادر والتراخيص' }),
    el('p', { class: 'view-sub', text: `رفيق المؤمن — الإصدار ${APP_VERSION}. كل محتوى ديني في التطبيق من مصدر منشور موثّق، دون توليد أو تخمين.` }),
    ...SOURCE_ENTRIES.map(([title, body, url]) => el('section', { class: 'card' }, [
      el('h2', { class: 'section-title', style: 'margin-top:0', text: title }),
      el('p', { class: 'small', text: body }),
      url ? el('a', {
        class: 'btn btn-ghost btn-small', href: url, target: '_blank', rel: 'noopener',
        text: 'فتح المصدر',
      }) : null,
    ])),
  );
}

// Filled to match the shipped data files; keep in sync with README.
export const SOURCE_ENTRIES = [
  [
    'نص القرآن الكريم',
    'الرسم العثماني من AlQuran Cloud (edition: quran-uthmani)، والنص الأصلي من مشروع Tanzil (tanzil.net). يُنزَّل مرة واحدة إلى جهازك ويُحفظ كما ورد دون تعديل؛ التطبيع الحرفي يُستخدم في فهرس البحث فقط. فهرس السور والأجزاء من واجهة AlQuran Cloud للبيانات الوصفية.',
    'https://alquran.cloud',
  ],
  [
    'تلاوة القرآن',
    'ملفات صوتية آيةً بآية من EveryAyah.com تُحمَّل عند الطلب فقط (العفاسي، الحصري، الحصري المعلم للأطفال، عبد الباسط، المنشاوي، فارس عباد). تحتاج إلى اتصال.',
    'https://everyayah.com',
  ],
  [
    'الأذكار والأدعية',
    'أذكار الصباح والمساء (24 بندًا لكلٍّ منهما) قائمة مختارة بعناية. بقية أقسام الأذكار من fitrahive/dua-dhikr (MIT).',
    null,
  ],
  [
    'مواقيت الصلاة والقبلة',
    'مكتبة adhan-js (Batoul Apps) إصدار 4.4.6، ترخيص MIT، مضمّنة محليًا في vendor/. الحساب فلكي محلي بالكامل دون خادم.',
    'https://github.com/batoulapps/adhan-js',
  ],
  [
    'التعرف على المدينة من الموقع',
    'عند ضغط «استخدم موقعي» أو «استخدم موقعي الحالي» في صفحة القبلة فقط تُرسل إحداثياتك إلى خدمة BigDataCloud المجانية (reverse-geocode-client) للتعرف على اسم المدينة والدولة بالعربية. إن تعذّر الاتصال بها تُستخدم أقرب مدينة معروفة من قائمة التطبيق كبديل تقريبي، ويُوضَّح ذلك في الواجهة. قائمة الدول والمدن وإحداثياتها ومناطقها الزمنية وطرق الحساب المقترحة مُعدّة داخل التطبيق (js/store.js).',
    'https://www.bigdatacloud.com',
  ],
  [
    'نغمات المنبهات العادية',
    '15 نغمة ملفية مضمّنة محليًا تعمل دون إنترنت: منبه كلاسيكي، جرس ساعة ميكانيكي، صفارة منبه إلكترونية، منبه إلكتروني، رنين منبه، صياح ديك الصباح، صياح ديك صغير، بوق الاستيقاظ العسكري، جرس برج، هاتف قديم، جرس باب كلاسيكي، جرس باب إلكتروني، أجراس هواء هادئة، تغريد صباحي، إنذار قوي، إضافة إلى خيار الأذان. مصدرها Wikimedia Commons بتراخيص CC0/ملك عام/CC BY/CC BY-SA، وموثقة ملفًا ملفًا في data/tone-sources.json. لم تُضمّن نغمات موقع ringsignaler.net لأن شروطه تحظر النسخ التجاري وتقر بأنه لا يملك حقوق المحتوى، فلا يجوز إعادة توزيعها داخل التطبيق؛ ',
    'https://commons.wikimedia.org',
  ],
  [
    'إحصاءات الاستخدام',
    'قد يرسل التطبيق عدّادات مجمعة مجهولة لتحسينه (عدد مرات الفتح، التسبيحات، السور الأكثر فتحًا واستماعًا، إتمام الأذكار، إنشاء المنبهات)، دون أسماء أو مواقع أو أي بيانات شخصية، وبصمة الجهاز تتغير يوميًا فلا يمكن تتبّعه. يمكنك إيقافها من «المزيد ← إحصاءات الاستخدام».',
    null,
  ],
  [
    'صوت الأذان',
    'أذان بصوت المؤذن علي بن أحمد ملا. يُشغَّل داخل التطبيق فقط.',
    'https://commons.wikimedia.org/wiki/File:Beautiful_adhan.ogg',
  ],
];
