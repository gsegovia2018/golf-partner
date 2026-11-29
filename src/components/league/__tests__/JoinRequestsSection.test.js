import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import { ThemeProvider } from '../../../theme/ThemeContext';
import JoinRequestsSection from '../JoinRequestsSection';

const wrap = (ui) => <ThemeProvider>{ui}</ThemeProvider>;
const NEW = {
  id: 'R2', kind: 'new', status: 'pending', userId: 'u7', name: 'Carlos Méndez', proposedHandicap: 18.4,
  inviteeId: null, spotName: null, spotHandicap: null, holder: null,
};
const LABEL = 'Proposed handicap, Carlos Méndez';

describe('JoinRequestsSection', () => {
  test('a new proposal from the player resets the field', () => {
    const onDecide = jest.fn();
    const utils = render(wrap(<JoinRequestsSection requests={[NEW]} handicapCap={30} onDecide={onDecide} />));
    fireEvent.changeText(utils.getByLabelText(LABEL), '25');
    expect(utils.getByLabelText(LABEL).props.value).toBe('25');
    utils.rerender(wrap(<JoinRequestsSection requests={[{ ...NEW, proposedHandicap: 20.1 }]} handicapCap={30} onDecide={onDecide} />));
    expect(utils.getByLabelText(LABEL).props.value).toBe('20.1');
  });

  test('Approve waits for a valid handicap; a reclaim needs none', () => {
    const onDecide = jest.fn();
    const reclaim = {
      ...NEW, id: 'R1', kind: 'reclaim', name: 'Pablo', proposedHandicap: null, spotName: 'Pablo', spotHandicap: 18,
      holder: { userId: 'u8', name: 'Pablo', cards: 1, isGuest: false, handicap: 14.2 },
    };
    const utils = render(wrap(
      <JoinRequestsSection requests={[{ ...NEW, proposedHandicap: null }, reclaim]} handicapCap={30} onDecide={onDecide} />,
    ));
    expect(utils.getByText('Enter a handicap')).toBeTruthy();
    const [approveNew, approveReclaim] = utils.getAllByText('Approve');
    fireEvent.press(approveNew);
    expect(onDecide).not.toHaveBeenCalled();
    fireEvent.press(approveReclaim);
    expect(onDecide).toHaveBeenCalledWith(reclaim, true, null);
  });
});

describe('JoinRequestsSection in Spanish', () => {
  const { setLanguagePref } = require('../../../i18n');
  afterEach(() => setLanguagePref('en'));

  test('the proposal shows with a decimal comma and either separator is read', async () => {
    await setLanguagePref('es');
    const onDecide = jest.fn();
    const utils = render(wrap(<JoinRequestsSection requests={[NEW]} handicapCap={30} onDecide={onDecide} />));
    const field = utils.getByLabelText('Hándicap propuesto, Carlos Méndez');
    expect(field.props.value).toBe('18,4');
    fireEvent.press(utils.getByText('Aprobar'));
    expect(onDecide).toHaveBeenLastCalledWith(NEW, true, 18.4);
    fireEvent.changeText(field, '21.5');
    fireEvent.press(utils.getByText('Aprobar'));
    expect(onDecide).toHaveBeenLastCalledWith(NEW, true, 21.5);
    fireEvent.changeText(field, '');
    expect(utils.getByText('Escribe un hándicap')).toBeTruthy();
  });
});
