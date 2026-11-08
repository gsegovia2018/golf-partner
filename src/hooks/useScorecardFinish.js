import { useCallback, useEffect, useRef, useState } from 'react';
import { CommonActions } from '@react-navigation/native';
import { Platform, Alert } from 'react-native';
import { haptic } from '../lib/haptics';
import { isOnline } from '../lib/connectivity';
import { track } from '../lib/telemetry';
import { isRoundComplete, isTournamentFinished } from '../store/tournamentStore';
import { mutate } from '../store/mutate';
import { notifyRoundFinished } from '../store/notificationStore';
import { leagueCardOf } from '../store/leagueSetup';
import { everyoneFinishedAt } from '../store/finishStamp';
import { shouldMarkTournamentFinishedFromScorecard, unscoredHoles, holeRunsLabel } from '../store/scorecardFlow';
import { discrepancies } from '../engine/cards';
import { getRoundState } from '../engine/store/roundState';
import { reconnect } from '../engine/store/replicator';
import { useConfirmSheet } from '../components/league/ConfirmSheet';
import {
  FINISH, finishTransition, isFinishBusy, finishOwnsNavigation, isFinishActive,
} from '../screens/scorecardFinish';

// The scorecard's Finish flow (machine: screens/scorecardFinish.js), invoked
// from the last-hole "Finish" button or the game-level header flag. Asks,
// publishes the hole in hand, holds on disputed holes, writes the finish
// stamps, shows a brief celebration, then routes to the round report.
// Single-round games are explicitly archived so partial rounds count as done.
//
// The phase lives in a ref as well as in state: a second run started from the
// same render (a double tap, the conflicts sheet's primary racing its own
// auto-resume) reads the ref, never the last render's state.
export function useScorecardFinish({
  official, roundIndex, tid, meId, scores, names, playerIds, holeNumbers,
  tournamentRef, currentHoleRef, lastMeIdRef, finishingRef,
  queueDraft, actions, enqueueSave, setTournament, setViewOnly,
  navigation, goBack, tl,
}) {
  const { ask: askFinish, sheet } = useConfirmSheet();
  const [phase, setPhase] = useState(FINISH.IDLE);
  const phaseRef = useRef(FINISH.IDLE);
  const timerRef = useRef(null);
  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);

  const send = useCallback((event) => {
    const next = finishTransition(phaseRef.current, event);
    if (next === phaseRef.current) return false;
    phaseRef.current = next;
    // Mark the finish as owning whatever navigation follows, so the
    // beforeRemove listener (hardware back / swipe-back) steps aside instead
    // of re-publishing and fighting this flow's own navigation.
    finishingRef.current = finishOwnsNavigation(next);
    setPhase(next);
    return true;
  }, [finishingRef]);

  const alertFailure = useCallback((err) => {
    const message = err?.message ?? tl('scorecard.screen.finishFallback');
    if (Platform.OS === 'web') window.alert(message);
    else Alert.alert(tl('scorecard.screen.finishFailed'), message);
  }, [tl]);

  // `resume` re-enters from the conflicts sheet: already confirmed.
  const run = useCallback(async ({ resume = false, confirmed: asked = false } = {}) => {
    const confirmed = resume || asked || official;
    const entry = resume ? { type: 'resume' } : { type: 'start', confirmed };
    if (finishTransition(phaseRef.current, entry) === phaseRef.current) return;
    const t = tournamentRef.current;
    const r = t?.rounds?.[roundIndex];
    if (!t || !r) { goBack(); return; }
    send(entry);

    // Ask before anything is published or stamped, naming the holes still
    // without a score.
    if (!confirmed) {
      const missing = unscoredHoles(r.holes, t.players, scores);
      const ok = await askFinish(missing.length > 0
        ? {
          title: tl('scorecard.screen.finishMissingTitle'),
          message: tl('scorecard.screen.finishMissingBody', { count: missing.length, holes: holeRunsLabel(missing) }),
          confirmLabel: tl('scorecard.screen.finishAnyway'),
          cancelLabel: tl('scorecard.screen.keepPlaying'),
          destructive: true,
        }
        : {
          title: tl('scorecard.screen.finishConfirmTitle'),
          message: tl('scorecard.screen.finishConfirmBody'),
          confirmLabel: tl('scorecard.screen.finishRound'),
          cancelLabel: tl('scorecard.screen.keepPlaying'),
        });
      if (!ok) { send({ type: 'cancel' }); return; }
      send({ type: 'confirm' });
    }

    // Finish publishes the hole the scorer is standing on (R9), then pushes
    // and pulls once so the gate below sees every other phone's card.
    try {
      if (!official) {
        await queueDraft(() => actions.publishHole(currentHoleRef.current));
        if (isOnline()) await reconnect().catch(() => {});
      }
    } catch (err) {
      // A failed local write must not abort the finish silently — surface it
      // exactly like the finalize step's catch below.
      send({ type: 'fail' });
      alertFailure(err);
      return;
    }

    // A round cannot finish while a hole still has two cards disagreeing —
    // every hole must end on one agreed value. Cells only one scorer marked
    // are listed for information and never block (blank rule). The summary
    // sheet resumes the finish once the disputes are settled.
    if (!official && tid) {
      const st = getRoundState(tid, r.id);
      if (discrepancies({ ...st, names }, playerIds, holeNumbers).length > 0) {
        send({ type: 'blocked' });
        return;
      }
    }
    send({ type: 'published' });

    const freshT = tournamentRef.current ?? t;
    // Completion is judged on what this phone shows, not on the setup blob:
    // scores live in the card engine now.
    const liveRound = { ...r, scores };
    const players = freshT.players ?? [];
    const liveTournament = {
      ...freshT,
      rounds: freshT.rounds.map((rr, i) => (i === roundIndex ? liveRound : rr)),
    };
    const roundDone = isRoundComplete(liveRound, players);
    const tournamentDone = isTournamentFinished(liveTournament);
    const shouldMarkFinished = shouldMarkTournamentFinishedFromScorecard({
      tournament: freshT,
      tournamentDone,
    });

    // Finishing closes the scorecard, so the post-round screen must not sit
    // on top of it: reset the stack to Home → destination so Back lands on
    // Home rather than reopening the finished scorecard.
    const goAfterFinish = (name, params) => {
      navigation.dispatch(CommonActions.reset({
        index: 1,
        routes: [{ name: 'Main' }, { name, params }],
      }));
    };
    const goToSummary = () => goAfterFinish('RoundSummary', {
      tournamentId: freshT.id,
      roundId: liveRound.id,
    });

    try {
      // Finish is mine: it ends MY round and leaves the others playing. The
      // round (and a game) only ends once every account player has finished,
      // or every hole is scored; the phone that sees that stamps it below.
      // A scorer who is not on the card finishes for everyone, as before.
      const myFinishAt = new Date().toISOString();
      const casual = !official && freshT.kind !== 'official';
      if (casual && meId && !liveRound.finishedBy?.[meId]) {
        await enqueueSave(async () => {
          const base = tournamentRef.current ?? liveTournament;
          if (!base) return null;
          const updated = await mutate(base, {
            type: 'round.setPlayerFinished',
            roundId: liveRound.id,
            playerIds: [meId],
            finishedAt: myFinishAt,
          });
          tournamentRef.current = updated;
          setTournament(updated);
          setViewOnly(true);
          return updated;
        });
      }
      const withMine = meId ? { ...liveRound, finishedBy: { ...(liveRound.finishedBy ?? {}), [meId]: liveRound.finishedBy?.[meId] ?? myFinishAt } } : liveRound;
      const everyoneDone = !meId || roundDone || everyoneFinishedAt(freshT, withMine) != null;

      // Stamp WHEN this round was finished. The feed orders on it, so it is
      // written once — a later edit by anyone (score fix, note, handicap)
      // must not resurface the round at the top of the feed. Official rounds
      // finish through attestation, not here.
      if (casual && everyoneDone && !liveRound.finishedAt) {
        const roundFinishedAt = new Date().toISOString();
        await enqueueSave(async () => {
          const base = tournamentRef.current ?? liveTournament;
          if (!base) return null;
          const updated = await mutate(base, {
            type: 'round.setFinished',
            roundId: liveRound.id,
            finishedAt: roundFinishedAt,
          });
          tournamentRef.current = updated;
          setTournament(updated);
          return updated;
        });
      }

      if (shouldMarkFinished && everyoneDone && !freshT.finishedAt) {
        const finishedAt = new Date().toISOString();
        await enqueueSave(async () => {
          const base = tournamentRef.current ?? liveTournament;
          if (!base) return null;
          const updated = await mutate(base, {
            type: 'tournament.setFinished',
            finishedAt,
          });
          tournamentRef.current = updated;
          setTournament(updated);
          setViewOnly(true);
          return updated;
        });
      }

      // Notify the finisher's friends that a casual round wrapped up. Official
      // rounds notify server-side on attestation, so skip them here.
      // Best-effort — a failure never blocks finishing the round.
      if (!official && freshT.kind !== 'official') {
        notifyRoundFinished({
          tournamentId: freshT.id,
          roundId: liveRound.id,
          roundIndex,
          tournamentName: freshT.name,
          courseName: liveRound.courseName,
        }).catch(() => {});
      }

      track('round_finished', { tid: freshT.id, round: roundIndex, kind: freshT.kind ?? null, official: !!official });
      haptic('success');
      send({ type: 'written' });
      // Cleared on unmount: a screen that is gone must not navigate.
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        send({ type: 'navigated' });
        // A league round goes on to submit and confirm the card first, even
        // when it is a tournament's last round (R17): the card has a deadline,
        // the tournament summary is still there afterwards.
        const league = !official && leagueCardOf(freshT, lastMeIdRef.current, liveRound.id);
        if (league) {
          goAfterFinish('LeagueValidate', {
            leagueId: league.leagueId,
            cardId: league.cardId,
            tournamentId: freshT.id,
            roundId: liveRound.id,
          });
        } else if (tournamentDone && freshT.kind !== 'game' && !official) {
          const title = tl('scorecard.screen.tournamentDone');
          const message = tl('scorecard.screen.tournamentDoneBody');
          if (Platform.OS === 'web') {
            if (window.confirm(`${title}\n${message}`)) {
              navigation.navigate('Finished');
            } else {
              goToSummary();
            }
          } else {
            Alert.alert(title, message, [
              { text: tl('scorecard.screen.viewSummary'), style: 'cancel', onPress: goToSummary },
              { text: tl('scorecard.screen.finishTournament'), onPress: () => navigation.navigate('Finished') },
            ]);
          }
        } else {
          // Non-official rounds drop the finisher into their personal Report
          // Card for the round just played. collectMyRounds keys rounds as
          // `${tournamentId}:${roundIndex}` — match that here. The tournament-
          // complete / archive branch above keeps using goToSummary unchanged.
          if (!official && freshT.kind !== 'official') {
            goAfterFinish('MyStats', {
              tab: 'reportCard',
              roundKey: `${freshT.id}:${roundIndex}`,
            });
          } else {
            goToSummary();
          }
        }
      }, roundDone ? 1400 : 400);
    } catch (err) {
      // Staying on the screen — the back listener needs to be armed again.
      send({ type: 'fail' });
      alertFailure(err);
    }
  }, [official, roundIndex, tid, meId, scores, names, playerIds, holeNumbers, tournamentRef,
    currentHoleRef, lastMeIdRef, queueDraft, actions, enqueueSave, setTournament, setViewOnly,
    navigation, goBack, tl, askFinish, send, alertFailure]);

  // A press event is not an answer: only `{ confirmed: true }` skips the ask.
  const finish = useCallback((opts) => run({ confirmed: opts?.confirmed === true }), [run]);
  const resume = useCallback(() => run({ resume: true }), [run]);
  const dismissConflicts = useCallback(() => { send({ type: 'dismiss' }); }, [send]);

  return {
    phase,
    busy: isFinishBusy(phase),
    active: isFinishActive(phase),
    conflictsOpen: phase === FINISH.CONFLICTS,
    finish,
    resume,
    dismissConflicts,
    sheet,
  };
}
