// The Style Lab's sample footage and music. Clips come from Mixkit (Mixkit Stock Video Free License) and the tracks
// from Free Music Archive (CC BY 4.0, credit the artist); both are fetched into the Stock library the first time the
// lab opens. Nothing ships inside the app; each file keeps a sidecar naming its source and licence.
import { engine } from './state';
import { host } from './host';

export interface LabClip { key: string; title: string; id: number; slug: string; tag: string }
/** `id` and `slug` are the clip's page on mixkit.co. */
export const LAB_CLIPS: LabClip[] = [
  { key: 'bowl', title: 'Skater in a bowl', id: 1362, slug: 'a-skater-in-a-skate-bowl', tag: 'Skate' },
  { key: 'vert', title: 'Skater on a vert ramp', id: 1366, slug: 'a-skater-doing-skateboarding-on-a-vert-ramp', tag: 'Skate' },
  { key: 'graffiti', title: 'Skaters by a graffiti wall', id: 4568, slug: 'skateboarders-in-an-urban-area-with-graffiti', tag: 'Skate' },
  { key: 'cruise', title: 'Skating through the city', id: 16621, slug: 'skating-through-a-city-street', tag: 'Skate' },
  { key: 'crew', title: 'Hip hop dancers', id: 40369, slug: 'group-of-hip-hop-dancers', tag: 'Dance' },
  { key: 'bboy', title: 'Breakdancer', id: 452, slug: 'man-breakdancing', tag: 'Dance' },
  { key: 'choreo', title: 'Street choreography', id: 51297, slug: 'talented-dancers-in-a-street-choreography', tag: 'Dance' },
  { key: 'court', title: 'Dancer on a night court', id: 51314, slug: 'talented-urban-woman-dancing-at-night-on-a-basketball-court', tag: 'Dance' },
  { key: 'silhouette', title: 'Dancer in the dark', id: 33896, slug: 'silhouette-of-a-girl-dancing-energetically-in-the-dark', tag: 'Dance' },
  { key: 'avenue', title: 'City avenue at night', id: 41161, slug: 'night-movement-of-a-main-avenue-of-a-big-city', tag: 'Night' },
  { key: 'traffic', title: 'Night traffic', id: 6754, slug: 'city-street-traffic-by-night', tag: 'Night' },
  { key: 'mustang', title: 'Sports car at sunset', id: 35540, slug: 'luxury-white-sports-car-in-the-highway-at-sunset', tag: 'Cars' },
  { key: 'roadster', title: 'Sports car on a mountain road', id: 52427, slug: 'a-red-sports-car-traveling-along-a-curvy-asphalt-road', tag: 'Cars' },
  { key: 'club', title: 'Night club', id: 4344, slug: 'people-dancing-at-a-night-club', tag: 'Crowd' },
  { key: 'festival', title: 'Festival stage', id: 4188, slug: 'stage-of-an-electronic-music-festival', tag: 'Crowd' },
  { key: 'crowd', title: 'Concert crowd', id: 48506, slug: 'silhouette-of-concert-crowd-waving-arms-and-jumping', tag: 'Crowd' },
];
const destOf = (c: LabClip) => `lab-mx-${c.key}`;
const urlOf = (c: LabClip) => `https://assets.mixkit.co/videos/${c.id}/${c.id}-720.mp4`;
const pageOf = (c: LabClip) => `https://mixkit.co/free-stock-video/${c.slug}-${c.id}/`;

