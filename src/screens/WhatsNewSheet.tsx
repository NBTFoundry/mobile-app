// SPDX-License-Identifier: MPL-2.0
/** "What's new", once after an update that brings something (whatsNew.ts), and again from About. */
import { useEffect, useState } from 'react';
import { acknowledgeCrashNotice, flushOutbox } from '../crash/upload';
import { CRASH_NOTICE_REVISION } from '../crash/policy';
import { currentCatalog } from '../store/catalog';
import { markWhatsNewSeen, usePreferences } from '../store/preferences';
import { Dialog } from '../ui/Dialog';
import { Body } from '../ui/kit';
import { WHATS_NEW_ID, WHATS_NEW_ITEMS, shouldShowWhatsNew } from '../whatsNew';
import { t } from '../i18n';

/** `ready`: preferences, cars and the library are loaded; `usedBefore`: there are cars or packages. */
export function WhatsNewSheet({ ready, usedBefore }: { ready: boolean; usedBefore: boolean }) {
  const { whatsNew, crashNotice, crashReports } = usePreferences();
  const [saveFailed, setSaveFailed] = useState(false);
  const needsNotice = crashReports !== false && (crashNotice ?? 0) < CRASH_NOTICE_REVISION;
  // A new install starts from this list without seeing it.
  useEffect(() => {
    if (ready && whatsNew === undefined && !usedBefore && !needsNotice) void markWhatsNewSeen(WHATS_NEW_ID);
  }, [ready, usedBefore, whatsNew, needsNotice]);
  if (!ready || (!needsNotice && !shouldShowWhatsNew(whatsNew, usedBefore))) return null;
  return (
    <Dialog title={t('whatsNew.title')} onClose={() => {
      void (async () => {
        if (needsNotice && !await acknowledgeCrashNotice()) { setSaveFailed(true); return; }
        await markWhatsNewSeen(WHATS_NEW_ID);
        await flushOutbox(currentCatalog());
      })();
    }} closeLabel={t('whatsNew.ok')}>
      {saveFailed && <Body>{t('error.storage')}</Body>}
      {WHATS_NEW_ITEMS.map(key => <Body key={key}>{`• ${t(key)}`}</Body>)}
    </Dialog>
  );
}
