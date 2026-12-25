import { el, toast, confirmSheet } from '../ui.js';
import {
  ALARM_TONES, WEEKDAYS, alarmRepeatLabel, defaultAlarm, nextAlarmOccurrence,
} from '../alarms.js';
import { switchInput, field, notificationPermissionLabel } from './prayer.js';
import { formatClockTime } from '../time.js';
import { trackEvent } from '../analytics.js';

function formatNext(alarm) {
  const next = nextAlarmOccurrence(alarm, new Date());
  if (!alarm.enabled) return 'متوقف';
  if (alarm.snoozeUntil && alarm.snoozeUntil > Date.now()) {
    return `غفوة حتى ${new Date(alarm.snoozeUntil).toLocaleTimeString('ar-SA-u-nu-latn', { hour: 'numeric', minute: '2-digit' })}`;
  }
  if (!next) return '';
  return `القادم: ${next.toLocaleDateString('ar-SA-u-nu-latn', { weekday: 'long', day: 'numeric', month: 'long' })}`;
}

export function renderAlarms(ctx, root) {
  const { store } = ctx;
  let editingId = null; // null = list only, 'new' = creating, else alarm id
  const formWrap = el('div', {});

  function saveAlarm(alarm) {
    store.update((s) => {
      const index = s.alarms.findIndex((a) => a.id === alarm.id);
      if (index >= 0) s.alarms[index] = alarm;
      else s.alarms.push(alarm);
      s.alarms.sort((a, b) => a.time.localeCompare(b.time));
    });
  }

  function drawForm(existing) {
    const draft = existing ? structuredClone(existing) : defaultAlarm();
    const timeInput = el('input', {
      class: 'input', type: 'time', value: draft.time, 'aria-label': 'وقت المنبه',
    });
    const labelInput = el('input', {
      class: 'input', type: 'text', value: draft.label, maxlength: '80',
      placeholder: 'عنوان اختياري (مثال: الاستيقاظ للفجر)', 'aria-label': 'عنوان المنبه',
    });
    const repeatSelect = el('select', { class: 'input', 'aria-label': 'تكرار المنبه' },
      [['once', 'مرة واحدة'], ['daily', 'يوميًا'], ['weekly', 'أيام مختارة']]
        .map(([value, label]) => el('option', { value, text: label })));
    repeatSelect.value = draft.repeat;

    const dayChecks = WEEKDAYS.map(({ day, name }) => {
      const input = el('input', { type: 'checkbox', 'aria-label': name });
      input.checked = draft.days.includes(day);
      return { day, node: el('label', { class: 'day-check' }, [input, el('span', { text: name })]), input };
    });
    const daysWrap = el('div', { class: 'field' }, [
      el('label', { text: 'أيام التكرار' }),
      el('div', { class: 'days-row' }, dayChecks.map((d) => d.node)),
    ]);
    const syncDaysVisibility = () => { daysWrap.hidden = repeatSelect.value !== 'weekly'; };
    repeatSelect.addEventListener('change', syncDaysVisibility);
    syncDaysVisibility();

    const toneSelect = el('select', { class: 'input', 'aria-label': 'نغمة المنبه' },
      ALARM_TONES.map((t) => el('option', { value: t.id, text: t.name })));
    toneSelect.value = draft.tone;
    // Changing the tone is a user gesture: prime/unlock its audio now so
    // iPhone allows it to ring later without a tap.
    toneSelect.addEventListener('change', () => ctx.primeAlarmAudio(toneSelect.value));

    formWrap.replaceChildren(el('section', { class: 'card' }, [
      el('h2', {
        class: 'section-title', style: 'margin-top:0',
        text: existing ? 'تعديل المنبه' : 'منبه جديد',
      }),
      field('الوقت', timeInput),
      field('العنوان (اختياري)', labelInput),
      field('التكرار', repeatSelect),
      daysWrap,
      field('النغمة', toneSelect, '15 نغمة ملفية مضمّنة محليًا تعمل دون إنترنت، إضافة إلى صوت الأذان. بعضها قوي؛ اخفض صوت الجهاز عند معاينتها.'),
      el('div', { class: 'btn-row' }, [
        el('button', {
          class: 'btn btn-secondary', type: 'button', text: '▶ معاينة النغمة',
          onclick: () => ctx.previewTone(toneSelect.value),
        }),
        el('button', {
          class: 'btn btn-ghost', type: 'button', text: 'إيقاف المعاينة',
          onclick: () => ctx.stopTone(),
        }),
      ]),
      el('div', { class: 'btn-row mt' }, [
        el('button', {
          class: 'btn', type: 'button', text: 'حفظ المنبه',
          onclick: () => {
            if (!timeInput.value) { toast('اختر وقت المنبه'); return; }
            const days = dayChecks.filter((d) => d.input.checked).map((d) => d.day);
            if (repeatSelect.value === 'weekly' && !days.length) {
              toast('اختر يومًا واحدًا على الأقل للتكرار');
              return;
            }
            ctx.stopTone();
            saveAlarm({
              ...draft,
              time: timeInput.value,
              label: labelInput.value.trim(),
              repeat: repeatSelect.value,
              days,
              tone: toneSelect.value,
              enabled: existing ? draft.enabled : true,
              createdAt: Date.now(),
              snoozeUntil: null,
              lastFiredKey: existing ? draft.lastFiredKey : null,
            });
            // Saving is a user gesture: unlock/preload the tone audio now
            // so the alarm can actually ring when its time comes.
            if (!existing) trackEvent('alarm_created', '', 1);
            ctx.primeAlarmAudio(toneSelect.value);
            ctx.syncBackgroundKeepAlive({ fromGesture: true });
            toast('تم حفظ المنبه ✓');
            ctx.rerender();
          },
        }),
        el('button', {
          class: 'btn btn-ghost', type: 'button', text: 'إلغاء',
          onclick: () => { ctx.stopTone(); editingId = null; formWrap.replaceChildren(); },
        }),
      ]),
    ]));
    formWrap.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  }

  const alarms = store.state.alarms;
  const volumeRange = el('input', {
    class: 'input', type: 'range', min: '0.2', max: '1.5', step: '0.1',
    value: String(store.state.settings.alarmVolume ?? 1),
    'aria-label': 'مستوى صوت المنبه',
  });
  const volumeLabel = el('span', {
    text: `مستوى صوت المنبه: ${Math.round((store.state.settings.alarmVolume ?? 1) * 100)}٪`,
  });
  volumeRange.addEventListener('input', () => {
    volumeLabel.textContent = `مستوى صوت المنبه: ${Math.round(Number(volumeRange.value) * 100)}٪`;
  });
  volumeRange.addEventListener('change', () => {
    store.update((s) => { s.settings.alarmVolume = Number(volumeRange.value); });
    toast('تم حفظ مستوى صوت المنبه');
  });
  const readinessEl = el('p', {
    style: 'margin:10px 0 0;font-weight:800',
    text: ctx.backgroundSoundReadiness(),
  });
  const readinessTimer = setInterval(() => {
    readinessEl.textContent = ctx.backgroundSoundReadiness();
  }, 1000);
  ctx.onCleanup(() => clearInterval(readinessTimer));
  root.append(
    el('h1', { class: 'view-title', text: '⏰ المنبهات' }),
    el('p', {
      class: 'view-sub',
      text: 'منبهات عادية مستقلة عن منبهات الصلاة، بنغمات تختارها وغفوة عند الرنين.',
    }),
    el('section', { class: 'card' }, [
      el('p', {
        class: 'small muted', style: 'margin:0',
        text: 'يرن المنبه أثناء فتح التطبيق. في الخلفية قد يجمّد الآيفون مؤقّتات التطبيق فلا يرن إلا عند رجوعك إليه؛ «وضع عمل المنبه في الخلفية» بالأسفل يقلّل ذلك لكنه لا يضمنه. نسخة الويب لا تضمن الرنين بعد إغلاق التطبيق تمامًا أو قفل الهاتف؛ ذلك يحتاج Web Push بخادم أو تطبيقًا أصليًا. تأكد من رفع صوت الجهاز وإيقاف وضع الصامت، وجرّب «معاينة النغمة» مرة بعد حفظ المنبه.',
      }),
    ]),
    el('section', { class: 'card' }, [
      el('div', { class: 'field', style: 'margin:0' }, [
        el('label', {}, [volumeLabel]),
        volumeRange,
        el('p', { class: 'hint', text: 'يؤثر في نغمات المنبهات ومعاينتها. على آيفون قد يتحكم صوت الجهاز نفسه فعليًا، فارفع صوت الهاتف وتأكد أن وضع الصامت غير مفعّل.' }),
      ]),
    ]),
    el('section', { class: 'card' }, [
      el('div', { class: 'switch-row', style: 'margin:0' }, [
        el('span', { class: 'grow' }, [
          el('span', { style: 'font-weight:800', text: 'وضع عمل المنبه في الخلفية' }),
          el('br'),
          el('span', {
            class: 'small muted',
            text: 'استهلاك خفيف: يُبقي جلسة صوت شبه صامتة تعمل فقط عندما يكون المنبه القادم خلال ساعتين، ويشمل أيضًا أذان الصلاة قبل موعده بنحو 30 دقيقة. يُجهَّز صوت المنبه أو الأذان صامتًا قبل الموعد حتى يبدأ تلقائيًا في الخلفية دون أي إجراء منك. افتح التطبيق مرة داخل الساعتين قبل المنبه، أو داخل 30 دقيقة قبل الأذان، حتى يبدأ الوضع، وتأكد أن مؤشر الجاهزية بالأسفل يقول «جاهز ✓» قبل الخروج من التطبيق. قد يوقف صوت التطبيقات الأخرى أو يقطعه. يعمل والتطبيق في الخلفية، لا بعد إغلاقه تمامًا.',
          }),
        ]),
        switchInput(store.state.settings.alarmBackgroundMode === true, (checked) => {
          store.update((s) => { s.settings.alarmBackgroundMode = checked; });
          ctx.syncBackgroundKeepAlive({ fromGesture: true });
          toast(checked
            ? 'تم تفعيل وضع عمل المنبه في الخلفية'
            : 'تم إيقاف وضع عمل المنبه في الخلفية');
          ctx.rerender();
        }, 'وضع عمل المنبه في الخلفية'),
      ]),
      readinessEl,
    ]),
    el('section', { class: 'card' }, [
      el('p', { style: 'margin:0;font-weight:800', text: 'إشعارات المنبه' }),
      el('p', {
        class: 'small muted',
        text: `إذن إشعارات النظام: ${notificationPermissionLabel()}. عند منح الإذن يظهر إشعار نظام بصوته عند رنين المنبه حتى لو كنت داخل تطبيق آخر. إذا وصل الإشعار بلا صوت، تأكد من إيقاف وضع الصامت في الموبايل وتفعيل صوت إشعارات «رفيق المؤمن» من إعدادات الموبايل ثم الإشعارات.`,
      }),
      ('Notification' in window && Notification.permission === 'default')
        ? el('button', {
            class: 'btn btn-secondary btn-block', type: 'button',
            text: '🔔 تفعيل إشعارات المنبه',
            onclick: async () => {
              try {
                const result = await Notification.requestPermission();
                toast(result === 'granted'
                  ? 'تم منح إذن الإشعارات ✓'
                  : 'لم يُمنح إذن الإشعارات');
              } catch {
                toast('تعذّر طلب إذن الإشعارات');
              }
              ctx.rerender();
            },
          })
        : null,
      ('Notification' in window && Notification.permission === 'denied')
        ? el('p', {
            class: 'small muted', style: 'margin:0',
            text: 'الإذن مرفوض حاليًا؛ فعّله من إعدادات الموبايل ثم الإشعارات ثم «رفيق المؤمن» حتى يظهر إشعار المنبه.',
          })
        : null,
    ]),
    formWrap,
    alarms.length
      ? el('section', { class: 'card' }, alarms.map((alarm) => el('div', { class: 'switch-row' }, [
          el('span', { class: 'grow' }, [
            el('span', { style: 'font-size:1.35rem;font-weight:800', text: formatClockTime(alarm.time) }),
            el('br'),
            el('span', {
              class: 'small muted',
              text: [alarm.label, alarmRepeatLabel(alarm),
                ALARM_TONES.find((t) => t.id === alarm.tone)?.name, formatNext(alarm)]
                .filter(Boolean).join(' • '),
            }),
          ]),
          el('button', {
            class: 'btn btn-ghost btn-small', type: 'button', text: 'تعديل',
            'aria-label': `تعديل منبه ${formatClockTime(alarm.time)}`,
            onclick: () => { editingId = alarm.id; drawForm(alarm); },
          }),
          el('button', {
            class: 'btn btn-ghost btn-small', type: 'button', text: 'حذف',
            'aria-label': `حذف منبه ${formatClockTime(alarm.time)}`,
            onclick: () => confirmSheet('حذف المنبه',
              `سيتم حذف منبه ${formatClockTime(alarm.time)}${alarm.label ? ` (${alarm.label})` : ''} نهائيًا.`,
              'حذف', () => {
                store.update((s) => { s.alarms = s.alarms.filter((a) => a.id !== alarm.id); });
                toast('تم حذف المنبه');
                ctx.rerender();
              }),
          }),
          switchInput(alarm.enabled, (checked) => {
            store.update((s) => {
              const target = s.alarms.find((a) => a.id === alarm.id);
              if (target) { target.enabled = checked; if (!checked) target.snoozeUntil = null; }
            });
            if (checked) {
              ctx.primeAlarmAudio(alarm.tone);
              ctx.syncBackgroundKeepAlive({ fromGesture: true });
            }
            toast(checked ? 'تم تفعيل المنبه' : 'تم إلغاء المنبه');
            ctx.rerender();
          }, `تفعيل منبه ${formatClockTime(alarm.time)}`),
        ])))
      : el('section', { class: 'card' }, [
          el('p', { class: 'center muted', style: 'margin:0', text: 'لا توجد منبهات بعد. أضف أول منبه بالأسفل.' }),
        ]),
    el('button', {
      class: 'btn btn-block mt', type: 'button', text: '➕ إضافة منبه',
      onclick: () => { editingId = 'new'; drawForm(null); },
    }),
    el('button', {
      class: 'btn btn-ghost btn-block mt', type: 'button', text: '🔔 منبهات الصلاة',
      onclick: () => ctx.go('#/settings/alerts'),
    }),
  );
  void editingId;
}
