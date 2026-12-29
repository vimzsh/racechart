export class RaceError extends Error {
  hint?: string;
  constructor(message: string, hint?: string) {
    super(message);
    this.name = "RaceError";
    this.hint = hint;
  }
}

/** Strip control/C1 chars (OSC sequences etc.) before echoing untrusted data to a terminal. */
export function term(s: string): string {
  return s.replace(/[\u0000-\u001f\u007f-\u009f]/g, "");
}

export function isRaceError(e: unknown): e is RaceError {
  return e instanceof RaceError;
}
