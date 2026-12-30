import { describe, expect, it } from 'vitest';
import { parseHotkeyChord } from '../../src/actions/os-keyboard.js';
import { TOOL_PRESET_MEMBERS } from '../../src/config/defaults.js';

describe('OS Keyboard & Typing Power', () => {
  it('parses single special keys, letters, digits, and multi-modifier chords', () => {
    expect(parseHotkeyChord('Enter')).toEqual({ modifiers: [], keyVk: 0x0d, keyName: 'Enter' });
    expect(parseHotkeyChord('Ctrl+L')).toEqual({ modifiers: [0x11], keyVk: 0x4c, keyName: 'L' });
    expect(parseHotkeyChord('Ctrl+Shift+T')).toEqual({ modifiers: [0x11, 0x10], keyVk: 0x54, keyName: 'T' });
    expect(parseHotkeyChord('Alt+Tab')).toEqual({ modifiers: [0x12], keyVk: 0x09, keyName: 'Tab' });
    expect(parseHotkeyChord('F5')).toEqual({ modifiers: [], keyVk: 0x74, keyName: 'F5' });
    expect(parseHotkeyChord('5')).toEqual({ modifiers: [], keyVk: 0x35, keyName: '5' });
    expect(parseHotkeyChord('Space')).toEqual({ modifiers: [], keyVk: 0x20, keyName: 'Space' });
    expect(parseHotkeyChord('ArrowDown')).toEqual({ modifiers: [], keyVk: 0x28, keyName: 'ArrowDown' });
  });

  it('rejects empty or invalid chords cleanly', () => {
    expect(() => parseHotkeyChord('')).toThrow(/empty/i);
    expect(() => parseHotkeyChord('SuperHyper+X')).toThrow(/Unknown keyboard modifier/i);
    expect(() => parseHotkeyChord('Ctrl+NotAKey')).toThrow(/Unsupported key/i);
  });

  it('includes flash_keyboard in full tool preset', () => {
    expect(TOOL_PRESET_MEMBERS.full).toContain('flash_keyboard');
    expect(TOOL_PRESET_MEMBERS.full).toContain('flash_mouse');
  });
});
