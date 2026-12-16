<?php

declare(strict_types=1);

namespace TpsUtmExpert\UtmEngine;

/**
 * Deterministic PHP UTM Transfer Engine (semantic parity with src/shared/utmEngine.ts).
 * Author: Tejinder Pal Singh (www.tezizone.in)
 */
final class UtmTransferEngine
{
    public const STANDARD_UTM_KEYS = [
        'utm_source',
        'utm_medium',
        'utm_campaign',
        'utm_term',
        'utm_content',
        'utm_id',
    ];

    public const DEFAULT_SIGNED_URL_KEYS = [
        'signature',
        'sig',
        'x-amz-signature',
        'x-amz-credential',
        'x-goog-signature',
        'hmac',
        'key-pair-id',
        'policy',
    ];

    /**
     * @param array<string, mixed> $input
     * @return array<string, mixed>
     */
    public static function transform(array $input): array
    {
        $landingRaw = trim((string) ($input['landingUrl'] ?? ''));
        $iframeRaw = trim((string) ($input['iframeSrc'] ?? ''));
        $approvedOriginsRaw = is_array($input['approvedOrigins'] ?? null) ? $input['approvedOrigins'] : [];
        $rules = is_array($input['rules'] ?? null) ? $input['rules'] : [];

        if ($landingRaw === '' || $iframeRaw === '') {
            return self::emptyResult('rejected_invalid_url', $iframeRaw, null, 'Both landing URL and iframe SRC are required.');
        }

        if (self::hasUnsafeScheme($landingRaw) || self::hasUnsafeScheme($iframeRaw)) {
            return self::emptyResult('rejected_unsafe_scheme', $iframeRaw, null, 'Only HTTP(S) URLs are permitted.');
        }

        $landingParts = parse_url($landingRaw);
        if (!is_array($landingParts) || empty($landingParts['scheme']) || empty($landingParts['host'])) {
            return self::emptyResult('rejected_invalid_url', $iframeRaw, null, 'Landing URL is not a valid absolute HTTP(S) URL.');
        }

        $resolvedIframeHref = self::resolveUrl($landingParts, $iframeRaw);
        if ($resolvedIframeHref === null) {
            return self::emptyResult('rejected_invalid_url', $iframeRaw, null, 'Iframe SRC could not be parsed.');
        }

        $iframeParts = parse_url($resolvedIframeHref);
        if (!is_array($iframeParts) || empty($iframeParts['scheme']) || empty($iframeParts['host'])) {
            return self::emptyResult('rejected_invalid_url', $iframeRaw, null, 'Resolved iframe SRC is invalid.');
        }

        $scheme = strtolower($iframeParts['scheme']);
        if ($scheme !== 'http' && $scheme !== 'https') {
            return self::emptyResult('rejected_unsafe_scheme', $iframeRaw, null, 'Resolved iframe SRC must use http or https.');
        }

        $origin = self::buildOrigin($iframeParts);
        $approvedOrigins = self::normalizeOrigins($approvedOriginsRaw);
        if (count($approvedOrigins) > 0 && !in_array(strtolower($origin), $approvedOrigins, true)) {
            return self::emptyResult(
                'rejected_origin_not_approved',
                $resolvedIframeHref,
                $resolvedIframeHref,
                'Destination origin is not in approved origins.'
            );
        }

        $fragment = isset($iframeParts['fragment']) && $iframeParts['fragment'] !== '' ? '#' . $iframeParts['fragment'] : '';
        $existingPairs = self::parseRawQuery((string) ($iframeParts['query'] ?? ''));
        $incomingPairs = self::parseRawQuery((string) ($landingParts['query'] ?? ''));

        $allowSignedMutation = (bool) ($rules['allowSignedUrlMutation'] ?? false);
        $signedKeys = self::normalizeKeys(
            is_array($rules['signedUrlIndicatorKeys'] ?? null)
                ? $rules['signedUrlIndicatorKeys']
                : self::DEFAULT_SIGNED_URL_KEYS
        );

        $detectedSigned = [];
        foreach ($existingPairs as $pair) {
            if (in_array($pair['lowerKey'], $signedKeys, true) && !in_array($pair['lowerKey'], $detectedSigned, true)) {
                $detectedSigned[] = $pair['lowerKey'];
            }
        }

        if (count($detectedSigned) > 0 && !$allowSignedMutation) {
            return [
                'status' => 'skipped_signed_url',
                'outputUrl' => $resolvedIframeHref,
                'resolvedIframeUrl' => $resolvedIframeHref,
                'mutated' => false,
                'appliedParams' => [],
                'signedUrlIndicators' => $detectedSigned,
                'fragmentPreserved' => $fragment,
                'validationError' => 'Signed URL parameters detected; URL left unchanged.',
            ];
        }

        $approvedKeys = self::buildApprovedKeys($rules);
        $incomingApproved = [];
        $skippedBlank = [];
        $removedDuplicates = [];

        foreach ($incomingPairs as $pair) {
            $k = $pair['lowerKey'];
            if (!in_array($k, $approvedKeys, true)) {
                continue;
            }
            if (trim($pair['value']) === '') {
                if (!in_array($k, $skippedBlank, true)) {
                    $skippedBlank[] = $k;
                }
                continue;
            }
            if (array_key_exists($k, $incomingApproved)) {
                if (!in_array($k, $removedDuplicates, true)) {
                    $removedDuplicates[] = $k;
                }
                continue;
            }
            $incomingApproved[$k] = $pair['value'];
        }

        if (count($incomingApproved) === 0) {
            return [
                'status' => 'unchanged_no_approved_keys',
                'outputUrl' => $resolvedIframeHref,
                'resolvedIframeUrl' => $resolvedIframeHref,
                'mutated' => false,
                'appliedParams' => [],
                'skippedBlankKeys' => $skippedBlank,
                'removedDuplicateKeys' => $removedDuplicates,
                'signedUrlIndicators' => $detectedSigned,
                'fragmentPreserved' => $fragment,
                'validationError' => null,
            ];
        }

        $finalPairs = [];
        foreach ($existingPairs as $pair) {
            if (array_key_exists($pair['lowerKey'], $incomingApproved)) {
                if (!in_array($pair['lowerKey'], $removedDuplicates, true)) {
                    $removedDuplicates[] = $pair['lowerKey'];
                }
                continue;
            }
            $finalPairs[] = ['key' => $pair['key'], 'value' => $pair['value']];
        }

        foreach ($incomingApproved as $k => $v) {
            $finalPairs[] = ['key' => $k, 'value' => $v];
        }

        $queryParts = [];
        foreach ($finalPairs as $p) {
            $queryParts[] = rawurlencode($p['key']) . '=' . rawurlencode($p['value']);
        }
        $serializedQuery = implode('&', $queryParts);

        $path = $iframeParts['path'] ?? '/';
        $outputUrl = $origin . $path . ($serializedQuery !== '' ? '?' . $serializedQuery : '') . $fragment;

        return [
            'status' => 'transformed',
            'outputUrl' => $outputUrl,
            'resolvedIframeUrl' => $resolvedIframeHref,
            'mutated' => $outputUrl !== $resolvedIframeHref,
            'appliedParams' => $incomingApproved,
            'skippedBlankKeys' => $skippedBlank,
            'removedDuplicateKeys' => $removedDuplicates,
            'signedUrlIndicators' => $detectedSigned,
            'fragmentPreserved' => $fragment,
            'validationError' => null,
        ];
    }