export interface LabTrack { key: string; title: string; artist: string; style: string; handle: string; page: string }
/** `handle` is the track's name on freemusicarchive.org. All four are CC BY 4.0. */
export const LAB_TRACKS: LabTrack[] = [
  { key: 'overpower', title: 'Overpower', artist: '1000 Handz', style: 'Drum & bass', handle: 'overpower', page: 'https://freemusicarchive.org/music/1000-handz/cc-by-free-to-use-drum-bass-instrumentals/overpower/' },
  { key: 'vanquish', title: 'Vanquish', artist: '1000 Handz', style: 'Rap beat', handle: 'vanquish-1', page: 'https://freemusicarchive.org/music/1000-handz/cc-by-free-to-use-melodic-rap-instrumentals-vol-2/vanquish-1/' },
  { key: 'flow', title: 'Flow Electric', artist: '1000 Handz', style: 'House', handle: 'flow-electric', page: 'https://freemusicarchive.org/music/1000-handz/cc-by-free-to-use-dancehouse-instrumentals/flow-electric/' },
  { key: 'midnight', title: 'Midnight Circuit', artist: '1000 Handz', style: 'Synthwave', handle: 'midnight-circuit', page: 'https://freemusicarchive.org/music/1000-handz/cc-by-free-to-use-synthwave-instrumentals/midnight-circuit/' },
];
export const TRACK_LICENCE = 'CC BY 4.0';
/** The track's file, fetched into the Stock library the first time it is picked. Null offline or outside the desktop app. */
export async function labTrack(t: LabTrack): Promise<{ path: string; data: ArrayBuffer } | null> {
  const stock = host.stock;
  if (!stock) return null;
  const name = `lab-track-${t.key}.mp3`, path = `${stock.dir.replace(/[\\/]+$/, '')}/${name}`;
  let data = await host.readFile(path).catch(() => null);
  if (!data || data.byteLength < 100_000) {
    const r = await stock.download(`https://freemusicarchive.org/track/${t.handle}/stream/`, name, () => {}, { key: `lab-track:${t.key}`, title: t.title, author: t.artist, source: 'fma', sourceName: 'Free Music Archive', licence: TRACK_LICENCE, licenceUrl: 'https://creativecommons.org/licenses/by/4.0/', page: t.page, credit: `"${t.title}" by ${t.artist}, ${TRACK_LICENCE}, via Free Music Archive` });
    if ('error' in r) return null;
    data = await host.readFile(r.path).catch(() => null);
    if (!data) return null;
    return { path: r.path, data };
  }
  return { path, data };
}

export interface LabFootage { key: string; path: string; name: string; dur: number }
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const durs = new Map<string, number>();

/** The sample clips already in the Stock library, without fetching anything. */
export async function labFootage(): Promise<LabFootage[]> {
  const stock = host.stock;
  if (!stock) return [];
  const lib = await stock.list(), out: LabFootage[] = [];
  for (const c of LAB_CLIPS) {
    const e = lib.find(x => x.file === `${destOf(c)}.mp4`);
    if (!e) continue;
    let dur = durs.get(e.path);
    if (!dur) { try { dur = (await engine.media.probe(e.path)).dur; durs.set(e.path, dur); } catch { continue; } }
    if (dur > 1) out.push({ key: c.key, path: e.path, name: c.title, dur });
  }
  return out;
}

let running: Promise<void> | null = null;
/** Fetches whichever sample clips are missing, one at a time. `onStep` hears each stage; resolves when the set is in. */
export function fetchLabStock(onStep: (text: string, done: number, total: number) => void, onClip: () => void): Promise<void> {
  return (running ??= (async () => {
    const stock = host.stock;
    if (!stock) return;
    const lib = await stock.list();
    const todo = LAB_CLIPS.filter(c => !lib.some(x => x.file === `${destOf(c)}.mp4`));
    let n = 0;
    for (const c of todo) {
      const dest = destOf(c) + '.mp4';
      onStep(`Fetching sample clip ${n + 1} of ${todo.length}: ${c.title}`, n, todo.length);
      const r = await stock.download(urlOf(c), dest, () => {}, { key: `lab:${c.key}`, title: c.title, source: 'mixkit', sourceName: 'Mixkit', licence: 'Mixkit Stock Video Free License', licenceUrl: 'https://mixkit.co/license/#videoFree', page: pageOf(c), credit: 'Mixkit' });
      if ('error' in r) { if (/rate-limit|busy/i.test(r.error)) { onStep('', n, todo.length); return; } }
      else onClip();
      n++;
      await sleep(300);
    }
    onStep('', todo.length, todo.length);
  })().finally(() => { running = null; }));
}
