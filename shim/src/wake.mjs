// Staying reachable: the parts of the wake that must outlast a failure.

const pause = (ms) => new Promise((r) => { const t = setTimeout(r, ms); t.unref?.(); });

/** How long to rest before each retry of a connect; the last one repeats. */
export const CONNECT_RETRIES = [1000, 5000, 15000, 60000];
/** How long to rest before each retry of an inbox read; then the wake goes out without the words. */
export const READ_RETRIES = [1000, 5000];

/**
 * Runs `connect` until it succeeds or `stopped()`. An agent that gives up at its first failure (no network
 * yet, a sign-in renewed a minute later, a display name its last run still holds) is deaf for good.
 */
export async function keepConnecting(connect, { stopped = () => false, failed = () => {}, retries = CONNECT_RETRIES } = {}) {
  for (let tries = 0; !stopped(); tries++) {
    try { return await connect(); }
    catch (e) { failed(e, tries); }
    await pause(retries[Math.min(tries, retries.length - 1)]);
  }
}

/**
 * Hands the inbox to `surface`. The notification alone proves that a Send waits, so a read that keeps failing
 * still wakes the agent, through `unreadable`, to read it with its own tools. Once `stopped()` it touches nothing:
 * reading takes the Sends off the board, and a session that ended can no longer hand them on.
 */
export async function readToWake(read, surface, unreadable, { stopped = () => false, retries = READ_RETRIES } = {}) {
  for (let tries = 0; !stopped(); tries++) {
    try { return surface(await read()); }
    catch (e) {
      if (stopped()) return;
      if (tries >= retries.length) return unreadable(e);
      await pause(retries[tries]);
    }
  }
}
