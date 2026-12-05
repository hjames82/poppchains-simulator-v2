// Messages sent from the operator app to the monitor output window.
export const CHANNEL_NAME = 'popp-chains-output';

export type OutputMessage =
  | { type: 'stream-changed' }
  | { type: 'settings'; mirror: boolean; fit: 'contain' | 'cover'; showBrand: boolean }
  | { type: 'countdown'; value: number | null }
  | { type: 'snap'; dataUrl: string; holdMs: number }
  | { type: 'hello' };

// Messages sent back from the output window.
export type OutputReply = { type: 'ready' } | { type: 'closing' };
