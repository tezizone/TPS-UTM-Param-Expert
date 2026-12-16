<?php

declare(strict_types=1);

require_once __DIR__ . '/../src/UtmTransferEngine.php';

use TpsUtmExpert\UtmEngine\UtmTransferEngine;

$fixturePath = __DIR__ . '/../../fixtures/utm-transfer-fixtures.json';
$decoded = json_decode((string) file_get_contents($fixturePath), true, 512, JSON_THROW_ON_ERROR);

$passed = 0;
$failed = 0;

foreach ($decoded['fixtures'] as $fixture) {
    $result = UtmTransferEngine::transform($fixture['input']);
    $expected = $fixture['expected'];
    $ok = ($result['status'] === $expected['status'])
        && ($result['mutated'] === $expected['mutated'])
        && (!isset($expected['outputUrl']) || $result['outputUrl'] === $expected['outputUrl']);

    if ($ok) {
        $passed++;
        echo "PASS: {$fixture['id']}\n";
    } else {
        $failed++;
        echo "FAIL: {$fixture['id']} (got status={$result['status']} url={$result['outputUrl']})\n";
    }
}

echo "\nPHP Fixture Parity Summary: {$passed} passed, {$failed} failed.\n";
exit($failed > 0 ? 1 : 0);
