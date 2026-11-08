import React, {
  useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore,
} from 'react';
import {
  View, Text, StyleSheet, ScrollView, TextInput, Modal, Alert, ActivityIndicator, useWindowDimensions, Share, Platform,
} from 'react-native';
import Constants from 'expo-constants';
import { Feather } from '@expo/vector-icons';
import { VideoView, useVideoPlayer } from 'expo-video';
import ScreenContainer from '../components/ScreenContainer';
import IconButton from '../components/ui/IconButton';
import PressableScale from '../components/ui/PressableScale';
import BottomSheet from '../components/BottomSheet';
import { PrimaryButton, SecondaryButton } from '../components/ui/Buttons';
import { Overline, Notice } from '../components/swing/swingStyles';
import SwingSummary, { stepName } from '../components/swing/SwingSummary';
import StepStill from '../components/swing/StepStill';
import PlacedBanner from '../components/swing/PlacedBanner';
import SwingCheckRow from '../components/swing/SwingCheckRow';
import SwingFixPeek from '../components/swing/SwingFixPeek';
import SwingFixSheet from '../components/swing/SwingFixSheet';
import SwingProcessing from '../components/swing/SwingProcessing';
import SwingShareSheet from '../components/swing/SwingShareSheet';
import { useSwingTone, focusTone } from '../components/swing/swingTone';
import { useTheme } from '../theme/ThemeContext';
import { hud } from '../theme/tokens';
import {
  subscribeSwings, getSwingsVersion, getSwing, hydrateSwings, renameSwing, readAnalysis, readPose,
  markSwingFailed, deleteSwing, swingVideoUri, readMarks, readProbe, saveMarks, saveAnalysis, hasCustomName,
} from '../store/swingStore';
import { formatDate } from '../i18n/format';
import { normClub } from '../swing/checks';
import { runAnalysis } from '../swing/runAnalysis';
import { nativeBallOf } from '../swing/analyze';
import {
  markTotalOf, poseTimingUnchecked,
} from '../swing/markPass';
import {
  RUN, runTransition, runStopped, needsMarking,
} from '../swing/lifecycle';
import { reanalyzeForClub } from '../swing/reanalyze';
import { shareSwingExport } from '../swing/shareExport';
import { deleteSharedSwing } from '../store/swingShareStore';
import { failureReport } from '../swing/failureReport';
import { apiVersion } from '../swing/native';
import { nativeApi, getStill, ensureStills } from '../swing/frames';
import { poseAtFrame } from '../swing/poseAt';
import { highlightFor, keyLinesAt } from '../swing/highlights';
import { unplacedCheckpoint, CHECK_KEY, frameOfKey } from '../swing/checkpointChecks';
import {
  stepsOf, EXTRAS, stepRows, stepStatuses, pendingSteps, mainSoFar, openingStep, neighbour, defaultRow, clubheadOpen,
} from '../swing/resultsSteps';
import { placeHead } from '../swing/placeHead';
import { askAt, rowNeeds, unlockedBy } from '../swing/rowNeeds';
import { CHECKPOINT_KEYS } from '../swing/phases';
import { drillsForMain, progression } from '../swing/drills';
import { fixesFor, fixCopy, drillForCheck } from '../swing/fixes';
import { SWING_STRINGS } from '../swing/strings';
import { useT } from '../i18n';

const T = SWING_STRINGS.results;

/** The header names the swing: the golfer's own name, else "Driver · 18 oct" (the time is in the rename field). */
export function swingTitle(row) {
  if (!row) return '';
  if (hasCustomName(row)) return row.name;
  return `${SWING_STRINGS.club[normClub(row.club)]} · ${formatDate(new Date(row.createdAt), 'day')}`;
}
const H = SWING_STRINGS.home; // the delete confirm is shared with the swings list
const MAX_NUDGE = 2; // stills exist for the checkpoint frame +-2 (D4)

// --- Sections --------------------------------------------------------------------------------

/** D24: the 60-minute range session (the plan sheet); the main fault's first drill fills the Block slot. */
function PracticePlan({ s, drill }) {
  const P = T.practice;
  return (
    <View testID="results-practice">
      <Text style={s.sheetTitle}>{P.title}</Text>
      {P.blocks.map((b) => (
        <View key={b.key} style={s.practiceRow}>
          <Text style={s.practiceTime} numberOfLines={1}>{b.time}</Text>
          <View style={s.flex}>
            <Text style={s.drillTitle}>{b.name}</Text>
            <Text style={s.drillBody}>{b.body}</Text>
            {b.key === 'block' ? <Text style={s.drillPass}>{drill ? P.drillIn(drill.title) : P.noDrill}</Text> : null}
          </View>
        </View>
      ))}
    </View>
  );
}

function DeleteLink({ s, onPress }) {
  return (
    <PressableScale style={s.deleteLink} onPress={onPress} accessibilityRole="button" accessibilityLabel={T.deleteSwing} testID="results-delete-link">
      <Text style={s.deleteLinkText}>{T.deleteSwing}</Text>
    </PressableScale>
  );
}

function ErrorSlot({ s, error, detail, onSend, onPrimary, primaryLabel, onSecondary, secondaryLabel }) {
  const tone = useSwingTone();
  return (
    <>
      <View style={s.errorSlot} accessibilityRole="alert" accessible accessibilityLabel={SWING_STRINGS.errors[error] ?? SWING_STRINGS.errors.failed}>
        <Feather name="alert-circle" size={26} color={tone.red} />
        <Text style={s.errorTitle}>{T.errorTitle[error] ?? T.errorTitle.failed}</Text>
        <Text style={s.errorBody}>{T.errorBody[error] ?? T.errorBody.failed}</Text>
        {detail?.code || detail?.message ? (
          <Text style={s.errorDetail} selectable numberOfLines={4}>
            {[detail.code, detail.message].filter(Boolean).join(' · ')}
          </Text>
        ) : null}
      </View>
      {detail && onSend ? (
        <PressableScale style={s.sendLink} onPress={onSend} accessibilityRole="button" accessibilityLabel={T.sendDetails}>
          <Feather name="send" size={14} color={tone.red} />
          <Text style={s.sendLinkText}>{T.sendDetails}</Text>
        </PressableScale>
      ) : null}
      <View style={s.btnRow}>
        {onPrimary ? (
          <PrimaryButton style={[s.btn, s.flex]} label={primaryLabel} onPress={onPrimary} accessibilityLabel={primaryLabel} />
        ) : null}
        <SecondaryButton style={[s.btn, s.flex]} label={secondaryLabel} onPress={onSecondary} accessibilityLabel={secondaryLabel} />
      </View>
    </>
  );
}

