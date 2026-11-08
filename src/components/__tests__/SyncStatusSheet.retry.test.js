import React from 'react';
import { render, act, fireEvent } from '@testing-library/react-native';
import SyncStatusSheet from '../SyncStatusSheet';
import { ThemeProvider } from '../../theme/ThemeContext';
import { retrySync } from '../../store/syncWorker';
import { schedulePush } from '../../engine/store/replicator';

jest.mock('../../store/syncWorker', () => ({ retrySync: jest.fn() }));
jest.mock('../../engine/store/replicator', () => ({ schedulePush: jest.fn() }));
jest.mock('../../store/syncQueue', () => ({
  syncQueue: { all: jest.fn(() => Promise.resolve([{ id: 'e1' }, { id: 'e2' }])) },
}));

let mockSetupStatus = 'idle';
jest.mock('../../store/tournamentStore', () => ({
  subscribeSyncStatus: (fn) => { fn(mockSetupStatus); return () => {}; },
  subscribeConflicts: () => () => {},
  markConflictsRead: () => Promise.resolve(),
}));

const flush = () => act(() => new Promise((resolve) => setImmediate(resolve)));

const renderSheet = (props) => render(
  <ThemeProvider>
    <SyncStatusSheet visible onClose={() => {}} {...props} />
  </ThemeProvider>,
);

beforeEach(() => {
  jest.clearAllMocks();
  mockSetupStatus = 'idle';
});

test('Retry kicks both machines: the card push and the setup queue', async () => {
  const { getByText } = renderSheet({ status: 'error' });
  await flush();
  fireEvent.press(getByText('Try again'));
  expect(schedulePush).toHaveBeenCalledTimes(1);
  expect(retrySync).toHaveBeenCalledTimes(1);
});

test('the pending count covers the queued setup changes and my unsent card', async () => {
  const { getByText } = renderSheet({ status: 'pending', cardsPending: true });
  await flush();
  expect(getByText('Pending: 3')).toBeTruthy();
});

test('the dot is the worse of the two machines', async () => {
  mockSetupStatus = 'error';
  const { getByText } = renderSheet({ status: 'idle' });
  await flush();
  expect(getByText('Error')).toBeTruthy();
  expect(getByText('Try again')).toBeTruthy();
});

test('cards up to date and an empty setup queue read up to date, with no Retry', async () => {
  const { syncQueue } = require('../../store/syncQueue');
  syncQueue.all.mockResolvedValueOnce([]);
  const { getByText, queryByText } = renderSheet({ status: 'idle' });
  await flush();
  expect(getByText('Up to date')).toBeTruthy();
  expect(getByText('Pending: 0')).toBeTruthy();
  expect(queryByText('Try again')).toBeNull();
});
