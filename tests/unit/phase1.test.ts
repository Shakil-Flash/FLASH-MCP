import { describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { startExtensionBridge } from '../../src/bridge/server.js';
import { matchBrowserProfile, parseLocalStateProfiles } from '../../src/engine/profiles.js';

describe('Phase 1 — Multi-Browser Profiles & Bridge Ownership Labels', () => {
  const fixture = JSON.stringify({
    profile: {
      info_cache: {
        Default: { name: 'SHAKIL AHMED', gaia_name: 'SHAKIL AHMED FLASH', user_name: 'flash1@example.com' },
        'Profile 1': { name: 'Tariful Islam', gaia_name: 'Tariful Islam Shakil', user_name: 'tariful@example.com' },
        'Profile 2': { name: 'Tamiz', gaia_name: 'Tamiz', user_name: 'tamiz@example.com' },
      },
    },
  });

  it('parses Local State profiles and handles corrupt JSON safely', () => {
    const parsed = parseLocalStateProfiles(fixture, {
      browser: 'Chrome',
      userDataDir: '/tmp/chrome',
      executablePath: '/bin/chrome',
      executableExists: true,
    });
    expect(parsed).toHaveLength(3);
    expect(parsed[1].displayName).toBe('Tariful Islam');
    expect(parsed[1].email).toBe('tariful@example.com');

    expect(
      parseLocalStateProfiles('{broken', {
        browser: 'Brave',
        userDataDir: '/tmp/brave',
        executablePath: '/bin/brave',
        executableExists: false,
      }),
    ).toEqual([]);
  });

  it('matches browser profiles accurately by email, display name, dir, and brand', () => {
    const chrome = parseLocalStateProfiles(fixture, {
      browser: 'Chrome',
      userDataDir: '/tmp/chrome',
      executablePath: '/bin/chrome',
      executableExists: true,
    });
    const brave = parseLocalStateProfiles(
      JSON.stringify({ profile: { info_cache: { Default: { name: 'Brave Main', user_name: 'brave@example.com' } } } }),
      { browser: 'Brave', userDataDir: '/tmp/brave', executablePath: '/bin/brave', executableExists: true },
    );
    const all = [...chrome, ...brave];

    expect(matchBrowserProfile(all, 'tariful@example.com')?.profileDir).toBe('Profile 1');
    expect(matchBrowserProfile(all, 'Tariful')?.profileDir).toBe('Profile 1');
    expect(matchBrowserProfile(all, 'Profile 2')?.displayName).toBe('Tamiz');
    expect(matchBrowserProfile(all, undefined, 'Brave')?.browser).toBe('Brave');
    expect(matchBrowserProfile(all, 'does-not-exist-xyz')).toBeNull();
  });

  it('exposes distinct browserBrand and profileLabel in bridge /health', async () => {
    const bridge = await startExtensionBridge({ port: 0 });
    const extChrome = new WebSocket(bridge.bridgeWsUrl);
    const extBrave = new WebSocket(bridge.bridgeWsUrl);
    try {
      await Promise.all([
        new Promise<void>((r) => extChrome.once('open', () => r())),
        new Promise<void>((r) => extBrave.once('open', () => r())),
      ]);
      extChrome.send(
        JSON.stringify({
          type: 'bridge-hello',
          protocolVersion: 2,
          browserBrand: 'Chrome',
          profileLabel: 'Tariful Work',
          tabs: [{ targetId: 'ext-target-1', sessionId: 'ext-tab-1', url: 'https://a.test/', title: 'A' }],
        }),
      );
      extBrave.send(
        JSON.stringify({
          type: 'bridge-hello',
          protocolVersion: 2,
          browserBrand: 'Brave',
          profileLabel: 'Brave Main',
          tabs: [],
        }),
      );
      await new Promise((r) => setTimeout(r, 40));

      const health = (await (await fetch(`${bridge.httpBaseUrl}/health`)).json()) as {
        protocolVersion: number;
        extensionCount: number;
        extensions: Array<{ browserBrand: string; profileLabel: string; tabCount: number }>;
      };
      expect(health.protocolVersion).toBe(2);
      expect(health.extensionCount).toBe(2);
      expect(health.extensions.map((e) => `${e.browserBrand}:${e.profileLabel}:${e.tabCount}`).sort()).toEqual([
        'Brave:Brave Main:0',
        'Chrome:Tariful Work:1',
      ]);
    } finally {
      extChrome.close();
      extBrave.close();
      await bridge.close();
    }
  });
});