function Player({ visible, uri, onClose, s }) {
  // The player is created only while the modal is open, so a results screen costs no decoder.
  return (
    <Modal visible={visible} animationType="fade" onRequestClose={onClose} transparent={false}>
      {visible ? <PlayerBody uri={uri} onClose={onClose} s={s} /> : null}
    </Modal>
  );
}
function PlayerBody({ uri, onClose, s }) {
  const player = useVideoPlayer(uri, (p) => { p.loop = true; p.playbackRate = 0.125; p.play(); });
  return (
    <View style={s.playerWrap}>
      <VideoView player={player} style={s.player} contentFit="contain" nativeControls />
      <PressableScale style={s.playerClose} onPress={onClose} accessibilityRole="button" accessibilityLabel={T.close}>
        <Feather name="x" size={22} color="#ffffff" />
      </PressableScale>
    </View>
  );
}

// --- The view (props in, pixels out) ----------------------------------------------------------

/** A row that opens a sheet: icon tile, title, one line under it, chevron. */
function NavRow({
  s, theme, icon, title, sub, onPress, divider = false, testID,
}) {
  const body = (
    <>
      <View style={s.navIcon}><Feather name={icon} size={16} color={theme.accent.primary} /></View>
      <View style={s.flex}>
        <Text style={s.navTitle}>{title}</Text>
        {sub ? <Text style={s.navSub}>{sub}</Text> : null}
      </View>
      {onPress ? <Feather name="chevron-right" size={16} color={theme.text.muted} /> : null}
    </>
  );
  if (!onPress) return <View style={[s.navRow, divider && s.navDivider]} testID={testID}>{body}</View>;
  return (
    <PressableScale style={[s.navRow, divider && s.navDivider]} onPress={onPress} accessibilityRole="button" accessibilityLabel={sub ? `${title}, ${sub}` : title} testID={testID}>
      {body}
    </PressableScale>
  );
}

