import { CASES_TABLE, getSupabase, type CaseRow } from '@/lib/supabase';
import { caseMetaOf, casePayload, type SavedCase } from '@/lib/store';
import type { Diagnosis } from '@/lib/types';

export const runtime = 'nodejs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function rowToCase(r: CaseRow): SavedCase {
  const diagnosis = (r.diagnosis ?? {}) as Diagnosis;
  const c: SavedCase = {
    id: r.id,
    createdAt: r.created_at,
    title: r.title,
    modality: r.modality,
    confidence: r.confidence,
    positionLayer: r.position_layer,
    responsibilityLayer: r.responsibility_layer,
    tags: r.tags ?? [],
    note: r.note ?? '',
    rawInput: r.raw_input ?? '',
    diagnosis,
    origin: 'remote',
  };
  const meta = caseMetaOf(c);
  c.verdict = meta.verdict ?? 'draft';
  c.appliesWhen = meta.appliesWhen ?? '';
  c.owner = meta.owner ?? '';
  return c;
}

export async function GET() {
  const sb = getSupabase();
  if (!sb) {
    return Response.json({ ok: false, storage: 'local', reason: '未配置 Supabase，案例只保存在本机' });
  }
  const { data, error } = await sb
    .from(CASES_TABLE)
    .select('*')
    .order('created_at', { ascending: false })
    .limit(200);

  if (error) {
    return Response.json({ ok: false, storage: 'local', reason: error.message });
  }
  return Response.json({ ok: true, storage: 'supabase', cases: (data as CaseRow[] | null)?.map(rowToCase) ?? [] });
}

export async function POST(req: Request) {
  let c: SavedCase;
  try {
    c = (await req.json()) as SavedCase;
  } catch {
    return Response.json({ ok: false, reason: '请求体不是合法 JSON' }, { status: 400 });
  }
  if (!c || !c.title || !c.diagnosis) {
    return Response.json({ ok: false, reason: '缺少 title / diagnosis' }, { status: 400 });
  }

  const sb = getSupabase();
  if (!sb) {
    return Response.json({ ok: false, storage: 'local', reason: '未配置 Supabase' });
  }

  const payload = casePayload(c);
  const row = {
    ...(UUID.test(payload.id) ? { id: payload.id } : {}),
    created_at: payload.createdAt || new Date().toISOString(),
    title: payload.title.slice(0, 200),
    modality: payload.modality,
    confidence: payload.confidence,
    position_layer: payload.positionLayer,
    responsibility_layer: payload.responsibilityLayer,
    tags: (payload.tags ?? []).slice(0, 12),
    note: (payload.note ?? '').slice(0, 4000),
    raw_input: (payload.rawInput ?? '').slice(0, 20000),
    diagnosis: payload.diagnosis,
  };

  const { data, error } = await sb.from(CASES_TABLE).insert(row).select('id').single();
  if (error) {
    return Response.json({ ok: false, storage: 'local', reason: error.message });
  }
  return Response.json({ ok: true, storage: 'supabase', id: (data as { id: string } | null)?.id ?? c.id });
}
