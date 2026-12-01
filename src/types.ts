import type { TurbineSpec } from './domain';
import type { TurbineMesh } from './geometry';
export interface GenerateRequest { specs: TurbineSpec[]; revision: number; batch: boolean }
export interface Generated {
  ok: true;
  turbines: { spec: TurbineSpec; meshIndex: number }[];
  meshes: TurbineMesh[];
  batch: boolean;
  revision: number;
  bytes: Uint8Array;
  hash: string;
  geometryMs: number;
  totalMs: number;
}
export type GenerateResult = Generated | { ok: false; revision: number; message: string };
export interface SaveRequest { requestId: string; revision: number; suggestedName: string; bytes: Uint8Array }
export type SaveResult = { status: 'saved'; filePath: string } | { status: 'cancelled' } | { status: 'failed'; code: string; message: string };
declare global { interface Window { desktop?: { saveKmz(request: SaveRequest): Promise<SaveResult>; getAppVersion(): Promise<string> } } }