    /** @return array<string, mixed> */
    private static function emptyResult(string $status, string $outputUrl, ?string $resolved, ?string $error): array
    {
        return [
            'status' => $status,
            'outputUrl' => $outputUrl,
            'resolvedIframeUrl' => $resolved,
            'mutated' => false,
            'appliedParams' => [],
            'skippedBlankKeys' => [],
            'removedDuplicateKeys' => [],
            'signedUrlIndicators' => [],
            'fragmentPreserved' => '',
            'validationError' => $error,
        ];
    }

    private static function hasUnsafeScheme(string $url): bool
    {
        if (preg_match('/^([a-zA-Z][a-zA-Z0-9+.-]*):/', $url, $m) === 1) {
            $scheme = strtolower($m[1]);
            return $scheme !== 'http' && $scheme !== 'https';
        }
        return false;
    }

    /** @param array<string, mixed> $parts */
    private static function buildOrigin(array $parts): string
    {
        $scheme = strtolower((string) $parts['scheme']);
        $host = strtolower((string) $parts['host']);
        $port = isset($parts['port']) ? ':' . $parts['port'] : '';
        return $scheme . '://' . $host . $port;
    }

    /**
     * @param array<string, mixed> $base
     */
    private static function resolveUrl(array $base, string $relative): ?string
    {
        if (preg_match('/^https?:\/\//i', $relative) === 1) {
            return $relative;
        }
        $origin = self::buildOrigin($base);
        if (str_starts_with($relative, '//')) {
            return strtolower((string) $base['scheme']) . ':' . $relative;
        }
        if (str_starts_with($relative, '/')) {
            return $origin . $relative;
        }
        $basePath = (string) ($base['path'] ?? '/');
        $dir = preg_replace('/[^\/]*$/', '', $basePath);
        $combined = $dir . $relative;
        $parts = parse_url($origin . $combined);
        if (!is_array($parts)) {
            return null;
        }
        $segments = explode('/', (string) ($parts['path'] ?? '/'));
        $normalized = [];
        foreach ($segments as $seg) {
            if ($seg === '' || $seg === '.') {
                continue;
            }
            if ($seg === '..') {
                array_pop($normalized);
            } else {
                $normalized[] = $seg;
            }
        }
        $resolvedPath = '/' . implode('/', $normalized);
        $query = isset($parts['query']) ? '?' . $parts['query'] : '';
        $frag = isset($parts['fragment']) ? '#' . $parts['fragment'] : '';
        return $origin . $resolvedPath . $query . $frag;
    }

