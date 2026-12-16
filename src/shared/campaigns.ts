import { buildApprovedKeySet, type UtmParameterRules } from './utmEngine.ts';

export type PlatformPresetKey = 'google' | 'meta' | 'linkedin' | 'bing' | 'email' | 'custom';

export interface PlatformPreset {
  id: PlatformPresetKey;
  label: string;
  defaultSource: string;
  defaultMedium: string;
  suggestedClickId: string;
  description: string;
}

export const PLATFORM_PRESETS: readonly PlatformPreset[] = [
  {
    id: 'google',
    label: 'Google Ads',
    defaultSource: 'google',
    defaultMedium: 'cpc',
    suggestedClickId: 'gclid',
    description: 'Search, Performance Max, and Display campaigns with optional gclid.',
  },
  {
    id: 'meta',
    label: 'Meta (Facebook / Instagram)',
    defaultSource: 'meta',
    defaultMedium: 'paid_social',
    suggestedClickId: 'fbclid',
    description: 'Facebook and Instagram paid social campaigns with optional fbclid.',
  },
  {
    id: 'linkedin',
    label: 'LinkedIn Ads',
    defaultSource: 'linkedin',
    defaultMedium: 'paid_social',
    suggestedClickId: 'li_fat_id',
    description: 'B2B sponsored content and lead gen campaigns with optional li_fat_id.',
  },
  {
    id: 'bing',
    label: 'Microsoft / Bing Ads',
    defaultSource: 'bing',
    defaultMedium: 'cpc',
    suggestedClickId: 'msclkid',
    description: 'Microsoft Advertising search & audience campaigns with optional msclkid.',
  },
  {
    id: 'email',
    label: 'Email Marketing',
    defaultSource: 'newsletter',
    defaultMedium: 'email',
    suggestedClickId: '',
    description: 'Lifecycle, broadcast, and nurture email links (no ad click ID).',
  },
  {
    id: 'custom',
    label: 'Custom Channel',
    defaultSource: '',
    defaultMedium: '',
    suggestedClickId: '',
    description: 'Partner, affiliate, QR print, or offline channel with custom UTM tags.',
  },
] as const;

export interface CampaignUrlInput {
  destinationUrl: string;
  utmSource: string;
  utmMedium: string;
  utmCampaign: string;
  utmTerm?: string;
  utmContent?: string;
  utmId?: string;
  clickIdKey?: string;
  clickIdValue?: string;
  customParams?: Record<string, string>;
}

export interface CampaignValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  normalized: {
    utmSource: string;
    utmMedium: string;
    utmCampaign: string;
    utmTerm: string;
    utmContent: string;
    utmId: string;
  };
  generatedUrl: string | null;
}

const STRICT_TOKEN_REGEX = /^[a-z0-9][a-z0-9_-]{0,99}$/;
const SAFE_KEY_REGEX = /^[a-zA-Z0-9._-]{1,64}$/;
const FORMULA_PREFIX_REGEX = /^[=+\-@\t\r]/;

export function normalizeCampaignToken(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_')
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, 100);
}

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

