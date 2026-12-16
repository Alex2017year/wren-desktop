// How computer control behaves in voice conversations, where the user talks in short bursts and
// expects each command to act at once. Typed conversations keep the stricter defaults.

/** After the user allows computer control from voice, follow-up voice commands within this long skip the prompt. */
export const VOICE_APPROVAL_MS = 3 * 60 * 1000

/** Pointer drift (points) that counts as the user taking over. */
const TAKEOVER_DISTANCE = 24
/** In voice mode a small nudge of the mouse while talking should not stop Wren; a real grab still does. */
const VOICE_TAKEOVER_DISTANCE = 160

export function voiceApprovalStillValid(o: { voice: boolean; approvedUntil: number; now: number }): boolean {
  return o.voice && o.now < o.approvedUntil
}

export function takeoverDistance(voice: boolean): number {
  return voice ? VOICE_TAKEOVER_DISTANCE : TAKEOVER_DISTANCE
}
