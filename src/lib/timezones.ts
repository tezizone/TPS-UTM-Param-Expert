export interface TimezoneOption {
  id: string;
  region: string;
  offsetLabel: string;
  label: string;
  searchText: string;
}

const FALLBACK_TIMEZONES = [
  'UTC',
  'Africa/Abidjan', 'Africa/Accra', 'Africa/Addis_Ababa', 'Africa/Algiers', 'Africa/Cairo',
  'Africa/Casablanca', 'Africa/Dar_es_Salaam', 'Africa/Johannesburg', 'Africa/Kampala',
  'Africa/Khartoum', 'Africa/Kinshasa', 'Africa/Lagos', 'Africa/Nairobi', 'Africa/Tunis',
  'America/Anchorage', 'America/Argentina/Buenos_Aires', 'America/Bogota', 'America/Caracas',
  'America/Chicago', 'America/Costa_Rica', 'America/Denver', 'America/Edmonton',
  'America/Guatemala', 'America/Halifax', 'America/Havana', 'America/Jamaica',
  'America/La_Paz', 'America/Lima', 'America/Los_Angeles', 'America/Manaus',
  'America/Mexico_City', 'America/Montevideo', 'America/New_York', 'America/Panama',
  'America/Phoenix', 'America/Puerto_Rico', 'America/Regina', 'America/Santiago',
  'America/Santo_Domingo', 'America/Sao_Paulo', 'America/St_Johns', 'America/Toronto',
  'America/Vancouver', 'America/Winnipeg',
  'Antarctica/Casey', 'Antarctica/Davis', 'Antarctica/McMurdo', 'Antarctica/Syowa',
  'Asia/Almaty', 'Asia/Amman', 'Asia/Baghdad', 'Asia/Baku', 'Asia/Bangkok', 'Asia/Beirut',
  'Asia/Bishkek', 'Asia/Colombo', 'Asia/Damascus', 'Asia/Dhaka', 'Asia/Dubai',
  'Asia/Dushanbe', 'Asia/Ho_Chi_Minh', 'Asia/Hong_Kong', 'Asia/Irkutsk', 'Asia/Jakarta',
  'Asia/Jayapura', 'Asia/Jerusalem', 'Asia/Kabul', 'Asia/Kamchatka', 'Asia/Karachi',
  'Asia/Kathmandu', 'Asia/Kolkata', 'Asia/Krasnoyarsk', 'Asia/Kuala_Lumpur', 'Asia/Kuwait',
  'Asia/Macau', 'Asia/Magadan', 'Asia/Makassar', 'Asia/Manila', 'Asia/Muscat',
  'Asia/Nicosia', 'Asia/Novosibirsk', 'Asia/Omsk', 'Asia/Qatar', 'Asia/Riyadh',
  'Asia/Seoul', 'Asia/Shanghai', 'Asia/Singapore', 'Asia/Taipei', 'Asia/Tashkent',
  'Asia/Tbilisi', 'Asia/Tehran', 'Asia/Thimphu', 'Asia/Tokyo', 'Asia/Ulaanbaatar',
  'Asia/Vladivostok', 'Asia/Yakutsk', 'Asia/Yangon', 'Asia/Yekaterinburg', 'Asia/Yerevan',
  'Atlantic/Azores', 'Atlantic/Bermuda', 'Atlantic/Canary', 'Atlantic/Cape_Verde',
  'Atlantic/Faroe', 'Atlantic/Madeira', 'Atlantic/Reykjavik',
  'Australia/Adelaide', 'Australia/Brisbane', 'Australia/Broken_Hill', 'Australia/Darwin',
  'Australia/Eucla', 'Australia/Hobart', 'Australia/Lord_Howe', 'Australia/Melbourne',
  'Australia/Perth', 'Australia/Sydney',
  'Europe/Amsterdam', 'Europe/Andorra', 'Europe/Athens', 'Europe/Belgrade', 'Europe/Berlin',
  'Europe/Bratislava', 'Europe/Brussels', 'Europe/Bucharest', 'Europe/Budapest',
  'Europe/Chisinau', 'Europe/Copenhagen', 'Europe/Dublin', 'Europe/Gibraltar',
  'Europe/Helsinki', 'Europe/Istanbul', 'Europe/Kaliningrad', 'Europe/Kyiv', 'Europe/Lisbon',
  'Europe/Ljubljana', 'Europe/London', 'Europe/Luxembourg', 'Europe/Madrid', 'Europe/Malta',
  'Europe/Minsk', 'Europe/Monaco', 'Europe/Moscow', 'Europe/Oslo', 'Europe/Paris',
  'Europe/Prague', 'Europe/Riga', 'Europe/Rome', 'Europe/Samara', 'Europe/Sofia',
  'Europe/Stockholm', 'Europe/Tallinn', 'Europe/Tirane', 'Europe/Vienna', 'Europe/Vilnius',
  'Europe/Warsaw', 'Europe/Zagreb', 'Europe/Zurich',
  'Indian/Antananarivo', 'Indian/Chagos', 'Indian/Christmas', 'Indian/Cocos',
  'Indian/Maldives', 'Indian/Mauritius', 'Indian/Reunion',
  'Pacific/Apia', 'Pacific/Auckland', 'Pacific/Chatham', 'Pacific/Easter', 'Pacific/Fiji',
  'Pacific/Galapagos', 'Pacific/Guam', 'Pacific/Honolulu', 'Pacific/Kiritimati',
  'Pacific/Majuro', 'Pacific/Marquesas', 'Pacific/Noumea', 'Pacific/Pago_Pago',
  'Pacific/Palau', 'Pacific/Port_Moresby', 'Pacific/Rarotonga', 'Pacific/Tahiti',
  'Pacific/Tarawa', 'Pacific/Tongatapu',
];