export function buildCampaignUrl(
  input: CampaignUrlInput,
  rules?: Partial<UtmParameterRules>
): CampaignValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  const destRaw = (input.destinationUrl || '').trim();
  const rawSource = (input.utmSource || '').trim();
  const rawMedium = (input.utmMedium || '').trim();
  const rawCampaign = (input.utmCampaign || '').trim();
  const rawTerm = (input.utmTerm || '').trim();
  const rawContent = (input.utmContent || '').trim();
  const rawId = (input.utmId || '').trim();

  const normalized = {
    utmSource: normalizeCampaignToken(rawSource),
    utmMedium: normalizeCampaignToken(rawMedium),
    utmCampaign: normalizeCampaignToken(rawCampaign),
    utmTerm: rawTerm,
    utmContent: rawContent,
    utmId: rawId,
  };

  let parsedDest: URL | null = null;
  if (!destRaw) {
    errors.push('Destination URL is required.');
  } else if (/^(javascript|data|vbscript|file):/i.test(destRaw)) {
    errors.push('Destination URL must use http:// or https://.');
  } else {
    try {
      const candidate = new URL(destRaw);
      if (candidate.protocol !== 'http:' && candidate.protocol !== 'https:') {
        errors.push('Destination URL must use http:// or https://.');
      } else {
        parsedDest = candidate;
      }
    } catch {
      errors.push('Destination URL is not a valid absolute URL.');
    }
  }

  if (!rawSource) {
    errors.push('utm_source is required.');
  } else if (!STRICT_TOKEN_REGEX.test(rawSource)) {
    warnings.push(
      `utm_source "${rawSource}" contains uppercase or non-standard characters; recommended "${normalized.utmSource}".`
    );
  }

  if (!rawMedium) {
    errors.push('utm_medium is required.');
  } else if (!STRICT_TOKEN_REGEX.test(rawMedium)) {
    warnings.push(
      `utm_medium "${rawMedium}" contains uppercase or non-standard characters; recommended "${normalized.utmMedium}".`
    );
  }

  if (!rawCampaign) {
    errors.push('utm_campaign is required.');
  } else if (!STRICT_TOKEN_REGEX.test(rawCampaign)) {
    warnings.push(
      `utm_campaign "${rawCampaign}" contains uppercase or non-standard characters; recommended "${normalized.utmCampaign}".`
    );
  }

  if (rawSource.length > 100 || rawMedium.length > 100 || rawCampaign.length > 100) {
    errors.push('UTM values must not exceed 100 characters.');
  }

  const approvedKeys = rules ? buildApprovedKeySet(rules) : null;
  const paramsToAdd = new Map<string, string>();
  if (rawSource) paramsToAdd.set('utm_source', rawSource);
  if (rawMedium) paramsToAdd.set('utm_medium', rawMedium);
  if (rawCampaign) paramsToAdd.set('utm_campaign', rawCampaign);
  if (rawTerm) paramsToAdd.set('utm_term', rawTerm);
  if (rawContent) paramsToAdd.set('utm_content', rawContent);
  if (rawId) paramsToAdd.set('utm_id', rawId);

  const clickKey = (input.clickIdKey || '').trim().toLowerCase();
  const clickVal = (input.clickIdValue || '').trim();
  if (clickKey && clickVal) {
    if (!SAFE_KEY_REGEX.test(clickKey)) {
      errors.push(`Invalid click ID key "${clickKey}".`);
    } else {
      if (approvedKeys && !approvedKeys.has(clickKey)) {
        warnings.push(
          `Click ID "${clickKey}" is not currently in this project's approvedClickIds rule.`
        );
      }
      paramsToAdd.set(clickKey, clickVal);
    }
  }

  if (input.customParams) {
    for (const [kRaw, vRaw] of Object.entries(input.customParams)) {
      const k = kRaw.trim().toLowerCase();
      const v = String(vRaw ?? '').trim();
      if (!k || !v) continue;
      if (!SAFE_KEY_REGEX.test(k)) {
        errors.push(`Invalid custom parameter key "${kRaw}".`);
        continue;
      }
      if (approvedKeys && !approvedKeys.has(k)) {
        warnings.push(
          `Custom parameter "${k}" is not in this project's customAllowlistKeys rule.`
        );
      }
      paramsToAdd.set(k, v);
    }
  }

  if (errors.length > 0 || !parsedDest) {
    return {
      valid: false,
      errors,
      warnings,
      normalized,
      generatedUrl: null,
    };
  }

  // Preserve unrelated existing query params and fragment on destination URL
  const pairs: Array<{ key: string; value: string }> = [];
  const rawSearch = parsedDest.search.startsWith('?')
    ? parsedDest.search.slice(1)
    : parsedDest.search;
  if (rawSearch) {
    for (const seg of rawSearch.split('&')) {
      if (!seg) continue;
      const eq = seg.indexOf('=');
      const rawK = eq === -1 ? seg : seg.slice(0, eq);
      const rawV = eq === -1 ? '' : seg.slice(eq + 1);
      let decodedK = rawK;
      let decodedV = rawV;
      try {
        decodedK = decodeURIComponent(rawK.replace(/\+/g, '%20'));
        decodedV = decodeURIComponent(rawV.replace(/\+/g, '%20'));
      } catch {
        // Leave raw if malformed percent sequence
      }
      if (!decodedK) continue;
      if (paramsToAdd.has(decodedK.toLowerCase())) continue;
      pairs.push({ key: decodedK, value: decodedV });
    }
  }

  for (const [k, v] of paramsToAdd.entries()) {
    pairs.push({ key: k, value: v });
  }

  const query = pairs.map((p) => `${encodeRfc3986(p.key)}=${encodeRfc3986(p.value)}`).join('&');
  const fragment = parsedDest.hash || '';
  const generatedUrl = `${parsedDest.origin}${parsedDest.pathname}${query ? `?${query}` : ''}${fragment}`;

  return {
    valid: true,
    errors,
    warnings,
    normalized,
    generatedUrl,
  };
}

export interface CsvPreviewRow {
  rowNumber: number;
  name: string;
  platformPreset: PlatformPresetKey;
  destinationUrl: string;
  utmSource: string;
  utmMedium: string;
  utmCampaign: string;
  utmTerm: string;
  utmContent: string;
  utmId: string;
  valid: boolean;
  errors: string[];
  warnings: string[];
  generatedUrl: string | null;
}

