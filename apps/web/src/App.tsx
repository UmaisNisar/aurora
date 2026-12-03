import { alertThreshold, LONG_DRIVE_RISK } from '@aurora/core';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AppState, LatLon } from '@aurora/core';
import { Icon, ICON_PREFS, MapButtons, ModeBanner, RoundButton, StatusPill, type LayerToggles } from './chrome/Chrome.tsx';
import { AccessCard, ChanceNotes, ExplainList, NumbersRow, shareText, SourcesList, TimesRows, VerdictHeader } from './components/Briefing.tsx';
import { CollapsedMessage, CollapsedSkeleton, CollapsedSummary, SiteSummary } from './components/CollapsedSummary.tsx';
import { DestinationList, type DestinationSort } from './components/DestinationList.tsx';
import { InstallCard } from './components/InstallCard.tsx';
import { NearbyStops, StopCard } from './components/Stops.tsx';
import { boxAround, CANDIDATE_MIN_ZOOM, STOP_RADIUS_KM, tilesInView, type Bounds } from './candidates/candidates.ts';
import { useCandidateIndex, useCatalogNames, useTiles } from './candidates/useCandidates.ts';
import { SourcePicker } from './components/SourcePicker.tsx';
import { TimelineStrip } from './components/TimelineStrip.tsx';
import './components/components.css';
import { useAppData } from './data/useAppData.ts';
import { Expedition } from './expedition/Expedition.tsx';
import { chanceDisplay } from './lib/chance.ts';
import { formatDuration, formatTime } from './lib/format.ts';
import { DRIVE_UNAVAILABLE, driveInUse, useDriveTimes } from './live/driveTimes.ts';
import { liveLine } from './live/status.ts';
import { ACCESS_TAG, ACCESS_TAG_SHORT, APP_STATE_META, REC_STATE_META, type ShellState } from './lib/states.ts';
import { ConfirmStart } from './components/ConfirmStart.tsx';
import { straightLineRadiusKm } from './map/geo.ts';
import { MapView, type MapHandle, type MapMood, type MapSite } from './map/MapView.tsx';
import { PrefsSheet } from './prefs/PrefsSheet.tsx';
import { loadPrefs, roundOrigin, savePrefs, toTripPrefs, type PrefsState } from './prefs/prefs.ts';
import { loadAlerts, resync, saveAlerts, uploadReports, type AlertSettings } from './alerts/alerts.ts';
import type { Threshold } from './alerts/AlertsSettings.tsx';
import { NextOpenAsk } from './expedition/OutcomeForm.tsx';
import { answersOf, loadOutcomes, loadPending, saveOutcome, savePending, type Answers } from './expedition/outcomes.ts';
import { BottomSheet } from './sheet/BottomSheet.tsx';
import type { Detent } from './sheet/detents.ts';

const MOOD: Record<AppState, MapMood> = { quiet: 'calm', monitoring: 'normal', developing: 'normal', opportunity: 'normal', stale: 'grey', 'cant-tell': 'grey' };

