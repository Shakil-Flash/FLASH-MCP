import { describe, expect, it } from 'vitest';
import { clampCaptureRegion } from '../../src/actions/os-screen.js';
import { formatUiTree, resolveUiRef } from '../../src/actions/os-ui.js';
import { matchWindowCandidate, type OsWindowInfo } from '../../src/actions/os-window.js';
import { TOOL_PRESET_MEMBERS } from '../../src/config/defaults.js';

describe('Phase 2 — Native Windows Desktop Helpers', () => {
  const wins: OsWindowInfo[] = [
    { hwnd: '0x100', pid: 10, processName: 'chrome', title: 'Google Chrome', rect: { x: 0, y: 0, w: 1920, h: 1080 }, minimized: false, maximized: true, foreground: false },
    { hwnd: '0x200', pid: 20, processName: 'Notepad', title: 'notes.txt - Notepad', rect: { x: 50, y: 50, w: 800, h: 600 }, minimized: false, maximized: false, foreground: true },
  ];

  it('matches windows by hwnd, pid, processName, title, or foreground', () => {
    expect(matchWindowCandidate(wins, { hwnd: '0x100' })?.pid).toBe(10);
    expect(matchWindowCandidate(wins, { pid: 20 })?.processName).toBe('Notepad');
    expect(matchWindowCandidate(wins, { processName: 'chr' })?.hwnd).toBe('0x100');
    expect(matchWindowCandidate(wins, { title: 'notes.txt' })?.pid).toBe(20);
    expect(matchWindowCandidate(wins, {})?.foreground).toBe(true);
  });

  it('clamps capture regions cleanly across multi-monitor offsets', () => {
    expect(
      clampCaptureRegion(
        { x: -100, y: 10, width: 500, height: 300 },
        { x: 0, y: 0, width: 1920, height: 1080 },
      ),
    ).toEqual({ x: 0, y: 10, width: 400, height: 300 });
    expect(
      clampCaptureRegion(
        { x: 1800, y: 1000, width: 500, height: 500 },
        { x: 0, y: 0, width: 1920, height: 1080 },
      ),
    ).toEqual({ x: 1800, y: 1000, width: 120, height: 80 });
  });

  it('formats compact UIA trees and caches @uN refs', () => {
    const out = formatUiTree('Antigravity IDE', '0x3A1', [
      { runtimeId: '1,2,3', controlType: 'Button', name: 'Refresh', rect: { x: 10, y: 20, w: 80, h: 30 }, enabled: true },
      { runtimeId: '4,5', controlType: 'Edit', name: 'Search', rect: { x: 100, y: 20, w: 200, h: 28 }, enabled: false },
    ]);
    expect(out).toContain('[@u1] Button "Refresh" (10,20 80x30)');
    expect(out).toContain('[@u2] Edit "Search" (100,20 200x28) [disabled]');
    expect(resolveUiRef('@u1')).toEqual({ hwnd: '0x3A1', runtimeId: '1,2,3' });
  });

  it('registers flash_window, flash_screen, and flash_ui in full tool preset', () => {
    expect(TOOL_PRESET_MEMBERS.full).toContain('flash_window');
    expect(TOOL_PRESET_MEMBERS.full).toContain('flash_screen');
    expect(TOOL_PRESET_MEMBERS.full).toContain('flash_ui');
  });
});
