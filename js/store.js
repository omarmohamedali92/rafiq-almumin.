// Versioned local storage with migration, export and validated import.
// All user data stays on the device; there is no account or server.

import { ALARM_TONES, LEGACY_TONE_MAP, isValidAlarmTime } from './alarms.js';

export const SCHEMA_VERSION = 2;
const STORAGE_KEY = 'zad-al-yawm:state';

// Curated city list: coordinates are city-centre approximations, tz is the
// IANA zone, and method is the suggested adhan-js calculation method for
// that country (the user can always change it afterwards).
const city = (id, name, country, countryCode, lat, lon, tz, method) =>
  ({ id, name, country, countryCode, lat, lon, tz, method });

export const CITIES = [
  // السعودية
  city('riyadh', 'الرياض', 'السعودية', 'SA', 24.7136, 46.6753, 'Asia/Riyadh', 'UmmAlQura'),
  city('jeddah', 'جدة', 'السعودية', 'SA', 21.4858, 39.1925, 'Asia/Riyadh', 'UmmAlQura'),
  city('makkah', 'مكة المكرمة', 'السعودية', 'SA', 21.4225, 39.8262, 'Asia/Riyadh', 'UmmAlQura'),
  city('madinah', 'المدينة المنورة', 'السعودية', 'SA', 24.4672, 39.6111, 'Asia/Riyadh', 'UmmAlQura'),
  city('dammam', 'الدمام', 'السعودية', 'SA', 26.4207, 50.0888, 'Asia/Riyadh', 'UmmAlQura'),
  city('khobar', 'الخبر', 'السعودية', 'SA', 26.2172, 50.1971, 'Asia/Riyadh', 'UmmAlQura'),
  city('taif', 'الطائف', 'السعودية', 'SA', 21.2703, 40.4158, 'Asia/Riyadh', 'UmmAlQura'),
  city('abha', 'أبها', 'السعودية', 'SA', 18.2465, 42.5117, 'Asia/Riyadh', 'UmmAlQura'),
  city('tabuk', 'تبوك', 'السعودية', 'SA', 28.3838, 36.5662, 'Asia/Riyadh', 'UmmAlQura'),
  city('hail', 'حائل', 'السعودية', 'SA', 27.5114, 41.7208, 'Asia/Riyadh', 'UmmAlQura'),
  city('buraidah', 'بريدة', 'السعودية', 'SA', 26.326, 43.975, 'Asia/Riyadh', 'UmmAlQura'),
  city('najran', 'نجران', 'السعودية', 'SA', 17.4924, 44.1277, 'Asia/Riyadh', 'UmmAlQura'),
  // مصر
  city('cairo', 'القاهرة', 'مصر', 'EG', 30.0444, 31.2357, 'Africa/Cairo', 'Egyptian'),
  city('alexandria', 'الإسكندرية', 'مصر', 'EG', 31.2001, 29.9187, 'Africa/Cairo', 'Egyptian'),
  city('giza', 'الجيزة', 'مصر', 'EG', 30.0131, 31.2089, 'Africa/Cairo', 'Egyptian'),
  city('mansoura', 'المنصورة', 'مصر', 'EG', 31.0409, 31.3785, 'Africa/Cairo', 'Egyptian'),
  city('tanta', 'طنطا', 'مصر', 'EG', 30.7865, 31.0004, 'Africa/Cairo', 'Egyptian'),
  city('asyut', 'أسيوط', 'مصر', 'EG', 27.1783, 31.1859, 'Africa/Cairo', 'Egyptian'),
  city('luxor', 'الأقصر', 'مصر', 'EG', 25.6872, 32.6396, 'Africa/Cairo', 'Egyptian'),
  city('aswan', 'أسوان', 'مصر', 'EG', 24.0889, 32.8998, 'Africa/Cairo', 'Egyptian'),
  city('portsaid', 'بورسعيد', 'مصر', 'EG', 31.2653, 32.3019, 'Africa/Cairo', 'Egyptian'),
  city('suez', 'السويس', 'مصر', 'EG', 29.9668, 32.5498, 'Africa/Cairo', 'Egyptian'),
  city('ismailia', 'الإسماعيلية', 'مصر', 'EG', 30.5965, 32.2715, 'Africa/Cairo', 'Egyptian'),
  city('hurghada', 'الغردقة', 'مصر', 'EG', 27.2579, 33.8116, 'Africa/Cairo', 'Egyptian'),
  // الإمارات
  city('dubai', 'دبي', 'الإمارات', 'AE', 25.2048, 55.2708, 'Asia/Dubai', 'Dubai'),
  city('abudhabi', 'أبوظبي', 'الإمارات', 'AE', 24.4539, 54.3773, 'Asia/Dubai', 'Dubai'),
  city('sharjah', 'الشارقة', 'الإمارات', 'AE', 25.3463, 55.4209, 'Asia/Dubai', 'Dubai'),
  city('ajman', 'عجمان', 'الإمارات', 'AE', 25.4052, 55.5136, 'Asia/Dubai', 'Dubai'),
  city('rasalkhaimah', 'رأس الخيمة', 'الإمارات', 'AE', 25.7895, 55.9432, 'Asia/Dubai', 'Dubai'),
  city('fujairah', 'الفجيرة', 'الإمارات', 'AE', 25.1288, 56.3265, 'Asia/Dubai', 'Dubai'),
  // الكويت وقطر والبحرين وعمان
  city('kuwaitcity', 'مدينة الكويت', 'الكويت', 'KW', 29.3759, 47.9774, 'Asia/Kuwait', 'Kuwait'),
  city('hawalli', 'حولي', 'الكويت', 'KW', 29.3329, 48.0269, 'Asia/Kuwait', 'Kuwait'),
  city('ahmadi', 'الأحمدي', 'الكويت', 'KW', 29.0769, 48.0838, 'Asia/Kuwait', 'Kuwait'),
  city('jahra', 'الجهراء', 'الكويت', 'KW', 29.3375, 47.6581, 'Asia/Kuwait', 'Kuwait'),
  city('doha', 'الدوحة', 'قطر', 'QA', 25.2854, 51.531, 'Asia/Qatar', 'Qatar'),
  city('alrayyan', 'الريان', 'قطر', 'QA', 25.2919, 51.4244, 'Asia/Qatar', 'Qatar'),
  city('alwakrah', 'الوكرة', 'قطر', 'QA', 25.1659, 51.6034, 'Asia/Qatar', 'Qatar'),
  city('alkhor', 'الخور', 'قطر', 'QA', 25.6804, 51.4978, 'Asia/Qatar', 'Qatar'),
  city('manama', 'المنامة', 'البحرين', 'BH', 26.2285, 50.586, 'Asia/Bahrain', 'MuslimWorldLeague'),
  city('muharraq', 'المحرق', 'البحرين', 'BH', 26.2572, 50.6119, 'Asia/Bahrain', 'MuslimWorldLeague'),
  city('riffa', 'الرفاع', 'البحرين', 'BH', 26.13, 50.555, 'Asia/Bahrain', 'MuslimWorldLeague'),
  city('muscat', 'مسقط', 'عُمان', 'OM', 23.588, 58.3829, 'Asia/Muscat', 'MuslimWorldLeague'),
  city('salalah', 'صلالة', 'عُمان', 'OM', 17.0151, 54.0924, 'Asia/Muscat', 'MuslimWorldLeague'),
  city('sohar', 'صحار', 'عُمان', 'OM', 24.3461, 56.7075, 'Asia/Muscat', 'MuslimWorldLeague'),
  city('nizwa', 'نزوى', 'عُمان', 'OM', 22.9333, 57.5333, 'Asia/Muscat', 'MuslimWorldLeague'),
  // الأردن وفلسطين ولبنان وسوريا والعراق واليمن
  city('amman', 'عمّان', 'الأردن', 'JO', 31.9454, 35.9284, 'Asia/Amman', 'MuslimWorldLeague'),
  city('irbid', 'إربد', 'الأردن', 'JO', 32.5556, 35.85, 'Asia/Amman', 'MuslimWorldLeague'),
  city('zarqa', 'الزرقاء', 'الأردن', 'JO', 32.0728, 36.088, 'Asia/Amman', 'MuslimWorldLeague'),
  city('aqaba', 'العقبة', 'الأردن', 'JO', 29.5267, 35.0078, 'Asia/Amman', 'MuslimWorldLeague'),
  city('jerusalem', 'القدس', 'فلسطين', 'PS', 31.7683, 35.2137, 'Asia/Jerusalem', 'MuslimWorldLeague'),
  city('gaza', 'غزة', 'فلسطين', 'PS', 31.5017, 34.4668, 'Asia/Gaza', 'MuslimWorldLeague'),
  city('ramallah', 'رام الله', 'فلسطين', 'PS', 31.9038, 35.2034, 'Asia/Hebron', 'MuslimWorldLeague'),
  city('nablus', 'نابلس', 'فلسطين', 'PS', 32.2211, 35.2544, 'Asia/Hebron', 'MuslimWorldLeague'),
  city('hebron', 'الخليل', 'فلسطين', 'PS', 31.5326, 35.0998, 'Asia/Hebron', 'MuslimWorldLeague'),
  city('beirut', 'بيروت', 'لبنان', 'LB', 33.8938, 35.5016, 'Asia/Beirut', 'MuslimWorldLeague'),
  city('tripoli-lb', 'طرابلس', 'لبنان', 'LB', 34.4333, 35.85, 'Asia/Beirut', 'MuslimWorldLeague'),
  city('sidon', 'صيدا', 'لبنان', 'LB', 33.5575, 35.3714, 'Asia/Beirut', 'MuslimWorldLeague'),
  city('tyre', 'صور', 'لبنان', 'LB', 33.2705, 35.2038, 'Asia/Beirut', 'MuslimWorldLeague'),
  city('damascus', 'دمشق', 'سوريا', 'SY', 33.5138, 36.2765, 'Asia/Damascus', 'MuslimWorldLeague'),
  city('aleppo', 'حلب', 'سوريا', 'SY', 36.2021, 37.1343, 'Asia/Damascus', 'MuslimWorldLeague'),
  city('homs', 'حمص', 'سوريا', 'SY', 34.7324, 36.7137, 'Asia/Damascus', 'MuslimWorldLeague'),
  city('latakia', 'اللاذقية', 'سوريا', 'SY', 35.5317, 35.7917, 'Asia/Damascus', 'MuslimWorldLeague'),
  city('baghdad', 'بغداد', 'العراق', 'IQ', 33.3152, 44.3661, 'Asia/Baghdad', 'MuslimWorldLeague'),
  city('basra', 'البصرة', 'العراق', 'IQ', 30.5085, 47.7804, 'Asia/Baghdad', 'MuslimWorldLeague'),
  city('mosul', 'الموصل', 'العراق', 'IQ', 36.34, 43.13, 'Asia/Baghdad', 'MuslimWorldLeague'),
  city('erbil', 'أربيل', 'العراق', 'IQ', 36.1901, 44.0094, 'Asia/Baghdad', 'MuslimWorldLeague'),
  city('najaf', 'النجف', 'العراق', 'IQ', 32.0, 44.3333, 'Asia/Baghdad', 'MuslimWorldLeague'),
  city('sanaa', 'صنعاء', 'اليمن', 'YE', 15.3694, 44.191, 'Asia/Aden', 'MuslimWorldLeague'),
  city('aden', 'عدن', 'اليمن', 'YE', 12.7855, 45.0187, 'Asia/Aden', 'MuslimWorldLeague'),
  city('taiz', 'تعز', 'اليمن', 'YE', 13.5795, 44.0209, 'Asia/Aden', 'MuslimWorldLeague'),
  city('hodeidah', 'الحديدة', 'اليمن', 'YE', 14.7979, 42.9545, 'Asia/Aden', 'MuslimWorldLeague'),
  // السودان وليبيا وتونس والجزائر والمغرب وموريتانيا
  city('khartoum', 'الخرطوم', 'السودان', 'SD', 15.5007, 32.5599, 'Africa/Khartoum', 'Egyptian'),
  city('omdurman', 'أم درمان', 'السودان', 'SD', 15.6445, 32.4777, 'Africa/Khartoum', 'Egyptian'),
  city('portsudan', 'بورتسودان', 'السودان', 'SD', 19.6158, 37.2164, 'Africa/Khartoum', 'Egyptian'),
  city('tripoli-ly', 'طرابلس', 'ليبيا', 'LY', 32.8966, 13.1938, 'Africa/Tripoli', 'MuslimWorldLeague'),
  city('benghazi', 'بنغازي', 'ليبيا', 'LY', 32.1167, 20.0667, 'Africa/Tripoli', 'MuslimWorldLeague'),
  city('misrata', 'مصراتة', 'ليبيا', 'LY', 32.3754, 15.0925, 'Africa/Tripoli', 'MuslimWorldLeague'),
  city('tunis', 'تونس', 'تونس', 'TN', 36.8065, 10.1815, 'Africa/Tunis', 'MuslimWorldLeague'),
  city('sfax', 'صفاقس', 'تونس', 'TN', 34.7406, 10.7603, 'Africa/Tunis', 'MuslimWorldLeague'),
  city('sousse', 'سوسة', 'تونس', 'TN', 35.8256, 10.6084, 'Africa/Tunis', 'MuslimWorldLeague'),
  city('algiers', 'الجزائر', 'الجزائر', 'DZ', 36.7538, 3.0588, 'Africa/Algiers', 'MuslimWorldLeague'),
  city('oran', 'وهران', 'الجزائر', 'DZ', 35.6969, -0.6331, 'Africa/Algiers', 'MuslimWorldLeague'),
  city('constantine', 'قسنطينة', 'الجزائر', 'DZ', 36.365, 6.6147, 'Africa/Algiers', 'MuslimWorldLeague'),
  city('annaba', 'عنابة', 'الجزائر', 'DZ', 36.9, 7.7667, 'Africa/Algiers', 'MuslimWorldLeague'),
  city('casablanca', 'الدار البيضاء', 'المغرب', 'MA', 33.5731, -7.5898, 'Africa/Casablanca', 'MuslimWorldLeague'),
  city('rabat', 'الرباط', 'المغرب', 'MA', 34.0209, -6.8416, 'Africa/Casablanca', 'MuslimWorldLeague'),
  city('marrakech', 'مراكش', 'المغرب', 'MA', 31.6295, -7.9811, 'Africa/Casablanca', 'MuslimWorldLeague'),
  city('agadir', 'أكادير', 'المغرب', 'MA', 30.4278, -9.5981, 'Africa/Casablanca', 'MuslimWorldLeague'),
  city('tangier', 'طنجة', 'المغرب', 'MA', 35.7595, -5.834, 'Africa/Casablanca', 'MuslimWorldLeague'),
  city('fes', 'فاس', 'المغرب', 'MA', 34.0181, -5.0078, 'Africa/Casablanca', 'MuslimWorldLeague'),
  city('nouakchott', 'نواكشوط', 'موريتانيا', 'MR', 18.0858, -15.9785, 'Africa/Nouakchott', 'MuslimWorldLeague'),
  city('nouadhibou', 'نواذيبو', 'موريتانيا', 'MR', 20.9333, -17.0333, 'Africa/Nouakchott', 'MuslimWorldLeague'),
  // تركيا وآسيا
  city('istanbul', 'إسطنبول', 'تركيا', 'TR', 41.0082, 28.9784, 'Europe/Istanbul', 'Turkey'),
  city('ankara', 'أنقرة', 'تركيا', 'TR', 39.9334, 32.8597, 'Europe/Istanbul', 'Turkey'),
  city('izmir', 'إزمير', 'تركيا', 'TR', 38.4237, 27.1428, 'Europe/Istanbul', 'Turkey'),
  city('bursa', 'بورصة', 'تركيا', 'TR', 40.1885, 29.061, 'Europe/Istanbul', 'Turkey'),
  city('antalya', 'أنطاليا', 'تركيا', 'TR', 36.8969, 30.7133, 'Europe/Istanbul', 'Turkey'),
  city('kualalumpur', 'كوالالمبور', 'ماليزيا', 'MY', 3.139, 101.6869, 'Asia/Kuala_Lumpur', 'Singapore'),
  city('penang', 'بينانغ', 'ماليزيا', 'MY', 5.4164, 100.3327, 'Asia/Kuala_Lumpur', 'Singapore'),
  city('johorbahru', 'جوهر بهرو', 'ماليزيا', 'MY', 1.4927, 103.7414, 'Asia/Kuala_Lumpur', 'Singapore'),
  city('kotakinabalu', 'كوتا كينابالو', 'ماليزيا', 'MY', 5.9804, 116.0735, 'Asia/Kuching', 'Singapore'),
  city('jakarta', 'جاكرتا', 'إندونيسيا', 'ID', -6.2088, 106.8456, 'Asia/Jakarta', 'Singapore'),
  city('surabaya', 'سورابايا', 'إندونيسيا', 'ID', -7.2575, 112.7521, 'Asia/Jakarta', 'Singapore'),
  city('bandung', 'باندونغ', 'إندونيسيا', 'ID', -6.9175, 107.6191, 'Asia/Jakarta', 'Singapore'),
  city('medan', 'ميدان', 'إندونيسيا', 'ID', 3.5952, 98.6722, 'Asia/Jakarta', 'Singapore'),
  city('makassar', 'ماكاسار', 'إندونيسيا', 'ID', -5.1477, 119.4327, 'Asia/Makassar', 'Singapore'),
  city('karachi', 'كراتشي', 'باكستان', 'PK', 24.8608, 67.0011, 'Asia/Karachi', 'Karachi'),
  city('lahore', 'لاهور', 'باكستان', 'PK', 31.5497, 74.3436, 'Asia/Karachi', 'Karachi'),
  city('islamabad', 'إسلام آباد', 'باكستان', 'PK', 33.7294, 73.0931, 'Asia/Karachi', 'Karachi'),
  city('faisalabad', 'فيصل آباد', 'باكستان', 'PK', 31.4504, 73.135, 'Asia/Karachi', 'Karachi'),
  city('peshawar', 'بيشاور', 'باكستان', 'PK', 34.0151, 71.5249, 'Asia/Karachi', 'Karachi'),
  city('delhi', 'دلهي', 'الهند', 'IN', 28.6139, 77.209, 'Asia/Kolkata', 'Karachi'),
  city('mumbai', 'مومباي', 'الهند', 'IN', 19.076, 72.8777, 'Asia/Kolkata', 'Karachi'),
  city('hyderabad', 'حيدر آباد', 'الهند', 'IN', 17.385, 78.4867, 'Asia/Kolkata', 'Karachi'),
  city('bengaluru', 'بنغالورو', 'الهند', 'IN', 12.9716, 77.5946, 'Asia/Kolkata', 'Karachi'),
  city('chennai', 'تشيناي', 'الهند', 'IN', 13.0827, 80.2707, 'Asia/Kolkata', 'Karachi'),
  city('kolkata', 'كولكاتا', 'الهند', 'IN', 22.5726, 88.3639, 'Asia/Kolkata', 'Karachi'),
  city('lucknow', 'لكناو', 'الهند', 'IN', 26.8467, 80.9462, 'Asia/Kolkata', 'Karachi'),
  city('dhaka', 'دكا', 'بنغلاديش', 'BD', 23.8103, 90.4125, 'Asia/Dhaka', 'Karachi'),
  city('chattogram', 'شيتاغونغ', 'بنغلاديش', 'BD', 22.3569, 91.7832, 'Asia/Dhaka', 'Karachi'),
  city('khulna', 'خولنا', 'بنغلاديش', 'BD', 22.8456, 89.5403, 'Asia/Dhaka', 'Karachi'),
  city('rajshahi', 'راجشاهي', 'بنغلاديش', 'BD', 24.3745, 88.6042, 'Asia/Dhaka', 'Karachi'),
  city('sylhet', 'سيلهيت', 'بنغلاديش', 'BD', 24.9045, 91.8699, 'Asia/Dhaka', 'Karachi'),
  city('singapore', 'سنغافورة', 'سنغافورة', 'SG', 1.3521, 103.8198, 'Asia/Singapore', 'Singapore'),
  city('tehran', 'طهران', 'إيران', 'IR', 35.6892, 51.389, 'Asia/Tehran', 'Tehran'),
  // أوروبا
  city('london', 'لندن', 'بريطانيا', 'GB', 51.5074, -0.1278, 'Europe/London', 'MoonsightingCommittee'),
  city('birmingham', 'برمنغهام', 'بريطانيا', 'GB', 52.4862, -1.8904, 'Europe/London', 'MoonsightingCommittee'),
  city('manchester', 'مانشستر', 'بريطانيا', 'GB', 53.4808, -2.2426, 'Europe/London', 'MoonsightingCommittee'),
  city('glasgow', 'غلاسكو', 'بريطانيا', 'GB', 55.8642, -4.2518, 'Europe/London', 'MoonsightingCommittee'),
  city('leeds', 'ليدز', 'بريطانيا', 'GB', 53.8008, -1.5491, 'Europe/London', 'MoonsightingCommittee'),
  city('paris', 'باريس', 'فرنسا', 'FR', 48.8566, 2.3522, 'Europe/Paris', 'MuslimWorldLeague'),
  city('marseille', 'مرسيليا', 'فرنسا', 'FR', 43.2965, 5.3698, 'Europe/Paris', 'MuslimWorldLeague'),
  city('lyon', 'ليون', 'فرنسا', 'FR', 45.764, 4.8357, 'Europe/Paris', 'MuslimWorldLeague'),
  city('toulouse', 'تولوز', 'فرنسا', 'FR', 43.6047, 1.4442, 'Europe/Paris', 'MuslimWorldLeague'),
  city('lille', 'ليل', 'فرنسا', 'FR', 50.6292, 3.0573, 'Europe/Paris', 'MuslimWorldLeague'),
  city('berlin', 'برلين', 'ألمانيا', 'DE', 52.52, 13.405, 'Europe/Berlin', 'MuslimWorldLeague'),
  city('hamburg', 'هامبورغ', 'ألمانيا', 'DE', 53.5511, 9.9937, 'Europe/Berlin', 'MuslimWorldLeague'),
  city('munich', 'ميونخ', 'ألمانيا', 'DE', 48.1351, 11.582, 'Europe/Berlin', 'MuslimWorldLeague'),
  city('cologne', 'كولونيا', 'ألمانيا', 'DE', 50.9375, 6.9603, 'Europe/Berlin', 'MuslimWorldLeague'),
  city('frankfurt', 'فرانكفورت', 'ألمانيا', 'DE', 50.1109, 8.6821, 'Europe/Berlin', 'MuslimWorldLeague'),
  city('madrid', 'مدريد', 'إسبانيا', 'ES', 40.4168, -3.7038, 'Europe/Madrid', 'MuslimWorldLeague'),
  city('barcelona', 'برشلونة', 'إسبانيا', 'ES', 41.3874, 2.1686, 'Europe/Madrid', 'MuslimWorldLeague'),
  city('valencia', 'فالنسيا', 'إسبانيا', 'ES', 39.4699, -0.3763, 'Europe/Madrid', 'MuslimWorldLeague'),
  city('seville', 'إشبيلية', 'إسبانيا', 'ES', 37.3891, -5.9845, 'Europe/Madrid', 'MuslimWorldLeague'),
  city('malaga', 'ملقة', 'إسبانيا', 'ES', 36.7213, -4.4214, 'Europe/Madrid', 'MuslimWorldLeague'),
  city('rome', 'روما', 'إيطاليا', 'IT', 41.9028, 12.4964, 'Europe/Rome', 'MuslimWorldLeague'),
  city('milan', 'ميلانو', 'إيطاليا', 'IT', 45.4642, 9.19, 'Europe/Rome', 'MuslimWorldLeague'),
  city('naples', 'نابولي', 'إيطاليا', 'IT', 40.8518, 14.2681, 'Europe/Rome', 'MuslimWorldLeague'),
  city('turin', 'تورينو', 'إيطاليا', 'IT', 45.0703, 7.6869, 'Europe/Rome', 'MuslimWorldLeague'),
  city('amsterdam', 'أمستردام', 'هولندا', 'NL', 52.3676, 4.9041, 'Europe/Amsterdam', 'MuslimWorldLeague'),
  city('rotterdam', 'روتردام', 'هولندا', 'NL', 51.9244, 4.4777, 'Europe/Amsterdam', 'MuslimWorldLeague'),
  city('thehague', 'لاهاي', 'هولندا', 'NL', 52.0705, 4.3007, 'Europe/Amsterdam', 'MuslimWorldLeague'),
  city('utrecht', 'أوترخت', 'هولندا', 'NL', 52.0907, 5.1214, 'Europe/Amsterdam', 'MuslimWorldLeague'),
  city('stockholm', 'ستوكهولم', 'السويد', 'SE', 59.3293, 18.0686, 'Europe/Stockholm', 'MuslimWorldLeague'),
  city('gothenburg', 'غوتنبرغ', 'السويد', 'SE', 57.7089, 11.9746, 'Europe/Stockholm', 'MuslimWorldLeague'),
  city('malmo', 'مالمو', 'السويد', 'SE', 55.605, 13.0038, 'Europe/Stockholm', 'MuslimWorldLeague'),
  // أمريكا الشمالية وأستراليا
  city('toronto', 'تورونتو', 'كندا', 'CA', 43.6532, -79.3832, 'America/Toronto', 'NorthAmerica'),
  city('montreal', 'مونتريال', 'كندا', 'CA', 45.5019, -73.5674, 'America/Toronto', 'NorthAmerica'),
  city('vancouver', 'فانكوفر', 'كندا', 'CA', 49.2827, -123.1207, 'America/Vancouver', 'NorthAmerica'),
  city('calgary', 'كالغاري', 'كندا', 'CA', 51.0447, -114.0719, 'America/Edmonton', 'NorthAmerica'),
  city('ottawa', 'أوتاوا', 'كندا', 'CA', 45.4215, -75.6972, 'America/Toronto', 'NorthAmerica'),
  city('newyork', 'نيويورك', 'أمريكا', 'US', 40.7128, -74.006, 'America/New_York', 'NorthAmerica'),
  city('losangeles', 'لوس أنجلوس', 'أمريكا', 'US', 34.0522, -118.2437, 'America/Los_Angeles', 'NorthAmerica'),
  city('chicago', 'شيكاغو', 'أمريكا', 'US', 41.8781, -87.6298, 'America/Chicago', 'NorthAmerica'),
  city('houston', 'هيوستن', 'أمريكا', 'US', 29.7604, -95.3698, 'America/Chicago', 'NorthAmerica'),
  city('dallas', 'دالاس', 'أمريكا', 'US', 32.7767, -96.797, 'America/Chicago', 'NorthAmerica'),
  city('miami', 'ميامي', 'أمريكا', 'US', 25.7617, -80.1918, 'America/New_York', 'NorthAmerica'),
  city('seattle', 'سياتل', 'أمريكا', 'US', 47.6062, -122.3321, 'America/Los_Angeles', 'NorthAmerica'),
  city('washington', 'واشنطن', 'أمريكا', 'US', 38.9072, -77.0369, 'America/New_York', 'NorthAmerica'),
  city('sydney', 'سيدني', 'أستراليا', 'AU', -33.8688, 151.2093, 'Australia/Sydney', 'MuslimWorldLeague'),
  city('melbourne', 'ملبورن', 'أستراليا', 'AU', -37.8136, 144.9631, 'Australia/Melbourne', 'MuslimWorldLeague'),
  city('brisbane', 'بريزبن', 'أستراليا', 'AU', -27.4698, 153.0251, 'Australia/Brisbane', 'MuslimWorldLeague'),
  city('perth', 'بيرث', 'أستراليا', 'AU', -31.9505, 115.8605, 'Australia/Perth', 'MuslimWorldLeague'),
  city('adelaide', 'أديلايد', 'أستراليا', 'AU', -34.9285, 138.6007, 'Australia/Adelaide', 'MuslimWorldLeague'),
];

