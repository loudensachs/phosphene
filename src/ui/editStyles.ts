export interface EditOptions {
  style: EditStyle;
  cutoutMode?: number;
  layers: { style: EditStyle; weight: number }[];
  overrides: Partial<Record<Lane, EditStyle>>;
  tape: number; glow: number; punch: number; split: number;
  warmth: number; saturation: number; duration: number; density: number;
  accents: boolean;
  /** 0 slow, 1 medium, 2 fast */
  pace: number;
  /** 0 light, 1 medium, 2 heavy: share of clips that get a subject effect */
  effects: number;
  /** 0 few, 1 some, 2 most: share of cuts that become moshes */
  transitions: number;
  blends: boolean;
  seed: number;
  /** cut only the export region instead of the whole song */
  regionOnly: boolean;
}
export const DEFAULT_OPTIONS: EditOptions = { style: 'Psychedelic', layers: [], overrides: {}, tape: 1, glow: 1, punch: 1, split: 1, warmth: 0, saturation: 1, duration: 1, density: 1, accents: true, pace: 1, effects: 1, transitions: 1, blends: true, seed: 1, regionOnly: false };

const originals: Record<string, Base> = {
  Psychedelic: { fx: [[1, 3], [2, 2], [3, 3], [4, 3], [5, 2], [6, 2], [7, 3]], tr: [[1, 3], [2, 2], [3, 2], [4, 2], [5, 1], [9, 1], [10, 1], [12, 3], [13, 2]], bl: [[1, 2], [2, 1], [3, 2], [4, 1], [5, 2]], fxMul: 1, trMul: 1, tape: 0.45, glow: 0.18 },
  Glitch: { fx: [[1, 2], [4, 3], [5, 4], [7, 3], [6, 3]], tr: [[1, 4], [3, 3], [4, 3], [5, 2], [6, 2], [8, 2], [9, 2], [10, 1], [15, 2], [14, 1]], bl: [[3, 2], [5, 1], [2, 1]], fxMul: 1, trMul: 1.2, tape: 0.75, glow: 0.12 },
  Dreamy: { fx: [[2, 3], [3, 4], [4, 2], [6, 2]], tr: [[2, 4], [3, 3], [1, 2], [7, 1], [8, 1], [12, 2], [13, 2]], bl: [[1, 3], [5, 4], [3, 2]], fxMul: 0.9, trMul: 0.9, tape: 0.3, glow: 0.3 },
  Clean: { fx: [[6, 3], [1, 2], [2, 1]], tr: [[5, 3], [1, 1], [13, 2], [7, 1]], bl: [[5, 1], [2, 1]], fxMul: 0.55, trMul: 0.6, tape: 0.12, glow: 0.12 },
};

type Odds = [number, number][];
interface Base {
  fx: Odds; tr: Odds; bl: Odds;
  fxMul: number; trMul: number; tape: number; glow: number;
}
type Lane = 'fx' | 'tr' | 'bl' | 'look' | 'length';
export const lanes: Record<Lane,string> = {
  fx:'Subject effects', tr:'Transitions', bl:'Overlays', look:'Colour and light', length:'Shot timing',
};
const neutral = { warmth:0.06, saturation:1.05, contrast:1.07, length:1, blendRate:0.28, clean:0 };
type Profile = Base & typeof neutral;
const profiles: Record<string,Profile> = {};
for (const [name,base] of Object.entries(originals))
  profiles[name] = {...neutral,...base,...(name==='Clean' ? {clean:1,blendRate:0.12} : {})};