function parseCsvLines(csvText: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < csvText.length; i++) {
    const ch = csvText[i];
    if (inQuotes) {
      if (ch === '"') {
        if (csvText[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && csvText[i + 1] === '\n') i++;
      row.push(cell.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  row.push(cell.trim());
  if (row.some((c) => c.length > 0)) rows.push(row);
  return rows;
}

function sanitizeCsvText(val: string): { value: string; formulaFlagged: boolean } {
  const trimmed = val.trim();
  if (FORMULA_PREFIX_REGEX.test(trimmed)) {
    return {
      value: trimmed.replace(/^[=+\-@\t\r]+/, ''),
      formulaFlagged: true,
    };
  }
  return { value: trimmed, formulaFlagged: false };
}

export function previewCampaignCsvImport(
  csvText: string,
  rules?: Partial<UtmParameterRules>,
  maxRows = 100
): { rows: CsvPreviewRow[]; totalParsed: number; truncated: boolean; headerError: string | null } {
  const matrix = parseCsvLines(csvText.trim());
  if (matrix.length < 2) {
    return {
      rows: [],
      totalParsed: 0,
      truncated: false,
      headerError:
        'CSV must contain a header row and at least one data row (columns: name, destination_url, utm_source, utm_medium, utm_campaign).',
    };
  }

  const headers = matrix[0].map((h) => h.toLowerCase().replace(/\s+/g, '_'));
  const idx = (key: string) => headers.indexOf(key);

  const requiredCols = ['destination_url', 'utm_source', 'utm_medium', 'utm_campaign'];
  const missing = requiredCols.filter((c) => idx(c) === -1);
  if (missing.length > 0) {
    return {
      rows: [],
      totalParsed: 0,
      truncated: false,
      headerError: `Missing required CSV header columns: ${missing.join(', ')}.`,
    };
  }

  const dataRows = matrix.slice(1);
  const truncated = dataRows.length > maxRows;
  const bounded = dataRows.slice(0, maxRows);
  const validPresets = new Set<PlatformPresetKey>([
    'google',
    'meta',
    'linkedin',
    'bing',
    'email',
    'custom',
  ]);

  const rows: CsvPreviewRow[] = bounded.map((cols, i) => {
    const get = (k: string) => {
      const colIndex = idx(k);
      return colIndex >= 0 && colIndex < cols.length ? cols[colIndex] : '';
    };

    const nameSan = sanitizeCsvText(get('name') || `${get('utm_source')}_${get('utm_campaign')}`);
    const destRaw = get('destination_url').trim();
    const srcSan = sanitizeCsvText(get('utm_source'));
    const medSan = sanitizeCsvText(get('utm_medium'));
    const campSan = sanitizeCsvText(get('utm_campaign'));
    const termSan = sanitizeCsvText(get('utm_term'));
    const contentSan = sanitizeCsvText(get('utm_content'));
    const idSan = sanitizeCsvText(get('utm_id'));
    const presetRaw = get('platform_preset').toLowerCase() as PlatformPresetKey;
    const platformPreset: PlatformPresetKey = validPresets.has(presetRaw) ? presetRaw : 'custom';

    const validated = buildCampaignUrl(
      {
        destinationUrl: destRaw,
        utmSource: srcSan.value,
        utmMedium: medSan.value,
        utmCampaign: campSan.value,
        utmTerm: termSan.value,
        utmContent: contentSan.value,
        utmId: idSan.value,
      },
      rules
    );

    const warnings = [...validated.warnings];
    if (
      nameSan.formulaFlagged ||
      srcSan.formulaFlagged ||
      medSan.formulaFlagged ||
      campSan.formulaFlagged
    ) {
      warnings.push('Leading spreadsheet formula character was stripped for safety.');
    }

    const errors = [...validated.errors];
    if (nameSan.value.length < 2) {
      errors.push('Campaign name must be at least 2 characters.');
    }

    return {
      rowNumber: i + 2,
      name: nameSan.value.slice(0, 80),
      platformPreset,
      destinationUrl: destRaw,
      utmSource: srcSan.value,
      utmMedium: medSan.value,
      utmCampaign: campSan.value,
      utmTerm: termSan.value,
      utmContent: contentSan.value,
      utmId: idSan.value,
      valid: errors.length === 0 && validated.generatedUrl !== null,
      errors,
      warnings,
      generatedUrl: validated.generatedUrl,
    };
  });

  return {
    rows,
    totalParsed: dataRows.length,
    truncated,
    headerError: null,
  };
}