export const COUNTRIES = [...new Map(
  CITIES.map((c) => [c.countryCode, { code: c.countryCode, name: c.country }]),
).values()];

const METHOD_BY_COUNTRY = Object.fromEntries(
  CITIES.map((c) => [c.countryCode, c.method]),
);

export function suggestedMethodForCountry(countryCode) {
  return METHOD_BY_COUNTRY[String(countryCode || '').toUpperCase()] || null;
}

function haversineKm(lat1, lon1, lat2, lon2) {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// Nearest known city to a coordinate; used as the offline fallback when
// reverse geocoding is unavailable. Returns the city plus distanceKm.
export function nearestCity(lat, lon, cities = CITIES) {
  let best = null;
  for (const c of cities) {
    const distanceKm = haversineKm(lat, lon, c.lat, c.lon);
    if (!best || distanceKm < best.distanceKm) best = { ...c, distanceKm };
  }
  return best;
}

export function defaultAlerts(enabled = true) {
  return {
    enabled,
    prayers: { fajr: true, dhuhr: true, asr: true, maghrib: true, isha: true },
    minutesBefore: 0,
    sound: true,
    vibrate: true,
  };
}

export function defaultState() {
  return {
    version: SCHEMA_VERSION,
    settings: {
      theme: 'system', // system | light | dark
      fontScale: 1, // 0.9 .. 1.3
      quranFontSize: 28,
      city: { ...CITIES[0], source: 'preset' },
      method: 'UmmAlQura',
      madhab: 'shafi',
      adjustments: { fajr: 0, sunrise: 0, dhuhr: 0, asr: 0, maghrib: 0, isha: 0 },
      hijriOffset: 0,
      reciter: 'Alafasy_128kbps',
      dailyGoalAyahs: 20,
      inAppAlert: true, // legacy mirror of alerts.enabled
      alerts: defaultAlerts(true),
      alarmVolume: 1, // 0.2 .. 1.5, ordinary-alarm + preview loudness
      alarmBackgroundMode: false, // opt-in near-silent keep-alive (see background-audio.js)
      analyticsOptOut: false, // anonymous aggregate statistics (see analytics.js)
    },
    adhkar: {
      counts: {},
      favorites: [],
    },
    tasbih: { count: 0, target: 33, total: 0, label: 'سبحان الله' },
    quran: {
      lastRead: null,
      bookmarks: [],
      read: {},
      khatmah: null,
      downloaded: null,
    },
    alarms: [],
  };
}

function isPlainObject(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function mergeDefaults(defaults, stored) {
  if (!isPlainObject(defaults) || !isPlainObject(stored)) {
    return stored === undefined ? defaults : stored;
  }
  const out = { ...defaults };
  for (const key of Object.keys(stored)) {
    out[key] = key in defaults ? mergeDefaults(defaults[key], stored[key]) : stored[key];
  }
  return out;
}

// Migration chain: each step upgrades state from version n to n+1.
const MIGRATIONS = {
  0: (s) => ({ ...s, version: 1 }),
  // 1 -> 2: prayer-alert settings (seeded from the legacy inAppAlert flag,
  // preserving the user's choice) and the ordinary-alarms list.
  1: (s) => ({
    ...s,
    version: 2,
    alarms: Array.isArray(s.alarms) ? s.alarms : [],
    settings: {
      ...s.settings,
      alerts: isPlainObject(s.settings?.alerts)
        ? s.settings.alerts
        : defaultAlerts(s.settings?.inAppAlert !== false),
    },
  }),
};

export function migrate(raw) {
  if (!isPlainObject(raw)) return defaultState();
  let state = raw;
  let version = Number.isInteger(state.version) ? state.version : 0;
  while (version < SCHEMA_VERSION) {
    const step = MIGRATIONS[version];
    if (!step) break;
    state = step(state);
    version = state.version;
  }
  const merged = mergeDefaults(defaultState(), state);
  merged.version = SCHEMA_VERSION;
  return sanitize(merged);
}

const METHODS = [
  'UmmAlQura', 'MuslimWorldLeague', 'Egyptian', 'Karachi', 'Dubai',
  'MoonsightingCommittee', 'NorthAmerica', 'Kuwait', 'Qatar', 'Singapore',
  'Tehran', 'Turkey',
];

function clampNumber(v, min, max, fallback) {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

function sanitizeAlerts(settings) {
  const fallback = defaultAlerts(settings.inAppAlert !== false);
  const alerts = isPlainObject(settings.alerts) ? settings.alerts : fallback;
  alerts.enabled = typeof alerts.enabled === 'boolean' ? alerts.enabled : fallback.enabled;
  if (!isPlainObject(alerts.prayers)) alerts.prayers = { ...fallback.prayers };
  for (const id of Object.keys(fallback.prayers)) {
    alerts.prayers[id] = typeof alerts.prayers[id] === 'boolean'
      ? alerts.prayers[id] : true;
  }
  alerts.minutesBefore = [0, 5, 10, 15].includes(alerts.minutesBefore)
    ? alerts.minutesBefore : 0;
  alerts.sound = typeof alerts.sound === 'boolean' ? alerts.sound : true;
  alerts.vibrate = typeof alerts.vibrate === 'boolean' ? alerts.vibrate : true;
  settings.alerts = alerts;
  settings.inAppAlert = alerts.enabled; // keep the legacy mirror in sync
}

function sanitizeAlarms(state) {
  if (!Array.isArray(state.alarms)) state.alarms = [];
  const toneIds = new Set(ALARM_TONES.map((t) => t.id));
  const seen = new Set();
  state.alarms = state.alarms
    .filter((a) => isPlainObject(a) && isValidAlarmTime(a.time))
    .slice(0, 50)
    .map((a, index) => {
      let id = typeof a.id === 'string' && a.id ? a.id.slice(0, 80) : `alarm-${index}`;
      while (seen.has(id)) id = `${id}-x`;
      seen.add(id);
      return {
        id,
        time: a.time,
        label: typeof a.label === 'string' ? a.label.slice(0, 80) : '',
        enabled: typeof a.enabled === 'boolean' ? a.enabled : true,
        repeat: ['once', 'daily', 'weekly'].includes(a.repeat) ? a.repeat : 'once',
        days: Array.isArray(a.days)
          ? [...new Set(a.days.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))]
          : [1, 2, 3, 4, 5],
        tone: toneIds.has(a.tone) ? a.tone : (LEGACY_TONE_MAP[a.tone] || 'classic-clock'),
        snoozeUntil: Number.isFinite(a.snoozeUntil) ? a.snoozeUntil : null,
        lastFiredKey: typeof a.lastFiredKey === 'string' ? a.lastFiredKey.slice(0, 160) : null,
        createdAt: Number.isFinite(a.createdAt) ? a.createdAt : null,
      };
    });
}

const RECITER_IDS = [
  'Alafasy_128kbps', 'Husary_128kbps', 'Husary_Muallim_128kbps',
  'Abdul_Basit_Murattal_192kbps', 'Minshawy_Murattal_128kbps', 'Fares_Abbad_64kbps',
];

export function sanitize(state) {
  const s = isPlainObject(state) ? state : {};
  const d = defaultState();
  if (!isPlainObject(s.settings)) s.settings = { ...d.settings };
  if (!isPlainObject(s.settings.adjustments)) s.settings.adjustments = { ...d.settings.adjustments };
  if (!isPlainObject(s.adhkar)) s.adhkar = { counts: {}, favorites: [] };
  if (!isPlainObject(s.tasbih)) s.tasbih = { ...d.tasbih };
  if (!isPlainObject(s.quran)) s.quran = { ...d.quran };
  if (!['system', 'light', 'dark'].includes(s.settings.theme)) s.settings.theme = 'system';
  s.settings.fontScale = clampNumber(s.settings.fontScale, 0.85, 1.4, 1);
  s.settings.quranFontSize = clampNumber(s.settings.quranFontSize, 20, 44, 28);
  s.settings.hijriOffset = Math.round(clampNumber(s.settings.hijriOffset, -2, 2, 0));
  s.settings.dailyGoalAyahs = Math.round(clampNumber(s.settings.dailyGoalAyahs, 1, 6236, 20));
  if (s.settings.method === 'Other') s.settings.method = 'MuslimWorldLeague';
  if (!METHODS.includes(s.settings.method)) s.settings.method = 'UmmAlQura';
  if (!RECITER_IDS.includes(s.settings.reciter)) s.settings.reciter = d.settings.reciter;
  if (!['shafi', 'hanafi'].includes(s.settings.madhab)) s.settings.madhab = 'shafi';
  for (const k of Object.keys(d.settings.adjustments)) {
    s.settings.adjustments[k] = Math.round(
      clampNumber(s.settings.adjustments?.[k], -30, 30, 0),
    );
  }
  const cityValue = s.settings.city;
  if (
    !isPlainObject(cityValue) ||
    !Number.isFinite(cityValue.lat) || cityValue.lat < -90 || cityValue.lat > 90 ||
    !Number.isFinite(cityValue.lon) || cityValue.lon < -180 || cityValue.lon > 180 ||
    typeof cityValue.tz !== 'string' || !isValidTimeZone(cityValue.tz)
  ) {
    s.settings.city = { ...d.settings.city };
  } else {
    cityValue.name = typeof cityValue.name === 'string' && cityValue.name.trim()
      ? cityValue.name.slice(0, 60) : 'موقع مخصص';
    // Backfill country fields for cities saved by older versions.
    if (!cityValue.country || !cityValue.countryCode) {
      const preset = CITIES.find((c) => c.id === cityValue.id || c.name === cityValue.name);
      if (preset) {
        cityValue.country = preset.country;
        cityValue.countryCode = preset.countryCode;
        if (!cityValue.method) cityValue.method = preset.method;
      }
    }
    cityValue.country = typeof cityValue.country === 'string'
      ? cityValue.country.slice(0, 60) : '';
    cityValue.countryCode = typeof cityValue.countryCode === 'string'
      ? cityValue.countryCode.toUpperCase().slice(0, 2) : '';
    if (cityValue.method && !METHODS.includes(cityValue.method)) delete cityValue.method;
  }
  s.settings.alarmVolume = clampNumber(s.settings.alarmVolume, 0.2, 1.5, 1);
  s.settings.alarmBackgroundMode = s.settings.alarmBackgroundMode === true;
  s.settings.analyticsOptOut = s.settings.analyticsOptOut === true;
  sanitizeAlerts(s.settings);
  sanitizeAlarms(s);
  if (!Array.isArray(s.adhkar.favorites)) s.adhkar.favorites = [];
  s.adhkar.favorites = [...new Set(s.adhkar.favorites.filter((x) => typeof x === 'string'))];
  if (!isPlainObject(s.adhkar.counts)) s.adhkar.counts = {};
  s.tasbih.count = Math.max(0, Math.round(clampNumber(s.tasbih.count, 0, 1e9, 0)));
  s.tasbih.total = Math.max(0, Math.round(clampNumber(s.tasbih.total, 0, 1e12, 0)));
  s.tasbih.target = Math.round(clampNumber(s.tasbih.target, 1, 100000, 33));
  s.tasbih.label = typeof s.tasbih.label === 'string' && s.tasbih.label.trim()
    ? s.tasbih.label.slice(0, 120) : d.tasbih.label;
  // Normalize counter buckets: an array bucket/items would silently lose
  // named counts on JSON.stringify after an import.
  for (const [catId, bucket] of Object.entries(s.adhkar.counts)) {
    if (!isPlainObject(bucket)) { delete s.adhkar.counts[catId]; continue; }
    if (!isPlainObject(bucket.items)) bucket.items = {};
    if (bucket.date !== null && typeof bucket.date !== 'string') bucket.date = null;
  }
  if (!isPlainObject(s.quran.read)) s.quran.read = {};
  s.quran.read = Object.fromEntries(Object.entries(s.quran.read).filter(
    ([k, v]) => /^\d+$/.test(k) && Number(k) >= 0 && Number(k) < 6236 &&
      typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v),
  ));
  const validRef = (r) => isPlainObject(r) &&
    Number.isInteger(r.surah) && r.surah >= 1 && r.surah <= 114 &&
    Number.isInteger(r.ayah) && r.ayah >= 1 && r.ayah <= 286;
  s.quran.lastRead = validRef(s.quran.lastRead)
    ? { surah: s.quran.lastRead.surah, ayah: s.quran.lastRead.ayah } : null;
  const seenBookmarks = new Set();
  s.quran.bookmarks = (Array.isArray(s.quran.bookmarks) ? s.quran.bookmarks : [])
    .filter(validRef)
    .filter((b) => {
      const key = `${b.surah}:${b.ayah}`;
      if (seenBookmarks.has(key)) return false;
      seenBookmarks.add(key);
      return true;
    })
    .map((b) => ({
      surah: b.surah, ayah: b.ayah,
      at: Number.isFinite(b.at) || typeof b.at === 'string' ? b.at : 0,
    }));
  s.quran.khatmah = isPlainObject(s.quran.khatmah) &&
      typeof s.quran.khatmah.startDate === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(s.quran.khatmah.startDate) &&
      Number.isFinite(s.quran.khatmah.days) && s.quran.khatmah.days >= 1
    ? { startDate: s.quran.khatmah.startDate, days: Math.min(3650, Math.round(s.quran.khatmah.days)) }
    : null;
  if (!isPlainObject(s.quran.downloaded)) s.quran.downloaded = null;
  // Adhkar counters: numeric, non-negative only.
  for (const bucket of Object.values(s.adhkar.counts)) {
    if (!isPlainObject(bucket) || !isPlainObject(bucket.items)) continue;
    for (const [k, v] of Object.entries(bucket.items)) {
      const n = Math.floor(Number(v));
      if (Number.isFinite(n) && n > 0) bucket.items[k] = Math.min(n, 100000);
      else delete bucket.items[k];
    }
  }
  s.adhkar.favorites = s.adhkar.favorites.slice(0, 500);
  return s;
}

export function isValidTimeZone(tz) {
  try {
    Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export class Store {
  constructor(storage = globalThis.localStorage) {
    this.storage = storage;
    this.listeners = new Set();
    this.state = this.load();
  }

  load() {
    let raw = null;
    try {
      raw = this.storage?.getItem(STORAGE_KEY);
      return raw ? migrate(JSON.parse(raw)) : defaultState();
    } catch {
      // Preserve the unparseable copy instead of letting the next save
      // silently overwrite whatever might still be recoverable.
      try {
        if (raw) this.storage?.setItem(`${STORAGE_KEY}:corrupt-backup`, raw);
      } catch { /* storage blocked entirely */ }
      return defaultState();
    }
  }

  save() {
    let saved = true;
    try {
      this.storage?.setItem(STORAGE_KEY, JSON.stringify(this.state));
    } catch {
      saved = false;
      // Storage full/blocked: keep running in-memory, but tell the UI so
      // the user is not left believing changes were persisted.
      this.onSaveError?.();
    }
    for (const fn of this.listeners) fn(this.state);
    return saved;
  }

  update(mutator) {
    mutator(this.state);
    this.save();
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  exportJSON() {
    return JSON.stringify(
      { app: 'zad-al-yawm', exportedAt: new Date().toISOString(), state: this.state },
      null,
      2,
    );
  }

  importJSON(text) {
    if (typeof text !== 'string' || text.length > 5 * 1024 * 1024) {
      throw new Error('الملف كبير جدًا ليكون نسخة احتياطية صالحة.');
    }
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error('الملف ليس JSON صالحًا.');
    }
    const candidate = isPlainObject(parsed) && isPlainObject(parsed.state) ? parsed.state : parsed;
    if (!isPlainObject(candidate) || !isPlainObject(candidate.settings) ||
        (parsed?.app !== 'zad-al-yawm' && !Number.isFinite(Number(candidate.version)))) {
      throw new Error('الملف لا يحتوي على بيانات «رفيق المؤمن» صالحة.');
    }
    if (isPlainObject(parsed) && parsed.app && parsed.app !== 'zad-al-yawm') {
      throw new Error('هذا الملف ليس نسخة احتياطية من «رفيق المؤمن».');
    }
    const versionNum = Number(candidate.version);
    if (Number.isFinite(versionNum) && versionNum > SCHEMA_VERSION) {
      throw new Error('الملف من إصدار أحدث من التطبيق؛ حدّث التطبيق أولًا.');
    }
    this.state = migrate(candidate);
    this.save();
    return this.state;
  }
}
