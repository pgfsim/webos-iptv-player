// Fork: the TV's free memory, which the app page may not ask the system for.
// The bundled service reads it and answers the app alone.

export const MEMORY_STATE_METHOD = 'memoryState';

export interface MemoryState {
  availableKb: number;
  totalKb: number;
}

// Reads MemAvailable and MemTotal out of /proc/meminfo text.
export function parseMemInfo(text: string): MemoryState | null {
  var available = /^MemAvailable:\s+(\d+)\s*kB/m.exec(text);
  var total = /^MemTotal:\s+(\d+)\s*kB/m.exec(text);
  if (!available || !total) return null;
  return { availableKb: Number(available[1]), totalKb: Number(total[1]) };
}