// Repeated IDs give a choice extra weight. IDs follow clipfx.ts.
const odds = (ids:number[]):Odds => ids.map(id=>[id,1]);
function add(name:string, fx:number[], tr:number[], bl:number[], look:Partial<Profile>) {
  profiles[name] = {...profiles.Psychedelic,fx:odds(fx),tr:odds(tr),bl:odds(bl),...look};
}
add('Alucard',[6,6,1,7,5],[5,1,4,5],[2,4,5],{warmth:.28,contrast:1.32,saturation:.85,length:.76,tape:.23,blendRate:.48});
add('Chrome Noir',[6,6,2],[3,5],[5,2],{saturation:0,contrast:1.42,tape:.12,glow:.11,fxMul:.65});
add('Camcorder',[2,6,1],[1,3],[5,5,4],{tape:.95,contrast:.94,saturation:.79,warmth:.16,trMul:.55});
add('Acid Rave',[7,1,3,7],[5,4,2],[3,4],{saturation:1.65,glow:.36,length:.55,trMul:1.45,fxMul:1.35});
add('Ice Static',[5,5,4,6],[1,4,3],[3,2],{warmth:-.38,saturation:.65,contrast:1.24,tape:.68,length:.8});
add('Soft Focus',[2,3],[2,2,3],[5,1,5],{glow:.45,tape:.05,contrast:.86,length:1.35,blendRate:.55});
add('Amber Film',[6,2],[2,5],[5,2],{warmth:.36,saturation:.82,tape:.09,glow:.24,length:1.25,trMul:.35,fxMul:.4});
add('Paper Cutout',[6,6,7],[5],[2,2,4],{contrast:1.36,tape:0,glow:.02,blendRate:.7,trMul:.42});
add('Liquid Metal',[4,5,4],[1,4,2],[3,3,4],{warmth:-.2,saturation:.32,contrast:1.28,glow:.31,trMul:1.4});
add('Ghost Choir',[2,2,3,7],[3,3,2],[1,1,5],{saturation:.55,glow:.37,blendRate:.75,length:1.24});
add('Twin Peaks',[1,1,7],[4,3],[4,2],{warmth:.15,contrast:1.18,fxMul:1.5,blendRate:.58});
add('Signal Loss',[5,4],[1,1,4],[3],{tape:1,glow:.03,saturation:.5,trMul:1.55,length:.68});
add('Strobe Cuts',[1,7],[5],[2,4],{length:.5,trMul:1.45,contrast:1.25,tape:.04});
add('Long Exposure',[3,3,2],[3,2],[5],{length:1.55,blendRate:.8,tape:.08,glow:.28,trMul:.48});
add('Cold Cinema',[6,2],[3],[5,2],{warmth:-.26,saturation:.72,contrast:1.14,length:1.4,fxMul:.28,trMul:.24,tape:.02});
add('Hard Cuts',[6],[5],[2],{fxMul:0,trMul:0,blendRate:0,length:.72,tape:0,glow:0,clean:1});
export const STYLES = Object.keys(profiles);
export type EditStyle = string;

export function resolveStyle(o:EditOptions):Profile {
  const parts = [{style:o.style,weight:100},...o.layers].filter(x=>x.weight>0 && profiles[x.style]);
  const total = parts.reduce((s,x)=>s+x.weight,0);
  const source = (lane:Lane) => o.overrides[lane]
    ? [{p:profiles[o.overrides[lane]!],w:1}]
    : parts.map(x=>({p:profiles[x.style],w:x.weight/total}));
  const mean = (lane:Lane,key:Exclude<keyof Profile,'fx'|'tr'|'bl'>) =>
    source(lane).reduce((s,{p,w})=>s+w*p[key],0);
  // Normalize each palette before mixing so a longer list gets no extra votes.
  const pool = (lane:'fx'|'tr'|'bl',rate:'fxMul'|'trMul'|'blendRate'):Odds =>
    source(lane).flatMap(({p,w})=>{
      const sum=p[lane].reduce((s,x)=>s+x[1],0);
      return p[rate]===0 ? [] : p[lane].map(([id,n]):[number,number]=>[id,w*p[rate]*n/sum]);
    });
  return {
    fx:pool('fx','fxMul'),tr:pool('tr','trMul'),bl:pool('bl','blendRate'),
    fxMul:mean('fx','fxMul'),trMul:mean('tr','trMul'),blendRate:mean('bl','blendRate'),
    length:mean('length','length'),clean:mean('look','clean'),tape:mean('look','tape'),
    glow:mean('look','glow'),contrast:mean('look','contrast'),
    saturation:mean('look','saturation'),warmth:mean('look','warmth'),
  };
}

/** Every style profile by name, for the Style Lab's recipe conversion. */
export const PROFILES: Record<string, Profile> = profiles;
export type { Profile };
