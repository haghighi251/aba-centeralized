import { nameRefs } from './triagePrompt';

describe('nameRefs', () => {
  const findings = [
    { cveIds: ['CVE-2021-44228'], vulnerabilityId: 'GHSA-a' },
    { cveIds: [], vulnerabilityId: 'GHSA-b' },
    { cveIds: ['CVE-2025-64459'], vulnerabilityId: 'GHSA-c' },
  ];

  it.each([
    ['Upgrade together with ref 0.', 'Upgrade together with CVE-2021-44228.'],
    ['Ref 1 is fixed too.', 'GHSA-b is fixed too.'],
    [
      'Same fix as refs 0, 1 and 2.',
      'Same fix as CVE-2021-44228, GHSA-b and CVE-2025-64459.',
    ],
    ['Same fix as ref 9.', 'Same fix as another finding.'],
  ])('names the findings in "%s"', (text, expected) => {
    expect(nameRefs(text, findings)).toBe(expected);
  });

  it('does not repeat an id that is already named', () => {
    expect(
      nameRefs('All except CVE-2025-64459 (ref 2) are fixed.', findings),
    ).toBe('All except CVE-2025-64459 are fixed.');
  });

  it('leaves versions and ordinary words alone', () => {
    const text = 'Upgrade from 3.2.0 to 3.2.25 and prefer 2 reviewers.';
    expect(nameRefs(text, findings)).toBe(text);
  });
});
