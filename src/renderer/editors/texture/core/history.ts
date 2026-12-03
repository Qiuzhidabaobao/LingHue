// Bounded undo/redo stack used by the texture editor. Commands are closures so
// pixel patches and layer metadata can share one mechanism.

export interface HistoryCommand {
  /** Chinese label shown in tooltips / notifications. */
  label: string;
  /** Approximate retained memory, used for the byte budget. */
  bytes: number;
  undo(): void;
  redo(): void;
}

export interface HistoryStateSnapshot {
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
  steps: number;
  bytes: number;
}

const DEFAULT_MAX_STEPS = 80;
const DEFAULT_MAX_BYTES = 192 * 1024 * 1024;

export class HistoryStack {
  private undoStack: HistoryCommand[] = [];
  private redoStack: HistoryCommand[] = [];
  private storedBytes = 0;

  constructor(
    private readonly maxSteps: number = DEFAULT_MAX_STEPS,
    private readonly maxBytes: number = DEFAULT_MAX_BYTES,
  ) {}

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  get bytes(): number {
    return this.storedBytes;
  }

  get steps(): number {
    return this.undoStack.length;
  }

  push(command: HistoryCommand): void {
    this.undoStack.push(command);
    this.storedBytes += Math.max(0, command.bytes);
    for (const dropped of this.redoStack) this.storedBytes -= Math.max(0, dropped.bytes);
    this.redoStack = [];
    this.trim();
  }

  undo(): HistoryCommand | null {
    const command = this.undoStack.pop();
    if (!command) return null;
    command.undo();
    this.storedBytes -= Math.max(0, command.bytes);
    this.redoStack.push(command);
    return command;
  }

  redo(): HistoryCommand | null {
    const command = this.redoStack.pop();
    if (!command) return null;
    command.redo();
    this.storedBytes += Math.max(0, command.bytes);
    this.undoStack.push(command);
    return command;
  }

  clear(): void {
    this.undoStack = [];
    this.redoStack = [];
    this.storedBytes = 0;
  }

  snapshot(): HistoryStateSnapshot {
    return {
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
      undoLabel: this.undoStack.length > 0 ? this.undoStack[this.undoStack.length - 1].label : null,
      redoLabel: this.redoStack.length > 0 ? this.redoStack[this.redoStack.length - 1].label : null,
      steps: this.undoStack.length,
      bytes: this.storedBytes,
    };
  }

  private trim(): void {
    while (
      this.undoStack.length > 1 &&
      (this.undoStack.length > this.maxSteps || this.storedBytes > this.maxBytes)
    ) {
      const dropped = this.undoStack.shift();
      if (dropped) this.storedBytes -= Math.max(0, dropped.bytes);
    }
  }
}