    /**
     * @param array<int, mixed> $raw
     * @return array<int, string>
     */
    private static function normalizeOrigins(array $raw): array
    {
        $out = [];
        foreach ($raw as $item) {
            $parts = parse_url(trim((string) $item));
            if (is_array($parts) && !empty($parts['scheme']) && !empty($parts['host'])) {
                $o = strtolower(self::buildOrigin($parts));
                if (!in_array($o, $out, true)) {
                    $out[] = $o;
                }
            }
        }
        return $out;
    }

    /**
     * @param array<int, mixed> $raw
     * @return array<int, string>
     */
    private static function normalizeKeys(array $raw): array
    {
        $out = [];
        foreach ($raw as $k) {
            $norm = strtolower(trim((string) $k));
            if ($norm !== '' && preg_match('/^[a-z0-9._-]{1,64}$/', $norm) === 1 && !in_array($norm, $out, true)) {
                $out[] = $norm;
            }
        }
        return $out;
    }

    /**
     * @param array<string, mixed> $rules
     * @return array<int, string>
     */
    private static function buildApprovedKeys(array $rules): array
    {
        $includeStd = array_key_exists('includeStandardUtms', $rules) ? (bool) $rules['includeStandardUtms'] : true;
        $keys = [];
        if ($includeStd) {
            $std = is_array($rules['enabledStandardUtms'] ?? null) ? $rules['enabledStandardUtms'] : self::STANDARD_UTM_KEYS;
            $keys = array_merge($keys, self::normalizeKeys($std));
        }
        $clicks = is_array($rules['approvedClickIds'] ?? null)
            ? $rules['approvedClickIds']
            : ['gclid', 'fbclid', 'msclkid', 'li_fat_id'];
        $custom = is_array($rules['customAllowlistKeys'] ?? null) ? $rules['customAllowlistKeys'] : [];
        return array_values(array_unique(array_merge($keys, self::normalizeKeys($clicks), self::normalizeKeys($custom))));
    }

    /**
     * @return array<int, array{key: string, lowerKey: string, value: string}>
     */
    private static function parseRawQuery(string $query): array
    {
        if ($query === '') {
            return [];
        }
        $pairs = [];
        foreach (explode('&', $query) as $segment) {
            if ($segment === '') {
                continue;
            }
            $eq = strpos($segment, '=');
            $rawKey = $eq === false ? $segment : substr($segment, 0, $eq);
            $rawVal = $eq === false ? '' : substr($segment, $eq + 1);
            $key = rawurldecode(str_replace('+', '%20', $rawKey));
            $val = rawurldecode(str_replace('+', '%20', $rawVal));
            if ($key === '') {
                continue;
            }
            $pairs[] = [
                'key' => $key,
                'lowerKey' => strtolower($key),
                'value' => $val,
            ];
        }
        return $pairs;
    }
}
