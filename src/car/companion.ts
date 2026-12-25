// SPDX-License-Identifier: MPL-2.0
/** An application's phone page (the manager's docs/companion-bridge.md): opened as an action,
 * then read again every 2 s while shown and tapped, without an activity entry each. */
import { readCompanion, readManagerPage, sendCompanionEvent } from '../protocol/actions';
import type { CompanionPage } from '../protocol/companion';
import { LinkError, type CarSession, type Signer } from '../protocol/session';
import type { CarRecord } from '../store/cars';
import { t } from '../i18n';
import { describeError } from './messages';
import { KeyError } from './nativeLink';
import { act, anyListener, onCarNetwork } from './operations';
import { serialized } from './queue';
import { onHeldLink } from './transport';

export const COMPANION_POLL_MS = 2000;

/** `unsupported`: no page (an application without one, or an older manager). */
export type CompanionResult = { page: CompanionPage } | { unsupported: true } | { problem: string };

/** The listener that answered last, per car and key: polls skip finding it again. */
const listeners = new Map<string, CarSession>();

/** Runs on the listener that answered last; when it is gone (App Manager closed or
 * opened), on whichever answers now. */
async function onListener<T>(car: CarRecord, run: (session: CarSession) => Promise<T>, signer?: Signer): Promise<T> {
  const id = signer?.keyId ?? car.id;
  const last = listeners.get(id);
  if (last) {
    try {
      return await run(last);
    } catch (error) {
      // A locked phone sent nothing: the listener is still there.
      if (!(error instanceof KeyError)) listeners.delete(id);
      if (!(error instanceof LinkError)) throw error;
    }
  }
  const session = await anyListener(car, signer);
  const result = await run(session);
  listeners.set(id, session);
  return result;
}

const read = (car: CarRecord, app: string): Promise<CompanionResult> =>
  onListener(car, async session => {
    const page = await readCompanion(session, app);
    return page ? { page } : { unsupported: true as const };
  });

export function openCompanion(car: CarRecord, app: string): Promise<CompanionResult> {
  listeners.delete(car.id);
  return act<CompanionResult>(car.name, t('companion.title'), t('common.connecting'), async id => {
    try {
      return await onCarNetwork(car, async car => {
        const result = await read(car, app);
        const detail = 'page' in result ? t(result.page.on ? 'companion.shown' : 'companion.notRunning')
          : t('companion.unsupported');
        return { value: result, phase: 'done' as const, detail };
      }, id);
    } catch (error) {
      const problem = describeError(error);
      return { value: { problem }, phase: 'failed' as const, detail: problem };
    }
  }).then(result => result ?? { problem: t('companion.failed') });
}

/** Reads the page again (no activity entry). */
export function refreshCompanion(car: CarRecord, app: string): Promise<CompanionResult> {
  return serialized(() => onCarNetwork(car, car => read(car, app)))
    .catch(error => ({ problem: describeError(error) }));
}

/** Reads the page over the link the app holds now, behind the screens (the Home Assistant
 * forward): never joins the car's network nor keeps it (transport.ts `onHeldLink`); `unheld`
 * without such a link, or when a pairing waits. `locked`: the car answered, but the phone is
 * locked and its key does not sign. */
export function readHeldCompanion(car: CarRecord, app: string,
): Promise<CompanionResult | { unheld: true } | { problem: string; locked: true }> {
  return serialized(async turn => (turn.stillWanted() ? await onHeldLink(car, car => read(car, app)) : undefined)
    ?? { unheld: true as const })
    .catch(error => ({ problem: describeError(error),
      ...(error instanceof KeyError && error.code === 'ERR_KEY_LOCKED' ? { locked: true as const } : {}) }));
}

/** As `readHeldCompanion`, signed with the car's reader key; null when the application has no page,
 * undefined without a link. Throws what the key, the link or the car answered. */
export const readHeldAsReader = (car: CarRecord, app: string, signer: Signer): Promise<CompanionPage | null | undefined> =>
  serialized(turn => (turn.stillWanted()
    ? onHeldLink(car, car => onListener(car, session => readCompanion(session, app), signer)) : Promise.resolve(undefined)));

/** NBT Manager's own page, read as a poll; null from a manager without it. Throws what the
 * link or the car answered. */
export function readManager(car: CarRecord): Promise<CompanionPage | null> {
  return serialized(() => onCarNetwork(car, car => onListener(car, readManagerPage)));
}

/** Sends a tap and throws what the car answered (tapCompanion describes it instead). */
export function sendTap(car: CarRecord, app: string, id: string, value: string): Promise<void> {
  return serialized(() => onCarNetwork(car, car => onListener(car, session => sendCompanionEvent(session, app, id, value))));
}

/** Sends a tap; its problem, or undefined once the car has it. */
export function tapCompanion(car: CarRecord, app: string, id: string, value: string): Promise<string | undefined> {
  return serialized(() => onCarNetwork(car, car => onListener(car, session => sendCompanionEvent(session, app, id, value))))
    .then(() => undefined, error => describeError(error));
}
