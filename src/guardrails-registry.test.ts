import { readFileSync, statSync } from 'node:fs';
import { expect, it } from 'vitest';

it('keeps permanent guardrails linked to repository tests', () => {
  const [header, separator, ...rows] = readFileSync('GUARDRAILS.md', 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith('|'));
  expect(header).toBe(
    '| ID | Failure class | Incident | Guardrail | Test/CI location |',
  );
  expect(separator).toBe('| --- | --- | --- | --- | --- |');
  const ids = new Set<string>();
  for (const row of rows) {
    const cells = row.split('|').map((cell) => cell.trim());
    expect(cells).toHaveLength(7);
    const [, id, failure, incident, guardrail, paths] = cells;
    expect(id).toMatch(/^GR-NB-\d{3}$/);
    expect(ids.has(id)).toBe(false);
    ids.add(id);
    expect([failure, incident, guardrail].every(Boolean)).toBe(true);
    for (const path of paths.split(/,\s*/)) {
      expect(path).toMatch(/^src\/(?:[\w-]+\/)*[\w.-]+\.test\.ts$/);
      expect(statSync(path).isFile(), path).toBe(true);
    }
  }
  for (const number of [1, 2, 3, 4, 5, 6, 15]) {
    expect(ids).toContain(`GR-NB-${String(number).padStart(3, '0')}`);
  }
});
