// SPDX-License-Identifier: MPL-2.0
/** Betas are opt-in: turning them on asks first (More, or the Apps tab's apps only in beta). */
import { chooseBetas } from '../store/preferences';
import { Dialog } from '../ui/Dialog';
import { Body, Button } from '../ui/kit';
import { t } from '../i18n';

export function BetaOptIn({ onClose }: { onClose: () => void }) {
  return (
    <Dialog title={t('betas.askTitle')} onClose={onClose} closeLabel={t('common.cancel')}>
      <Body>{t('betas.askBody')}</Body>
      <Button label={t('betas.show')} onPress={() => void chooseBetas(true).finally(onClose)} />
    </Dialog>
  );
}
