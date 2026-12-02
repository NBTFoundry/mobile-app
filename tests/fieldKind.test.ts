// SPDX-License-Identifier: MPL-2.0
/** The field each kind of choice gets, from the settings the applications declare. */
import { fieldKind } from '../src/ui/fieldKind';

it('picks a switch, a stepper, segments or the list', () => {
  const kinds = Object.fromEntries(([
    ['on,off', 'switch'], ['off,on', 'switch'],
    ['0,1,2,3,4', 'stepper'], ['80,90,100,110,120', 'stepper'], ['off,25,50,100', 'stepper'], ['off,1,2', 'stepper'],
    ['low,medium,high', 'segments'], ['auto,on,off', 'segments'], ['off,auto,1,2', 'segments'],
    ['wifi-direct,wifi-hotspot,usb', 'segments'], ['80,100', 'segments'], ['auto,mvs,aes,unibios', 'segments'],
    ['1bar,1-5bar,2bar,2-5bar,3bar', 'list'], ['auto,bmw,toyota,mini,rollsroyce', 'list'], ['only', 'list'],
    ['1,off,2', 'segments'],
  ] as const).map(([choices, kind]) => [choices, kind]));
  for (const [choices, kind] of Object.entries(kinds)) expect([choices, fieldKind(choices.split(','))]).toEqual([choices, kind]);
});
