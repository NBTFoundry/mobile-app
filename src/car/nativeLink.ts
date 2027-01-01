// SPDX-License-Identifier: MPL-2.0
/** The protocol's Link and Signer over the native modules. Native errors become fixed codes. */
import { CarLink } from '../../modules/car-link';
import { DeviceKey } from '../../modules/device-key';
import { LinkError, type Link, type LinkRequest, type LinkResponse, type Signer } from '../protocol/session';
import { isUsbTarget } from '../protocol/signing';
import { beginHttpRequest, endHttpRequest } from './connection';

const LINK_CODES = ['not-allowed', 'no-network', 'refused', 'no-route', 'timeout', 'io', 'closed', 'bad-reply',
  'bad-request', 'file', 'join-failed', 'permission', 'cancelled', 'stopped', 'usb-cable', 'usb-unavailable', 'usb-lost',
  'usb-permission', 'usb-unlock', 'usb-busy', 'usb-wrong-car'] as const;

/** Picks the fixed code out of an Expo error; anything unrecognised is `io`. */
export function linkCode(error: unknown): string {
  const text = error instanceof Error ? error.message : '';
  const last = text.trim().split(/\s+/).at(-1) ?? '';
  return (LINK_CODES as readonly string[]).includes(last) ? last : 'io';
}

/** Why a join failed, when the native code knew it (RouteGuard.swift `LinkError`): iOS's own error,
 * or what was missing at the end. Nothing else of a native text is kept. */
export function joinCause(error: unknown): string | undefined {
  const text = error instanceof Error ? error.message : '';
  return /(?:^|\s)(ios-[a-z]{1,16}-\d{1,5}|no-answer|no-address|other-address) join-failed$/.exec(text.trim())?.[1];
}

let progressCounter = 0;

export const nativeLink: Link = {
  async request(r: LinkRequest): Promise<LinkResponse> {
    const progressId = r.onProgress || r.stop ? `p${++progressCounter}` : undefined;
    const unbind = progressId && r.stop ? r.stop.bind(() => {
      CarLink.cancel(progressId);
      if (isUsbTarget(r.host)) CarLink.closeUsb?.();
    }) : undefined;
    const subscription = progressId && r.onProgress
      ? CarLink.addListener('onProgress', e => {
        if (e.id === progressId) r.onProgress!(e.sent, e.total);
      })
      : undefined;
    beginHttpRequest();
    try {
      const response = await CarLink.request({
        host: r.host, method: r.method, route: r.route, headers: r.headers, progressId,
        ...(r.saveAs ? { saveAs: r.saveAs } : {}),
        ...(r.body?.kind === 'text' ? { text: r.body.text } : {}),
        ...(r.body?.kind === 'file' ? { fileUri: r.body.uri, size: r.body.size } : {}),
      });
      return { status: response.status, nonce: response.nonce ?? undefined, body: response.body,
        ...(response.saved ? { saved: response.saved } : {}) };
    } catch (error) {
      throw new LinkError(r.stop?.stopped ? 'stopped' : linkCode(error));
    } finally {
      endHttpRequest();
      subscription?.remove();
      unbind?.();
    }
  },
};

export class KeyError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'KeyError';
  }
}

const KEY_CODES = ['ERR_KEY_LOCKED', 'ERR_KEY_MISSING', 'ERR_KEY_CREATE', 'ERR_KEY_STORE', 'ERR_KEY_TEXT', 'ERR_KEY_ALIAS'];

function keyCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && KEY_CODES.includes(code) ? code : 'ERR_KEY_STORE';
}

export function deviceSigner(alias: string, keyId: string): Signer {
  return {
    keyId,
    async sign(text: string) {
      try {
        return await DeviceKey.sign(alias, text);
      } catch (error) {
        throw new KeyError(keyCode(error));
      }
    },
  };
}

export async function createKey(alias: string) {
  try {
    return await DeviceKey.create(alias);
  } catch (error) {
    throw new KeyError(keyCode(error));
  }
}

export async function removeKey(alias: string) {
  try {
    await DeviceKey.remove(alias);
  } catch {
    // A missing key is already removed.
  }
}
