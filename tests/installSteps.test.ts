// SPDX-License-Identifier: MPL-2.0
import { carWork, placeAfter, sending, stageOf, startPlace, timelineOf } from '../src/car/installSteps';
import type { Status, StatusState } from '../src/protocol/replies';
import type { InstallPlace } from '../src/store/activity';

const status = (state: StatusState, message = '-'): Status => ({ state, message });
const states = (place: InstallPlace, phase: 'running' | 'done' | 'failed' | 'refused' = 'running') =>
  timelineOf(place, phase).map(s => `${s.step}:${s.state}`).join(' ');
/** The place after each reply in turn, from a package being sent. */
const after = (kind: 'update' | 'new' | 'manager', ...replies: Status[]) =>
  replies.reduce(placeAfter, sending(startPlace(kind)));

describe('what the car does while it installs', () => {
  it('reads the worker\'s fixed messages, and nothing outside installing', () => {
    expect(carWork(status('installing', 'Installing update'))).toBe('unpack-update');
    expect(carWork(status('installing', 'Installing application'))).toBe('unpack-new');
    expect(carWork(status('installing', 'Checking application health'))).toBe('check');
    expect(carWork(status('installing', 'Stopping application'))).toBe('other');
    expect(carWork(status('installing', 'constructor'))).toBe('other');
    expect(carWork(status('waiting', 'Installing update'))).toBeUndefined();
    expect(carWork(status('installed', 'Checking application health'))).toBeUndefined();
  });
});

describe('an install\'s place among the car\'s steps', () => {
  it('has the car\'s steps for an update, a new application and NBT Manager', () => {
    expect(startPlace('update').steps).toEqual(['receive', 'unpack', 'check']);
    expect(startPlace('new').steps).toEqual(['receive', 'unpack']);
    expect(startPlace('manager').steps).toEqual(['receive', 'install']);
  });

  it('starts with every step to come, then Receive while the package is sent and checked', () => {
    expect(states(startPlace('update'))).toBe('receive:pending unpack:pending check:pending');
    expect(states(sending(startPlace('update')))).toBe('receive:active unpack:pending check:pending');
    expect(states(after('update', status('waiting', 'Checking the package'))))
      .toBe('receive:active unpack:pending check:pending');
  });

  it('waits for the driver with Receive done and nothing under way', () => {
    const review = after('update', status('waiting', 'Checking the package'), status('verified', 'Review and confirm on the car'));
    expect(states(review)).toBe('receive:done unpack:pending check:pending');
    expect(stageOf(review)).toBe('confirm');
    // A manager that reviews at once, with no check to wait for.
    expect(after('update', status('waiting', 'Package verified; approve in iDrive'))).toEqual(review);
  });

  it('follows an update through Unpack and Check to the end', () => {
    const replies = [status('verified'), status('installing', 'Installing update')];
    expect(states(after('update', ...replies))).toBe('receive:done unpack:active check:pending');
    expect(stageOf(after('update', ...replies))).toBe('working');
    replies.push(status('installing', 'Checking application health'));
    expect(states(after('update', ...replies))).toBe('receive:done unpack:done check:active');
    replies.push(status('installed', 'Update installed'));
    expect(states(after('update', ...replies))).toBe('receive:done unpack:done check:done');
    expect(stageOf(after('update', ...replies))).toBe('working');
  });

  it('takes a message it does not know as Unpack, and never as a step back', () => {
    expect(states(after('update', status('verified'), status('installing', 'Stopping application'))))
      .toBe('receive:done unpack:active check:pending');
    expect(states(after('update', status('installing', 'Something new'))))
      .toBe('receive:done unpack:active check:pending');
    expect(states(after('update', status('verified'), status('installing', 'Checking application health'),
      status('installing', 'Restoring previous application')))).toBe('receive:done unpack:done check:active');
  });

  it('has no Check for a new application, as the car says what the package is', () => {
    const fresh = after('new', status('verified'), status('installing', 'Installing application'));
    expect(states(fresh)).toBe('receive:done unpack:active');
    expect(states(placeAfter(fresh, status('installed', 'Application installed')))).toBe('receive:done unpack:done');
    // The phone's list of the car's applications was out of date, either way.
    expect(states(after('update', status('verified'), status('installing', 'Installing application'))))
      .toBe('receive:done unpack:active');
    expect(states(after('new', status('verified'), status('installing', 'Installing update'))))
      .toBe('receive:done unpack:active check:pending');
    expect(states(after('new', status('verified'), status('installing', 'Checking application health'))))
      .toBe('receive:done unpack:done check:active');
  });

  it('keeps NBT Manager at Install until the action ends', () => {
    const taken = after('manager', status('verified'), status('installed', 'NBT Manager 0.43.0 starts in a moment'));
    expect(states(taken)).toBe('receive:done install:active');
    expect(stageOf(taken)).toBe('working');
    expect(states(taken, 'done')).toBe('receive:done install:done');
    expect(states(after('manager', status('verified'), status('installing', 'Checking application health'))))
      .toBe('receive:done install:active');
  });

  it('marks the step that was under way when it fails, none at a review left', () => {
    const rejected = after('update', status('waiting', 'Checking the package'), status('failed', 'Package rejected: bad signature'));
    expect(states(rejected, 'failed')).toBe('receive:failed unpack:pending check:pending');
    const check = after('update', status('verified'), status('installing', 'Checking application health'),
      status('failed', 'Update failed; previous application restored'));
    expect(states(check, 'failed')).toBe('receive:done unpack:done check:failed');
    const declined = after('update', status('verified'), status('cancelled', 'Cancelled'));
    expect(states(declined, 'refused')).toBe('receive:done unpack:pending check:pending');
    expect(states(after('update', status('verified'), status('expired', 'No result from the car')), 'refused'))
      .toBe('receive:done unpack:pending check:pending');
    // The car unreachable before anything was sent.
    expect(states(startPlace('new'), 'failed')).toBe('receive:pending unpack:pending');
  });
});