function getUtcOffsetLabel(timeZone: string, referenceDate: Date): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      timeZoneName: 'shortOffset',
    }).formatToParts(referenceDate);
    const tzPart = parts.find((p) => p.type === 'timeZoneName')?.value || 'UTC';
    if (tzPart === 'GMT' || tzPart === 'UTC') return 'UTC+00:00';
    return tzPart.replace(/^GMT/, 'UTC');
  } catch {
    return 'UTC';
  }
}

let cachedTimezones: TimezoneOption[] | null = null;

export function getAllTimezones(): TimezoneOption[] {
  if (cachedTimezones) return cachedTimezones;

  let rawZones: string[] = [];
  try {
    const intlAny = Intl as unknown as { supportedValuesOf?: (key: string) => string[] };
    if (typeof intlAny.supportedValuesOf === 'function') {
      rawZones = intlAny.supportedValuesOf('timeZone');
    }
  } catch {
    rawZones = [];
  }

  const uniqueSet = new Set<string>(rawZones.length > 0 ? rawZones : FALLBACK_TIMEZONES);
  uniqueSet.add('UTC');
  uniqueSet.add('Asia/Kolkata');

  const now = new Date();
  const list: TimezoneOption[] = Array.from(uniqueSet)
    .sort((a, b) => a.localeCompare(b))
    .map((id) => {
      const region = id.includes('/') ? id.split('/')[0] : 'UTC';
      const offsetLabel = getUtcOffsetLabel(id, now);
      const label = `${id.replace(/_/g, ' ')} (${offsetLabel})`;
      return {
        id,
        region,
        offsetLabel,
        label,
        searchText: `${id} ${id.replace(/_/g, ' ')} ${offsetLabel} ${region}`.toLowerCase(),
      };
    });

  cachedTimezones = list;
  return list;
}

export function getTimezoneRegions(options: TimezoneOption[]): string[] {
  const regions = Array.from(new Set(options.map((o) => o.region))).sort();
  return ['All', ...regions];
}

export function formatLiveClockInTimezone(timeZone: string, date = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone,
      weekday: 'short',
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
      timeZoneName: 'shortOffset',
    }).format(date);
  } catch {
    return date.toISOString();
  }
}

export const COUNTRY_DIAL_CODES = [
  { code: '+91', label: 'India (+91)' },
  { code: '+1', label: 'US / Canada (+1)' },
  { code: '+44', label: 'United Kingdom (+44)' },
  { code: '+971', label: 'UAE (+971)' },
  { code: '+65', label: 'Singapore (+65)' },
  { code: '+61', label: 'Australia (+61)' },
  { code: '+49', label: 'Germany (+49)' },
  { code: '+33', label: 'France (+33)' },
  { code: '+81', label: 'Japan (+81)' },
  { code: '+86', label: 'China (+86)' },
  { code: '+55', label: 'Brazil (+55)' },
  { code: '+27', label: 'South Africa (+27)' },
  { code: '+64', label: 'New Zealand (+64)' },
  { code: 'custom', label: 'Other (+...)' },
] as const;
