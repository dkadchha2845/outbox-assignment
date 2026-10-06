/**
 * How the three sources of sending limits combine. See docs/RATE_LIMITING.md,
 * section 3.
 *
 *   system    from the environment: the ceiling on sends per window and the
 *             floor on the gap between sends. Nothing can exceed these.
 *   sender    optional, per mailbox: can only be stricter than the system.
 *   campaign  what the user typed when scheduling: can only be stricter than
 *             the sender.
 *
 * "Stricter" means fewer sends per window, or a longer gap. So the limit is
 * the minimum of what is set, and the gap is the maximum.
 */

export interface SendingLimits {
  /** Most sends from one sender in one window. */
  hourlyLimit: number;
  /** Least time between two sends from one sender, in milliseconds. */
  minDelayMs: number;
}

interface SystemLimits {
  maxPerWindow: number;
  minDelayMs: number;
}

interface SenderOverrides {
  hourlyLimit: number | null;
  minDelayMs: number | null;
}

/** What a sender may do: the system bounds, tightened by the sender's own settings. */
export function senderLimits(system: SystemLimits, sender: SenderOverrides): SendingLimits {
  return {
    hourlyLimit: Math.min(system.maxPerWindow, sender.hourlyLimit ?? system.maxPerWindow),
    minDelayMs: Math.max(system.minDelayMs, sender.minDelayMs ?? system.minDelayMs),
  };
}

/** What one email is held to: its sender's limits, tightened by its campaign's. */
export function emailLimits(
  system: SystemLimits,
  sender: SenderOverrides,
  campaign: { hourlyLimit: number; delayMs: number },
): SendingLimits {
  const ofSender = senderLimits(system, sender);
  return {
    hourlyLimit: Math.min(ofSender.hourlyLimit, campaign.hourlyLimit),
    minDelayMs: Math.max(ofSender.minDelayMs, campaign.delayMs),
  };
}