export function App() {
  const [prefs, setPrefs] = useState<PrefsState>(loadPrefs);
  // Road drive times (opt-in): only an answer for the current cell reaches the engine.
  const drive = useDriveTimes(prefs.origin, prefs.roadDriveTimes);
  const { data, sources } = useAppData(prefs, drive.status === 'ready' ? drive.times : null);
  const driveNote = drive.status === 'unavailable' ? DRIVE_UNAVAILABLE : drive.status === 'ready' ? driveInUse(drive.times) : drive.status === 'loading' ? 'Getting road drive times…' : '';
  const [detent, setDetent] = useState<Detent>('collapsed');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [sort, setSort] = useState<DestinationSort>('best');
  const [layers, setLayers] = useState<LayerToggles>({ driveRing: true });
  const [prefsOpen, setPrefsOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  const [sheetPx, setSheetPx] = useState(186);
  const [expeditionId, setExpeditionId] = useState<string | null>(null);
  const [shareStatus, setShareStatus] = useState('');
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const mapRef = useRef<MapHandle>(null);
  const tz = prefs.timeZone;
  const [alerts, setAlerts] = useState<AlertSettings>(loadAlerts);
  const updateAlerts = (a: AlertSettings) => {
    setAlerts(a);
    saveAlerts(a);
  };
  // Asked on the next open after a live expedition, once its arrival time has passed (methodology §12.1).
  const [ask, setAsk] = useState(() => {
    const p = loadPending();
    return p && Date.parse(p.arrivalAt) <= Date.now() ? p : null;
  });
  // Candidate stops: tiles in view at zoom >= 9 for the map, tiles around the selected site for its briefing.
  const [view, setView] = useState<{ zoom: number; bounds: Bounds } | null>(null);
  const [stopId, setStopId] = useState<string | null>(null);
  const stopIndex = useCandidateIndex();
  const idx = stopIndex.status === 'ready' ? stopIndex.index : null;
  const mapFiles = useMemo(() => (idx && view && view.zoom >= CANDIDATE_MIN_ZOOM ? tilesInView(idx, view.bounds) : []), [idx, view]);
  const mapStops = useTiles(mapFiles);
  const stop = stopId ? mapStops.candidates.find((c) => c.id === stopId) ?? null : null;
  const catalogNames = useCatalogNames(stop !== null);

  // The start point is rounded to ~1 km before it is kept anywhere (PRODUCT_SPEC sections 4.1, 7).
  const updatePrefs = (p: PrefsState) => {
    const q = { ...p, origin: p.origin && roundOrigin(p.origin) };
    setPrefs(q);
    savePrefs(q);
  };
  const onDetentChange = useCallback((d: Detent) => {
    setDetent(d);
    if (d === 'collapsed') setSelectedId(null); // dragging down clears the selection and restores the camera
  }, []);
  // A marker or list tap opens the briefing at Half, so the map stays visible; Full shows everything.
  const selectSite = useCallback((id: string) => {
    setStopId(null);
    setSelectedId(id);
    setDetent((d) => (d === 'full' ? 'full' : 'half'));
  }, []);
  const chooseSource = (key: string) => {
    setSelectedId(null);
    setExpeditionId(null);
    sources.select(key);
  };

  const ready = data.status === 'ready' ? data : null;
  const bundle = ready?.bundle ?? (data.status === 'no-data' ? data.bundle : null);
  const refIso = ready?.result.referenceNow ?? bundle?.referenceNow ?? new Date().toISOString();
  const sitesById = useMemo(() => new Map(bundle?.sites.map((s) => [s.id, s]) ?? []), [bundle]);
  const siteName = useCallback((id: string) => sitesById.get(id)?.name ?? id, [sitesById]);
  const accessTag = useCallback((id: string) => {
    const st = sitesById.get(id)?.access.status;
    return (st && ACCESS_TAG[st]) ?? null;
  }, [sitesById]);
  const shell: ShellState = data.status === 'ready' ? data.result.appState : data.status;
  const appState = ready?.result.appState ?? null;

  const mapSites = useMemo<MapSite[]>(() => {
    if (!ready) return [];
    const labelBest = ready.result.appState === 'developing' || ready.result.appState === 'opportunity';
    const inRange = ready.result.ranked.flatMap((ev): MapSite[] => {
      const s = sitesById.get(ev.siteId);
      if (!s) return [];
      const c = chanceDisplay(ev.p, ev.pLow, ev.pHigh);
      const win = ev.window ? `window ${formatTime(ev.window.start, tz)} to ${formatTime(ev.window.end, tz)}` : 'no viewing window';
      const tag = ACCESS_TAG[s.access.status];
      return [{
        id: s.id, name: s.name, lat: s.lat, lon: s.lon, state: ev.state,
        spoken: `${s.name}, ${REC_STATE_META[ev.state].label}${tag ? `, ${tag}` : ''}, ${c.spoken}, ${win}`,
        // Full chance with its range, never a bare number (three short lines fit the map).
        label: labelBest && ev.siteId === ready.result.best?.siteId
          ? `${s.name}\n${c.point} (${c.range ?? 'no estimate'})\n${c.kind === 'wide' ? 'very uncertain · ' : ''}Experimental${tag ? `\n${tag}` : ''}`
          : null,
        flag: ACCESS_TAG_SHORT[s.access.status] ?? null,
      }];
    });
    const out = ready.result.outOfRange.flatMap((o): MapSite[] => {
      const s = sitesById.get(o.siteId);
      return s ? [{ id: s.id, name: s.name, lat: s.lat, lon: s.lon, state: 'not-worth', spoken: '', label: null, outOfRange: true }] : [];
    });
    return [...inRange, ...out];
  }, [ready, sitesById, tz]);

  // The accent follows the app state (UX_DESIGN section 4).
  useEffect(() => {
    document.documentElement.dataset.mood = shell;
  }, [shell]);

  const shareTimer = useRef<number | undefined>(undefined);
  const flash = (msg: string) => {
    setShareStatus(msg);
    window.clearTimeout(shareTimer.current);
    shareTimer.current = window.setTimeout(() => setShareStatus(''), 2500);
  };

  const mode = bundle?.mode ?? null;
  // Recorded/replay: the app's "now" is the bundle's reference time, so the pill shows that time as
  // now, and the data age is measured against it (not against the device clock).
  const pillDetail = bundle && mode !== 'live' ? `Now: ${formatTime(bundle.referenceNow, tz)} ${new Date(bundle.referenceNow).toLocaleDateString('en-US', { timeZone: tz, month: 'short', day: 'numeric', year: 'numeric' })}` : undefined;
  // Live: when the newest input was fetched. The pill keeps its fixed size; the text truncates.
  const live = sources.live.status === 'ready' && mode === 'live' ? sources.live : null;
  const liveDetail = live ? liveLine(live.notUpdating, navigator.onLine !== false, live.dataFrom ? formatTime(live.dataFrom, tz, 0, new Date(live.engineNowMs).toISOString()) : 'unknown time') : undefined;
  const selected = ready?.result.ranked.find((r) => r.siteId === selectedId) ?? null;
  const selectedSite = selected ? sitesById.get(selected.siteId) : undefined;
  const siteFiles = useMemo(() => (idx && selectedSite ? tilesInView(idx, boxAround(selectedSite.lat, selectedSite.lon, STOP_RADIUS_KM)) : []), [idx, selectedSite]);
  const siteStops = useTiles(siteFiles);
  const topInset = 112 + (mode && mode !== 'live' ? 40 : 0);
  // The alert threshold comes from the live catalog only, recomputed on every open (and when the prefs change).
  const liveSites = sources.live.status === 'ready' ? sources.live.bundle.sites : null;
  const threshold = useMemo<Threshold>(() => {
    if (!prefs.origin) return { reason: 'Set a start point first: the threshold depends on which sites are within your drive.' };
    if (!liveSites) return { reason: "Waiting for live data from Aurora's server to work out your threshold." };
    const th = alertThreshold(liveSites, prefs.origin, prefs.maxDriveMin);
    return th ? { kp: th.kp, siteName: liveSites.find((s) => s.id === th.siteId)?.name ?? th.siteId } : { reason: 'No forecast site within your maximum drive.' };
  }, [liveSites, prefs.origin, prefs.maxDriveMin]);
  const thresholdKp = 'kp' in threshold ? threshold.kp : null;
  const synced = useRef(false);
  useEffect(() => {
    if (synced.current || thresholdKp === null) return;
    synced.current = true; // once per app open: the subscription and a fresh threshold
    // One after the other, so an evicted device is registered again only once; the upload reads what resync saved.
    void (async () => {
      await resync(alerts, updateAlerts, thresholdKp, tz).catch(() => undefined);
      await uploadReports(loadAlerts(), updateAlerts).catch(() => undefined);
    })();
  }, [thresholdKp, alerts, tz]);
  const answerAsk = (a: Answers) => {
    if (!ask) return '';
    const at = new Date().toISOString();
    const ok = saveOutcome({
      id: `${ask.tripId}|next-open`, tripId: ask.tripId, siteId: ask.siteId, bundleId: ask.bundleId, mode: 'live', at, night: ask.night,
      ...a, asked: 'next-open', methodVersion: ask.methodVersion, stateShown: ask.stateShown, pShown: ask.pShown, uploaded: false,
    });
    savePending(null);
    void uploadReports(alerts, updateAlerts).catch(() => undefined);
    return ok ? 'Saved. Thank you.' : "Couldn't save: storage is blocked on this device.";
  };
  const trip = useMemo(() => toTripPrefs(prefs), [prefs]);
  const expedition = ready && expeditionId ? ready.result.ranked.find((r) => r.siteId === expeditionId) ?? null : null;
  const expeditionSite = expedition ? sitesById.get(expedition.siteId) : undefined;

  let header;
  let body;
  if (ready) {
    header = selected ? (
      <SiteSummary evaluation={selected} name={siteName(selected.siteId)} timeZone={tz} refIso={refIso} />
    ) : (
      <CollapsedSummary result={ready.result} siteName={siteName} timeZone={tz} />
    );
    const site = selected ? sitesById.get(selected.siteId) : undefined;
    const share = async () => {
      if (!selected) return;
      const text = shareText(selected, siteName(selected.siteId), ready.bundle.label, tz, refIso);
      try {
        if (typeof navigator.share === 'function') {
          await navigator.share({ title: 'Aurora', text });
          return;
        }
        await navigator.clipboard.writeText(text);
        flash('Copied');
      } catch (err) {
        if (!(err instanceof DOMException && err.name === 'AbortError')) flash("Couldn't share");
      }
    };
    body = selected ? (
      <article aria-label={`Trip briefing: ${siteName(selected.siteId)}`}>
        <VerdictHeader
          evaluation={selected}
          name={siteName(selected.siteId)}
          onBack={() => setSelectedId(null)}
          accessTag={accessTag(selected.siteId)}
          routeTo={site}
          onStart={() => {
            // A site posted as closed at night needs an explicit confirmation that quotes the rule.
            if (site?.access.status === 'posted-hours-closed-at-night') setConfirmId(selected.siteId);
            else setExpeditionId(selected.siteId);
          }}
          onShare={() => void share()}
          shareStatus={shareStatus}
        />
        <NumbersRow evaluation={selected} />
        <ChanceNotes evaluation={selected} />
        <TimesRows evaluation={selected} timeZone={tz} refIso={refIso} />
        <TimelineStrip key={selected.siteId} evaluation={selected} timeZone={tz} />
        <ExplainList title="Why this destination?" items={selected.why} provenance={ready.bundle.provenance} emptyText="No reasons were produced." />
        <ExplainList title="What could go wrong" items={selected.risks.filter((r) => r.text !== LONG_DRIVE_RISK)} provenance={ready.bundle.provenance} emptyText="No specific risks were flagged." />
        {site && <AccessCard access={site.access} referenceNow={refIso} timeZone={tz} bortleEst={site.bortleEst} />}
        <NearbyStops
          key={`stops-${selected.siteId}`}
          siteId={selected.siteId}
          candidates={siteStops.candidates}
          pending={siteStops.pending || stopIndex.status === 'loading'}
          failed={siteStops.failed || stopIndex.status === 'error'}
        />
        <SourcesList provenance={ready.bundle.provenance} freshness={selected.freshness} disclosure={ready.bundle.disclosure} methodVersion={selected.methodVersion} timeZone={tz} />
      </article>
    ) : (
      <DestinationList rows={ready.result.ranked} siteName={siteName} accessTag={accessTag} timeZone={tz} refIso={refIso} sort={sort} onSortChange={setSort} selectedId={selectedId} onSelect={selectSite} />
    );
  } else if (data.status === 'loading') {
    header = <CollapsedSkeleton />;
    body = <div className="sheet-empty" aria-busy="true" />;
  } else {
    const error = data.status === 'error';
    header = (
      <CollapsedMessage
        eyebrow={error ? 'Data error' : 'Start point needed'}
        color={APP_STATE_META[error ? 'error' : 'no-data'].color}
        title={error ? "Couldn't load forecast data" : 'Where are you starting from?'}
        body={error ? data.message : 'Set your start point in Preferences. It stays on this device.'}
      />
    );
    body = (
      <div className="sheet-empty">
        <strong>{error ? 'Nothing to show' : 'No destinations yet'}</strong>
        <span>{error ? 'Try another data source, or reload the page.' : 'Destinations are ranked by drive time from your start point.'}</span>
        <button type="button" className="btn" onClick={() => (error ? setPickerOpen(true) : setPrefsOpen(true))} disabled={error && sources.index.length === 0}>
          {error ? 'Choose data source' : 'Set start point'}
        </button>
      </div>
    );
  }

  return (
    <>
      <div className="app" inert={expedition !== null}>
        <MapView
          ref={mapRef}
          home={prefs.origin}
          driveRadiusKm={straightLineRadiusKm(prefs.maxDriveMin)}
          driveLabel={formatDuration(prefs.maxDriveMin)}
          showDriveRing={layers.driveRing}
          sites={mapSites}
          bestSiteId={ready?.result.best?.siteId ?? null}
          selectedSiteId={selectedId}
          mood={appState ? MOOD[appState] : 'normal'}
          shimmerBest={appState === 'developing'}
          bottomInset={sheetPx}
          topInset={topInset}
          onSelectSite={selectSite}
          candidates={mapStops.candidates}
          selectedCandidateId={stop?.id ?? null}
          onSelectCandidate={setStopId}
          onViewChange={setView}
          onPickPoint={picking ? (p: LatLon) => {
            updatePrefs({ ...prefs, origin: p, originLabel: 'Dropped pin' });
            setPicking(false);
          } : undefined}
        />
        <StatusPill state={shell} ageMinutes={null} detail={pillDetail ?? liveDetail} mode={mode} stale={shell === 'stale'} onClick={() => setPickerOpen(true)} />
        <RoundButton label="Preferences" className="round--prefs" onClick={() => setPrefsOpen(true)}>
          <Icon d={ICON_PREFS} />
        </RoundButton>
        {bundle && <ModeBanner mode={bundle.mode} label={sources.liveFallback ? `Live unavailable · ${bundle.label}` : bundle.label} onClick={() => setPickerOpen(true)} />}
        {picking && (
          <div className="toast glass chrome" role="status">
            <span>Tap the map to set your start point</span>
            <button type="button" onClick={() => setPicking(false)}>Cancel</button>
          </div>
        )}
        <InstallCard hidden={picking || detent !== 'collapsed' || stop !== null} />
        {stop && detent !== 'full' && (
          <StopCard
            stop={stop}
            siteName={sitesById.get(stop.site)?.name ?? catalogNames?.get(stop.site) ?? `forecast site ${stop.site}`}
            siteInData={Boolean(ready?.result.ranked.some((r) => r.siteId === stop.site) || ready?.result.outOfRange.some((o) => o.siteId === stop.site))}
            onOpenSite={ready?.result.ranked.some((r) => r.siteId === stop.site) ? () => selectSite(stop.site) : undefined}
            onClose={() => setStopId(null)}
          />
        )}
        <MapButtons layers={layers} onLayersChange={setLayers} onLocate={() => mapRef.current?.recenter()} canLocate={prefs.origin !== null} hidden={detent !== 'collapsed'} />
        <BottomSheet detent={detent} onDetentChange={onDetentChange} header={header} label="Tonight's answer" onSettledHeight={setSheetPx} scrollKey={selectedId ?? 'list'}>
          {body}
        </BottomSheet>
        <PrefsSheet
          open={prefsOpen}
          prefs={prefs}
          onChange={updatePrefs}
          onClose={() => setPrefsOpen(false)}
          onDropPin={() => {
            setPrefsOpen(false);
            setPicking(true);
          }}
          driveNote={driveNote}
          alerts={alerts}
          onAlertsChange={updateAlerts}
          threshold={threshold}
        />
        <ConfirmStart
          site={confirmId ? sitesById.get(confirmId) ?? null : null}
          onCancel={() => setConfirmId(null)}
          onConfirm={() => {
            setExpeditionId(confirmId);
            setConfirmId(null);
          }}
        />
        <SourcePicker
          open={pickerOpen}
          onClose={() => setPickerOpen(false)}
          index={sources.index}
          selectedKey={sources.selectedKey}
          onSelect={chooseSource}
          live={sources.live}
          liveFallback={sources.liveFallback}
          timeZone={tz}
          disclosure={bundle?.disclosure ?? null}
          stopData={stopIndex}
        />
      </div>
      {ready && expedition && expeditionSite && trip && (
        <Expedition
          evaluation={expedition}
          site={expeditionSite}
          bundle={ready.bundle}
          trip={trip}
          liveNowMs={live?.engineNowMs ?? Date.parse(ready.result.referenceNow)}
          referenceNow={ready.result.referenceNow}
          timeZone={tz}
          onExit={() => setExpeditionId(null)}
          onReported={() => void uploadReports(alerts, updateAlerts).catch(() => undefined)}
        />
      )}
      {ask && !expedition && (
        <NextOpenAsk
          siteName={ask.siteName}
          initial={answersOf(loadOutcomes().find((r) => r.tripId === ask.tripId))}
          onSave={answerAsk}
          onClose={() => {
            savePending(null); // asked once
            setAsk(null);
          }}
          note={alerts.shareReports ? 'Saved on this device and shared (site and night only).' : 'Saved on this device only. Nothing is sent.'}
        />
      )}
    </>
  );
}