export function SwingResultsView({
  row, phase, analysis, pose, marks = null, progress, error, errorDetail = null, stillTick = 0, stillFor, placed = null,
  onBack, onCancel, onDelete, onRetry, onSendDetails, onRecord, onEditMarks, onRename, onPlay, onNeedStills, onExport,
  onPlaceHead, onUndoPlace, onSwitchView, onShare,
  // The shared swing page (/s/<token>): the same screen without the owner's tools: no menu, no
  // marking, no view switch, no frame nudge (only the key frames' stills are uploaded).
  readOnly = false, title = null, topSlot = null, bottomSlot = null,
}) {
  const { theme } = useTheme();
  const tone = useSwingTone();
  const s = useMemo(() => makeStyles(theme), [theme]);
  const { width: winW, height: winH } = useWindowDimensions();
  const boxW = Math.min(winW, 480) - 40;
  const ready = phase === 'ready' && analysis;

  const [stepState, setStepState] = useState(null); // null until the golfer moves: the screen is on its opening step
  const [placeState, setPlaceState] = useState(null); // place mode: a tap on the still puts the clubhead there
  const [off, setOff] = useState(0);
  const [selKey, setSelKey] = useState(null);
  const [allDrills, setAllDrills] = useState(false);
  const [approxOpen, setApproxOpen] = useState(false);
  const [showPlaced, setShowPlaced] = useState(true);
  const [sheet, setSheet] = useState(null); // null | 'menu' | 'rename' | 'practise' | 'plan'
  const [fixSheet, setFixSheet] = useState({ list: [], index: 0, open: false });
  const [nameDraft, setNameDraft] = useState('');
  const scroll = useRef(null);

  // Open where the owner picked: the Downswing in place mode when its clubhead is unplaced, else the main fault.
  const opening = useMemo(() => (ready ? openingStep(analysis) : null), [ready, analysis]);
  const step = stepState ?? opening?.step ?? 'address';
  const place = !readOnly && (placeState ?? opening?.place ?? false);

  const checks = useMemo(() => analysis?.checks ?? [], [analysis]);
  const main = analysis?.main ?? null;
  const steps = useMemo(() => stepsOf(analysis), [analysis]); // the view's positions, then Extras
  const faceOn = analysis?.view === 'faceOn';
  const cp = step === EXTRAS ? 'finish' : step; // the frame the step shows
  const rows = useMemo(() => stepRows(checks, step), [checks, step]);
  const selected = rows.find((c) => CHECK_KEY(c) === selKey) ?? (ready ? defaultRow(checks, step, main) : null);
  const statuses = useMemo(() => (ready ? stepStatuses(analysis) : {}), [ready, analysis]);
  const pending = useMemo(() => (ready ? pendingSteps(analysis) : {}), [ready, analysis]);
  const soFar = ready ? mainSoFar(analysis) : false;
  const ask = useMemo(() => (ready && !readOnly ? askAt(analysis, 'shaftDown') : null), [ready, readOnly, analysis]); // what "main fault so far" waits for
  const stepAsk = useMemo(() => (ready && !readOnly && step !== EXTRAS ? askAt(analysis, step) : null), [ready, readOnly, analysis, step]);

  useEffect(() => { setShowPlaced(true); }, [placed]);

  const baseFrame = ready ? frameOfKey(analysis, cp) : 0;
  const frame = baseFrame + off;
  const uri = ready ? stillFor?.(frame) ?? null : null;
  void stillTick;
  useEffect(() => { if (ready && !uri) onNeedStills?.(frame); }, [ready, uri, frame]); // eslint-disable-line react-hooks/exhaustive-deps

  const video = pose?.video ?? null;
  const boxH = video ? Math.min(boxW * (video.height / video.width), winH * 0.6) : boxW * 1.2;
  // the dark frame hugs the picture (a portrait clip is narrower than the screen), centred, so the controls sit on its corners
  const picW = video ? Math.min(boxW, boxH * (video.width / video.height)) : boxW;
  const club = ready && off === 0 ? analysis.clubMarks[cp] : null;
  const placing = place && ready && step !== EXTRAS && clubheadOpen(analysis.clubMarks, cp);
  const proposal = placing && club?.head && club.source !== 'prior' ? club.head : null;
  const ballOn = ready && CHECKPOINT_KEYS.indexOf(cp) <= CHECKPOINT_KEYS.indexOf('impact') && analysis.reference?.ball;
  const ball = ballOn ? [...analysis.reference.ball, nativeBallOf(pose, analysis.view)?.r ?? 0.012] : null;
  const highlight = useMemo(() => (ready && selected && step !== EXTRAS ? highlightFor(selected, {
    analysis, cp, poseAt: (f) => poseAtFrame(pose, f), frameOf: (k) => frameOfKey(analysis, k),
  }) : []), [ready, selected, step, analysis, cp, pose]);
  const keyLines = useMemo(() => (ready ? keyLinesAt(cp, {
    analysis, poseAt: (f) => poseAtFrame(pose, f), frameOf: (k) => frameOfKey(analysis, k),
  }) : null), [ready, cp, analysis, pose]);
  const fixes = useMemo(() => (ready ? fixesFor(analysis) : []), [ready, analysis]);
  const focusOn = !!selected && step !== EXTRAS && (selected.status === 'red' || selected.status === 'yellow');
  const selFix = selected && (selected.status === 'red' || selected.status === 'yellow') ? fixCopy(selected) : null;
  const openFixes = (list, index) => setFixSheet({ list, index, open: true });
  const openFixFor = (check) => {
    const i = fixes.findIndex((f) => CHECK_KEY(f.check) === CHECK_KEY(check));
    if (i >= 0) openFixes(fixes, i);
    else openFixes([{ check, copy: fixCopy(check), drill: drillForCheck(check) }], 0);
  };

  const goTo = useCallback((k, { placing: p = false, row: key = null } = {}) => {
    setStepState(k); setPlaceState(p); setOff(0); setSelKey(key); setShowPlaced(false);
  }, []);
  const startPlace = (k) => goTo(k, { placing: true });
  // a clubhead is placed on the still; the ball only exists at Address, in the canvas
  const onAsk = (a) => (a.kind === 'ball' ? openEdit('address', { active: 'ball' }) : startPlace(a.cp));
  const stepBy = (dir) => { const k = neighbour(step, dir, steps); if (k) goTo(k); };
  const seeOnSwing = (c) => goTo(c.extra ? EXTRAS : c.position, { row: CHECK_KEY(c) });
  const mainStep = main ? main.position ?? EXTRAS : null;
  const groupDrills = ready && main ? drillsForMain(main) : [];
  const shownDrills = allDrills ? groupDrills : groupDrills.slice(0, 1);
  const showPractise = ready && (!main || step === mainStep);
  // every reason the numbers are approximate, as one notice (tap: the full sentences)
  const approxReasons = ready ? [
    analysis.approximate ? { short: T.approxFps, long: T.approxBanner } : null,
    analysis.scale?.approx ? { short: T.approxHeight, long: T.approxHeightBanner } : null,
    poseTimingUnchecked(analysis, marks) ? { short: T.approxBall, long: T.approxBallBanner } : null,
  ].filter(Boolean) : [];
  const openEdit = (k, opts) => onEditMarks?.(k, opts);
  const place_ = async (pt) => {
    const ok = await onPlaceHead?.(cp, pt);
    if (ok) { setStepState(cp); setPlaceState(false); setSelKey(null); } // the same screen, re-read
  };

  // A neutral loader while a stored swing is read: no results chrome until it is ready.
  if (phase === 'loading') {
    return (
      <ScreenContainer style={s.screen} edges={['top', 'bottom']}>
        <View style={s.header}>
          {onBack ? <IconButton icon="chevron-left" accessibilityLabel={T.back} onPress={onBack} /> : <View style={s.headerSpacer} />}
          <View style={s.flex} />
          <View style={s.headerSpacer} />
        </View>
        <View style={s.loader} testID="results-loading" accessibilityRole="progressbar" accessibilityLabel={T.loading}>
          <ActivityIndicator color={theme.accent.primary} />
        </View>
      </ScreenContainer>
    );
  }

  const header = (
    <View style={s.header}>
      {onBack ? <IconButton icon="chevron-left" accessibilityLabel={T.back} onPress={onBack} /> : <View style={s.headerSpacer} />}
      <Text style={s.headerTitle} numberOfLines={1} testID="results-title">{phase === 'processing' ? T.newSwing : title ?? swingTitle(row)}</Text>
      {phase === 'processing' ? (
        <PressableScale style={s.headerAction} onPress={onCancel} accessibilityRole="button" accessibilityLabel={T.cancelAnalysis}>
          <Text style={s.headerActionText}>{T.cancelAnalysis}</Text>
        </PressableScale>
      ) : ready && !readOnly ? (
        <IconButton icon="more-horizontal" accessibilityLabel={T.menu} onPress={() => setSheet('menu')} />
      ) : <View style={s.headerSpacer} />}
    </View>
  );

  return (
    <ScreenContainer style={s.screen} edges={['top', 'bottom']}>
      {header}
      <ScrollView ref={scroll} style={s.scroll} contentContainerStyle={s.content}>
        {topSlot}
        {runStopped(phase) ? (
          <>
            <ErrorSlot
              s={s}
              error={error}
              detail={errorDetail}
              onSend={onSendDetails}
              // The browser imports only: no "Record again" there.
              onPrimary={error === 'cancelled' || error === 'failed' ? onRetry : error === 'update' || Platform.OS === 'web' ? null : onRecord}
              primaryLabel={error === 'cancelled' || error === 'failed' ? T.retry : T.recordAgain}
              onSecondary={onBack}
              secondaryLabel={T.backToSwings}
            />
            <DeleteLink s={s} onPress={onDelete} />
          </>
        ) : null}

        {phase === 'processing' ? (
          <>
            <SwingProcessing progress={progress} />
            <DeleteLink s={s} onPress={onDelete} />
          </>
        ) : null}

        {ready ? (
          <>
            <SwingSummary
              statuses={statuses}
              pending={pending}
              main={main}
              soFar={soFar}
              ask={ask}
              current={step}
              onSelect={(k) => goTo(k)}
              onAsk={onAsk}
              unconfirmed={markTotalOf(analysis.view) - (row?.marked?.count ?? markTotalOf(analysis.view))}
              steps={steps}
            />
            {readOnly ? null : (
            <PressableScale
              style={s.viewRow}
              onPress={onSwitchView}
              accessibilityRole="button"
              accessibilityLabel={`${faceOn ? T.viewFaceOn : T.viewDtl}. ${faceOn ? T.switchToDtl : T.switchToFaceOn}`}
              testID="results-view"
            >
              <Feather name="repeat" size={14} color={theme.text.secondary} />
              <Text style={s.viewText}>{`${faceOn ? T.viewFaceOn : T.viewDtl} · `}</Text>
              <Text style={s.link}>{faceOn ? T.switchToDtl : T.switchToFaceOn}</Text>
            </PressableScale>
            )}
            {approxReasons.length ? (
              <View>
                <Notice
                  text={T.approxShort(approxReasons.map((r) => r.short).join(', '))}
                  onPress={() => setApproxOpen((v) => !v)}
                  accessibilityLabel={approxReasons.map((r) => r.long).join(' ')}
                  testID="results-approx"
                />
                {approxOpen ? approxReasons.map((r) => <Text key={r.short} style={[s.hint, s.hintPad]}>{r.long}</Text>) : null}
              </View>
            ) : null}

            <StepStill
              overlay={{
                width: picW,
                height: boxH,
                video,
                uri,
                pose: poseAtFrame(pose, frame),
                club,
                ball,
                reference: analysis.reference,
                highlight,
                keyLines: off === 0 ? keyLines : (keyLines && { ...keyLines, extra: [] }),
                keyTone: statuses[cp] === 'red' || statuses[cp] === 'yellow' ? focusTone(statuses[cp]) : '#4fae8a',
                focus: focusOn,
                legend: false, // the caption row under the picture carries it
                tone: focusTone(selected?.status),
                label: T.stillA11y(SWING_STRINGS.checkpoint[cp], frame),
              }}
              frameWidth={boxW}
              onPlay={onPlay}
              toast={placed && showPlaced ? (
                <PlacedBanner
                  name={SWING_STRINGS.checkpoint[placed.cp ?? cp]}
                  mainChange={placed.mainAfter && placed.mainAfter !== placed.mainBefore ? SWING_STRINGS.fault[placed.mainAfter] ?? placed.mainAfter : null}
                  failed={!!placed.failed}
                  onUndo={() => { setShowPlaced(false); onUndoPlace?.(); }}
                />
              ) : null}
              placing={placing}
              proposal={proposal}
              stepLabel={SWING_STRINGS.checkpoint[cp]}
              frame={frame}
              onSwipe={stepBy}
              onPlacePoint={place_}
              onConfirmProposal={() => place_(null)}
              onOpenEdit={() => openEdit(cp, { active: 'head' })}
            />
            {/* the badge is gone from the picture; TalkBack still hears where a swipe landed */}
            <View style={s.srOnly} accessible accessibilityLiveRegion="polite" accessibilityLabel={T.posOf(stepName(step), steps.indexOf(step) + 1, steps.length)} testID="position-bar" />
            {placing ? null : (
              <View style={s.caption} testID="results-caption">
                {focusOn ? (
                  <View style={s.legend} testID="overlay-legend">
                    <View style={[s.swatch, { backgroundColor: focusTone(selected?.status) }]} />
                    <Text style={s.legendText}>{SWING_STRINGS.results.fixes.legendYou}</Text>
                    <View style={[s.swatch, s.swatchDash, { borderColor: hud.accent }]} />
                    <Text style={s.legendText}>{SWING_STRINGS.results.fixes.legendTarget}</Text>
                  </View>
                ) : <View />}
                {readOnly ? null : (
                <View style={s.stepper} testID="results-nudge">
                  <IconButton icon="chevron-left" size={18} style={[s.stepBtn, off <= -MAX_NUDGE && s.stepOff]} disabled={off <= -MAX_NUDGE} onPress={() => setOff((o) => Math.max(-MAX_NUDGE, o - 1))} accessibilityLabel={T.prevFrame} />
                  <Text style={s.stepText} accessibilityLabel={T.frameShort(frame)}>{`${frame}${off ? ` (${off > 0 ? '+' : ''}${off})` : ''}`}</Text>
                  <IconButton icon="chevron-right" size={18} style={[s.stepBtn, off >= MAX_NUDGE && s.stepOff]} disabled={off >= MAX_NUDGE} onPress={() => setOff((o) => Math.min(MAX_NUDGE, o + 1))} accessibilityLabel={T.nextFrame} />
                </View>
                )}
              </View>
            )}

            <View style={s.listHead}>
              <Overline style={s.flex}>{T.checksAt(stepName(step))}</Overline>
              {readOnly ? null : (
              <PressableScale style={s.editLink} onPress={() => openEdit(cp)} accessibilityRole="button" accessibilityLabel={T.editMarks} testID="results-edit-marks">
                <Text style={s.link}>{T.editMarks}</Text>
              </PressableScale>
              )}
            </View>
            <View style={s.card} testID="results-rows">
              {rows.map((row0) => {
                // a row waiting for more than one mark says which; its button only when one clubhead is all it lacks
                const needs = readOnly ? [] : rowNeeds(analysis, row0);
                const c = needs.length && !unlockedBy(analysis, row0, needs[0].cp)
                  ? { ...row0, text: T.waitingFor(needs.map((n) => (n.kind === 'ball' ? T.needBall : T.needHead(SWING_STRINGS.checkpoint[n.cp]))).join(', ')) } : row0;
                const isSel = !!selected && CHECK_KEY(selected) === CHECK_KEY(c);
                return (
                  <View key={CHECK_KEY(c)} style={isSel && selFix ? s.selGroup : null}>
                    <SwingCheckRow
                      check={c}
                      step={cp}
                      selected={isSel}
                      expanded={fixCopy(c) ? isSel : undefined}
                      onPress={() => setSelKey(CHECK_KEY(c))}
                      onPlace={startPlace}
                      placeAt={needs.length && unlockedBy(analysis, row0, needs[0].cp) ? unplacedCheckpoint(c, analysis.clubMarks) : null}
                    />
                    {isSel && selFix ? <SwingFixPeek copy={selFix} onOpen={() => openFixFor(selected)} /> : null}
                  </View>
                );
              })}
              {stepAsk?.kind === 'ball' ? (
                <PressableScale style={s.askRow} onPress={() => onAsk(stepAsk)} accessibilityRole="button" accessibilityLabel={`${T.markBall}: ${T.askBall}`} testID="results-ask-ball">
                  <Text style={s.askText}>{T.askBall}</Text>
                  <Text style={s.askBtn}>{`${T.markBall} ›`}</Text>
                </PressableScale>
              ) : null}
              {step === EXTRAS ? <Text style={[s.hint, s.hintPad]}>{T.extrasHint}</Text> : null}
              {pending[step] ? <Text style={[s.hint, s.hintPad]}>{T.readWithout(SWING_STRINGS.checkpoint[step])}</Text> : null}
            </View>

            {showPractise ? (
              <View style={[s.card, s.navCard]} testID="results-practise">
                {groupDrills.length ? (
                  <NavRow
                    s={s}
                    theme={theme}
                    icon="target"
                    title={T.fixes.drill(groupDrills[0].title)}
                    sub={T.passTarget(groupDrills[0].passTarget)}
                    onPress={() => setSheet('practise')}
                    testID="results-practise-drill"
                  />
                ) : !main && !analysis.counts.red && !analysis.counts.yellow ? (
                  <NavRow s={s} theme={theme} icon="check-circle" title={T.fixes.emptyTitle} sub={T.fixes.emptyBody} />
                ) : null}
                <NavRow
                  s={s}
                  theme={theme}
                  icon="clock"
                  title={T.planRow}
                  sub={groupDrills.length ? T.planSub : null}
                  onPress={() => setSheet('plan')}
                  divider={!!groupDrills.length || (!main && !analysis.counts.red && !analysis.counts.yellow)}
                  testID="results-practise-plan"
                />
              </View>
            ) : null}
          </>
        ) : null}
        {bottomSlot}
      </ScrollView>

      {ready ? (
        <SwingFixSheet
          visible={fixSheet.open}
          fixes={fixSheet.list}
          index={fixSheet.index}
          onIndex={(i) => setFixSheet((f) => ({ ...f, index: i }))}
          onClose={() => setFixSheet((f) => ({ ...f, open: false }))}
          onSeeOnSwing={(c) => { setFixSheet((f) => ({ ...f, open: false })); seeOnSwing(c); scroll.current?.scrollTo?.({ y: 0, animated: true }); }}
          stillFor={stillFor}
          onNeedStills={onNeedStills}
          analysis={analysis}
          pose={pose}
          width={Math.min(winW, 480) - 40}
        />
      ) : null}

      <BottomSheet visible={sheet !== null} onClose={() => setSheet(null)} sheetStyle={s.sheet}>
        {sheet === 'practise' ? (
          <ScrollView style={{ maxHeight: winH * 0.8 }} testID="results-practise-sheet">
            <Text style={s.sheetTitle}>{T.practiseTitle}</Text>
            {shownDrills.map((d) => (
              <View key={d.id} style={s.drill}>
                <Text style={s.drillTitle}>{d.title}</Text>
                <Text style={s.drillBody}>{d.instruction}</Text>
                <Text style={s.drillPass}>{T.passTarget(d.passTarget)}</Text>
                <Text style={s.drillProgress}>{progression()}</Text>
              </View>
            ))}
            {groupDrills.length > 1 ? (
              <PressableScale onPress={() => setAllDrills((v) => !v)} accessibilityRole="button" accessibilityLabel={allDrills ? T.lessDrills : T.moreDrills(groupDrills.length - 1)}>
                <Text style={s.linkPad}>{allDrills ? T.lessDrills : T.moreDrills(groupDrills.length - 1)}</Text>
              </PressableScale>
            ) : null}
          </ScrollView>
        ) : sheet === 'plan' ? (
          <ScrollView style={{ maxHeight: winH * 0.8 }}>
            <PracticePlan s={s} drill={groupDrills[0] ?? null} />
          </ScrollView>
        ) : sheet === 'rename' ? (
          <>
            <Text style={s.sheetTitle}>{T.renameTitle}</Text>
            <TextInput
              style={s.input}
              value={nameDraft}
              onChangeText={setNameDraft}
              placeholder={T.renamePlaceholder}
              placeholderTextColor={theme.text.muted}
              accessibilityLabel={T.rename}
              keyboardAppearance={theme.isDark ? 'dark' : 'light'}
              selectionColor={theme.accent.primary}
              maxLength={60}
              autoFocus
            />
            <PrimaryButton
              style={s.btn}
              label={T.save}
              disabled={!nameDraft.trim()}
              onPress={() => { onRename?.(nameDraft); setSheet(null); }}
              accessibilityLabel={T.save}
            />
          </>
        ) : (
          <>
            <PressableScale style={s.menuRow} onPress={() => { setNameDraft(row?.name ?? ''); setSheet('rename'); }} accessibilityRole="button" accessibilityLabel={T.rename}>
              <Feather name="type" size={18} color={theme.text.primary} />
              <Text style={s.menuText}>{T.rename}</Text>
            </PressableScale>
            <PressableScale style={s.menuRow} onPress={() => { setSheet(null); openEdit(cp); }} accessibilityRole="button" accessibilityLabel={T.editMarksMenu(T.editMarks)}>
              <Feather name="edit-2" size={18} color={theme.text.primary} />
              <Text style={s.menuText}>{T.editMarks}</Text>
            </PressableScale>
            {onShare ? (
              <PressableScale style={s.menuRow} onPress={() => { setSheet(null); onShare(); }} accessibilityRole="button" accessibilityLabel={SWING_STRINGS.share.menu} testID="results-menu-share">
                <Feather name="link" size={18} color={theme.text.primary} />
                <View style={s.flex}>
                  <Text style={s.menuText}>{SWING_STRINGS.share.menu}</Text>
                  <Text style={s.hint}>{row?.share && row.share.state !== 'uploading' ? SWING_STRINGS.share.menuShared : SWING_STRINGS.share.menuHint}</Text>
                </View>
              </PressableScale>
            ) : null}
            <PressableScale style={s.menuRow} onPress={() => { setSheet(null); onExport?.(); }} accessibilityRole="button" accessibilityLabel={SWING_STRINGS.exportSwing.menu}>
              <Feather name="share" size={18} color={theme.text.primary} />
              <View style={s.flex}>
                <Text style={s.menuText}>{SWING_STRINGS.exportSwing.menu}</Text>
                <Text style={s.hint}>{SWING_STRINGS.exportSwing.hint}</Text>
              </View>
            </PressableScale>
            <PressableScale style={s.menuRow} onPress={() => { setSheet(null); onDelete?.(); }} accessibilityRole="button" accessibilityLabel={T.deleteSwing} testID="results-menu-delete">
              <Feather name="trash-2" size={18} color={tone.red} />
              <Text style={[s.menuText, { color: tone.red }]}>{T.deleteSwing}</Text>
            </PressableScale>
          </>
        )}
      </BottomSheet>
    </ScreenContainer>
  );
}


