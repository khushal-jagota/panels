import { expect, test } from 'vitest';
import { setup_steps } from './setup_steps.ts';

const PATH = '/connections/oauth/callback';
const gmail = { service: 'gmail', name: 'Gmail', google: true };

// Risk: a person copies an address that the page of the service refuses, and is stuck there.
test('the steps give each service an address that it takes', () => {
  for (const origin of [
    'https://home.example.com',
    'http://localhost:8020',
    'http://127.0.0.1:8020',
  ]) {
    const { steps, setup_problem } = setup_steps(gmail, origin + PATH);
    expect(setup_problem).toBeNull();
    expect(steps.flatMap(({ copy }) => copy ?? [])).toEqual([origin + PATH]);
    expect(steps.filter(({ fields }) => fields)).toHaveLength(1);
    const page = new URL(steps[0]!.page!.address);
    expect(new URL(page.searchParams.get('continue')!).searchParams.get('clientType')).toBe('web');
  }
  for (const origin of [
    'http://home.example.com',
    'https://100.64.0.1',
    'http://100.64.0.1:8020',
    'https://[fd7a::1]',
  ]) {
    const { steps, setup_problem } = setup_steps(gmail, origin + PATH);
    expect(steps).toEqual([]);
    expect(setup_problem).toContain('https address');
  }
  const copied = (service: string) =>
    setup_steps(
      { service, name: service, google: false },
      'https://home.example.com:8443' + PATH,
    ).steps.map(({ copy }) => copy);
  expect(copied('spotify')).toEqual(['https://home.example.com:8443' + PATH]);
  expect(copied('strava')).toEqual(['home.example.com']);
});
