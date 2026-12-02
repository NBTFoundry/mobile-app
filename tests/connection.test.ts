// SPDX-License-Identifier: MPL-2.0
import {
  beginHttpRequest, currentHttpActivity, endHttpRequest, resetHttpActivity, setActiveRequestCar,
  setConnection, subscribeConnection,
} from '../src/car/connection';

jest.mock('../modules/car-link', () => ({ CarLink: { addListener: jest.fn() } }));

describe('HTTP request activity', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    resetHttpActivity();
    setConnection({ state: 'none' });
  });

  afterEach(() => {
    resetHttpActivity();
    jest.useRealTimers();
  });

  it('tracks active HTTP requests with 250ms inter-request grace smoothing', () => {
    setConnection({ state: 'connected', ssid: 'BMW', carId: 'car-1' });
    expect(currentHttpActivity()).toEqual({ active: false });

    beginHttpRequest();
    expect(currentHttpActivity()).toEqual({ active: true, carId: 'car-1' });

    // Sequential request starts during the 250ms tail without dropping active to false.
    endHttpRequest();
    jest.advanceTimersByTime(150);
    expect(currentHttpActivity()).toEqual({ active: true, carId: 'car-1' });

    beginHttpRequest();
    jest.advanceTimersByTime(200);
    expect(currentHttpActivity()).toEqual({ active: true, carId: 'car-1' });

    // Overlapping requests wait until all have ended plus 250ms.
    beginHttpRequest();
    endHttpRequest();
    jest.advanceTimersByTime(300);
    expect(currentHttpActivity()).toEqual({ active: true, carId: 'car-1' });

    endHttpRequest();
    jest.advanceTimersByTime(249);
    expect(currentHttpActivity()).toEqual({ active: true, carId: 'car-1' });

    jest.advanceTimersByTime(1);
    expect(currentHttpActivity()).toEqual({ active: false });
  });

  it('attributes HTTP requests via setActiveRequestCar (desk cars) without notifying connection listeners', () => {
    const onConnection = jest.fn();
    const unsub = subscribeConnection(onConnection);

    setActiveRequestCar('desk-car');
    expect(currentHttpActivity()).toEqual({ active: false });

    beginHttpRequest();
    expect(currentHttpActivity()).toEqual({ active: true, carId: 'desk-car' });

    endHttpRequest();
    setActiveRequestCar(undefined);
    expect(currentHttpActivity()).toEqual({ active: true, carId: 'desk-car' });

    jest.advanceTimersByTime(250);
    expect(currentHttpActivity()).toEqual({ active: false });
    expect(onConnection).not.toHaveBeenCalled();
    unsub();
  });
});