// --- The screen (store, analysis run, navigation) -----------------------------------------------

export default function SwingResultsScreen({ navigation, route }) {
  useT(); // the swing copy reads the language as it renders: re-render when it changes
  const swingId = route.params?.swingId;
  useSyncExternalStore(subscribeSwings, getSwingsVersion);
  const row = getSwing(swingId);

  const [phase, setPhaseNow] = useState(RUN.LOADING); // swing/lifecycle.js: loading | processing | ready | error | cancelled
  const move = useCallback((event) => setPhaseNow((p) => runTransition(p, event)), []);
  const [data, setData] = useState({ analysis: null, pose: null, marks: null });
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState(null);
  // Why it failed ({ code, message, stage, at }), when the run kept it: shown and sendable.
  const [errorDetail, setErrorDetail] = useState(null);
  const [stillTick, setStillTick] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [placed, setPlaced] = useState(null); // the last head placed here: { cp, mainBefore, mainAfter, prev } | { failed }
  const dataRef = useRef(data);
  dataRef.current = data;
  const alive = useRef(true);
  const cancelled = useRef(false);
  const userCancelled = useRef(false); // Cancel, not leaving: only the golfer's Cancel is stored on the swing
  const started = useRef(false);
  const poseRef = useRef(null);

  const load = useCallback(async () => {
    const analysis = await readAnalysis(swingId);
    if (!analysis) return false;
    if (!poseRef.current) poseRef.current = await readPose(swingId);
    const marks = await readMarks(swingId);
    if (alive.current) setData({ analysis, pose: poseRef.current, marks });
    return true;
  }, [swingId]);

  // D26: Results come after the marking pass, never before. An unfinished pass resumes there.
  const toMarking = useCallback(() => navigation.replace('SwingEditMarks', { swingId, mode: 'pass' }), [navigation, swingId]);

  const start = useCallback(async () => {
    if (started.current) return;
    started.current = true;
    cancelled.current = false;
    userCancelled.current = false;
    setError(null);
    setProgress({ stage: 'reading' });
    move('start');
    const res = await runAnalysis(swingId, {
      onProgress: (p) => { if (alive.current) setProgress(p); },
      isCancelled: () => cancelled.current,
    });
    started.current = false;
    if (res.cancelled) {
      // Leaving the screen (or a delete) is not a cancel: the row stays pending and opens into a new run.
      if (userCancelled.current) await markSwingFailed(swingId, 'cancelled');
      if (alive.current) { setError('cancelled'); move('cancel'); }
    } else if (res.error) {
      if (alive.current) { setError(res.error); setErrorDetail(res.detail ?? null); move('failed'); }
    } else if (alive.current) {
      move('done');
      toMarking(); // the stills and the address / impact seeds are in: the golfer marks next
    }
  }, [swingId, toMarking, move]);

  useEffect(() => {
    alive.current = true;
    const fail = (code, detail = null) => { setError(code); setErrorDetail(detail); move('failed'); };
    (async () => {
      if (!getSwing(swingId)) await hydrateSwings();
      if (!alive.current) return;
      const r = getSwing(swingId);
      if (!r) { fail('failed'); return; }
      if (r.status === 'ready') {
        const marks = r.marked ? undefined : await readMarks(swingId);
        if (!alive.current) return;
        if (needsMarking(r, marks ?? null)) { toMarking(); return; }
        const ok = await load();
        if (!alive.current) return;
        if (ok) move('loaded'); else fail('failed');
      } else if (r.status === 'error') {
        fail(r.error || 'failed', r.errorDetail ?? null);
      } else {
        start();
      }
    })();
    return () => {
      alive.current = false;
      cancelled.current = true;
      // Leaving mid-run stops pass 2 too: a late save must never land after the golfer moved on.
      // The swing is not marked: it stays pending and opens into a new run (the list says it stopped).
      if (started.current) { try { nativeApi()?.cancelAnalysis?.('analysis'); } catch { /* best effort */ } }
    };
  }, [swingId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Coming back from Edit marks: the analysis was recomputed there.
  useEffect(() => navigation.addListener?.('focus', () => {
    setPlaced(null); // whatever Edit marks changed, Undo must not write the pre-trip marks back
    if (phase === RUN.READY && !started.current) { poseRef.current = null; load(); }
  }), [navigation, phase, load]);

  const onNeedStills = useCallback(async (frame) => {
    const got = await ensureStills(swingId, [frame - 2, frame - 1, frame, frame + 1, frame + 2]);
    if (alive.current && Object.values(got).some(Boolean)) setStillTick((t) => t + 1);
  }, [swingId]);

  // Design D: a tap on the still places (or confirms) the clubhead with the canvas's own model, saves the marks
  // and the analysis, and the screen re-reads; Undo writes back what was there.
  const onPlaceHead = useCallback(async (cp, pt) => {
    const cur = dataRef.current;
    try {
      const out = placeHead({
        analysis: cur.analysis, pose: cur.pose, probe: await readProbe(swingId), marks: cur.marks,
      }, cp, pt);
      if (!out) throw new Error('place');
      await saveMarks(swingId, out.marks);
      try {
        await saveAnalysis(swingId, out.analysis);
      } catch (e) {
        // marks.json is the source of truth: never leave it ahead of analysis.json
        if (cur.marks) { try { await saveMarks(swingId, cur.marks); } catch { /* best effort */ } }
        throw e;
      }
      if (!alive.current) return true;
      setData({ analysis: out.analysis, pose: cur.pose, marks: out.marks });
      setPlaced({
        cp,
        mainBefore: cur.analysis.main?.fault ?? null,
        mainAfter: out.analysis.main?.fault ?? null,
        prev: { analysis: cur.analysis, marks: cur.marks },
        written: out.marks,
      });
      return true;
    } catch {
      if (alive.current) setPlaced({ failed: true });
      return false;
    }
  }, [swingId]);
  const onUndoPlace = useCallback(async () => {
    const prev = placed?.prev;
    setPlaced(null);
    if (!prev) return;
    try {
      // only revert what this placement wrote: marks edited since (Edit marks) are the golfer's
      const now = await readMarks(swingId);
      if (JSON.stringify(now) !== JSON.stringify(placed.written)) return;
      if (prev.marks) await saveMarks(swingId, prev.marks);
      try {
        await saveAnalysis(swingId, prev.analysis);
      } catch (e) {
        try { await saveMarks(swingId, placed.written); } catch { /* best effort */ }
        throw e;
      }
      if (alive.current) setData({ analysis: prev.analysis, pose: dataRef.current.pose, marks: prev.marks });
    } catch {
      if (alive.current) setPlaced({ failed: true });
    }
  }, [swingId, placed]);

  const onCancel = () => {
    cancelled.current = true;
    userCancelled.current = true;
    try { nativeApi()?.cancelAnalysis?.('analysis'); } catch { /* best effort */ }
    navigation.goBack();
  };
  const onRetry = () => { started.current = false; setErrorDetail(null); start(); };
  // A plain-text report through the share sheet: the golfer picks where it goes (WhatsApp, mail).
  const onSendDetails = () => {
    const message = failureReport({
      swingId,
      detail: errorDetail,
      apiVersion: apiVersion(),
      appVersion: Constants.expoConfig?.version ?? null,
      source: getSwing(swingId)?.source ?? null,
    });
    Share.share({ message }).catch(() => {});
  };
  // Same confirm as the swings list. A run in flight is stopped (JS and pass 2) before the files go.
  // A shared swing closes its link first; when that fails the swing stays (its link would live on).
  const onDelete = () => {
    const shared = !!getSwing(swingId)?.share?.token;
    Alert.alert(shared ? SWING_STRINGS.share.deleteTitle : H.deleteTitle, shared ? SWING_STRINGS.share.deleteBody : H.deleteBody, [
      { text: H.cancel, style: 'cancel' },
      {
        text: H.delete,
        style: 'destructive',
        onPress: async () => {
          cancelled.current = true;
          try { nativeApi()?.cancelAnalysis?.('analysis'); } catch { /* best effort */ }
          try {
            if (shared) await deleteSharedSwing(swingId); else await deleteSwing(swingId);
          } catch {
            Alert.alert(SWING_STRINGS.share.deleteStopFailed);
            return;
          }
          navigation.goBack();
        },
      },
    ]);
  };
  // "Filmed from behind?" (plan 2026-10-30 F4): the golfer's word wins over the detection. The swing
  // re-runs with the other view's checks; positions that view marks and this one did not send the
  // golfer to the marking pass.
  const onSwitchView = () => {
    const toFaceOn = dataRef.current.analysis?.view !== 'faceOn';
    Alert.alert(toFaceOn ? T.switchTitleFaceOn : T.switchTitleDtl, T.switchBody, [
      { text: H.cancel, style: 'cancel' },
      {
        text: toFaceOn ? T.switchConfirmFaceOn : T.switchConfirmDtl,
        onPress: async () => {
          try {
            const cur = dataRef.current;
            const marks = { ...(cur.marks ?? (await readMarks(swingId)) ?? {}), viewOverride: toFaceOn ? 'faceOn' : 'dtl' };
            const next = reanalyzeForClub({
              pose: cur.pose ?? (await readPose(swingId)), probe: await readProbe(swingId), marks, analysis: cur.analysis,
            }, cur.analysis.club);
            if (next.error) throw new Error(next.error);
            await saveMarks(swingId, marks);
            await saveAnalysis(swingId, next);
            if (!alive.current) return;
            if (needsMarking(getSwing(swingId))) toMarking();
            else setData({ analysis: next, pose: cur.pose, marks });
          } catch {
            Alert.alert(T.switchFailed);
          }
        },
      },
    ]);
  };
  const onExport = async () => {
    try {
      if ((await shareSwingExport(swingId)) === 'unavailable') Alert.alert(SWING_STRINGS.exportSwing.unavailable);
    } catch {
      Alert.alert(SWING_STRINGS.exportSwing.failed);
    }
  };

  return (
    <>
      <SwingResultsView
        stillFor={(f) => getStill(swingId, f)}
        row={row}
        phase={phase}
        analysis={data.analysis}
        pose={data.pose}
        marks={data.marks}
        progress={progress}
        error={error}
        errorDetail={errorDetail}
        stillTick={stillTick}
        placed={placed}
        onPlaceHead={onPlaceHead}
        onUndoPlace={onUndoPlace}
        onBack={() => navigation.goBack()}
        onCancel={onCancel}
        onDelete={onDelete}
        onRetry={onRetry}
        onSendDetails={onSendDetails}
        onRecord={() => navigation.navigate('SwingCapture')}
        onEditMarks={(checkpoint, opts) => { setPlaced(null); navigation.navigate('SwingEditMarks', { swingId, checkpoint, ...opts }); }}
        onRename={(name) => renameSwing(swingId, name)}
        onExport={onExport}
        onPlay={() => setPlaying(true)}
        onNeedStills={onNeedStills}
        onSwitchView={onSwitchView}
        onShare={() => setSharing(true)}
      />
      <SwingShareSheet visible={sharing} onClose={() => setSharing(false)} swingId={swingId} row={row} />
      <PlayerHost visible={playing} uri={swingVideoUri(swingId)} onClose={() => setPlaying(false)} />
    </>
  );
}

export function PlayerHost({ visible, uri, onClose }) {
  const { theme } = useTheme();
  const s = useMemo(() => makeStyles(theme), [theme]);
  return <Player visible={visible} uri={uri} onClose={onClose} s={s} />;
}

const makeStyles = (theme) => StyleSheet.create({
  screen: { ...StyleSheet.absoluteFillObject, backgroundColor: theme.bg.primary },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, paddingTop: 16, paddingBottom: 12, gap: 8 },
  headerTitle: { flex: 1, textAlign: 'center', fontFamily: 'PlusJakartaSans-Bold', fontSize: 17, color: theme.text.primary },
  headerSpacer: { width: 36, height: 36 },
  headerAction: { minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4 },
  headerActionText: { fontFamily: 'PlusJakartaSans-SemiBold', fontSize: 14, color: theme.text.secondary },
  scroll: { flex: 1 },
  content: { paddingHorizontal: 20, paddingBottom: 28, gap: 12 },
  flex: { flex: 1 },

  hint: { fontFamily: 'PlusJakartaSans-Regular', fontSize: 11, color: theme.text.secondary, lineHeight: 16 },
  hintPad: { paddingHorizontal: 8, paddingTop: 6 },

  askRow: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, paddingHorizontal: 8, marginTop: 4, borderRadius: 10, backgroundColor: theme.bg.secondary },
  askText: { flex: 1, fontFamily: 'PlusJakartaSans-SemiBold', fontSize: 12, lineHeight: 17, color: theme.text.primary },
  askBtn: { fontFamily: 'PlusJakartaSans-Bold', fontSize: 12, color: theme.accent.primary },
  selGroup: { backgroundColor: theme.accent.light, borderRadius: 10 }, // the selected row and its fix read as one block
  srOnly: { position: 'absolute', width: 1, height: 1, opacity: 0 },
  caption: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingLeft: 2, marginTop: -4 },
  legend: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  swatch: { width: 16, height: 3, borderRadius: 1.5 },
  swatchDash: { height: 0, borderTopWidth: 2.5, borderStyle: 'dashed', backgroundColor: 'transparent', borderRadius: 0 },
  legendText: { fontFamily: 'PlusJakartaSans-SemiBold', fontSize: 12, color: theme.text.secondary, marginRight: 6 },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  stepBtn: { width: 36, height: 36, borderRadius: 10, backgroundColor: theme.bg.card, borderWidth: StyleSheet.hairlineWidth, borderColor: theme.border.default },
  stepOff: { opacity: 0.4 },
  stepText: { minWidth: 64, textAlign: 'center', fontFamily: 'PlusJakartaSans-Bold', fontSize: 13, color: theme.text.primary, fontVariant: ['tabular-nums'] },
  listHead: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 2, marginBottom: -4 },
  editLink: { minHeight: 36, justifyContent: 'center', paddingLeft: 12 },
  navCard: { padding: 0, gap: 0 },
  navRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 12, paddingVertical: 11, minHeight: 56 },
  navDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.border.subtle },
  navIcon: { width: 32, height: 32, borderRadius: 9, backgroundColor: theme.accent.light, alignItems: 'center', justifyContent: 'center' },
  navTitle: { fontFamily: 'PlusJakartaSans-Bold', fontSize: 13, color: theme.text.primary },
  navSub: { fontFamily: 'PlusJakartaSans-Regular', fontSize: 11, lineHeight: 15, color: theme.text.secondary, marginTop: 1 },

  card: {
    backgroundColor: theme.bg.card, borderRadius: theme.radius.lg, padding: 6, gap: 2,
    borderWidth: StyleSheet.hairlineWidth, borderColor: theme.border.default,
  },
  drill: { paddingVertical: 8, paddingHorizontal: 4, gap: 2 },
  drillTitle: { fontFamily: 'PlusJakartaSans-Bold', fontSize: 14, color: theme.text.primary },
  drillBody: { fontFamily: 'PlusJakartaSans-Regular', fontSize: 13, lineHeight: 18, color: theme.text.secondary },
  drillPass: { fontFamily: 'PlusJakartaSans-SemiBold', fontSize: 11, color: theme.accent.primary },
  drillProgress: { fontFamily: 'PlusJakartaSans-Regular', fontSize: 11, lineHeight: 16, color: theme.text.secondary },
  practiceRow: { flexDirection: 'row', gap: 12, paddingVertical: 8, paddingHorizontal: 4 },
  practiceTime: { width: 80, fontFamily: 'PlusJakartaSans-Bold', fontSize: 12, color: theme.text.secondary, fontVariant: ['tabular-nums'], paddingTop: 2 },
  link: { fontFamily: 'PlusJakartaSans-Bold', fontSize: 13, color: theme.accent.primary },
  linkPad: { fontFamily: 'PlusJakartaSans-Bold', fontSize: 13, color: theme.accent.primary, paddingVertical: 12, paddingHorizontal: 4 },

  btnRow: { flexDirection: 'row', gap: 10 },
  btn: { paddingHorizontal: 16 },

  loader: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  deleteLink: { minHeight: 44, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 },
  deleteLinkText: { fontFamily: 'PlusJakartaSans-SemiBold', fontSize: 13, color: theme.text.secondary },

  errorSlot: { gap: 8, paddingTop: 12, paddingBottom: 8 },
  errorTitle: { fontFamily: 'PlayfairDisplay-Bold', fontSize: 26, lineHeight: 32, color: theme.text.primary },
  errorBody: { fontFamily: 'PlusJakartaSans-Medium', fontSize: 13, lineHeight: 20, color: theme.text.secondary },
  errorDetail: { fontFamily: 'PlusJakartaSans-Medium', fontSize: 11, lineHeight: 16, color: theme.text.muted, textAlign: 'center', marginTop: 4 },
  sendLink: { minHeight: 44, flexDirection: 'row', gap: 6, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 },
  sendLinkText: { fontFamily: 'PlusJakartaSans-SemiBold', fontSize: 13, color: theme.text.primary },

  sheet: { backgroundColor: theme.bg.primary, padding: 20, paddingBottom: 32, borderTopLeftRadius: 24, borderTopRightRadius: 24, gap: 8 },
  sheetTitle: { fontFamily: 'PlayfairDisplay-Bold', fontSize: 20, color: theme.text.primary, marginBottom: 6 },
  menuRow: { minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 4 },
  viewRow: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, paddingHorizontal: 2, marginTop: -6 },
  viewText: { fontFamily: 'PlusJakartaSans-Regular', fontSize: 12, color: theme.text.secondary },
  menuText: { fontFamily: 'PlusJakartaSans-SemiBold', fontSize: 15, color: theme.text.primary },
  input: {
    minHeight: 48, borderRadius: 12, borderWidth: 1.5, borderColor: theme.border.default, backgroundColor: theme.bg.card,
    paddingHorizontal: 14, fontFamily: 'PlusJakartaSans-Bold', fontSize: 16, color: theme.text.primary, marginBottom: 8,
  },

  playerWrap: { flex: 1, backgroundColor: '#000000', justifyContent: 'center' },
  player: { width: '100%', height: '100%' },
  playerClose: { position: 'absolute', top: 48, right: 16, width: 44, height: 44, borderRadius: 22, backgroundColor: 'rgba(0,0,0,0.55)', alignItems: 'center', justifyContent: 'center' },
});
