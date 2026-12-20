// SPDX-License-Identifier: MPL-2.0
/** The catalog: every application the phone knows of, in the catalog's order, folded by
 * category once there are many (store/appGroups.ts), under a search field. What the car already
 * runs is marked; the rest has its next step as a button. Greyed until a car is paired. Only
 * the car's head unit's applications (store/appList.ts), none yet for some. */
import { ScrollView, View } from 'react-native';
import type { AppState } from '../App';
import { carPlatform, EVO } from '../protocol/platform';
import { appGroups, catalogOrder, FOLD_OVER, searchApps } from '../store/appGroups';
import { useAppQuery } from '../store/folds';
import { Body, IconTile, Row } from '../ui/kit';
import { t, tn } from '../i18n';
import { AppFolders } from './AppFolders';
import { AppSearch } from './AppSearch';
import { appPage, useAppRows } from './appRows';

export function DiscoverScreen({ state }: { state: AppState }) {
  const { car, catalog } = state;
  const rows = useAppRows(state);
  const { list, catalogRow } = rows;
  // NBT Manager is the car's own: on the Car tab, and on Apps with its update.
  const items = catalogOrder([...list.updates, ...list.onCar, ...list.more].filter(item => item.id !== 'manager'), catalog);
  const [query, setQuery] = useAppQuery('discover');
  const found = query.trim() ? searchApps(items, query, category => t(`category.${category}`)) : undefined;
  const groups = items.length > FOLD_OVER ? appGroups(items, catalog) : undefined;
  return (
    <ScrollView contentContainerStyle={appPage} keyboardShouldPersistTaps="handled" refreshControl={rows.refresh}>
      {rows.header(t('tab.discover'))}
      {items.length ? <AppSearch value={query} onChange={setQuery} /> : null}
      {found ? <View>
        {found.length ? found.map(catalogRow) : <Body muted>{t('apps.searchNone')}</Body>}
      </View> : items.length || list.betaOnly ? <View>
        {groups ? <AppFolders section="discover" groups={groups} row={catalogRow} /> : items.map(catalogRow)}
        {list.betaOnly ? <Row dimmed={!car} icon={<IconTile name="flask" />} title={tn('betas.hidden', list.betaOnly)}
          detail={t('betas.hiddenDetail')} onPress={() => (car ? rows.askBetas() : rows.askSetup())} /> : null}
      </View> : catalog && carPlatform(car) !== EVO ? <Body muted>{t('apps.noneForUnit')}</Body> : null}
      {rows.footer}
      {rows.dialogs}
    </ScrollView>
  );
}
