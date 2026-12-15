// SPDX-License-Identifier: MPL-2.0
/** What the installer shows and offers for the head unit's coding for apps (`CodingPanel`). */
import type { Coding, InstallTool } from '../../modules/car-install';

/**
 * Code for apps and Restore coding write the head unit's coding: OFF. On a car (GR Supra,
 * NBTevo_T23235J) the values read back aktiv, were off again after the restart, and BimmerCode
 * found the head unit's coding faulty. Hiding the buttons here stops every phone that takes this
 * update; the installer core refuses the writes too (installer `js/coding.js` `CODING_WRITES`,
 * `core/src/coding.rs` `WRITES`). Turn on together with those, after a car proves a write.
 */
export const CODING_WRITES = false;

/**
 * Coding checked: the owner checked the coding after the note; the core deletes its own backup on
 * the head unit (never the coding, so it runs while coding writes are off) and reads the coding
 * again, so the note goes, for every phone and computer that connects next. Cores before it lack
 * the tool and never send `dismissible`.
 */
export const CODING_CHECKED: InstallTool = 'codingChecked';

/** What the panel offers for a coding read: the status text, the two tools, the check note and
 * whether the core can dismiss it (`dismiss`, Coding checked). */
export function codingView(coding: Coding, writes = CODING_WRITES) {
  const code = writes && coding.codable && !coding.coded;
  const restore = writes && coding.restorable;
  // The installer's backup is on the head unit: Code for apps ran there. Cores before `changed`
  // reported it as `restorable`, which always meant exactly that.
  const changed = coding.changed === true || coding.restorable;
  const dismiss = changed && coding.dismissible === true;
  const status = coding.coded ? 'installer.codingOn' : code ? 'installer.codingOff' : 'installer.codingManual';
  return { status, code, restore, changed, dismiss } as const;
}
