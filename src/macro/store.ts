import fs from 'node:fs';
import path from 'node:path';
import { getDefaultDataDir } from '../config/loader.js';
import { FlashError } from '../utils/errors.js';
import { SavedMacroSchema, type MacroStep, type SavedMacro } from './schema.js';

export interface HistoryEntry {
  timestamp: number;
  tool: string;
  step?: MacroStep;
  summary: string;
  durationMs: number;
}

export class MacroStore {
  private macros = new Map<string, SavedMacro>();
  private history: HistoryEntry[] = [];
  private dir: string;

  constructor(macrosDir?: string, private maxHistory = 200) {
    this.dir = macrosDir ?? path.join(getDefaultDataDir(), 'macros');
    this.loadFromDisk();
  }

  setDir(dir: string): void {
    this.dir = dir;
    this.loadFromDisk();
  }

  record(entry: HistoryEntry): void {
    this.history.push(entry);
    while (this.history.length > this.maxHistory) {
      this.history.shift();
    }
  }

  getHistory(limit = 50): HistoryEntry[] {
    return this.history.slice(-limit);
  }

  clearHistory(): void {
    this.history = [];
  }

  save(macro: SavedMacro, persist = true): SavedMacro {
    const parsed = SavedMacroSchema.parse({
      ...macro,
      createdAt: macro.createdAt ?? Date.now(),
      updatedAt: Date.now(),
    });
    this.macros.set(parsed.name, parsed);
    if (persist) {
      fs.mkdirSync(this.dir, { recursive: true });
      fs.writeFileSync(path.join(this.dir, `${parsed.name}.json`), JSON.stringify(parsed, null, 2), 'utf8');
    }
    return parsed;
  }

  get(name: string): SavedMacro | undefined {
    return this.macros.get(name);
  }

  list(): Array<{ name: string; description?: string; stepCount: number; updatedAt?: number }> {
    return Array.from(this.macros.values()).map((m) => ({
      name: m.name,
      description: m.description,
      stepCount: m.steps.length,
      updatedAt: m.updatedAt,
    }));
  }

  delete(name: string): boolean {
    const existed = this.macros.delete(name);
    const file = path.join(this.dir, `${name}.json`);
    if (fs.existsSync(file)) {
      fs.unlinkSync(file);
    }
    return existed;
  }

  saveFromHistory(name: string, options: { description?: string; lastN?: number; persist?: boolean } = {}): SavedMacro {
    const slice = options.lastN ? this.history.slice(-options.lastN) : this.history;
    const steps = slice.map((h) => h.step).filter((s): s is MacroStep => Boolean(s));
    if (steps.length === 0) {
      throw new FlashError('MACRO_ERROR', 'No replayable actions in history yet');
    }
    return this.save(
      {
        name,
        description: options.description ?? `Recorded from ${steps.length} history step(s)`,
        steps,
      },
      options.persist ?? true,
    );
  }

  private loadFromDisk(): void {
    if (!fs.existsSync(this.dir)) return;
    let files: string[] = [];
    try {
      files = fs.readdirSync(this.dir).filter((f) => f.endsWith('.json'));
    } catch {
      return;
    }
    for (const file of files) {
      try {
        const raw = JSON.parse(fs.readFileSync(path.join(this.dir, file), 'utf8'));
        const parsed = SavedMacroSchema.safeParse(raw);
        if (parsed.success) this.macros.set(parsed.data.name, parsed.data);
      } catch {
        // skip invalid macro file
      }
    }
  }
}
