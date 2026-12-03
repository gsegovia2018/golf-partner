import React, { useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, TouchableOpacity, ScrollView, ActivityIndicator } from 'react-native';
import { Feather } from '@expo/vector-icons';
import ScreenContainer from '../components/ScreenContainer';
import ScreenHeader from '../components/ui/ScreenHeader';
import DateField from '../components/DateField';
import CourseTeePicker from '../components/league/CourseTeePicker';
import { makeOffAppStyles } from '../components/league/offAppStyles';
import { ScorecardTable } from '../components/scorecard/GridView';
import { useTheme } from '../theme/ThemeContext';
import { useAuth } from '../context/AuthContext';
import { useT, tr } from '../i18n';
import { useLeague } from '../hooks/useLeague';
import { scoreCard } from '../store/leagueRules';
import { parseIsoDate } from '../store/leagueDraft';
import { isMedalFormat } from '../store/leagueStandings';
import { monthName } from '../store/leagueView';
import { lastDayOfMonth } from '../lib/calendar';
import {
  courseSnapshot, courseFromSnapshot, courseProblem, UNRATED_TEE_PROBLEM, scoresComplete, applyStrokeText,
  loadDraft, saveDraft, localDateText, timeLabel,
} from '../store/leagueOffApp';

const ME = 'me';
const minIso = (a, b) => (a < b ? a : b);
const inRange = (iso, min, max) => !!iso && iso >= min && iso <= max;

// The days a card's date may take: its month, up to today.
function dateBounds(monthKey) {
  const min = `${monthKey}-01`;
  return { min, max: minIso(localDateText(), lastDayOfMonth(min)) };
}

function findCard(data, cardId) {
  if (!data || !cardId) return null;
  for (const cards of Object.values(data.cardsByMonth ?? {})) {
    const hit = cards.find((c) => c.id === cardId);
    if (hit) return hit;
  }
  return null;
}

