import { createClient, type SupabaseClient } from '@supabase/supabase-js';

let cached: SupabaseClient | null | undefined;

export const CASES_TABLE = 'diagnosis_cases';

/**
 * 只在服务端用。优先 service role（可关 RLS 写策略），退化为 anon key。
 * 没配置时不报错 —— 案例库会自动退回到浏览器 localStorage。
 */
export function getSupabase(): SupabaseClient | null {
  if (cached !== undefined) return cached;
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '';
  const key =
    process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '';

  if (!url || !key) {
    cached = null;
    return cached;
  }
  cached = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return cached;
}

export interface CaseRow {
  id: string;
  created_at: string;
  title: string;
  modality: string;
  confidence: string;
  position_layer: string;
  responsibility_layer: string;
  tags: string[] | null;
  note: string | null;
  raw_input: string | null;
  diagnosis: unknown;
}
