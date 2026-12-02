// SPDX-License-Identifier: MPL-2.0
import type { InstallNetworkPolicy } from '../../modules/car-install';

/** Network selection order and fallback interface names travel with app updates. */
export const installNetworkPolicy: InstallNetworkPolicy = {
  networkOrder: ['tethered', 'ethernet', 'interface', 'wifi'],
  ethernetInterfacePrefixes: ['eth', 'usb', 'rndis', 'en'],
};