// Type the 18 holes of a card played without the app, into the existing
// scorecard grid (Strokes mode, one editable row). With a `cardId` it is the
// card announced earlier; without, the member adds a card nobody announced in
// the app and picks the course here. The draft lives in AsyncStorage per card.
// `month` ('YYYY-MM', no cardId) is a late card for that closed month
// (20261203000000): the date picker stays inside it, and its draft is that
// month's own (never the unannounced card's, so a late date can't leak in).
export default function LeagueAddScoreScreen({ navigation, route }) {
  const { theme } = useTheme();
  const { user } = useAuth();
  const t = useT();
  const s = makeOffAppStyles(theme);
  const leagueId = route?.params?.leagueId;
  const cardId = route?.params?.cardId ?? null;
  const lateMonth = cardId ? null : route?.params?.month ?? null;
  const draftId = cardId ?? (lateMonth ? `late:${lateMonth}` : null);
  const { data, loading, error } = useLeague(navigation, leagueId);

  const [strokes, setStrokes] = useState({});
  const [pick, setPick] = useState({ course: null, tee: null });
  // A late card starts on the last day of its month.
  const [dateText, setDateText] = useState(() => (lateMonth ? lastDayOfMonth(`${lateMonth}-01`) : localDateText()));
  const [problem, setProblem] = useState(null);
  const [draftReady, setDraftReady] = useState(false);
  const dateSeeded = useRef(false);

  const card = findCard(data, cardId);
  const member = data?.members.find((m) => m.userId === user?.id) ?? null;
  const leagueHandicap = card?.leagueHandicap ?? member?.leagueHandicap ?? 0;

  // A card counts for the month it was played: the card's month, the late
  // card's, or this one. An announced card's bounds wait for the card.
  const boundsKnown = !cardId || !!card;
  const { min: dateMin, max: dateMax } = dateBounds(
    (card?.month ? String(card.month) : lateMonth ?? localDateText()).slice(0, 7));

  // Restore the draft once. A day outside the form's month is dropped (an
  // announced card's is checked once the card is known, below).
  useEffect(() => {
    let alive = true;
    loadDraft(leagueId, draftId).then((d) => {
      if (!alive) return;
      if (d?.strokes) setStrokes(d.strokes);
      if (!cardId && d?.pick) setPick(d.pick);
      const bounds = cardId ? null : dateBounds(lateMonth ?? localDateText().slice(0, 7));
      if (d?.dateText && (!bounds || inRange(d.dateText, bounds.min, bounds.max))) {
        setDateText(d.dateText);
        dateSeeded.current = true;
      }
      setDraftReady(true);
    });
    return () => { alive = false; };
  }, [leagueId, cardId, draftId, lateMonth]);

  // An announced card brings its own day, unless the draft already has one
  // inside the bounds; a day outside them goes back to the card's (or the
  // last day allowed).
  useEffect(() => {
    if (!draftReady || !boundsKnown) return;
    const fits = inRange(dateText, dateMin, dateMax);
    const own = card?.playedOn ? String(card.playedOn).slice(0, 10) : null;
    if (fits && (dateSeeded.current || !own)) return;
    dateSeeded.current = true;
    setDateText(inRange(own, dateMin, dateMax) ? own : dateMax);
  }, [draftReady, boundsKnown, card?.playedOn, dateText, dateMin, dateMax]);

  useEffect(() => {
    if (!draftReady) return;
    saveDraft(leagueId, draftId, { strokes, pick: cardId ? null : pick, dateText });
  }, [draftReady, leagueId, cardId, draftId, strokes, pick, dateText]);

  const snapshot = useMemo(() => {
    if (cardId) return card?.course ?? null;
    return pick.course ? courseSnapshot(pick.course, pick.tee) : null;
  }, [cardId, card?.course, pick]);
  const course = useMemo(() => (snapshot ? courseFromSnapshot(snapshot) : null), [snapshot]);

  const playingHandicap = course
    ? scoreCard({ holes: strokes, course, leagueHandicap, tee: course.tee }).playingHandicap
    : 0;
  const playedOn = parseIsoDate(dateText);
  const ready = !!course && !courseProblem(course) && scoresComplete(strokes) && !!playedOn
    && boundsKnown && inRange(playedOn, dateMin, dateMax);

  function next() {
    setProblem(null);
    if (!playedOn) { setProblem(t('league.addScore.pickDate')); return; }
    navigation.navigate('LeagueAddProof', {
      leagueId, cardId, draftId, snapshot, playedOn, strokes, leagueHandicap, format: data?.league?.format,
    });
  }

  const header = (
    <ScreenHeader onBack={() => navigation.goBack()} title={cardId ? t('league.addScore.titleCard') : t('league.addScore.titleNew')} />
  );

  if (cardId && !card) {
    return (
      <ScreenContainer style={s.container} edges={['top', 'bottom']}>
        {header}
        <View style={s.center}>
          {loading ? <ActivityIndicator color={theme.accent.primary} /> : (
            <Text style={s.text}>{error || t('league.addScore.unavailable')}</Text>
          )}
        </View>
      </ScreenContainer>
    );
  }

  const noteText = cardId
    ? t('league.addScore.noteAnnounced', { time: timeLabel(card.announcedAt) })
    : lateMonth ? t('league.late.addNote', { month: monthName(lateMonth) })
      : t('league.addScore.noteUnannounced');

  return (
    <ScreenContainer style={s.container} edges={['top', 'bottom']}>
      {header}
      <ScrollView contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
        <View style={s.note}>
          <Feather name="flag" size={14} color={theme.text.secondary} />
          <Text style={s.noteText}>{noteText}</Text>
        </View>

        {!cardId && <CourseTeePicker navigation={navigation} value={pick} onChange={setPick} />}

        <Text style={s.fieldLabel}>{t('league.addScore.datePlayed')}</Text>
        <DateField
          label={t('league.addScore.datePlayed')}
          value={dateText}
          onChange={setDateText}
          min={dateMin}
          max={dateMax}
        />

        {course && (
          <>
            {/* With the picker on screen, the unrated tee already has its own note. */}
            {!!courseProblem(course) && (cardId || courseProblem(course).key !== UNRATED_TEE_PROBLEM.key)
              && <Text style={s.errorText}>{tr(courseProblem(course))}</Text>}
            <ScorecardTable
              round={{
                holes: course.holes,
                courseName: course.name,
                scoringMode: 'stableford',
                playerHandicaps: { [ME]: playingHandicap },
              }}
              players={[{ id: ME, name: t('league.addScore.you'), handicap: playingHandicap }]}
              scores={{ [ME]: strokes }}
              onSetScore={(_playerId, holeNumber, text) => setStrokes((prev) => applyStrokeText(prev, holeNumber, text))}
              editable={() => true}
              mode="stableford"
              strokesOnly={isMedalFormat(data?.league?.format)}
              meId={ME}
            />
          </>
        )}

        {!!problem && <Text style={s.errorText}>{problem}</Text>}
        <TouchableOpacity
          style={[s.primaryBtn, !ready && s.primaryBtnOff]}
          onPress={next}
          disabled={!ready}
          activeOpacity={0.8}
          accessibilityRole="button"
          accessibilityState={{ disabled: !ready }}
        >
          <Text style={s.primaryText}>{t('league.addScore.next')}</Text>
        </TouchableOpacity>
        {!ready && !!course && (
          <Text style={[s.hint, { textAlign: 'center', marginTop: 8 }]}>
            {t('league.addScore.wholeHint')}
          </Text>
        )}
      </ScrollView>
    </ScreenContainer>
  );
}
